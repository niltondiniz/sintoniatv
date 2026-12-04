const test = require('node:test');
const assert = require('node:assert/strict');
const Guide = require('../app/program-guide.js');

function fixture({serverNow = '2026-12-04T02:59:30.000Z', clientNow = Date.parse('2026-12-04T02:59:30.000Z'), schedules = {}} = {}) {
  const calls = [];
  const fetcher = async url => {
    calls.push(url);
    const match = /\/api\/channels\/([^/]+)\/schedule\?date=(\d{4}-\d{2}-\d{2})/.exec(url);
    const channelId = decodeURIComponent(match[1]), date = match[2];
    const body = schedules[channelId + '|' + date] || {
      channelId, requestedDate:date, dayStart:date + 'T03:00:00.000Z', dayEnd:new Date(Date.parse(date + 'T03:00:00.000Z') + 86400000).toISOString(),
      serverNow, offAir:false, items:[{position:0,videoId:'v-' + date,title:date,author:'A',description:'',sourceDurationSeconds:86400,startSecond:0,endSecond:86400,isRepeat:true}]
    };
    return {ok:true,json:async()=>body};
  };
  const guide = Guide.create({fetcher,now:()=>clientNow});
  return {guide,calls};
}

test('usa Brasília para determinar a data civil mesmo com relógio local deslocado', () => {
  assert.equal(Guide.dateForInstant(Date.parse('2026-12-04T02:59:59Z')), '2026-12-03');
  assert.equal(Guide.dateForInstant(Date.parse('2026-12-04T03:00:00Z')), '2026-12-04');
});

test('compensa o relógio do servidor e calcula o offset ao sintonizar no meio do item', async () => {
  const f = fixture({serverNow:'2026-12-04T03:10:00.000Z',clientNow:Date.parse('2026-12-04T03:00:00.000Z')});
  await f.guide.loadSchedule('c','2026-12-04');
  const slot = f.guide.resolve('c',Date.parse('2026-12-04T03:05:00.000Z'));
  assert.equal(slot.episode.title,'2026-12-04');
  assert.equal(slot.offset,900);
  assert.equal(slot.start,Date.parse('2026-12-04T02:50:00Z'));
});

test('cruza meia-noite consultando as duas datas e não inventa item em canal fora do ar', async () => {
  const f = fixture();
  await f.guide.loadSchedule('c','2026-12-03');
  assert.equal(f.guide.resolve('c',Date.parse('2026-12-04T02:59:59Z')).episode.title,'2026-12-03');
  assert.equal(f.guide.resolve('c',Date.parse('2026-12-04T03:00:00Z')),null);
  await f.guide.ensureWindow([{id:'c'}],Date.parse('2026-12-04T02:55:00Z'),Date.parse('2026-12-04T03:05:00Z'));
  assert.equal(f.guide.resolve('c',Date.parse('2026-12-04T03:00:00Z')).episode.title,'2026-12-04');
  const off = fixture({schedules:{'c|2026-12-03':{requestedDate:'2026-12-03',dayStart:'2026-12-03T03:00:00Z',serverNow:'2026-12-04T02:00:00Z',offAir:true,items:[]}}});
  await off.guide.loadSchedule('c','2026-12-03');
  assert.equal(off.guide.resolve('c',Date.parse('2026-12-04T02:00:00Z')),null);
  assert.equal(off.calls.length,1);
});

test('atualização da data detecta grade criada depois de uma resposta fora do ar', async () => {
  let saved = false, calls = 0;
  const guide = Guide.create({now:()=>Date.parse('2026-12-04T15:00:00Z'),fetcher:async()=>{
    calls++;
    return {ok:true,json:async()=>({requestedDate:'2026-12-04',dayStart:'2026-12-04T03:00:00Z',serverNow:'2026-12-04T15:00:00Z',offAir:!saved,items:saved?[{position:0,videoId:'today',title:'Grade de hoje',author:'A',description:'',sourceDurationSeconds:86400,startSecond:0,endSecond:86400,isRepeat:false}]:[]})};
  }});
  await guide.refreshDate([{id:'c'}],'2026-12-04');
  assert.equal(guide.resolve('c',Date.parse('2026-12-04T15:00:00Z')),null);
  saved=true;
  await guide.refreshDate([{id:'c'}],'2026-12-04');
  assert.equal(guide.resolve('c',Date.parse('2026-12-04T15:00:00Z')).episode.title,'Grade de hoje');
  assert.equal(calls,2);
});

test('recarrega as grades afetadas mesmo com uma consulta antiga em andamento', async () => {
  const date = '2026-12-04';
  const timestamp = Date.parse(date + 'T15:00:00Z');
  let finishOldRequest;
  let blocked = false;
  const guide = Guide.create({
    now: () => timestamp,
    fetcher(url) {
      const channelId = url.split('/')[3];
      const videoId = blocked ? 'replacement' : 'blocked';
      const response = { ok: true, json: async () => ({
        channelId, requestedDate: date, serverNow: new Date(timestamp).toISOString(),
        dayStart: date + 'T03:00:00Z', items: [
          { position: 0, videoId, startSecond: 0, endSecond: 86400, sourceDurationSeconds: 86400 }
        ]
      }) };
      if (channelId === 'other' && !blocked) {
        return new Promise(resolve => { finishOldRequest = () => resolve(response); });
      }
      return Promise.resolve(response);
    }
  });
  await guide.loadSchedule('active', date);
  const oldSlot = guide.resolve('active', timestamp);
  const oldRequest = guide.loadSchedule('other', date);
  blocked = true;
  const refresh = guide.refreshAfterBlock('active', date, 'blocked');
  finishOldRequest();
  await Promise.all([oldRequest, refresh]);
  const newSlot = guide.resolve('active', timestamp);
  assert.equal(newSlot.episode.videoId, 'replacement');
  assert.notEqual(newSlot.key, oldSlot.key);
  assert.equal(guide.resolve('other', timestamp).episode.videoId, 'replacement');
});
