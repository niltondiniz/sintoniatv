const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createServer } = require('../scripts/serve.cjs');
const { createDatabase } = require('../server/database.cjs');

const ID = 'aqz-KE-bpKQ';
const SHORT_ID = 'eRsGyueVLvQ';
const ORIGIN_HEADER = base => ({ Origin: base });

async function startServer(t, options = {}) {
  const db = options.db || createDatabase({ filename: ':memory:' });
  const server = createServer({ key: 'test-key', db, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  return { base: `http://127.0.0.1:${server.address().port}`, db };
}

function jsonOptions(base, body, extra = {}) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ORIGIN_HEADER(base), ...extra },
    body: JSON.stringify(body)
  };
}

async function login(base) {
  const response = await fetch(base + '/api/admin/login', jsonOptions(base, { username: 'admin', password: 'admin' }));
  const cookie = response.headers.get('set-cookie').split(';', 1)[0];
  return { response, cookie };
}

test('login, sessão, expiração e logout usam cookie HttpOnly e invalidam token', async t => {
  let now = 1000;
  const { base } = await startServer(t, { now: () => now, sessionTtlMs: 5000 });

  const invalid = await fetch(base + '/api/admin/login', jsonOptions(base, { username: 'admin', password: 'wrong' }));
  assert.equal(invalid.status, 401);
  assert.deepEqual((await invalid.json()).error.code, 'INVALID_CREDENTIALS');

  const { response, cookie } = await login(base);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(response.headers.get('set-cookie'), /SameSite=Strict/);
  assert.doesNotMatch(response.headers.get('set-cookie'), /Secure/);
  assert.equal((await fetch(base + '/api/admin/session', { headers: { Cookie: cookie } })).status, 200);

  const logout = await fetch(base + '/api/admin/logout', {
    ...jsonOptions(base, {}), headers: { ...ORIGIN_HEADER(base), 'Content-Type': 'application/json', Cookie: cookie },
  });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await fetch(base + '/api/admin/session', { headers: { Cookie: cookie } })).status, 401);

  const renewed = await login(base);
  now += 5000;
  assert.equal((await fetch(base + '/api/admin/session', { headers: { Cookie: renewed.cookie } })).status, 401);
});

