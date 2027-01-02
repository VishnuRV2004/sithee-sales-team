"use strict";

if (process.env.NODE_ENV === "production") throw new Error("The NIC fixture runs only on a local sandbox server");

const assert = require("node:assert/strict");
const { constants, createCipheriv, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt, randomBytes } = require("node:crypto");
const { nicDateTime } = require("../../src/util");
const { saveGst } = require("../../src/settings");

const host = "einv-apisandbox.nic.in";
const ewbBase = "https://" + host + "/ewaybillapi";
const clientId = "local-nic-client";
const clientSecret = "local-nic-secret";
const username = "sithee-demo-api";
const password = "local-nic-password";
const keys = Object.fromEntries(["irp", "ewb"].map(service => [service, generateKeyPairSync("rsa", { modulusLength: 2048 })]));
const settings = () => ({
  nicEnvironment: "sandbox", nicEwbBaseUrl: ewbBase, nicClientId: clientId, nicClientSecret: clientSecret,
  nicUsername: username, nicPassword: password,
  nicIrpPublicKey: keys.irp.publicKey.export({ format: "pem", type: "spki" }),
  nicEwbPublicKey: keys.ewb.publicKey.export({ format: "pem", type: "spki" })
});
const sessions = {};
const irns = new Map();
const bills = new Map();
const authCalls = { irp: 0, ewb: 0 };
let nextNumber = 330000000001;
const encrypt = (data, key) => {
  const cipher = createCipheriv("aes-256-ecb", key, null);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString("base64");
};
const decrypt = (data, key) => {
  const cipher = createDecipheriv("aes-256-ecb", key, null);
  return Buffer.concat([cipher.update(Buffer.from(data, "base64")), cipher.final()]).toString();
};
const actualFetch = globalThis.fetch;

