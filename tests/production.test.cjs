const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer, readDeploymentRevision } = require('../scripts/serve.cjs');

test('produção exige senha forte antes de abrir o banco', () => {
  for (const password of [undefined, '', 'admin', '123456789012345']) {
    assert.throws(() => createServer({ env: { NODE_ENV: 'production', ADMIN_PASSWORD: password } }), /ADMIN_PASSWORD/);
  }
});

test('HTTPS via Caddy aceita credenciais configuradas, rejeita outra origem e usa cookie Secure', async t => {
  const password = 'test-only-long-password';
  const origin = 'https://sintoniatv.app';
  const server = createServer({ env: { NODE_ENV: 'production', ADMIN_USERNAME: 'operador', ADMIN_PASSWORD: password, PUBLIC_ORIGIN: origin } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/admin/login`;
  const post = (body, headers = {}) => new Promise((resolve, reject) => {
    const request = http.request(url, {
      method: 'POST', headers: { Host: 'sintoniatv.app', Origin: origin, 'Content-Type': 'application/json', ...headers }
    }, response => {
      response.resume();
      response.on('end', () => resolve(response));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
  assert.equal((await post({ username: 'admin', password: 'admin' })).statusCode, 401);
  assert.equal((await post({ username: 'operador', password }, { Origin: 'https://outro.example' })).statusCode, 403);
  assert.equal((await post({ username: 'operador', password }, { Host: 'outro.example' })).statusCode, 403);
  const accepted = await post({ username: 'operador', password });
  assert.equal(accepted.statusCode, 200);
  assert.match(accepted.headers['set-cookie'][0], /; Secure;/);
  assert.match(accepted.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
});

test('health identifica a release e mantém HEAD e Cache-Control', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sintonia-revision-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const revisionFile = path.join(directory, 'REVISION');
  const revision = 'a'.repeat(40);
  assert.equal(readDeploymentRevision(revisionFile), null);
  fs.writeFileSync(revisionFile, 'invalid');
  assert.throws(() => readDeploymentRevision(revisionFile), /REVISION/);
  fs.writeFileSync(revisionFile, revision + '\n');
  const server = createServer({ revisionFile, env: {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/api/health`;
  const response = await fetch(url);
  assert.deepEqual(await response.json(), { ok: true, revision });
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});