test('login e escrita aceitam a origem HTTPS da porta do Codespaces via HTTP', async t => {
  const { base } = await startServer(t, {
    env: {
      CODESPACES: 'true',
      CODESPACE_NAME: 'sintonia-preview',
      GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev',
      TV_PORT: '4000'
    }
  });
  const origin = 'https://sintonia-preview-4000.app.github.dev';
  const credentials = { username: 'admin', password: 'admin' };
  const loginUrl = base + '/api/admin/login';
  const response = await fetch(loginUrl, jsonOptions(origin, credentials));
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';', 1)[0];

  const channel = await fetch(base + '/api/admin/channels', jsonOptions(origin, { number: 1, name: 'Teste' }, { Cookie: cookie }));
  assert.equal(channel.status, 201);

  const rewrittenOrigin = 'http://localhost:4000';
  const proxyHeaders = { Host: new URL(origin).host, Referer: origin + '/admin/', 'Sec-Fetch-Site': 'same-origin' };
  // Send the headers as the forwarding proxy would, without browser Fetch rewriting them.
  const tunneledPost = (url, data, overrides = {}) => new Promise((resolve, reject) => {
    const { method, headers, body } = jsonOptions(rewrittenOrigin, data, { ...proxyHeaders, ...overrides });
    const request = http.request(url, { method, headers }, response => {
      response.resume();
      response.on('end', () => resolve(response));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end(body);
  });
  const tunneledLogin = await tunneledPost(loginUrl, credentials);
  assert.equal(tunneledLogin.statusCode, 200);
  const tunneledCookie = tunneledLogin.headers['set-cookie'][0].split(';', 1)[0];
  const tunneledChannel = await tunneledPost(base + '/api/admin/channels',
    { number: 2, name: 'Via túnel' }, { Cookie: tunneledCookie });
  assert.equal(tunneledChannel.statusCode, 201);

  for (const overrides of [
    { Referer: '' },
    { Referer: 'https://other-space-4000.app.github.dev/admin/' },
    { Host: 'other-space-4000.app.github.dev' },
    { 'Sec-Fetch-Site': 'cross-site' }
  ]) {
    const rejected = await tunneledPost(loginUrl, credentials, overrides);
    assert.equal(rejected.statusCode, 403);
  }

  const markedHeaders = { Origin: '', Referer: '', Host: 'localhost:4000', 'X-Sintonia-Request': '1' };
  const markedLogin = await tunneledPost(loginUrl, credentials, markedHeaders);
  assert.equal(markedLogin.statusCode, 200);
  const markedCookie = markedLogin.headers['set-cookie'][0].split(';', 1)[0];
  const channelsUrl = base + '/api/admin/channels';
  assert.equal((await tunneledPost(channelsUrl, { number: 3, name: 'Sem sessão' }, markedHeaders)).statusCode, 401);
  assert.equal((await tunneledPost(channelsUrl,
    { number: 3, name: 'Sem cabeçalhos de origem' }, { ...markedHeaders, Cookie: markedCookie })).statusCode, 201);

  for (const overrides of [
    { 'X-Sintonia-Request': '' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { 'Content-Type': 'text/plain' }
  ]) {
    const rejected = await tunneledPost(loginUrl, credentials, { ...markedHeaders, ...overrides });
    assert.equal(rejected.statusCode, 403);
  }
  const preflight = await fetch(loginUrl, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://other-space-4000.app.github.dev',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-sintonia-request'
    }
  });
  assert.equal(preflight.status, 404);
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);

  for (const foreignOrigin of ['https://sintonia-preview-3000.app.github.dev', 'https://other-space-4000.app.github.dev']) {
    const rejected = await fetch(loginUrl, jsonOptions(foreignOrigin, credentials, {
      'X-Forwarded-Host': new URL(foreignOrigin).host,
      'X-Forwarded-Proto': 'https'
    }));
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).error.code, 'REQUEST_REJECTED');
  }
});

test('escritas exigem sessão, JSON e origem compatível; listagem pública ordena canais', async t => {
  const { base } = await startServer(t);
  const noSession = await fetch(base + '/api/admin/channels', jsonOptions(base, { number: 4, name: 'Sem sessão' }));
  assert.equal(noSession.status, 401);
  assert.equal((await noSession.json()).error.code, 'AUTH_REQUIRED');

  const { cookie } = await login(base);
  const noOrigin = await fetch(base + '/api/admin/channels', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ number: 4, name: 'Origem ausente' })
  });
  assert.equal(noOrigin.status, 403);
  const foreignOrigin = await fetch(base + '/api/admin/channels', {
    ...jsonOptions(base, { number: 4, name: 'Origem externa' }, { Cookie: cookie, Origin: 'https://attacker.example' })
  });
  assert.equal(foreignOrigin.status, 403);

  const create = async (number, name, fields = {}) => fetch(base + '/api/admin/channels', {
    ...jsonOptions(base, { number, name, ...fields }, { Cookie: cookie })
  });
  const second = await create(12, 'Canal doze', { description: 'Descrição simples <texto>', category: 'Música', mark: '12', color: '#123abc' });
  const first = await create(2, 'Canal dois');
  assert.equal(second.status, 201);
  assert.equal(first.status, 201);
  const created = (await second.json()).channel;
  assert.equal(created.description, 'Descrição simples <texto>');
  assert.equal(created.category, 'Música');
  assert.equal(created.mark, '12');
  assert.equal(created.color, '#123abc');
  const defaults = (await first.json()).channel;
  assert.equal(defaults.category, 'Geral');
  assert.equal(defaults.mark, 'CA');
  assert.equal(defaults.color, '#3464f4');

  const duplicate = await create(12, 'Número repetido');
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'CHANNEL_NUMBER_CONFLICT');
  const listing = await fetch(base + '/api/channels');
  assert.equal(listing.status, 200);
  assert.deepEqual((await listing.json()).channels.map(channel => channel.number), [2, 12]);
});

