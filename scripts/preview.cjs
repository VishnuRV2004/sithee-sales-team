"use strict";
// One checkout, one loopback preview. Never reset code or replace a database.
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn, execFileSync } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const { checkoutId } = require("../src/app-version");

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function prepareUpdate(root) {
  if (git(root, "status", "--porcelain", "--untracked-files=normal", "--", ".", ":(exclude)uploads/")) throw Error("Local edits exist. Commit them before updating, or use --no-update to preview them explicitly.");
  if (!["main", "preview/main"].includes(git(root, "branch", "--show-current"))) throw Error("Updates require main or preview/main. Use --no-update for a feature branch.");
  git(root, "fetch", "origin", "main");
  try { git(root, "merge-base", "--is-ancestor", "HEAD", "origin/main"); }
  catch { throw Error("This branch has commits outside origin/main. No files were overwritten."); }
}
function config(root) {
  const file = path.join(root, "data", "preview.local.json");
  const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const port = Number(saved.port ?? 3004);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid preview port.");
  return { port, database: path.resolve(root, saved.database || "data/sithee.db") };
}
const recordPath = root => path.join(root, "data", "preview-process.json");
async function portBusy(port) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", error => error.code === "EADDRINUSE" ? resolve(true) : reject(error));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(false)));
  });
}
async function version(port) {
  const response = await fetch(`http://127.0.0.1:${port}/api/version`, { signal: AbortSignal.timeout(1200) });
  if (!response.ok) throw Error("Version endpoint unavailable");
  return response.json();
}
async function stopPreview(root, port) {
  if (!await portBusy(port)) return;
  let saved, current;
  try {
    saved = JSON.parse(fs.readFileSync(recordPath(root), "utf8"));
    current = await version(port);
  } catch { throw Error(`Port ${port} is in use by an unmanaged process. No process was stopped.`); }
  if (saved.port !== port || !Number.isInteger(saved.pid) || saved.pid === process.pid ||
      saved.instanceId !== current.instanceId || current.checkoutId !== checkoutId(root)) {
    throw Error(`Port ${port} belongs to another preview. No process was stopped.`);
  }
  process.kill(saved.pid);
  for (let attempt = 0; attempt < 50; attempt++) {
    if (!await portBusy(port)) { fs.rmSync(recordPath(root), { force: true }); return; }
    await delay(100);
  }
  throw Error(`The preview on port ${port} did not stop. No second server was started.`);
}
async function backupDatabase(root, database) {
  if (!fs.existsSync(database)) return null;
  const { DatabaseSync, backup } = require("node:sqlite");
  if (!backup) throw Error("npm run preview requires Node.js 24 or newer for consistent database backups.");
  const directory = path.join(root, "data", "backups");
  fs.mkdirSync(directory, { recursive: true });
  const target = path.join(directory, `before-preview-${Date.now()}.db`);
  const db = new DatabaseSync(database, { readOnly: true });
  try { await backup(db, target); } finally { db.close(); }
  return target;
}
async function startPreview(root, { update = true } = {}) {
  const { port, database } = config(root);
  // Validate updates and make a consistent backup before disturbing a running app.
  if (update) prepareUpdate(root);
  const backup = await backupDatabase(root, database);
  await stopPreview(root, port);
  if (update) git(root, "merge", "--ff-only", "origin/main");
  const data = path.join(root, "data");
  fs.mkdirSync(data, { recursive: true });
  const output = fs.openSync(path.join(data, "localhost-preview.log"), "a");
  const errors = fs.openSync(path.join(data, "localhost-preview-errors.log"), "a");
  let child;
  try {
    child = spawn(process.execPath, ["server.js"], {
      cwd: root, detached: true, windowsHide: true, stdio: ["ignore", output, errors],
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), SITHEE_DB: database }
    });
  } finally { fs.closeSync(output); fs.closeSync(errors); }
  let failed;
  child.on("error", error => { failed = error; });
  child.unref();
  for (let attempt = 0; attempt < 80; attempt++) {
    if (failed) throw failed;
    if (child.exitCode !== null) throw Error("Preview startup failed. Check data/localhost-preview-errors.log.");
    try {
      const build = await version(port);
      if (build.checkoutId !== checkoutId(root)) throw Error("Unexpected checkout on preview port.");
      const record = { pid: child.pid, port, instanceId: build.instanceId };
      fs.writeFileSync(recordPath(root), JSON.stringify(record, null, 2) + "\n");
      return { ...record, build, backup, database, url: `http://127.0.0.1:${port}` };
    } catch { /* Wait for this server to become ready. */ }
    await delay(100);
  }
  process.kill(child.pid);
  throw Error("Preview did not become ready. Check data/localhost-preview-errors.log.");
}
async function main() {
  const root = path.resolve(__dirname, "..");
  const args = process.argv.slice(2);
  if (args.some(arg => !["--stop", "--no-update"].includes(arg))) throw Error("Usage: npm run preview -- [--no-update | --stop]");
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  const lock = path.join(root, "data", "preview.lock");
  let handle;
  try { handle = fs.openSync(lock, "wx"); }
  catch { throw Error("Another preview command is running. If it was interrupted, remove data/preview.lock and retry."); }
  try {
    if (args.includes("--stop")) { await stopPreview(root, config(root).port); console.log("Preview stopped."); return; }
    const result = await startPreview(root, { update: !args.includes("--no-update") });
    console.log(`Running ${result.url}\nSource: ${root}\nRevision: ${result.build.commit || result.build.sourceHash}${result.build.modified ? " + local edits" : ""}\nDatabase: ${result.database}`);
    if (result.backup) console.log(`Backup: ${result.backup}`);
    console.log("Save unfinished work, then reload your browser to load this version.");
  } finally { fs.closeSync(handle); fs.rmSync(lock, { force: true }); }
}
module.exports = { config, prepareUpdate, startPreview, stopPreview, backupDatabase };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
