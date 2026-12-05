const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../server/database.cjs');
const { GenerationRepository } = require('../server/ai/generations.cjs');
const { validateGenerationRequest } = require('../server/ai/generation-requests.cjs');
const { createAIConfig } = require('../server/ai/config.cjs');
const { createGenerationRunner } = require('../server/ai/generation-runner.cjs');
const { createServer } = require('../scripts/serve.cjs');

function fixture() {
  const db = createDatabase({ filename: ':memory:' });
  db.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('channel-a', 1, 'Canal A', '2026-12-03T00:00:00Z');
  db.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('channel-b', 2, 'Canal B', '2026-12-03T00:00:00Z');
  return db;
}

function request(overrides = {}) {
  return { channelId:'channel-a', date:'2026-12-04', prompt:'Vídeos de inglês B1', idempotencyKey:'request-123', ...overrides };
}

const config = createAIConfig({ YOUTUBE_API_KEY:'fake-youtube-key' });

test('migração aditiva preserva canais e grades de um banco da etapa 1', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sintonia-ai-migration-'));
  const filename = path.join(directory, 'legacy.sqlite');
  let db = createDatabase({ filename });
  try {
    db.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
      .run('channel-a', 1, 'Canal A', '2026-12-03T00:00:00Z');
    db.prepare(`INSERT INTO videos (id, title, duration_seconds, checked_at) VALUES ('abcdefghijk', 'Vídeo legado', 86400, '2026-12-03T00:00:00Z')`).run();
    db.prepare(`INSERT INTO schedules (id, channel_id, date, base_duration_seconds, created_at, is_demo)
      VALUES ('legacy-schedule', 'channel-a', '2026-12-03', 86400, '2026-12-03T00:00:00Z', 0)`).run();
    db.exec(`DROP TABLE video_embed_blocks;
      DROP INDEX schedule_items_video_id_idx;
      DROP TABLE ai_generations;
      PRAGMA user_version = 2;`);
    db.close();
    db = createDatabase({ filename });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
    assert.equal(db.prepare('SELECT name FROM channels WHERE id = ?').get('channel-a').name, 'Canal A');
    assert.equal(db.prepare('SELECT id FROM schedules WHERE id = ?').get('legacy-schedule').id, 'legacy-schedule');
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ai_generations'").get().name, 'ai_generations');
  } finally { db.close(); fs.rmSync(directory, { recursive:true, force:true }); }
});

test('repositório cria estado queued e repete idempotentemente a mesma solicitação', () => {
  const db = fixture();
  try {
    const repository = new GenerationRepository(db, { now:()=>Date.parse('2026-12-03T12:00:00Z') });
    const created = repository.createOrReuse(request());
    assert.equal(created.reused, false);
    assert.equal(created.generation.status, 'queued');
    assert.equal(created.generation.prompt, request().prompt);
    assert.equal(created.generation.createdAt, '2026-12-03T12:00:00.000Z');
    const repeated = repository.createOrReuse(request());
    assert.equal(repeated.reused, true);
    assert.equal(repeated.generation.id, created.generation.id);
    assert.throws(() => repository.createOrReuse(request({ prompt:'Outro prompt' })), error => error.code === 'IDEMPOTENCY_KEY_CONFLICT');
  } finally { db.close(); }
});

test('filtros de busca são validados, persistidos e entram na idempotência', () => {
  const db = fixture();
  try {
    const input = request({ prompt:'', searchFilters:{
      channel:'https://www.youtube.com/@peppapig/', publishedAfter:'2026-01-01', publishedBefore:'2026-01-31',
      order:'viewCount', captions:true, hd:true
    } });
    const validated = validateGenerationRequest(db, input, config);
    assert.deepEqual(validated.searchFilters, { channel:'@peppapig', publishedAfter:'2026-01-01', publishedBefore:'2026-01-31', order:'viewCount', captions:true, hd:true });
    assert.equal(validateGenerationRequest(db, request({ prompt:undefined, searchFilters:{ channel:'@peppapig' } }), config).prompt, '');
    const repository = new GenerationRepository(db);
    const generation = repository.createOrReuse(validated).generation;
    assert.deepEqual(repository.findById(generation.id).searchFilters, validated.searchFilters);
    assert.throws(() => repository.createOrReuse({ ...validated, searchFilters:{ ...validated.searchFilters, captions:false } }), error => error.code === 'IDEMPOTENCY_KEY_CONFLICT');
    for (const [filters, code] of [
      [{ channel:'https://youtube.com/c/nao-suportado' }, 'INVALID_YOUTUBE_CHANNEL'],
      [{ publishedAfter:'2026-02-30' }, 'INVALID_PUBLICATION_DATE'],
      [{ publishedAfter:'2026-02-01', publishedBefore:'2026-01-01' }, 'INVALID_PUBLICATION_DATE'],
      [{ order:'popular' }, 'INVALID_SEARCH_ORDER'],
      [{ captions:'true' }, 'INVALID_SEARCH_FILTERS']
    ]) assert.throws(() => validateGenerationRequest(db, request({ searchFilters:filters }), config), error => error.code === code);
  } finally { db.close(); }
});

