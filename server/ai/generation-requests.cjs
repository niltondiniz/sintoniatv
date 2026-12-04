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

  if (typeof input.prompt !== 'string' || !input.prompt.trim()) {
    throw new GenerationError(400, 'EMPTY_PROMPT', 'Descreva o conteúdo desejado no prompt.');
  }
  const languageCode = input.languageCode === undefined || input.languageCode === 'any' ? null : input.languageCode;
  if (languageCode !== null && (typeof languageCode !== 'string' || !/^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/.test(languageCode))) {
    throw new GenerationError(400, 'INVALID_LANGUAGE', 'Selecione um idioma válido para a busca.');
  }
  if (Array.from(input.prompt).length > MAX_PROMPT_CHARACTERS) {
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
  return { channelId, date, prompt: input.prompt, ...(languageCode ? { languageCode } : {}), idempotencyKey };
}

module.exports = { validateGenerationRequest, MAX_PROMPT_CHARACTERS, MAX_IDEMPOTENCY_KEY_CHARACTERS };