test('resolução aceita formatos YouTube suportados, preserva ordem/repetições e isola falhas', async t => {
  const metadataCalls = new Map();
  const fetcher = async requestUrl => {
    const id = new URL(requestUrl).searchParams.get('id');
    metadataCalls.set(id, (metadataCalls.get(id) || 0) + 1);
    const videos = {
      [ID]: { id: ID, snippet: { title: 'Vídeo', description: '<script>texto</script>', channelTitle: 'Origem' }, contentDetails: { duration: 'PT9M56S' }, status: { embeddable: true } },
      [SHORT_ID]: { id: SHORT_ID, snippet: { title: 'Short', description: 'Texto', channelTitle: 'Origem' }, contentDetails: { duration: 'PT45S' }, status: { embeddable: true } },
      ['liveVideo01']: { id: 'liveVideo01', snippet: { title: 'Ao vivo', liveBroadcastContent: 'live' }, status: { embeddable: true } },
      ['blockVid001']: { id: 'blockVid001', snippet: { title: 'Bloqueado' }, contentDetails: { duration: 'PT10M' }, status: { embeddable: false } }
    };
    return { ok: true, json: async () => ({ items: videos[id] ? [videos[id]] : [] }) };
  };
  const { base } = await startServer(t, { fetcher });
  const { cookie } = await login(base);
  const urls = [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${SHORT_ID}?si=sample`,
    `https://youtube.com/shorts/${ID}`,
    `https://youtube.com/watch?v=${ID}`,
    'https://youtube.evil/watch?v=aqz-KE-bpKQ',
    'https://youtube.com/watch?v=invalid',
    'https://youtube.com/watch?v=liveVideo01',
    'https://youtube.com/watch?v=blockVid001'
  ];
  const response = await fetch(base + '/api/admin/videos/resolve', jsonOptions(base, { urls }, { Cookie: cookie }));
  assert.equal(response.status, 200);
  const { results } = await response.json();
  assert.equal(results.length, urls.length);
  assert.deepEqual(results.slice(0, 4).map(result => result.videoId), [ID, SHORT_ID, ID, ID]);
  assert.deepEqual(results.slice(0, 4).map(result => result.ok), [true, true, true, true]);
  assert.equal(results[0].video.durationSeconds, 596);
  assert.equal(results[1].video.durationSeconds, 45);
  assert.equal(results[0].video.description, '<script>texto</script>');
  assert.equal(results[4].error.code, 'INVALID_VIDEO_URL');
  assert.equal(results[5].error.code, 'INVALID_VIDEO_URL');
  assert.equal(results[6].error.code, 'VIDEO_DURATION_UNAVAILABLE');
  assert.equal(results[7].error.code, 'VIDEO_NOT_EMBEDDABLE');
  assert.equal(metadataCalls.get(ID), 1);
  assert.equal(metadataCalls.get(SHORT_ID), 1);
});

test('metadados ausentes geram falha individual clara sem chave', async t => {
  const { base } = await startServer(t, { key: '' });
  const { cookie } = await login(base);
  const response = await fetch(base + '/api/admin/videos/resolve', jsonOptions(base, {
    urls: [`https://youtube.com/watch?v=${ID}`]
  }, { Cookie: cookie }));
  assert.equal(response.status, 200);
  const result = (await response.json()).results[0];
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'METADATA_NOT_CONFIGURED');
  assert.match(result.error.message, /Configure uma chave/);
});

test('metadados numéricos aceitam ISO com dias e rejeitam duração ausente ou inválida', () => {
  const { durationInSeconds } = require('../scripts/video-metadata.cjs');
  assert.equal(durationInSeconds('P1DT2H3M4S'), 93784);
  assert.equal(durationInSeconds('PT45S'), 45);
  assert.equal(durationInSeconds(null), null);
  assert.equal(durationInSeconds('PT0S'), null);
  assert.equal(durationInSeconds('duração'), null);
});
