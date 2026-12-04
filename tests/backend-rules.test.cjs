const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDatabase } = require('../server/database.cjs');
const { dayBounds, dateAtInstant, secondOfDay, TIME_ZONE } = require('../server/dates.cjs');
const { normalizeSchedule, DAY_SECONDS } = require('../server/schedule-normalization.cjs');

function video(videoId, durationSeconds) {
  return { videoId, title: `Vídeo ${videoId}`, author: 'Autor', description: 'Descrição', durationSeconds };
}

test('normalização rejeita lista vazia, duração zero e totais fora da tolerância', () => {
  assert.throws(() => normalizeSchedule([]), /lista de vídeos/);
  assert.throws(() => normalizeSchedule([video('zero', 0)]), /duração inteira positiva/);
  assert.throws(() => normalizeSchedule([video('curto', 85799)]), /entre 85800 e 87000/);
  assert.throws(() => normalizeSchedule([video('longo', 87001)]), /entre 85800 e 87000/);
});

test('normalização aceita os limites e o dia exato de 86400 segundos', () => {
  for (const duration of [85800, 86400, 87000]) {
    const result = normalizeSchedule([video('limite', duration)]);
    assert.equal(result.baseDurationSeconds, duration);
    assert.equal(result.items[0].startSecond, 0);
    assert.equal(result.items.at(-1).endSecond, DAY_SECONDS);
  }
  assert.equal(normalizeSchedule([video('exato', 86400)]).items.length, 1);
});

test('normalização corta a última ocorrência e repete várias vezes se necessário', () => {
  const cut = normalizeSchedule([video('longo', 86000), video('final', 500)]);
  assert.equal(cut.baseDurationSeconds, 86500);
  assert.deepEqual(cut.items.map(item => [item.videoId, item.startSecond, item.endSecond]), [
    ['longo', 0, 86000], ['final', 86000, 86400]
  ]);

  const filled = normalizeSchedule([video('principal', 85799), video('fechamento', 1)]);
  assert.equal(filled.baseDurationSeconds, 85800);
  assert.equal(filled.items[0].videoId, 'principal');
  assert.equal(filled.items[1].isRepeat, false);
  assert.equal(filled.items.length, 602);
  assert.equal(filled.items[2].videoId, 'fechamento');
  assert.equal(filled.items[2].isRepeat, true);
  assert.equal(filled.items.at(-1).endSecond, DAY_SECONDS);
  for (let i = 1; i < filled.items.length; i += 1) {
    assert.equal(filled.items[i].startSecond, filled.items[i - 1].endSecond);
  }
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
  assert.equal(first.prepare('PRAGMA user_version').get().user_version, 5);
  first.prepare('INSERT INTO channels (id, number, name, created_at) VALUES (?, ?, ?, ?)')
    .run('persistente', 7, 'Canal Persistente', '2026-12-03T12:00:00Z');
  first.close();

  const reopened = createDatabase({ filename });
  t.after(() => reopened.close());
  assert.deepEqual({ ...reopened.prepare('SELECT id, number, name FROM channels').get() }, {
    id: 'persistente', number: 7, name: 'Canal Persistente'
  });
});
