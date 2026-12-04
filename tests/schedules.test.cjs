const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../scripts/serve.cjs');
const { createDatabase } = require('../server/database.cjs');
const { getEffectiveSchedule } = require('../server/schedules.cjs');
const { seedDatabase } = require('../scripts/seed.cjs');

const A = 'aqz-KE-bpKQ';
const B = 'eRsGyueVLvQ';
const ORIGIN = base => ({ Origin: base });

function durationIso(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return `PT${hours ? `${hours}H` : ''}${minutes ? `${minutes}M` : ''}${remainder ? `${remainder}S` : ''}`;
}

function createMetadataFixture(durations = { [A]: 85800, [B]: 87000 }) {
  const calls = new Map();
  const fetcher = async requestUrl => {
    const ids = new URL(requestUrl).searchParams.get('id').split(',');
    for (const id of ids) calls.set(id, (calls.get(id) || 0) + 1);
    return {
      ok: true,
      json: async () => ({ items: ids.filter(id => durations[id] !== undefined).map(id => ({
        id,
        snippet: { title: `Título ${id}`, channelTitle: `Autor ${id}`, description: `Descrição ${id}` },
        contentDetails: { duration: durationIso(durations[id]) },
        status: { embeddable: true }
      })) })
    };
  };
  return { fetcher, calls };
}

async function startServer(t, options = {}) {
  const db = options.db || createDatabase({ filename: options.databasePath || ':memory:' });
  const server = createServer({ key: 'test-key', db, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const close = async () => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    db.close();
  };
  t.after(close);
  return { db, server, base: `http://127.0.0.1:${server.address().port}`, close };
}

async function adminCookie(base) {
  const response = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ORIGIN(base) },
    body: JSON.stringify({ username: 'admin', password: 'admin' })
  });
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';', 1)[0];
}

async function createChannel(base, cookie, { id, number = 1, name = 'Teste' } = {}) {
  const response = await fetch(base + '/api/admin/channels', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ORIGIN(base), Cookie: cookie },
    body: JSON.stringify({ number, name, ...(id ? { id } : {}) })
  });
  assert.equal(response.status, 201);
  return (await response.json()).channel.id;
}

function postSchedule(base, cookie, channelId, body) {
  return fetch(`${base}/api/admin/channels/${channelId}/schedules`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...ORIGIN(base), Cookie: cookie },
    body: JSON.stringify(body)
  });
}

test('bloqueio do iframe substitui a atração, impede novas inclusões e expira', async t => {
  let now = Date.parse('2026-12-04T15:00:00Z');
  const provider = createMetadataFixture({ [A]: 50000, [B]: 36400 });
  const { base, db } = await startServer(t, { fetcher: provider.fetcher, now: () => now });
  const cookie = await adminCookie(base);
  const channel = await createChannel(base, cookie);
  const date = '2026-12-04';
  const saved = await postSchedule(base, cookie, channel, { date, videoIds: [A, B] });
  assert.equal(saved.status, 201);

  const report = (videoId, code, origin = base) => fetch(`${base}/api/videos/${videoId}/embed-block`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ code })
  });
  assert.equal((await report(A, 101, 'https://unrelated.example')).status, 403);
  assert.equal((await report(A, 153)).status, 400);
  assert.equal((await report('unscheduled', 101)).status, 404);
  assert.equal((await report(A, 101)).status, 204);
  assert.equal((await report(A, 150)).status, 204);

  const scheduleUrl = `${base}/api/channels/${channel}/schedule?date=${date}`;
  const effective = await (await fetch(scheduleUrl)).json();
  assert.deepEqual(effective.items.map(item => [item.videoId, item.startSecond, item.endSecond]), [
    [B, 0, 36400], [B, 36400, 50000], [B, 50000, 86400]
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM schedule_items WHERE video_id = ?').get(A).count, 1);
  const rejected = await postSchedule(base, cookie, channel, { date: '2026-12-05', videoIds: [A, B] });
  assert.equal((await rejected.json()).error.code, 'VIDEO_NOT_EMBEDDABLE');
  const resolved = await fetch(base + '/api/admin/videos/resolve', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, Cookie: cookie },
    body: JSON.stringify({ urls: [`https://youtu.be/${A}`] })
  });
  assert.equal((await resolved.json()).results[0].error.code, 'VIDEO_NOT_EMBEDDABLE');

  assert.equal((await report(B, 150)).status, 204);
  const offAir = await (await fetch(scheduleUrl)).json();
  assert.equal(offAir.offAir, true);
  assert.equal(offAir.offAirReason, 'VIDEO_NOT_EMBEDDABLE');
  assert.deepEqual(offAir.items, []);

  now += 7 * 24 * 60 * 60 * 1000;
  const recovered = await (await fetch(scheduleUrl)).json();
  assert.deepEqual(recovered.items.map(item => item.videoId), [A, B]);
});

