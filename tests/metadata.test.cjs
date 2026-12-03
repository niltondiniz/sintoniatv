const test = require('node:test');
const assert = require('node:assert/strict');
const { createMetadataService } = require('../scripts/video-metadata.cjs');
const { createServer } = require('../scripts/serve.cjs');
const id = 'aqz-KE-bpKQ';
const item = { id, snippet: { title:'Título real', description:'Linha 1\nLinha 2 <script>', channelTitle:'Canal original', publishedAt:'2008-05-30T23:30:00Z' }, statistics:{ viewCount:'0' }, contentDetails:{duration:'PT9M56S'} };
test('metadados preservam descrição, data UTC e contagem zero; consultas simultâneas usam cache', async () => {
  let calls = 0, now = 0;
  const get = createMetadataService({ key:'test-key', now:() => now, fetcher:async () => { calls++; return {ok:true,json:async () => ({items:[item]})}; } });
  const [a,b] = await Promise.all([get(id), get(id)]);
  assert.deepEqual(a,b); assert.equal(a.viewCount,'0'); assert.equal(a.description,item.snippet.description);
  await get(id); assert.equal(calls,1);
  now = 900001; await get(id); assert.equal(calls,2);
});
test('dados ausentes não viram estatísticas inventadas', async () => {
  const get = createMetadataService({key:'test',fetcher:async () => ({ok:true,json:async () => ({items:[{id}]})})});
  const data = await get(id); assert.equal(data.viewCount,null); assert.equal(data.publishedAt,null); assert.equal(data.description,'');
});
test('endpoint não expõe a chave em falhas, valida ID e distingue configuração ausente', async t => {
  const server = createServer({key:'private-test-key',fetcher:async () => {throw new Error('URL contendo private-test-key');}});
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const failed = await fetch(base + '/api/videos/' + id);
  assert.equal(failed.status,502); assert.equal((await failed.text()).includes('private-test-key'),false);
  assert.equal((await fetch(base + '/api/videos/invalid')).status,400);
  const missing = createMetadataService(); await assert.rejects(missing(id), error => error.status === 503);
});
