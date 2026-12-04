const test = require('node:test');
const assert = require('node:assert/strict');
const { selectSchedule } = require('../server/ai/schedule-selection.cjs');
const { DAY_SECONDS } = require('../server/schedule-normalization.cjs');

function candidates(durations, channels = []) {
  return durations.map((durationSeconds, index) => ({
    videoId:`v${String(index).padStart(10, '0')}`,
    title:`Vídeo ${index}`,
    channelTitle:channels[index] || `Canal ${index}`,
    channelId:channels[index] || `channel-${index}`,
    description:'Metadados verificados',
    duration:`PT${durationSeconds}S`,
    durationSeconds
  }));
}

test('seleciona uma lista-base de 85.800 segundos e normaliza com repetição', () => {
  const result = selectSchedule(candidates([42900,42900]));
  assert.equal(result.baseDurationSeconds,85800);
  assert.equal(result.totalDurationSeconds,DAY_SECONDS);
  assert.deepEqual(result.adjustment,{type:'repeat',seconds:600});
  assert.equal(result.items.at(-1).isRepeat,true);
  assert.equal(result.items.at(-1).endSecond,DAY_SECONDS);
});

test('aceita 87.000 segundos e corta somente o fim do último vídeo', () => {
  const result = selectSchedule(candidates([43500,43500]));
  assert.equal(result.baseDurationSeconds,87000);
  assert.deepEqual(result.adjustment,{type:'cut',seconds:600});
  assert.equal(result.items[1].endSecond,DAY_SECONDS);
});

test('usa a ordem do YouTube e produz intervalos contíguos determinísticos', () => {
  const list = candidates([30000,26400,30000]);
  const first = selectSchedule(list);
  const second = selectSchedule(list);
  assert.equal(first.baseDurationSeconds,DAY_SECONDS);
  assert.deepEqual(first,second);
  assert.deepEqual(first.videos.map(video=>video.videoId),list.map(video=>video.videoId));
  for (let index=0; index<first.items.length; index++) {
    assert.ok(first.items[index].endSecond > first.items[index].startSecond);
    if (index) assert.equal(first.items[index].startSecond,first.items[index-1].endSecond);
  }
});

test('escolhe combinação de maior relevância da busca dentro da tolerância', () => {
  const list = candidates([50000,35800,40000,30000]);
  const result = selectSchedule(list);
  assert.equal(result.baseDurationSeconds,85800);
  assert.deepEqual(result.videos.map(video=>video.videoId),[list[0].videoId,list[1].videoId]);
});

test('aceita candidatos que somam menos de 24 horas e repete a lista em ordem', () => {
  const result = selectSchedule(candidates([600, 600]));
  assert.equal(result.baseDurationSeconds, 1200);
  assert.equal(result.items.length, 144);
  assert.deepEqual(result.items.slice(0, 4).map(item => item.videoId), [result.videos[0].videoId, result.videos[1].videoId, result.videos[0].videoId, result.videos[1].videoId]);
  assert.match(result.warnings[0], /lista de vídeos será repetida/);
});

test('retorna erro claro com candidatos ausentes ou incompatíveis com a duração pedida', () => {
  assert.throws(()=>selectSchedule([]), error=>error.code==='INSUFFICIENT_CANDIDATES');
  assert.throws(()=>selectSchedule(candidates([87001])), error=>error.code==='INSUFFICIENT_CANDIDATES');
  assert.throws(()=>selectSchedule(candidates([86400]),{constraints:{minDurationSeconds:86401}}), error=>error.code==='NO_ELIGIBLE_CANDIDATES');
});

test('filtra por limites explícitos e retorna URL, título, autor, duração e origem', () => {
  const list = candidates([30000,40000,46400],['Canal A','Canal B','Canal C']);
  list[1].publishedAt='2026-01-01T00:00:00Z';
  const result = selectSchedule(list,{constraints:{minDurationSeconds:40000,maxDurationSeconds:50000}});
  assert.deepEqual(result.videos.map(video=>video.videoId),[list[1].videoId,list[2].videoId]);
  assert.equal(result.videos[0].url,`https://www.youtube.com/watch?v=${list[1].videoId}`);
  assert.equal(result.videos[0].title,'Vídeo 1');
  assert.equal(result.videos[0].author,'Canal B');
  assert.equal(result.videos[0].duration,'PT40000S');
  assert.equal(result.videos[0].publishedAt,'2026-01-01T00:00:00Z');
  assert.equal(result.baseDurationSeconds,86400);
});
