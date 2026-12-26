import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';

const directory = await mkdtemp(join(tmpdir(), 'sithee-api-'));
const socket = createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const base = `http://127.0.0.1:${port}`;
let output = '';
const server = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), windowsHide: true,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SITHEE_DB: join(directory, 'test.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
server.stdout.on('data', c => { output += c; }); server.stderr.on('data', c => { output += c; });
try {
  let ready = false;
  for (let attempt = 0; attempt < 150; attempt++) {
    try { const response = await fetch(base + '/api/health'); if (response.ok) { ready = true; break; } } catch {}
    if (server.exitCode !== null) throw new Error(output);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (!ready) throw new Error('Test server did not start: ' + output);
  const suite = spawn(process.execPath, ['tests/api-test.mjs'], { cwd: new URL('../', import.meta.url), windowsHide: true,
    env: { ...process.env, BASE: base }, stdio: 'inherit' });
  const [code] = await once(suite, 'exit');
  process.exitCode = code || 0;
} finally {
  if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
  await rm(directory, { recursive: true, force: true });
}
