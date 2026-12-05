const test = require('node:test');
const assert = require('node:assert/strict');
const { buildYouTubeSearchPlan, parseDurationConstraints } = require('../server/ai/youtube-search-plan.cjs');

test('envia o prompt direto como consulta e reconhece restrições de duração explícitas', () => {
  const plan = buildYouTubeSearchPlan('Inglês nível B1, listening e conversação. Vídeos entre 30 minutos e 3 horas.');
  assert.equal(plan.queries[0].query, 'Inglês nível B1, listening e conversação. Vídeos entre 30 minutos e 3 horas.');
  assert.equal(plan.queries[0].relevanceLanguage, 'en');
  assert.deepEqual(plan.constraints, { minDurationSeconds:1800, maxDurationSeconds:10800 });
});

test('reconhece limites mínimo e máximo em minutos, horas e inglês', () => {
  assert.deepEqual(parseDurationConstraints('pelo menos 30 min e até 3 h'), { minDurationSeconds:1800, maxDurationSeconds:10800 });
  assert.deepEqual(parseDurationConstraints('at least 20 minutes up to 2 hours'), { minDurationSeconds:1200, maxDurationSeconds:7200 });
  assert.deepEqual(parseDurationConstraints('vídeos de listening'), {});
});

test('limita a consulta ao teto do YouTube e informa quando o texto foi truncado', () => {
  const plan = buildYouTubeSearchPlan('curso '.repeat(100));
  assert.ok(plan.queries[0].query.length <= 500);
  assert.equal(plan.warnings.some(warning=>warning.includes('500 caracteres')), true);
});

test('aceita busca só por canal e inclui filtros oficiais na consulta', () => {
  const channelId = 'UC' + 'a'.repeat(22);
  const searchFilters = { channelId, publishedAfter:'2026-01-01T00:00:00Z', publishedBefore:'2026-01-31T23:59:59.999Z', order:'date', videoCaption:'closedCaption', videoDefinition:'high' };
  const plan = buildYouTubeSearchPlan('', { searchFilters });
  assert.deepEqual(plan.queries, [{ query:'', ...searchFilters }]);
  assert.deepEqual(plan.constraints.searchFilters, searchFilters);
  assert.ok(plan.warnings.some(warning => warning.includes('não garante o idioma')));
});
