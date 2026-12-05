const test = require('node:test');
const assert = require('node:assert/strict');
const { createMetadataService } = require('../scripts/video-metadata.cjs');
const { createYouTubeAIClient } = require('../scripts/youtube-ai-client.cjs');
const { collectYouTubeCandidates } = require('../server/ai/youtube-candidates.cjs');

const id = number => `v${String(number).padStart(10, '0')}`;

test('busca YouTube limita parâmetros, restringe resultados incorporáveis no Brasil e retorna IDs', async () => {
  let requested;
  const youtube = createYouTubeAIClient({
    key:'test-secret',
    fetcher:async url => {
      requested = new URL(url);
      return { ok:true, json:async()=>({ items:[
        { id:{videoId:id(1)}, snippet:{title:'A',description:'Desc',channelTitle:'Canal',channelId:'c',publishedAt:'2026-01-01'} },
        { id:{videoId:id(2)}, snippet:{title:'B'} }
      ] }) };
    }
  });
  const results = await youtube.searchVideos('English listening', { maxResults:400, relevanceLanguage:'en', videoDuration:'long' });
  assert.equal(requested.origin, 'https://youtube.googleapis.com');
  assert.equal(requested.pathname, '/youtube/v3/search');
  assert.equal(requested.searchParams.get('type'), 'video');
  assert.equal(requested.searchParams.get('regionCode'), 'BR');
  assert.equal(requested.searchParams.get('videoEmbeddable'), 'true');
  assert.equal(requested.searchParams.get('videoSyndicated'), 'true');
  assert.equal(requested.searchParams.get('safeSearch'), 'moderate');
  assert.equal(requested.searchParams.get('maxResults'), '50');
  assert.equal(requested.searchParams.get('relevanceLanguage'), 'en');
  assert.equal(requested.searchParams.get('videoDuration'), 'long');
  assert.deepEqual(results.map(video=>video.videoId), [id(1),id(2)]);
  assert.equal(results[0].channelTitle, 'Canal');
});

test('suporta páginas sucessivas da mesma consulta YouTube sem expor a chave', async () => {
  let requested;
  const youtube = createYouTubeAIClient({ key:'test-secret', fetcher:async url => {
    requested = new URL(url);
    return { ok:true, json:async()=>({ items:[{ id:{videoId:id(3)}, snippet:{title:'Página 2'} }] }) };
  } });
  const results = await youtube.searchVideos('listening', { pageToken:'next-page-token' });
  assert.equal(requested.searchParams.get('pageToken'), 'next-page-token');
  assert.equal(requested.searchParams.has('key'), true);
  assert.equal(results[0].videoId, id(3));
});

test('envia filtros avançados ao YouTube e resolve @identificador de canal', async () => {
  const channelId = 'UC' + 'a'.repeat(22);
  const requests = [];
  const youtube = createYouTubeAIClient({ key:'test-secret', fetcher:async url => {
    const requested = new URL(url);
    requests.push(requested);
    return { ok:true, json:async()=>requested.pathname.endsWith('/channels')
      ? { items:[{ id:channelId }] } : { items:[] } };
  } });
  assert.equal(await youtube.resolveChannelHandle('@peppapig'), channelId);
  await youtube.searchVideos('', {
    channelId, publishedAfter:'2026-01-01T00:00:00Z', publishedBefore:'2026-01-31T23:59:59.999Z',
    order:'viewCount', videoCaption:'closedCaption', videoDefinition:'high'
  });
  assert.equal(requests[0].searchParams.get('forHandle'), '@peppapig');
  const search = requests[1].searchParams;
  assert.equal(search.has('q'), false);
  for (const [key, value] of Object.entries({ channelId, publishedAfter:'2026-01-01T00:00:00Z', publishedBefore:'2026-01-31T23:59:59.999Z', order:'viewCount', videoCaption:'closedCaption', videoDefinition:'high' })) {
    assert.equal(search.get(key), value);
  }
});