test('salva grades verificadas, ignora durações do cliente e consulta fallback só para trás', async t => {
  let now = Date.parse('2026-12-04T15:00:00Z');
  const provider = createMetadataFixture();
  const { base, db } = await startServer(t, { fetcher: provider.fetcher, now: () => now });
  const cookie = await adminCookie(base);
  const channelId = await createChannel(base, cookie);

  const first = await postSchedule(base, cookie, channelId, {
    date: '2026-12-03', videoIds: [A], durations: [1]
  });
  assert.equal(first.status, 201);
  const saved = (await first.json()).schedule;
  assert.equal(saved.baseDurationSeconds, 85800);
  assert.equal(saved.items[0].sourceDurationSeconds, 85800);
  assert.equal(saved.items[0].endSecond, 85800);
  assert.equal(saved.items[1].videoId, A);
  assert.equal(saved.items[1].isRepeat, true);
  assert.equal(saved.items[1].endSecond, 86400);

  const sameDay = await postSchedule(base, cookie, channelId, { date: '2026-12-04', videoIds: [B] });
  assert.equal(sameDay.status, 201);
  const duplicate = await postSchedule(base, cookie, channelId, { date: '2026-12-04', videoIds: [A] });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error.code, 'SCHEDULE_ALREADY_EXISTS');

  const future = await postSchedule(base, cookie, channelId, { date: '2026-12-07', videoIds: [A] });
  assert.equal(future.status, 201);
  const beforeAny = await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-02`);
  assert.equal(beforeAny.status, 200);
  const offAir = await beforeAny.json();
  assert.equal(offAir.offAir, true);
  assert.deepEqual(offAir.items, []);

  const fallback = await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-05`);
  assert.equal(fallback.status, 200);
  const effective = await fallback.json();
  assert.equal(effective.sourceDate, '2026-12-04');
  assert.equal(effective.requestedDate, '2026-12-05');
  assert.equal(effective.isFallback, true);
  assert.equal(effective.timeZone, 'America/Sao_Paulo');
  assert.equal(effective.dayStart, '2026-12-05T03:00:00Z');
  assert.equal(effective.dayEnd, '2026-12-06T03:00:00Z');
  assert.equal(effective.serverNow, new Date(now).toISOString());
  assert.equal(effective.items[0].sourceDurationSeconds, 87000);
  assert.equal(effective.items[0].endSecond, 86400);
  assert.equal(provider.calls.get(A), 1);

  const laterFallback = await (await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-06`)).json();
  assert.equal(laterFallback.sourceDate, '2026-12-04');
  const afterFuture = await (await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-08`)).json();
  assert.equal(afterFuture.sourceDate, '2026-12-07');
  assert.equal(afterFuture.isFallback, true);
  const scheduleCount = db.prepare('SELECT count(*) AS count FROM schedules').get().count;
  await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-06`);
  assert.equal(db.prepare('SELECT count(*) AS count FROM schedules').get().count, scheduleCount);
  now += 1000;
});

test('salva lista curta e entrega a grade repetida ao player', async t => {
  const provider = createMetadataFixture({ [A]: 600, [B]: 600 });
  const { base, db } = await startServer(t, { fetcher: provider.fetcher });
  const cookie = await adminCookie(base);
  const channelId = await createChannel(base, cookie);
  const response = await postSchedule(base, cookie, channelId, { date: '2026-12-04', videoIds: [A, B] });
  assert.equal(response.status, 201);
  const saved = (await response.json()).schedule;
  assert.equal(saved.baseDurationSeconds, 1200);
  assert.equal(saved.items.length, 144);
  assert.deepEqual(saved.items.slice(0, 4).map(item => [item.videoId, item.isRepeat]), [
    [A, false], [B, false], [A, true], [B, true]
  ]);
  assert.equal(db.prepare('SELECT count(*) AS count FROM schedule_items WHERE schedule_id = ?').get(saved.id).count, 144);
  const effective = await (await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-04`)).json();
  assert.equal(effective.items.length, 144);
  assert.equal(effective.items.at(-1).endSecond, 86400);
});