test('geração por @canal sem texto transmite os cinco filtros ao YouTube', async () => {
  const db = fixture();
  try {
    const channelId = 'UC' + 'a'.repeat(22);
    const input = validateGenerationRequest(db, request({ prompt:'', searchFilters:{
      channel:'@peppapig', publishedAfter:'2026-01-01', publishedBefore:'2026-01-31', order:'date', captions:true, hd:true
    } }), config);
    const repository = new GenerationRepository(db);
    const generation = repository.createOrReuse(input).generation;
    let searched = false;
    const runner = createGenerationRunner({ repository, config, clients:{ youtube:{
      async resolveChannelHandle(handle) { assert.equal(handle, '@peppapig'); return channelId; },
      async searchVideos(query, options) {
        searched = true;
        assert.equal(query, '');
        assert.equal(options.channelId, channelId);
        assert.equal(options.publishedAfter, '2026-01-01T03:00:00Z');
        assert.equal(options.publishedBefore, '2026-02-01T02:59:59.999Z');
        assert.equal(options.order, 'date');
        assert.equal(options.videoCaption, 'closedCaption');
        assert.equal(options.videoDefinition, 'high');
        return ['abcdefghijk'];
      },
      async getVideos() { return [{ videoId:'abcdefghijk', title:'Peppa', channelId, publishedAt:'2026-01-15T12:00:00Z', durationSeconds:1200, isEmbeddable:true, privacyStatus:'public', hasCaptions:true, definition:'hd' }]; }
    } } });
    await runner.run(generation.id);
    const completed = repository.findById(generation.id);
    assert.equal(searched, true);
    assert.equal(completed.status, 'ready');
    assert.equal(completed.usage.youtube.channelListRequests, 1);
    assert.equal(completed.result.baseDurationSeconds, 1200);
  } finally { db.close(); }
});

test('só há uma geração ativa e estados/stages obedecem às transições', () => {
  const db = fixture();
  try {
    const repository = new GenerationRepository(db);
    const first = repository.createOrReuse(request()).generation;
    assert.throws(() => repository.createOrReuse(request({ channelId:'channel-b', idempotencyKey:'request-456' })), error => error.code === 'AI_GENERATION_ACTIVE');
    let running = repository.start(first.id);
    assert.equal(running.status, 'running');
    assert.equal(running.stage, 'searching');
    running = repository.setStage(first.id, 'searching');
    assert.equal(running.stage, 'searching');
    const ready = repository.complete(first.id, { constraints:{ language:'en' }, result:{ videoIds:['abcdefghijk'] }, model:'gpt-5-mini', usage:{ inputTokens:12, outputTokens:4 } });
    assert.equal(ready.status, 'ready');
    assert.equal(ready.stage, 'scheduling');
    assert.deepEqual(ready.constraints, { language:'en' });
    assert.deepEqual(ready.result, { videoIds:['abcdefghijk'] });
    assert.deepEqual(ready.usage, { inputTokens:12, outputTokens:4 });
    assert.throws(() => repository.setStage(first.id, 'searching'), error => error.code === 'INVALID_GENERATION_STATE');
    assert.throws(() => repository.fail(first.id, 'ERROR', 'falhou'), error => error.code === 'INVALID_GENERATION_STATE');
  } finally { db.close(); }
});