test('videos.list consulta IDs em lotes de até 50, preserva cache e omite IDs indisponíveis', async () => {
  const ids = Array.from({length:51}, (_,index)=>id(index));
  const batches = [];
  let requests = 0;
  const metadata = createMetadataService({
    key:'test-secret', now:()=>1000,
    fetcher:async url => {
      requests++;
      const batch = new URL(url).searchParams.get('id').split(',');
      batches.push(batch);
      return { ok:true, json:async()=>({ items:batch.filter(videoId=>videoId!==ids[50]).map(videoId=>({
        id:videoId,
        snippet:{title:`Título ${videoId}`,description:'Descrição',channelTitle:'Canal',publishedAt:'2025-01-01T00:00:00Z'},
        statistics:{viewCount:'7'},contentDetails:{duration:'PT30M'},status:{embeddable:true,privacyStatus:'public'}
      })) }) };
    }
  });
  const called = [];
  const results = await metadata.getMany(ids, {onRequest:count=>called.push(count)});
  assert.equal(requests, 2);
  assert.deepEqual(batches.map(batch=>batch.length), [50,1]);
  assert.deepEqual(called, [50,1]);
  assert.equal(results.length, 50);
  assert.equal(results[0].durationSeconds, 1800);
  assert.equal(results[0].viewCount, '7');
  assert.equal(results[0].privacyStatus, 'public');
  assert.equal((await metadata.getMany(ids)).length, 50);
  assert.equal(requests, 2);
  await assert.rejects(metadata(ids[50]), error=>error.code==='VIDEO_NOT_FOUND');
  assert.equal(requests, 2);
});

test('candidatos são deduplicados e filtrados por disponibilidade, embedding, live e duração real', async () => {
  let searches = 0, metadataBatches = 0;
  const searchIds = Array.from({length:11}, (_,index)=>id(index));
  const videos = [
    { videoId:searchIds[0],title:'Válido',durationSeconds:1800,isEmbeddable:true,privacyStatus:'public' },
    { videoId:searchIds[2],title:'Privado',durationSeconds:1800,isEmbeddable:true,privacyStatus:'private' },
    { videoId:searchIds[3],title:'Não incorporável',durationSeconds:1800,isEmbeddable:false,privacyStatus:'public' },
    { videoId:searchIds[4],title:'Live',durationSeconds:1800,isEmbeddable:true,privacyStatus:'public',isLive:true },
    { videoId:searchIds[5],title:'Sem duração',durationSeconds:null,isEmbeddable:true,privacyStatus:'public' },
    { videoId:searchIds[6],title:'Bloqueado no Brasil',durationSeconds:1800,isEmbeddable:true,privacyStatus:'public',regionRestriction:{blocked:['BR']} },
    { videoId:searchIds[7],title:'Permitido fora do Brasil',durationSeconds:1800,isEmbeddable:true,privacyStatus:'public',regionRestriction:{allowed:['US']} },
    { videoId:searchIds[8],title:'Curto demais',durationSeconds:800,isEmbeddable:true,privacyStatus:'public' },
    { videoId:searchIds[9],title:'Longo demais',durationSeconds:9000,isEmbeddable:true,privacyStatus:'public' },
    { videoId:searchIds[10],title:'Segundo válido',durationSeconds:3600,isEmbeddable:true,privacyStatus:'public' }
  ].map(video => ({ defaultAudioLanguage:'en', ...video }));
  const youtube = {
    async searchVideos(query, options) {
      searches++; assert.equal(query, 'English listening'); assert.equal(options.videoDuration, 'long');
      return searchIds.map(videoId=>({videoId,title:`Search ${videoId}`})).concat([{videoId:searchIds[0]}]);
    },
    async getVideos(ids, {onRequest}) { metadataBatches++; onRequest(); return videos.filter(video=>ids.includes(video.videoId)); }
  };
  const result = await collectYouTubeCandidates(youtube, {
    queries:[{query:'English listening',language:'en'},'unused query'],
    constraints:{ languageCode:'en', minDurationSeconds:1200, maxDurationSeconds:7200 },
    limits:{ AI_MAX_SEARCH_REQUESTS:1, AI_MAX_CANDIDATES:30 }
  });
  assert.equal(searches, 1);
  assert.equal(metadataBatches, 1);
  assert.deepEqual(result.candidates.map(video=>video.videoId), [searchIds[0],searchIds[10]]);
  assert.deepEqual(result.usage, {
    searchRequests:1, videoListRequests:1, candidatesFound:11,
    candidatesVerified:10, candidatesApproved:2, candidatesRejected:9
  });
});

