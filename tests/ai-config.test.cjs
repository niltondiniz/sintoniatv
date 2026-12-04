const test = require('node:test');
const assert = require('node:assert/strict');
const { createAIConfig, DEFAULTS } = require('../server/ai/config.cjs');
const { createAIClients } = require('../server/ai/clients.cjs');

test('configuração direta exige somente YouTube e mantém limites server-side', () => {
  const missing = createAIConfig({});
  assert.equal(missing.youtubeConfigured, false);
  assert.equal(missing.integrationsConfigured, false);
  assert.deepEqual(missing.limits, DEFAULTS);

  const configured = createAIConfig({ YOUTUBE_API_KEY:'youtube-secret', AI_MAX_CANDIDATES:'75' });
  assert.equal(configured.youtubeConfigured, true);
  assert.equal(configured.integrationsConfigured, true);
  assert.equal(configured.limits.AI_MAX_CANDIDATES, 75);
  assert.equal(Object.hasOwn(configured, 'openaiApiKey'), false);
});

test('limites inválidos usam o default e são sinalizados sem expor valores', () => {
  const config = createAIConfig({ YOUTUBE_API_KEY:'test', AI_MAX_CANDIDATES:'0' });
  assert.equal(config.limits.AI_MAX_CANDIDATES, DEFAULTS.AI_MAX_CANDIDATES);
  assert.deepEqual(config.configurationErrors, ['AI_MAX_CANDIDATES']);
  assert.equal(config.integrationsConfigured, false);
});

test('cliente injeta apenas as interfaces YouTube necessárias para buscar e consultar metadados', async () => {
  const calls = [];
  const clients = createAIClients({ youtube:{
    async searchVideos(query, options) { calls.push(['search', query, options]); return []; },
    async getVideos(ids) { calls.push(['videos', ids]); return []; }
  } });
  await clients.youtube.searchVideos('listening', { maxResults:2 });
  await clients.youtube.getVideos(['abcdefghijk']);
  assert.equal(calls.length, 2);
  assert.deepEqual(createAIClients(), { youtube:null });
  assert.throws(() => createAIClients({ youtube:{} }), /searchVideos/);
});