test('falhas e interrupções persistem sem transformar conteúdo em exceção', () => {
  const db = fixture();
  try {
    let now = Date.parse('2026-12-03T12:00:00Z');
    const repository = new GenerationRepository(db, { now:()=>now });
    const queued = repository.createOrReuse(request()).generation;
    repository.fail(queued.id, 'YOUTUBE_UNAVAILABLE', 'Serviço indisponível');
    assert.equal(repository.findById(queued.id).status, 'failed');
    const other = repository.createOrReuse(request({ channelId:'channel-b', idempotencyKey:'request-456' })).generation;
    repository.start(other.id);
    now += 1000;
    assert.equal(repository.interruptActive(), 1);
    const interrupted = repository.findById(other.id);
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.errorCode, 'SERVER_RESTARTED');
    assert.equal(interrupted.finishedAt, '2026-12-03T12:00:01.000Z');
  } finally { db.close(); }
});

test('valida canal, data, prompt, API YouTube e grade ocupada antes de criar trabalho', () => {
  const db = fixture();
  try {
    const valid = request();
    assert.deepEqual(validateGenerationRequest(db, valid, config), valid);
    for (const [value, code] of [
      [request({ prompt:'  ' }), 'EMPTY_PROMPT'],
      [request({ prompt:'x'.repeat(4001) }), 'PROMPT_TOO_LONG'],
      [request({ date:'2026-02-30' }), 'INVALID_DATE'],
      [request({ channelId:'missing' }), 'CHANNEL_NOT_FOUND'],
      [request({ idempotencyKey:'invalid key' }), 'INVALID_IDEMPOTENCY_KEY']
    ]) assert.throws(() => validateGenerationRequest(db, value, config), error => error.code === code);

    const noYouTube = createAIConfig({});
    assert.throws(() => validateGenerationRequest(db, valid, noYouTube), error => error.code === 'YOUTUBE_NOT_CONFIGURED');

    db.prepare(`INSERT INTO schedules (id, channel_id, date, base_duration_seconds, created_at)
      VALUES ('occupied', 'channel-a', '2026-12-04', 86400, '2026-12-03T00:00:00Z')`).run();
    assert.throws(() => validateGenerationRequest(db, valid, config), error => error.code === 'SCHEDULE_ALREADY_EXISTS');
  } finally { db.close(); }
});

