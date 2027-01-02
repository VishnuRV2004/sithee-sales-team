"use strict";

const { createPublicKey } = require("node:crypto");
const { HttpError } = require("../http");

const sandboxIrp = "https://einv-apisandbox.nic.in";
const productionIrp = "https://api.einvoice1.gst.gov.in";

function validateNicEnvironment(gst) {
  const production = gst.nicEnvironment === "production";
  if (!production && gst.nicEnvironment !== "sandbox") throw new HttpError(400, "Choose a NIC environment");
  if (production !== (process.env.NODE_ENV === "production")) {
    throw new HttpError(400, production
      ? "NIC production is available on the production Sithee server"
      : "Use a separate sandbox server and database for NIC testing");
  }
}

function nicBase(gst, service) {
  validateNicEnvironment(gst);
  const irp = service === "irp";
  const sandbox = gst.nicEnvironment === "sandbox";
  const input = irp ? gst.nicIrpBaseUrl || (sandbox ? sandboxIrp : productionIrp) : gst.nicEwbBaseUrl;
  const label = irp ? "e-invoice" : "e-way bill";
  let url;
  try { url = new URL(input); } catch { /* Report an actionable settings error below. */ }
  const domain = url?.hostname || "";
  const allowed = sandbox
    ? /^(?:einv-apisandbox\.nic\.in|(?:einv|ewb)[12]api\.gstsandbox\.nic\.in|ewaybill[12]?\.nic\.in)$/.test(domain)
    : /^api\.einvoice[12]\.gst\.gov\.in$/.test(domain) ||
      (!irp && /(?:^|\.)(?:gst\.gov\.in|ewaybillgst\.gov\.in)$/.test(domain) && /(?:ewb|ewaybill)/.test(domain));
  if (!allowed || url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.search ||
      !/^\/(?:[a-z0-9_-]+\/?)*$/i.test(url.pathname) || (irp && url.pathname !== "/")) {
    throw new HttpError(400, "Enter the NIC " + label + " API base URL issued for this environment");
  }
  return url.href.replace(/\/$/, "");
}

function publicKey(value, label) {
  if (!/^-----BEGIN (PUBLIC KEY|RSA PUBLIC KEY|CERTIFICATE)-----\r?\n[A-Za-z0-9+/=\r\n]+-----END \1-----$/.test((value || "").trim())) {
    throw new HttpError(400, "Add the NIC " + label + " public key or certificate in GST settings");
  }
  let key;
  try { key = createPublicKey(value); } catch { /* Report invalid PEM below. */ }
  if (key?.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 2048) {
    throw new HttpError(400, "Enter a valid NIC " + label + " RSA public key or certificate");
  }
  return key;
}

module.exports = { validateNicEnvironment, nicBase, publicKey };
