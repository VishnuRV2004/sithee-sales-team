"use strict";

const { constants, createCipheriv, createDecipheriv, createHash, publicEncrypt, randomBytes } = require("node:crypto");
const { HttpError } = require("../http");
const { requestJson, portalTimestamp, logApi } = require("./provider-http");
const { nicBase, publicKey } = require("./nic-config");

const sessions = new Map();
const hours = n => n * 3600000;
const irp = {
  label: "e-invoice", auth: "/eivital/v1.04/auth", expired: "1005", provider: "IRP",
  headers: (id, secret, gstin) => ({ client_id: id, client_secret: secret, gstin }),
  credentials: (username, password, appKey) => ({ UserName: username, Password: password, AppKey: appKey, ForceRefreshAccessToken: false }),
  useToken: (username, token) => ({ user_name: username, authtoken: token })
};
const ewb = {
  label: "e-way bill", auth: "/v1.03/auth", expired: "238", provider: "EWB",
  headers: (id, secret, gstin) => ({ "client-id": id, "client-secret": secret, gstin }),
  credentials: (username, password, appKey) => ({ action: "ACCESSTOKEN", username, password, app_key: appKey }),
  useToken: (_username, token) => ({ authtoken: token })
};

function encrypt(text, key) {
  const cipher = createCipheriv("aes-256-ecb", key, null);
  return Buffer.concat([cipher.update(text), cipher.final()]).toString("base64");
}

function decrypt(encoded, key) {
  const cipher = createDecipheriv("aes-256-ecb", key, null);
  return Buffer.concat([cipher.update(Buffer.from(encoded, "base64")), cipher.final()]);
}

function getConfig(gst, company, service) {
  const api = service === "irp" ? irp : ewb;
  const alternate = service === "ewb" && gst.nicEwbCredentials === "separate";
  const id = alternate ? gst.nicEwbClientId : gst.nicClientId;
  const secret = alternate ? gst.nicEwbClientSecret : gst.nicClientSecret;
  const username = alternate ? gst.nicEwbUsername : gst.nicUsername;
  const password = alternate ? gst.nicEwbPassword : gst.nicPassword;
  if (!id || !secret || !username || !password) throw new HttpError(400, "Save the NIC " + api.label + " API credentials in GST settings");
  const base = nicBase(gst, service);
  const pem = service === "irp" ? gst.nicIrpPublicKey : gst.nicEwbPublicKey;
  const key = publicKey(pem, api.label);
  const headers = { "content-type": "application/json", ...api.headers(id, secret, company.gstin) };
  const hash = createHash("sha256").update(JSON.stringify([base, gst.nicEnvironment, company.gstin, id, secret, username, password, pem])).digest("hex");
  return { base, api, headers, username, password, key, hash, sandbox: gst.nicEnvironment === "sandbox" };
}

function codes(body) {
  const errors = Array.isArray(body?.ErrorDetails) ? body.ErrorDetails.map(error => error.ErrorCode) : [];
  return [...errors, ...String(body?.error?.errorCodes ?? body?.errorCodes ?? "").split(/[\s,]+/)]
    .map(String).filter(code => /^\d{1,6}$/.test(code)).slice(0, 8);
}

async function authenticate(config) {
  const { api, base, headers, username, password, key, sandbox } = config;
  const appKey = randomBytes(32);
  const credentials = Buffer.from(JSON.stringify(api.credentials(username, password, appKey.toString("base64")))).toString("base64");
  let Data;
  try {
    Data = publicEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(credentials)).toString("base64");
  } catch {
    throw new HttpError(400, "NIC " + api.label + " could not encrypt the credentials. Check the issued public key and API credentials.");
  }
  const startedAt = Date.now();
  let response;
  try {
    response = await requestJson(base + api.auth, { method: "POST", headers, body: JSON.stringify({ Data }) });
  } catch {
    throw new HttpError(502, "Could not reach NIC " + api.label + " authentication");
  }
  const body = response.body;
  const data = api === irp ? body?.Data : body;
  const token = api === irp ? data?.AuthToken : data?.authtoken;
  const encodedKey = api === irp ? data?.Sek : data?.sek;
  if (response.status !== 200 || String(body?.Status ?? body?.status) !== "1" || typeof token !== "string" || !token || typeof encodedKey !== "string") {
    const errorCodes = codes(body);
    throw new HttpError(502, "NIC " + api.label + " authentication failed (" +
      (errorCodes.length ? "code " + errorCodes.join(", ") : "HTTP " + response.status) + "). Check the API credentials and IP approval.");
  }
  let sessionKey;
  try { sessionKey = decrypt(encodedKey, appKey); } catch { /* Report a session failure below. */ }
  if (sessionKey?.length !== 32) throw new HttpError(502, "NIC " + api.label + " returned an invalid session key");
  const expiry = portalTimestamp(data.TokenExpiry);
  return {
    token, sessionKey,
    expires: expiry ? Date.parse(expiry) : startedAt + hours(sandbox ? 1 : 6)
  };
}

