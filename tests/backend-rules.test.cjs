const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createDatabase } = require('../server/database.cjs');
const { dayBounds, dateAtInstant, secondOfDay, TIME_ZONE } = require('../server/dates.cjs');
const { normalizeSchedule, DAY_SECONDS } = require('../server/schedule-normalization.cjs');

function video(videoId, durationSeconds) {
  return { videoId, title: `Vídeo ${videoId}`, author: 'Autor', description: 'Descrição', durationSeconds };
}

test('normalização rejeita lista vazia, duração zero e totais acima de 24h10', () => {
  assert.throws(() => normalizeSchedule([]), /lista de vídeos/);
  assert.throws(() => normalizeSchedule([video('zero', 0)]), /duração inteira positiva/);
  assert.throws(() => normalizeSchedule([video('longo', 87001)]), /entre 1 e 87000/);
});

test('normalização aceita os limites e o dia exato de 86400 segundos', () => {
  for (const duration of [1200, 85800, 86400, 87000]) {
    const result = normalizeSchedule([video('limite', duration)]);
    assert.equal(result.baseDurationSeconds, duration);
    assert.equal(result.items[0].startSecond, 0);
    assert.equal(result.items.at(-1).endSecond, DAY_SECONDS);
  }
  assert.equal(normalizeSchedule([video('exato', 86400)]).items.length, 1);
});

test('normalização corta a última ocorrência e repete a lista inteira em ordem', () => {
  const cut = normalizeSchedule([video('longo', 86000), video('final', 500)]);
  assert.equal(cut.baseDurationSeconds, 86500);
  assert.deepEqual(cut.items.map(item => [item.videoId, item.startSecond, item.endSecond]), [
    ['longo', 0, 86000], ['final', 86000, 86400]
  ]);

  const filled = normalizeSchedule([video('principal', 85799), video('fechamento', 1)]);
  assert.equal(filled.baseDurationSeconds, 85800);
  assert.equal(filled.items[0].videoId, 'principal');
  assert.equal(filled.items[1].isRepeat, false);
  assert.equal(filled.items.length, 3);
  assert.equal(filled.items[2].videoId, 'principal');
  assert.equal(filled.items[2].isRepeat, true);
  assert.equal(filled.items.at(-1).endSecond, DAY_SECONDS);
  for (let i = 1; i < filled.items.length; i += 1) {
    assert.equal(filled.items[i].startSecond, filled.items[i - 1].endSecond);
  }
});

test('lista de 20 minutos alterna os vídeos até preencher 24 horas', () => {
  const result = normalizeSchedule([video('primeiro', 600), video('segundo', 600)]);
  assert.equal(result.baseDurationSeconds, 1200);
  assert.equal(result.items.length, 144);
  assert.deepEqual(result.items.slice(0, 4).map(item => [item.videoId, item.isRepeat]), [
    ['primeiro', false], ['segundo', false], ['primeiro', true], ['segundo', true]
  ]);
  assert.equal(result.items.at(-1).endSecond, DAY_SECONDS);
  const partial = normalizeSchedule([video('primeiro', 701), video('segundo', 500)]);
  assert.equal(partial.items.at(-1).videoId, 'segundo');
  assert.equal(partial.items.at(-1).endSecond - partial.items.at(-1).startSecond, 428);
  assert.equal(partial.items.at(-1).endSecond, DAY_SECONDS);
});

test('datas são validadas e os instantes respeitam a virada do dia em Brasília', () => {
  assert.equal(TIME_ZONE, 'America/Sao_Paulo');
  assert.throws(() => dayBounds('2026-02-30'), RangeError);
  assert.throws(() => dayBounds('2026-2-03'), RangeError);
  assert.deepEqual(dayBounds('2026-12-04'), {
    date: '2026-12-04',
    dayStart: '2026-12-04T03:00:00Z',
    dayEnd: '2026-12-05T03:00:00Z'
  });
  assert.equal(dateAtInstant('2026-12-05T02:59:59Z'), '2026-12-04');
  assert.equal(secondOfDay('2026-12-05T02:59:59Z'), 86399);
  assert.equal(dateAtInstant('2026-12-05T03:00:00Z'), '2026-12-05');
  assert.equal(secondOfDay('2026-12-05T03:00:00Z'), 0);
});

test('banco migra e mantém dados depois de fechar e reabrir', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sintonia-db-'));
  const filename = path.join(directory, 'test.sqlite');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const first = createDatabase({ filename });
  assert.equal(first.prepare('PRAGMA user_version').get().user_version, 7);
  first.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('persistente', 7, 'Canal Persistente', '2026-12-03T12:00:00Z');
  first.close();

  const reopened = createDatabase({ filename });
  t.after(() => reopened.close());
  assert.deepEqual({ ...reopened.prepare('SELECT id, number, name FROM channels').get() }, {
    id: 'persistente', number: 7, name: 'Canal Persistente'
  });
});

test('migração amplia a duração mínima sem perder grades e referências existentes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sintonia-duration-migration-'));
  const filename = path.join(directory, 'legacy.sqlite');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const legacy = new DatabaseSync(filename);
  legacy.exec(`PRAGMA foreign_keys = ON;
    CREATE TABLE channels (id TEXT PRIMARY KEY);
    CREATE TABLE videos (id TEXT PRIMARY KEY);
    CREATE TABLE schedules (
      id TEXT PRIMARY KEY,
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
      date TEXT NOT NULL,
      base_duration_seconds INTEGER NOT NULL CHECK (base_duration_seconds BETWEEN 85800 AND 87000),
      created_at TEXT NOT NULL,
      is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
      UNIQUE (channel_id, date)
    );
    CREATE INDEX schedules_channel_date_idx ON schedules(channel_id, date DESC);
    CREATE TABLE schedule_items (
      schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
      video_id TEXT NOT NULL REFERENCES videos(id),
      position INTEGER NOT NULL,
      PRIMARY KEY (schedule_id, position)
    );
    CREATE TABLE ai_generations (id TEXT PRIMARY KEY, schedule_id TEXT REFERENCES schedules(id) ON DELETE RESTRICT);
    INSERT INTO channels VALUES ('canal');
    INSERT INTO videos VALUES ('video');
    INSERT INTO schedules VALUES ('grade', 'canal', '2026-12-03', 85800, '2026-12-03T00:00:00Z', 1);
    INSERT INTO schedule_items VALUES ('grade', 'video', 0);
    INSERT INTO ai_generations VALUES ('geracao', 'grade');
    PRAGMA user_version = 5;`);
  legacy.close();

  const db = createDatabase({ filename });
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
  assert.equal(db.prepare('SELECT base_duration_seconds, is_demo FROM schedules WHERE id = ?').get('grade').base_duration_seconds, 85800);
  assert.equal(db.prepare('SELECT schedule_id FROM schedule_items').get().schedule_id, 'grade');
  assert.equal(db.prepare('SELECT schedule_id FROM ai_generations').get().schedule_id, 'grade');
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.prepare("INSERT INTO schedules VALUES ('curta', 'canal', '2026-12-04', 1200, '2026-12-04T00:00:00Z', 0)").run();
  assert.equal(db.prepare('SELECT base_duration_seconds FROM schedules WHERE id = ?').get('curta').base_duration_seconds, 1200);
});