test('data, canal e lista são validados antes de persistir', async t => {
  const provider = createMetadataFixture();
  const { base, db } = await startServer(t, { fetcher: provider.fetcher });
  const cookie = await adminCookie(base);
  const channelId = await createChannel(base, cookie);

  const badDate = await postSchedule(base, cookie, channelId, { date: '2026-02-30', videoIds: [A] });
  assert.equal(badDate.status, 400);
  assert.equal((await badDate.json()).error.code, 'INVALID_DATE');
  const badIds = await postSchedule(base, cookie, channelId, { date: '2026-12-03', videoIds: ['not-an-id'] });
  assert.equal(badIds.status, 400);
  const empty = await postSchedule(base, cookie, channelId, { date: '2026-12-03', videoIds: [] });
  assert.equal(empty.status, 422);
  assert.equal((await empty.json()).error.code, 'INVALID_SCHEDULE_DURATION');
  const missingChannel = await postSchedule(base, cookie, 'inexistente', { date: '2026-12-03', videoIds: [A] });
  assert.equal(missingChannel.status, 404);
  assert.equal(db.prepare('SELECT count(*) AS count FROM schedules').get().count, 0);

  const invalidQuery = await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-02-30`);
  assert.equal(invalidQuery.status, 400);
  const missingChannelQuery = await fetch(`${base}/api/channels/desconhecido/schedule?date=2026-12-03`);
  assert.equal(missingChannelQuery.status, 404);
});

test('metadados não disponíveis ou sem duração impedem salvar e metadados posteriores não alteram grades', async t => {
  const durations = { [A]: 43000, [B]: 43000 };
  const provider = createMetadataFixture(durations);
  const { base, db } = await startServer(t, { fetcher: provider.fetcher });
  const cookie = await adminCookie(base);
  const channelId = await createChannel(base, cookie);
  const saved = await postSchedule(base, cookie, channelId, { date: '2026-12-03', videoIds: [A, B] });
  assert.equal(saved.status, 201);
  const savedSchedule = (await saved.json()).schedule;
  assert.equal(savedSchedule.baseDurationSeconds, 86000);
  const originalEnds = savedSchedule.items.map(item => item.endSecond);

  db.prepare('UPDATE videos SET duration_seconds = 1 WHERE id = ?').run(A);
  const read = await fetch(`${base}/api/channels/${channelId}/schedule?date=2026-12-03`);
  const result = await read.json();
  assert.equal(result.items[0].sourceDurationSeconds, 43000);
  assert.deepEqual(result.items.map(item => item.endSecond), originalEnds);

  const unavailableDb = createDatabase({ filename: ':memory:' });
  const unavailable = createServer({ db: unavailableDb, key: '' });
  await new Promise(resolve => unavailable.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => unavailable.close(resolve)); unavailableDb.close(); });
  const unavailableBase = `http://127.0.0.1:${unavailable.address().port}`;
  const unavailableCookie = await adminCookie(unavailableBase);
  const unavailableChannel = await createChannel(unavailableBase, unavailableCookie);
  const noMetadata = await postSchedule(unavailableBase, unavailableCookie, unavailableChannel, { date: '2026-12-03', videoIds: [A] });
  assert.equal(noMetadata.status, 503);
  assert.equal((await noMetadata.json()).error.code, 'METADATA_NOT_CONFIGURED');
});