test('programação manual continua salvável usando somente YouTube', async () => {
  const db = fixture();
  const server = createServer({
    db,
    key:'fake-youtube-key',
    aiConfig:createAIConfig({ YOUTUBE_API_KEY:'fake-youtube-key' }),
    fetcher:async url => {
      const id = new URL(url).searchParams.get('id');
      return { ok:true, json:async()=>({items:[{id,snippet:{title:'Vídeo manual',channelTitle:'Canal de teste'},contentDetails:{duration:'PT24H'},status:{embeddable:true}}]}) };
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(server.ai.config.youtubeConfigured, true);
    const login = await fetch(base + '/api/admin/login', {
      method:'POST', headers:{ 'Content-Type':'application/json', Origin:base },
      body:JSON.stringify({ username:'admin', password:'admin' })
    });
    const cookie = login.headers.get('set-cookie').split(';', 1)[0];
    const saved = await fetch(base + '/api/admin/channels/channel-a/schedules', {
      method:'POST', headers:{ 'Content-Type':'application/json', Origin:base, Cookie:cookie },
      body:JSON.stringify({ date:'2026-12-04', videoIds:['abcdefghijk'] })
    });
    assert.equal(saved.status, 201);
    const response = await fetch(base + '/api/channels/channel-a/schedule?date=2026-12-04');
    assert.equal((await response.json()).items[0].title, 'Vídeo manual');
  } finally {
    await new Promise(resolve => server.close(resolve));
    db.close();
  }
});

test('API busca direto no YouTube, exige sessão, recupera prévia e associa a grade', async t => {
  const db = fixture();
  const videoIds = Array.from({ length: 8 }, (_, index) => `abcdefghij${index}`);
  const server = createServer({
    db,
    aiConfig:config,
    aiClients:{
      youtube:{
        searchVideos:async query => { assert.equal(query, 'Inglês'); return videoIds; },
        getVideos:async ids => ids.map(videoId => ({ videoId, title:'Vídeo sugerido', channelTitle:'Origem', description:'', durationSeconds:10800, isEmbeddable:true, privacyStatus:'public' }))
      }
    },
    fetcher:async url => {
      const ids = new URL(url).searchParams.get('id').split(',');
      return { ok:true, json:async()=>({items:ids.map(id => ({id,snippet:{title:'Vídeo sugerido',channelTitle:'Origem'},contentDetails:{duration:'PT3H'},status:{embeddable:true}}))}) };
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); });

  const payload = { channelId:'channel-a', date:'2026-12-04', prompt:'Inglês', idempotencyKey:'api-request-1' };
  const unauthorized = await fetch(base + '/api/admin/ai/generations', {
    method:'POST', headers:{ 'Content-Type':'application/json', Origin:base }, body:JSON.stringify(payload)
  });
  assert.equal(unauthorized.status, 401);

  const login = await fetch(base + '/api/admin/login', { method:'POST', headers:{ 'Content-Type':'application/json', Origin:base }, body:JSON.stringify({ username:'admin', password:'admin' }) });
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const headers = { 'Content-Type':'application/json', Origin:base, Cookie:cookie };
  const first = await fetch(base + '/api/admin/ai/generations', { method:'POST', headers, body:JSON.stringify(payload) });
  assert.equal(first.status, 202);
  const firstId = (await first.json()).generation.id;
  const duplicate = await fetch(base + '/api/admin/ai/generations', { method:'POST', headers, body:JSON.stringify(payload) });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).generation.id, firstId);

  let current;
  for (let attempt = 0; attempt < 100; attempt++) {
    const response = await fetch(`${base}/api/admin/ai/generations/${firstId}`, { headers:{ Cookie:cookie } });
    assert.equal(response.status, 200);
    current = (await response.json()).generation;
    if (current.status === 'ready' || current.status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(current.status, 'ready');
  assert.deepEqual(current.result.videoIds, videoIds);
  assert.equal(current.result.videos[0].url, `https://www.youtube.com/watch?v=${videoIds[0]}`);
  assert.equal(current.result.videos[0].durationSeconds, 10800);
  assert.equal(current.usage.youtube.searchRequests, 1);
  assert.equal(Object.hasOwn(current.usage, 'openai'), false);

  const save = await fetch(base + '/api/admin/channels/channel-a/schedules', {
    method:'POST', headers, body:JSON.stringify({ date:payload.date, videoIds:current.result.videoIds, generationId:firstId })
  });
  assert.equal(save.status, 201);
  const saved = (await save.json()).schedule;
  assert.equal(db.prepare('SELECT schedule_id FROM ai_generations WHERE id = ?').get(firstId).schedule_id, saved.id);
  const report = await fetch(`${base}/api/videos/${videoIds[0]}/embed-block`, {
    method:'POST', headers, body:JSON.stringify({ code:150 })
  });
  assert.equal(report.status, 204);
  const repeatedAfterSave = await fetch(base + '/api/admin/ai/generations', { method:'POST', headers, body:JSON.stringify(payload) });
  assert.equal(repeatedAfterSave.status, 200);
  const repeatedGeneration = (await repeatedAfterSave.json()).generation;
  assert.equal(repeatedGeneration.id, firstId);
  assert.deepEqual(repeatedGeneration.result.videoIds, videoIds.slice(1));

  const forbiddenRead = await fetch(`${base}/api/admin/ai/generations/${firstId}`);
  assert.equal(forbiddenRead.status, 401);
});

test('reinício interrompe trabalho ativo sem reexecutá-lo', () => {
  const db = fixture();
  try {
    const repository = new GenerationRepository(db);
    const queued = repository.createOrReuse(request()).generation;
    repository.start(queued.id);
    repository.setStage(queued.id, 'searching', { usage:{ youtube:{ searchRequests:1 } } });
    const server = createServer({ db, aiConfig:config, aiClients:{ youtube:{ searchVideos:async()=>[], getVideos:async()=>[] } } });
    assert.equal(server.ai.generations.findById(queued.id).status, 'interrupted');
    assert.equal(server.ai.generations.findById(queued.id).errorCode, 'SERVER_RESTARTED');
    assert.equal(server.ai.generations.findById(queued.id).usage.youtube.searchRequests, 1);
  } finally { db.close(); }
});
