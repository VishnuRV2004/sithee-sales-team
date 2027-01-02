"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { execFileSync } = require("node:child_process");

function checkoutId(root) {
  const resolved = fs.realpathSync(root);
  return createHash("sha256").update(process.platform === "win32" ? resolved.toLowerCase() : resolved).digest("hex");
}

function sourceHash(root) {
  const hash = createHash("sha256");
  function add(relative) {
    const file = path.join(root, relative);
    if (!fs.existsSync(file)) return;
    if (fs.statSync(file).isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) add(path.join(relative, name));
    } else {
      hash.update(relative.split(path.sep).join("/") + "\0");
      hash.update(fs.readFileSync(file));
    }
  }
  for (const name of ["package.json", "server.js", "src", "public"]) add(name);
  return hash.digest("hex");
}

function createAppVersion(root) {
  let commit = null, modified = false;
  const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    commit = git(["rev-parse", "HEAD"]);
    modified = Boolean(git(["status", "--porcelain", "--untracked-files=no"]));
  } catch { /* Downloaded projects also have a content-based build identity. */ }
  const capturedHash = sourceHash(root);
  const mode = process.env.SITHEE_PREVIEW_MODE;
  const previewMode = mode === "main" || mode === "branch" ? mode : null;
  const build = Object.freeze({
    version: JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version,
    commit, modified, previewMode, sourceHash: capturedHash, checkoutId: checkoutId(root),
    instanceId: randomUUID(), startedAt: new Date().toISOString()
  });
  return { build, current: () => ({ ...build, restartRequired: process.env.NODE_ENV !== "production" && sourceHash(root) !== capturedHash }) };
}

module.exports = { createAppVersion, sourceHash, checkoutId };