// Requires Node/OpenSSL support for the documented NIC test public-key exchange.
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname !== host) {
    if (["127.0.0.1", "localhost"].includes(url.hostname)) return actualFetch(input, options);
    throw new Error("External requests are disabled in the NIC demo");
  }
  const ewb = url.pathname.startsWith("/ewaybillapi/");
  const service = ewb ? "ewb" : "irp";
  const headers = new Headers(options.headers);
  assert.equal(headers.get(ewb ? "client-id" : "client_id"), clientId);
  assert.equal(headers.get(ewb ? "client-secret" : "client_secret"), clientSecret);
  assert.match(headers.get("gstin"), /^\d{2}[A-Z0-9]{13}$/);
  const body = JSON.parse(options.body);
  assert.equal(options.method, "POST");
  if (url.pathname === (ewb ? "/ewaybillapi/v1.03/auth" : "/eivital/v1.04/auth")) {
    const encoded = privateDecrypt({ key: keys[service].privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(body.Data, "base64"));
    const credentials = JSON.parse(Buffer.from(encoded.toString(), "base64"));
    if ((ewb ? credentials.password : credentials.Password) !== password) {
      return Response.json(ewb ? { status: "0", error: { errorCodes: "201" } } : { Status: 0, ErrorDetails: [{ ErrorCode: "1008" }] });
    }
    assert.equal(ewb ? credentials.username : credentials.UserName, username);
    if (ewb) assert.equal(credentials.action, "ACCESSTOKEN");
    const appKey = Buffer.from(ewb ? credentials.app_key : credentials.AppKey, "base64");
    const token = "local-nic-session-" + service + "-" + ++authCalls[service];
    const key = randomBytes(32);
    sessions[service] = { token, key };
    return Response.json(ewb
      ? { status: "1", authtoken: token, sek: encrypt(key, appKey) }
      : { Status: 1, Data: { AuthToken: token, Sek: encrypt(key, appKey), TokenExpiry: nicDateTime(new Date(Date.now() + 3600000)) } });
  }

  const { token, key } = sessions[service];
  assert.equal(headers.get("authtoken"), token);
  if (!ewb) assert.equal(headers.get("user_name"), username);
  const decoded = decrypt(ewb ? body.data : body.Data, key);
  const payload = JSON.parse(ewb ? Buffer.from(decoded, "base64").toString() : decoded);
  const success = data => Response.json(ewb
    ? { status: "1", data: encrypt(Buffer.from(JSON.stringify(data)).toString("base64"), key) }
    : { Status: 1, Data: encrypt(JSON.stringify(data), key) });
  const issueEwb = () => {
    const number = nextNumber++;
    const now = new Date();
    const date = value => {
      const [day, time] = nicDateTime(value).split(" ");
      const [hour, min, sec] = time.split(":");
      return day.split("-").reverse().join("/") + " " + String(Number(hour) % 12 || 12).padStart(2, "0") +
        "." + min + ":" + sec + (Number(hour) < 12 ? " AM" : " PM");
    };
    const issued = date(now);
    const valid = date(new Date(now.getTime() + 86400000));
    bills.set(number, true);
    return ewb ? success({ ewayBillNo: number, ewayBillDate: issued, validUpto: valid })
      : success({ EwbNo: number, EwbDt: issued, EwbValidTill: valid });
  };
  if (url.pathname === "/eicore/v1.03/Invoice") {
    assert.match(payload.DocDtls.Dt, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.equal(payload.Version, "1.1");
    assert.equal(payload.SellerDtls.Gstin, headers.get("gstin"));
    assert.equal(payload.ItemList[0].IsServc, "N");
    if (payload.DocDtls.No === "NIC-EXPIRED" && authCalls.irp === 1) {
      return Response.json({ Status: 0, ErrorDetails: [{ ErrorCode: "1005" }] });
    }
    const Irn = createHash("sha256").update(JSON.stringify(payload.DocDtls)).digest("hex");
    if (irns.has(Irn)) return Response.json({ Status: 0, ErrorDetails: [{ ErrorCode: "2150" }] });
    irns.set(Irn, true);
    if (payload.DocDtls.No === "NIC-NOACK") return success({ Irn });
    return success({ Irn, AckNo: 162710000001234, AckDt: nicDateTime(), Status: "ACT",
      SignedInvoice: "local-nic-invoice." + Irn, SignedQRCode: "LOCAL-NIC-MOCK." + Irn });
  }
  if (url.pathname === "/eiewb/v1.03/ewaybill") {
    assert.ok(irns.has(payload.Irn));
    assert.equal(payload.TransMode, "1");
    assert.ok(payload.Distance > 0 && payload.VehNo);
    return issueEwb();
  }
  if (url.pathname === "/eicore/v1.03/Invoice/Cancel") {
    assert.ok(irns.delete(payload.Irn));
    return success({ Irn: payload.Irn, CancelDate: nicDateTime() });
  }
  assert.equal(url.pathname, "/ewaybillapi/v1.03/ewayapi");
  if (body.action === "GENEWAYBILL") {
    assert.equal(payload.fromGstin, headers.get("gstin"));
    assert.equal(payload.toGstin, "URP");
    assert.match(payload.docDate, /^\d{2}\/\d{2}\/\d{4}$/);
    assert.ok(payload.toPincode && payload.itemList[0].taxableAmount);
    assert.equal(typeof payload.itemList[0].hsnCode, "number");
    return issueEwb();
  }
  if (body.action === "UPDATETRANSPORTER") {
    assert.ok(bills.has(payload.ewbNo));
    return success({ ewayBillNo: payload.ewbNo, transporterId: payload.transporterId });
  }
  assert.equal(body.action, "CANEWB");
  assert.ok(bills.delete(payload.ewbNo));
  assert.equal(payload.cancelRsnCode, 4);
  return success({ ewayBillNo: payload.ewbNo, cancelDate: nicDateTime() });
};

if (process.env.SITHEE_NIC_LOCAL_FIXTURE === "1") saveGst({ mode: "nic", ...settings() });

module.exports = { settings, authCalls };
