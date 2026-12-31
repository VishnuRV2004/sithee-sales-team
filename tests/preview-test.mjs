import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url);
const { createAppVersion, checkoutId } = require('../src/app-version');
const { startPreview, stopPreview, prepareUpdate, previewStatus } = require('../scripts/preview.cjs');

function temporary(t, cleanup = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sithee-preview-'));
  if (cleanup) t.after(() => { fs.rmSync(directory, { recursive: true, force: true }); });
  return directory;
}
function write(root, file, value) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), value);
}
function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
async function freePort() {
  const probe = net.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

test('build identity detects code drift, ignores financial data, and does not expose local paths', t => {
  const root = temporary(t);
  write(root, 'package.json', '{"version":"2.0.0"}');
  write(root, 'server.js', '// server');
  write(root, 'public/css/app.css', 'body {}');
  const version = createAppVersion(root);
  assert.equal(version.build.commit, null);
  assert.equal(version.current().restartRequired, false);
  write(root, 'data/sithee.db', 'new record');
  assert.equal(version.current().restartRequired, false);
  write(root, 'public/css/app.css', 'body {color:green}');
  assert.equal(version.current().restartRequired, true);
  assert.equal(version.current().sourceHash, version.build.sourceHash);
  assert.notEqual(createAppVersion(root).build.sourceHash, version.build.sourceHash);
  assert.equal(version.build.checkoutId, checkoutId(root));
  assert.equal(JSON.stringify(version.current()).includes(root), false);
  assert.notEqual(createAppVersion(root).build.instanceId, version.build.instanceId);
});

test('the real server exposes an uncached version matching its served application files', async t => {
  const base = temporary(t, false), port = await freePort();
  const source = fileURLToPath(new URL('..', import.meta.url));
  const child = spawn(process.execPath, ['server.js'], { cwd: source, windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SITHEE_DB: path.join(base, 'isolated.db') }, stdio: 'ignore' });
  t.after(async () => {
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    fs.rmSync(base, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  let response;
  for (let attempt = 0; attempt < 80; attempt++) {
    try { response = await fetch(url + '/api/version'); break; } catch { await delay(100); }
  }
  assert.equal(response?.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const build = await response.json();
  assert.equal(build.checkoutId, checkoutId(source));
  assert.equal(build.restartRequired, false);
  for (const asset of ['/', '/js/app.js', '/js/app-version.js', '/css/app.css']) {
    const served = await fetch(url + asset);
    assert.equal(served.status, 200); assert.equal(served.headers.get('x-sithee-instance'), build.instanceId);
    assert.match(served.headers.get('cache-control'), /no-store/);
    const file = asset === '/' ? 'index.html' : asset.slice(1);
    assert.equal(await served.text(), fs.readFileSync(path.join(source, 'public', file), 'utf8'));
  }
  assert.equal(JSON.stringify(build).includes(base), false);
  assert.equal(JSON.stringify(build).includes(source), false);
});

test('preview fast-forwards main, preserves and backs up the database, and restarts only its owned server', async t => {
  const base = temporary(t, false), remote = path.join(base, 'remote.git'), root = path.join(base, 'app');
  let unknown, port;
  t.after(async () => {
    if (unknown?.listening) await new Promise(resolve => unknown.close(resolve));
    if (port) await stopPreview(root, port);
    fs.rmSync(base, { recursive: true, force: true });
  });
  fs.mkdirSync(root); git(base, 'init', '--bare', remote); git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Preview test'); git(root, 'config', 'user.email', 'preview@example.invalid');
  write(root, '.gitignore', 'data/\nuploads/\n');
  write(root, 'package.json', '{"version":"2.0.0"}');
  fs.mkdirSync(path.join(root, 'src'));
  fs.copyFileSync(require.resolve('../src/app-version'), path.join(root, 'src/app-version.js'));
  write(root, 'server.js', `const http=require('node:http');
const version=require('./src/app-version').createAppVersion(__dirname);
http.createServer((req,res)=>{res.setHeader('X-Sithee-Instance',version.build.instanceId);res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(version.current()));}).listen(Number(process.env.PORT),'127.0.0.1');`);
  git(root, 'add', '.'); git(root, 'commit', '-m', 'initial'); git(root, 'remote', 'add', 'origin', remote); git(root, 'push', '-u', 'origin', 'main');
  port = await freePort();
  write(root, 'data/preview.local.json', JSON.stringify({ port, database: 'data/existing.db' }));
  const dbPath = path.join(root, 'data/existing.db');
  const db = new DatabaseSync(dbPath); db.exec('CREATE TABLE sample (value TEXT); INSERT INTO sample VALUES (\'preserve me\')'); db.close();
  const first = await startPreview(root);
  assert.equal(first.build.commit, git(root, 'rev-parse', 'HEAD'));
  assert.equal(first.build.previewMode, 'main');
  assert.equal((await previewStatus(root)).current, true);
  const backup = new DatabaseSync(first.backup, { readOnly: true });
  assert.equal(backup.prepare('SELECT value FROM sample').get().value, 'preserve me'); backup.close();
  const second = await startPreview(root);
  assert.notEqual(first.instanceId, second.instanceId);
  assert.notEqual(first.pid, second.pid);
  const preserved = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(preserved.prepare('SELECT count(*) AS n FROM sample').get().n, 1); preserved.close();

  const other = path.join(base, 'writer'); git(base, 'clone', '-b', 'main', remote, other);
  git(other, 'config', 'user.name', 'Preview test'); git(other, 'config', 'user.email', 'preview@example.invalid');
  write(other, 'public/new.js', '// newly merged feature'); git(other, 'add', '.'); git(other, 'commit', '-m', 'feature'); git(other, 'push', 'origin', 'main');
  const stale = await previewStatus(root);
  assert.equal(stale.mainCommit, git(other, 'rev-parse', 'HEAD'));
  assert.equal(stale.build.instanceId, second.instanceId);
  assert.match(stale.message, /out of sync/);
  assert.equal(git(root, 'rev-parse', 'HEAD'), second.build.commit);

  const latest = await startPreview(root);
  assert.equal(latest.build.commit, git(other, 'rev-parse', 'HEAD'));
  assert.equal(fs.readFileSync(path.join(root, 'public/new.js'), 'utf8'), '// newly merged feature');
  write(root, 'public/new.js', '// unfinished local edits');
  await assert.rejects(startPreview(root), /Local edits/);
  assert.match((await previewStatus(root)).message, /out of sync/);
  assert.equal((await (await fetch(latest.url + '/api/version')).json()).instanceId, latest.instanceId);
  git(root, 'restore', 'public/new.js'); git(root, 'switch', '-c', 'feature');
  assert.throws(() => prepareUpdate(root), /require main/);
  git(root, 'switch', 'main'); write(root, 'local.txt', 'local commit'); git(root, 'add', '.'); git(root, 'commit', '-m', 'local only');
  assert.throws(() => prepareUpdate(root), /outside origin\/main/);

  // A forged/stale process record must never authorize stopping another instance.
  const recordFile = path.join(root, 'data/preview-process.json');
  const record = fs.readFileSync(recordFile, 'utf8');
  write(root, 'data/preview-process.json', JSON.stringify({ pid: latest.pid, port, instanceId: 'different instance' }));
  await assert.rejects(stopPreview(root, port), /another preview/);
  assert.equal((await fetch(latest.url)).status, 200);
  fs.writeFileSync(recordFile, record);
  await stopPreview(root, port);
  assert.match((await previewStatus(root)).message, /No preview is running/);

  const feature = await startPreview(root, { update: false });
  assert.equal(feature.build.previewMode, 'branch');
  assert.match((await previewStatus(root)).message, /out of sync/);
  await stopPreview(root, port);
  unknown = net.createServer(); await new Promise(resolve => unknown.listen(port, '127.0.0.1', resolve));
  await assert.rejects(stopPreview(root, port), /unmanaged process/);
});
