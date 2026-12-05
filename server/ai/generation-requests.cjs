'use strict';

const { parseDate } = require('../dates.cjs');
const { GenerationError } = require('./generations.cjs');

const MAX_PROMPT_CHARACTERS = 4000;
const MAX_IDEMPOTENCY_KEY_CHARACTERS = 200;

function validateGenerationRequest(db, input, config, { checkConfiguration = true, checkSchedule = true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GenerationError(400, 'INVALID_GENERATION_REQUEST', 'A solicitação de geração é inválida.');
  }
  const channelId = typeof input.channelId === 'string' ? input.channelId.trim() : '';
  if (!channelId || channelId.length > 200) throw new GenerationError(400, 'INVALID_CHANNEL', 'Selecione um canal válido.');

  const date = typeof input.date === 'string' ? input.date : '';
  try { parseDate(date); }
  catch { throw new GenerationError(400, 'INVALID_DATE', 'Informe uma data válida no formato YYYY-MM-DD.'); }

  const searchFilters = validateSearchFilters(input.searchFilters);
  const prompt = input.prompt === undefined ? '' : input.prompt;
  if (typeof prompt !== 'string' || (!prompt.trim() && !searchFilters.channel)) {
    throw new GenerationError(400, 'EMPTY_PROMPT', 'Descreva o conteúdo desejado ou informe um canal do YouTube.');
  }
  const languageCode = input.languageCode === undefined || input.languageCode === 'any' ? null : input.languageCode;
  if (languageCode !== null && (typeof languageCode !== 'string' || !/^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/.test(languageCode))) {
    throw new GenerationError(400, 'INVALID_LANGUAGE', 'Selecione um idioma válido para a busca.');
  }
  if (Array.from(prompt).length > MAX_PROMPT_CHARACTERS) {
    throw new GenerationError(400, 'PROMPT_TOO_LONG', `O prompt deve ter no máximo ${MAX_PROMPT_CHARACTERS} caracteres.`);
  }

  const idempotencyKey = typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_CHARACTERS || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
    throw new GenerationError(400, 'INVALID_IDEMPOTENCY_KEY', 'A chave de idempotência é inválida.');
  }

  if (checkConfiguration && (!config || !config.youtubeConfigured)) {
    throw new GenerationError(503, 'YOUTUBE_NOT_CONFIGURED', 'Configure a API do YouTube para buscar vídeos.');
  }
  if (checkConfiguration && config.configurationErrors?.length) {
    throw new GenerationError(503, 'AI_CONFIGURATION_INVALID', 'Os limites de geração por IA estão configurados incorretamente.');
  }

  const channel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!channel) throw new GenerationError(404, 'CHANNEL_NOT_FOUND', 'Canal não encontrado.');
  if (checkSchedule) {
    const schedule = db.prepare('SELECT id FROM schedules WHERE channel_id = ? AND date = ?').get(channelId, date);
    if (schedule) throw new GenerationError(409, 'SCHEDULE_ALREADY_EXISTS', 'Já existe uma programação salva para esse canal e essa data.');
  }
  return { channelId, date, prompt, ...(languageCode ? { languageCode } : {}),
    ...(Object.keys(searchFilters).length ? { searchFilters } : {}), idempotencyKey };
}

function validateSearchFilters(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new GenerationError(400, 'INVALID_SEARCH_FILTERS', 'Os filtros de busca são inválidos.');
  const filters = {};
  if (value.channel) {
    if (typeof value.channel !== 'string') throw new GenerationError(400, 'INVALID_YOUTUBE_CHANNEL', 'Informe um canal válido do YouTube.');
    const raw = value.channel.trim();
    let channel = raw;
    if (/^https?:\/\//i.test(raw)) {
      let url;
      try { url = new URL(raw); } catch {}
      if (!url || !['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname.toLowerCase())) {
        throw new GenerationError(400, 'INVALID_YOUTUBE_CHANNEL', 'Use o ID, @identificador ou link de um canal do YouTube.');
      }
      let path;
      try { path = decodeURIComponent(url.pathname).replace(/\/$/, ''); }
      catch { throw new GenerationError(400, 'INVALID_YOUTUBE_CHANNEL', 'Use o ID, @identificador ou link de um canal do YouTube.'); }
      const parts = path.split('/').filter(Boolean);
      channel = parts[0] === 'channel' ? (parts[1] || '') : parts[0]?.startsWith('@') ? parts[0] : '';
    }
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(channel) && !/^@[\p{L}\p{N}._-]{3,100}$/u.test(channel)) {
      throw new GenerationError(400, 'INVALID_YOUTUBE_CHANNEL', 'Use o ID, @identificador ou link de um canal do YouTube.');
    }
    filters.channel = channel;
  }
  for (const key of ['publishedAfter', 'publishedBefore']) {
    if (!value[key]) continue;
    if (typeof value[key] !== 'string') throw new GenerationError(400, 'INVALID_PUBLICATION_DATE', 'Informe datas de publicação válidas.');
    try { parseDate(value[key]); } catch { throw new GenerationError(400, 'INVALID_PUBLICATION_DATE', 'Informe datas de publicação válidas.'); }
    filters[key] = value[key];
  }
  if (filters.publishedAfter && filters.publishedBefore && filters.publishedAfter > filters.publishedBefore) {
    throw new GenerationError(400, 'INVALID_PUBLICATION_DATE', 'A data inicial deve ser anterior ou igual à data final.');
  }
  if (value.order && value.order !== 'relevance') {
    if (!['date', 'viewCount', 'rating', 'title'].includes(value.order)) throw new GenerationError(400, 'INVALID_SEARCH_ORDER', 'Escolha uma ordenação válida.');
    filters.order = value.order;
  }
  if (value.captions !== undefined) {
    if (typeof value.captions !== 'boolean') throw new GenerationError(400, 'INVALID_SEARCH_FILTERS', 'O filtro de legendas é inválido.');
    if (value.captions) filters.captions = true;
  }
  if (value.hd !== undefined) {
    if (typeof value.hd !== 'boolean') throw new GenerationError(400, 'INVALID_SEARCH_FILTERS', 'O filtro HD é inválido.');
    if (value.hd) filters.hd = true;
  }
  return filters;
}

module.exports = { validateGenerationRequest, validateSearchFilters, MAX_PROMPT_CHARACTERS, MAX_IDEMPOTENCY_KEY_CHARACTERS };