test('respeita tetos de busca e candidatos e não repete uma chamada após quota/erro', async () => {
  let calls = 0;
  const limited = await collectYouTubeCandidates({
    async searchVideos(query, options) { calls++; assert.equal(options.maxResults, 2); return [id(1),id(2),id(3)]; },
    async getVideos(ids, {onRequest}) { onRequest(); return ids.map(videoId=>({videoId,durationSeconds:1800,isEmbeddable:true,privacyStatus:'public'})); }
  }, { queries:['first','second','third'], limits:{AI_MAX_SEARCH_REQUESTS:2,AI_MAX_CANDIDATES:2} });
  assert.equal(calls,1);
  assert.equal(limited.candidates.length,2);
  assert.equal(limited.usage.searchRequests,1);
  assert.equal(limited.usage.candidatesFound,2);

  calls=0;
  await assert.rejects(collectYouTubeCandidates({
    async searchVideos() { calls++; throw Object.assign(new Error('quotaExceeded'),{status:429,code:'YOUTUBE_QUOTA_EXCEEDED'}); },
    async getVideos() { assert.fail('não consulta metadados após falha de busca'); }
  }, {queries:['query'], limits:{AI_MAX_SEARCH_REQUESTS:8,AI_MAX_CANDIDATES:400}}), error=>{
    assert.equal(error.code,'YOUTUBE_QUOTA_EXCEEDED');
    assert.equal(error.usage.searchRequests,1);
    return true;
  });
  assert.equal(calls,1);
});

test('coleta páginas consecutivas até encontrar o teto configurado de candidatos', async () => {
  let calls = 0;
  const youtube = {
    async searchVideos(query, options) {
      calls++;
      assert.equal(query, 'English long-form listening');
      if (calls === 1) {
        const first = [id(1), id(2)].map(videoId=>({videoId}));
        first.nextPageToken = 'page-2';
        assert.equal(options.pageToken, undefined);
        return first;
      }
      assert.equal(options.pageToken, 'page-2');
      return [id(3)].map(videoId=>({videoId}));
    },
    async getVideos(ids, {onRequest}) { onRequest(); return ids.map(videoId=>({videoId,durationSeconds:86400,isEmbeddable:true,privacyStatus:'public'})); }
  };
  const result = await collectYouTubeCandidates(youtube, {
    queries:['English long-form listening'],
    limits:{ AI_MAX_SEARCH_REQUESTS:2, AI_MAX_CANDIDATES:3 }
  });
  assert.equal(calls, 2);
  assert.deepEqual(result.candidates.map(video=>video.videoId), [id(1),id(2),id(3)]);
  assert.equal(result.usage.searchRequests, 2);
});

test('a busca descarta vídeos que o player já recusou', async () => {
  const result = await collectYouTubeCandidates({
    async searchVideos() { return [id(1), id(2)]; },
    async getVideos(ids) {
      assert.deepEqual(ids, [id(2)]);
      return [{ videoId:id(2), durationSeconds:1800, isEmbeddable:true, privacyStatus:'public' }];
    }
  }, { queries:['Peppa'], isBlocked: videoId => videoId === id(1) });
  assert.deepEqual(result.candidates.map(video => video.videoId), [id(2)]);
});

test('duration search filter é aproximado e restrição de região sem dados não exclui candidato', () => {
  const { durationSearchFilter, availableInBrazil } = require('../server/ai/youtube-candidates.cjs');
  assert.equal(durationSearchFilter({minDurationSeconds:1800}), 'long');
  assert.equal(durationSearchFilter({minDurationSeconds:300,maxDurationSeconds:1000}), 'medium');
  assert.equal(durationSearchFilter({maxDurationSeconds:180}), 'short');
  assert.equal(durationSearchFilter({minDurationSeconds:250,maxDurationSeconds:4000}), 'any');
  assert.equal(availableInBrazil(null), true);
  assert.equal(availableInBrazil({allowed:[]}), false);
  assert.equal(availableInBrazil({blocked:['BR']}), false);
});

test('metadados confirmam canal, período, legendas e HD antes da seleção', () => {
  const { isEligible } = require('../server/ai/youtube-candidates.cjs');
  const channelId = 'UC' + 'a'.repeat(22);
  const constraints = { minDurationSeconds:600, maxDurationSeconds:10800, searchFilters:{
    channelId, publishedAfter:'2026-01-01T00:00:00Z', publishedBefore:'2026-01-31T23:59:59.999Z',
    videoCaption:'closedCaption', videoDefinition:'high'
  } };
  const video = { videoId:id(1), durationSeconds:1200, isEmbeddable:true, privacyStatus:'public',
    channelId, publishedAt:'2026-01-15T12:00:00Z', hasCaptions:true, definition:'hd' };
  assert.equal(isEligible(video, constraints), true);
  for (const change of [
    { channelId:'outro' }, { publishedAt:'2025-12-31T23:59:59Z' }, { publishedAt:'2026-02-01T00:00:00Z' },
    { hasCaptions:false }, { definition:'sd' }
  ]) assert.equal(isEligible({ ...video, ...change }, constraints), false);
});