test('conflitos simultâneos retornam um sucesso e um 409; falha de item não deixa gravações parciais', async t => {
  const provider = createMetadataFixture({ [A]: 43000, [B]: 43000 });
  const { base, db } = await startServer(t, { fetcher: provider.fetcher });
  const cookie = await adminCookie(base);
  const channelId = await createChannel(base, cookie);

  const race = await Promise.all([
    postSchedule(base, cookie, channelId, { date: '2026-12-03', videoIds: [A, B] }),
    postSchedule(base, cookie, channelId, { date: '2026-12-03', videoIds: [A, B] })
  ]);
  assert.deepEqual(race.map(response => response.status).sort(), [201, 409]);

  const rollbackDb = createDatabase({ filename: ':memory:' });
  rollbackDb.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('rollback', 9, 'Rollback', '2026-12-03T00:00:00Z');
  rollbackDb.exec(`CREATE TRIGGER reject_second_item BEFORE INSERT ON schedule_items
    WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'forced test failure'); END`);
  const rollbackServer = createServer({ db: rollbackDb, key: 'test-key', fetcher: provider.fetcher });
  await new Promise(resolve => rollbackServer.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => rollbackServer.close(resolve)); rollbackDb.close(); });
  const rollbackBase = `http://127.0.0.1:${rollbackServer.address().port}`;
  const rollbackCookie = await adminCookie(rollbackBase);
  const failed = await postSchedule(rollbackBase, rollbackCookie, 'rollback', { date: '2026-12-04', videoIds: [A, B] });
  assert.equal(failed.status, 500);
  assert.equal(rollbackDb.prepare('SELECT count(*) AS count FROM schedules').get().count, 0);
  assert.equal(rollbackDb.prepare('SELECT count(*) AS count FROM schedule_items').get().count, 0);
  assert.equal(rollbackDb.prepare('SELECT count(*) AS count FROM videos').get().count, 0);
});

test('grade salva continua consultável após reabrir SQLite; seed é demonstrativo e idempotente', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sintonia-schedule-'));
  const filename = path.join(directory, 'persist.sqlite');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = createDatabase({ filename });
  db.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('persist', 1, 'Persistente', '2026-12-03T00:00:00Z');
  const provider = createMetadataFixture({ [A]: 85800 });
  const { saveSchedule } = require('../server/schedules.cjs');
  await saveSchedule(db, { channelId: 'persist', date: '2026-12-03', videoIds: [A], metadata: require('../scripts/video-metadata.cjs').createMetadataService({
    key: 'test-key', fetcher: provider.fetcher, now: () => Date.parse('2026-12-03T12:00:00Z')
  }), now: () => Date.parse('2026-12-03T12:00:00Z') });
  db.close();

  const reopened = createDatabase({ filename });
  const result = getEffectiveSchedule(reopened, { channelId: 'persist', date: '2026-12-04', now: () => Date.parse('2026-12-04T12:00:00Z') });
  assert.equal(result.sourceDate, '2026-12-03');
  assert.equal(result.items[0].videoId, A);
  reopened.close();

  const seedDb = createDatabase({ filename: ':memory:' });
  const firstSeed = seedDatabase(seedDb, { date: '2026-12-03', now: () => Date.parse('2026-12-03T12:00:00Z') });
  assert.equal(firstSeed.createdSchedules, 3);
  assert.equal(seedDb.prepare('SELECT count(*) AS count FROM channels').get().count, 3);
  assert.equal(seedDb.prepare('SELECT count(*) AS count FROM schedules WHERE is_demo = 1').get().count, 3);
  seedDb.prepare(`UPDATE schedule_items SET title = 'Grade customizada'
    WHERE schedule_id = (SELECT id FROM schedules WHERE channel_id = 'blender' AND date = '2026-12-03') AND position = 0`).run();
  const repeatedSeed = seedDatabase(seedDb, { date: '2026-12-03', now: () => Date.parse('2026-12-03T13:00:00Z') });
  assert.equal(repeatedSeed.createdSchedules, 0);
  assert.equal(repeatedSeed.skippedSchedules, 3);
  assert.equal(seedDb.prepare(`SELECT title FROM schedule_items WHERE schedule_id =
    (SELECT id FROM schedules WHERE channel_id = 'blender' AND date = '2026-12-03') AND position = 0`).get().title, 'Grade customizada');
  seedDb.close();
});

test('salvar grade valida metadados em lote quando o serviço oferece getMany', async () => {
  const db = createDatabase({ filename: ':memory:' });
  db.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('batch', 1, 'Lote', '2026-12-03T00:00:00Z');
  const batchSizes = [];
  const metadata = Object.assign(async () => { throw new Error('deve usar getMany'); }, {
    async getMany(ids) {
      batchSizes.push(ids.length);
      return [{ videoId: A, title: 'Vídeo', channelTitle: 'Canal', durationSeconds: 1800 }];
    }
  });
  const { saveSchedule } = require('../server/schedules.cjs');
  const schedule = await saveSchedule(db, {
    channelId: 'batch', date: '2026-12-03', videoIds: Array(48).fill(A), metadata
  });
  assert.deepEqual(batchSizes, [48]);
  assert.equal(schedule.items.length, 48);
  assert.equal(schedule.baseDurationSeconds, 86400);
  db.close();
});