function getSession(config, previous) {
  const current = sessions.get(config.api);
  if (current?.hash === config.hash && current !== previous && (!current.session || current.session.expires > Date.now())) {
    return current;
  }
  const entry = { hash: config.hash };
  entry.pending = authenticate(config).then(session => {
    entry.session = session;
    return session;
  }, error => {
    if (sessions.get(config.api) === entry) sessions.delete(config.api);
    throw error;
  });
  sessions.set(config.api, entry);
  return entry;
}

async function testConnections(gst, company) {
  return Promise.all(["irp", "ewb"].map(async service => {
    const name = service === "irp" ? "e-Invoice (IRN)" : "Standalone e-way bill";
    try {
      const config = getConfig(gst, company, service);
      await getSession(config).pending;
      return { name, value: config.base, status: "Authenticated", ok: true };
    } catch (error) {
      return { name, value: "Authentication", status: error.message, ok: false };
    }
  }));
}

async function send({ gst, company, service, path, action, payload, accept, provider }) {
  const config = getConfig(gst, company, service);
  const { api, base, username, headers, sandbox } = config;
  const url = base + path;
  const mode = sandbox ? "nic-sandbox" : "nic";
  const finish = (result, audit = result.response ?? { error: result.error }) => {
    logApi(provider || api.provider, mode, url, payload, audit, result.ok ? "success" : "failed");
    return { ...result, payload, mode, simulated: sandbox };
  };
  let previous;
  for (let attempt = 0; attempt < 2; attempt++) {
    const entry = getSession(config, previous);
    let session;
    try { session = await entry.pending; } catch (error) {
      return finish({ ok: false, error: error.message });
    }

    const json = JSON.stringify(payload);
    const request = api === irp
      ? { Data: encrypt(json, session.sessionKey) }
      : { action, data: encrypt(Buffer.from(json).toString("base64"), session.sessionKey) };
    let response;
    try {
      response = await requestJson(url, {
        method: "POST", headers: { ...headers, ...api.useToken(username, session.token) },
        body: JSON.stringify(request)
      });
    } catch {
      return finish({ ok: false, uncertain: true, error: "Could not confirm the NIC response. Check the portal before retrying." });
    }

    const body = response.body;
    const status = String(body?.Status ?? body?.status);
    const errorCodes = codes(body);
    if (attempt === 0 && (response.status === 401 || (status === "0" && errorCodes.includes(api.expired)))) {
      previous = entry;
      continue;
    }
    if (status === "0" || [400, 401, 403].includes(response.status)) {
      const duplicate = errorCodes.some(code => ["2150", "4002", "604", "244"].includes(code));
      const details = errorCodes.length ? "code " + errorCodes.join(", ") : "HTTP " + response.status;
      return finish({ ok: false, uncertain: duplicate, error: "NIC rejected the request (" + details + ")." });
    }

    try {
      if (response.status === 200 && status === "1") {
        const plaintext = decrypt(api === irp ? body.Data : body.data, session.sessionKey).toString("utf8");
        const data = JSON.parse(api === irp && plaintext.trimStart().startsWith("{")
          ? plaintext : Buffer.from(plaintext, "base64").toString("utf8"));
        if (accept(data)) return finish({ ok: true, data, response: { ...data, nicEnvironment: gst.nicEnvironment, simulated: sandbox } });
      }
    } catch { /* An unverifiable response may still have issued a document. */ }
    return finish({ ok: false, uncertain: true, error: "NIC did not confirm the document details. Check the portal before retrying." });
  }
}

module.exports = { send, testConnections };
