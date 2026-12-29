import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { readFile } from 'node:fs/promises';

test('the browser pins API requests to a tab account and keeps credentials in cookies', async t => {
  const oldFetch = globalThis.fetch;
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  const storage = new Map();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)
  } });
  const requests = [];
  globalThis.fetch = async (path, options) => {
    requests.push({ path, ...options });
    return new Response('{}', { status: path === '/api/export' ? 403 : 200 });
  };
  t.after(() => { globalThis.fetch = oldFetch; if (oldStorage) Object.defineProperty(globalThis, 'sessionStorage', oldStorage); else delete globalThis.sessionStorage; });
  const source = await readFile(new URL('../public/js/api.js', import.meta.url), 'utf8');
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  const client = await import(moduleUrl);
  client.selectSessionUser(1);
  await client.get('/api/customers');
  assert.equal(requests.at(-1).headers['x-sithee-user'], '1');
  assert.equal(requests.at(-1).credentials, 'same-origin');
  await client.post('/api/auth/login', { username: 'prep', password: 'demo-only' });
  assert.equal(requests.at(-1).headers['x-sithee-user'], undefined);
  client.selectSessionUser(2);
  const reloaded = await import(moduleUrl + '#reload');
  await reloaded.get('/api/customers');
  assert.equal(requests.at(-1).headers['x-sithee-user'], '2');
  await assert.rejects(reloaded.downloadCsv('/api/export', 'sample.csv'), /Export failed/);
  assert.equal(requests.at(-1).headers['x-sithee-user'], '2');
  assert.deepEqual([...storage], [['sithee-account', '2']], 'Only an account ID belongs in tab storage');
  reloaded.selectSessionUser(null);
  assert.equal(storage.size, 0);
});

test('parallel workspaces keep their authenticated customer scope with shared browser cookies', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sithee-sessions-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), windowsHide: true,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), SITHEE_DB: join(dir, 'test.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
  const jar = new Map();
  let output = '';
  server.stdout.on('data', chunk => { output += chunk; }); server.stderr.on('data', chunk => { output += chunk; });
  const request = async (path, userId, body, expected = 200, cookies = jar) => {
    const headers = { cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), 'content-type': 'application/json' };
    if (userId !== undefined) headers['x-sithee-user'] = String(userId);
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const item of response.headers.getSetCookie()) {
      const [key, ...value] = item.split(';')[0].split('=');
      if (/Max-Age=0(?:;|$)/i.test(item)) cookies.delete(key); else cookies.set(key, value.join('='));
      assert.match(item, /HttpOnly/); assert.match(item, /SameSite=Strict/);
    }
    const data = await response.json(); assert.equal(response.status, expected, data.error);
    return data;
  };
  const login = username => request('/api/auth/login', undefined, { username, password: `${username}123` });
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, output);
    const main = (await login('main')).user;
    const before = (await request('/api/customers', main.id)).customers;
    assert.ok(before.some(c => c.gstin) && before.some(c => !c.gstin));
    // Migrate a legacy cookie-only tab before another account signs in.
    jar.delete(`sithee_session_${main.id}`);
    assert.equal((await request('/api/auth/me', main.id)).user.id, main.id);
    const prep = (await login('prep')).user;
    assert.equal((await request('/api/auth/me')).user.id, prep.id, 'Legacy requests use the latest default sign-in');
    assert.equal((await request('/api/auth/me', main.id)).user.id, main.id, 'Main tab must not silently become preparation');
    const mainCustomers = (await request('/api/customers', main.id)).customers;
    assert.deepEqual(mainCustomers, before);
    assert.ok((await request('/api/meta', main.id)).customers.some(c => c.gstin));
    const prepCustomers = (await request('/api/customers', prep.id)).customers;
    assert.ok(prepCustomers.length && prepCustomers.every(c => !c.gstin && !c.is_registered));
    assert.ok((await request('/api/meta', prep.id)).customers.every(c => !c.gstin && !c.is_registered));
    await request('/api/settings', prep.id, undefined, 403);
    const wrong = new Map(jar); wrong.set(`sithee_session_${main.id}`, wrong.get(`sithee_session_${prep.id}`));
    await request('/api/customers', main.id, undefined, 401, wrong);
    await request('/api/customers', 99999, undefined, 401);
    await request('/api/auth/logout', main.id, {});
    await request('/api/auth/me', main.id, undefined, 401);
    assert.equal((await request('/api/auth/me')).user.id, prep.id, 'Main logout must not clear the preparation default session');
    await login('main');
    await request('/api/auth/logout', prep.id, {});
    await request('/api/auth/me', prep.id, undefined, 401);
    assert.equal((await request('/api/auth/me', main.id)).user.id, main.id, 'Preparation logout must leave main signed in');
    assert.equal((await request('/api/auth/me')).user.id, main.id);
    assert.deepEqual((await request('/api/customers', main.id)).customers, before);
    await request('/api/auth/logout', main.id, {});
    await request('/api/auth/me', main.id, undefined, 401);
  } finally {
    if (server.exitCode === null) { const exited = once(server, 'exit'); server.kill(); await exited; }
    await rm(dir, { recursive: true, force: true });
  }
});
