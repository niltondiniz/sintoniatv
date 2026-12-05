'use strict';

const MAX_QUERY_CHARACTERS = 500;

const MIN_VIDEO_DURATION_SECONDS = 10 * 60;
const MAX_VIDEO_DURATION_SECONDS = 3 * 60 * 60;

function buildYouTubeSearchPlan(prompt, { languageCode = null, searchFilters = {} } = {}) {
  const original = typeof prompt === 'string' ? prompt.trim().replace(/\s+/g, ' ') : '';
  if (!original && !searchFilters.channelId) throw new TypeError('prompt or channelId is required');
  const query = original.slice(0, MAX_QUERY_CHARACTERS).trim();
  const requestedDuration = parseDurationConstraints(original);
  const constraints = {
    minDurationSeconds:Math.max(MIN_VIDEO_DURATION_SECONDS, requestedDuration.minDurationSeconds || MIN_VIDEO_DURATION_SECONDS),
    maxDurationSeconds:Math.min(MAX_VIDEO_DURATION_SECONDS, requestedDuration.maxDurationSeconds || MAX_VIDEO_DURATION_SECONDS),
    ...(languageCode ? { languageCode } : {}),
    ...(Object.keys(searchFilters).length ? { searchFilters } : {})
  };
  const relevanceLanguage = isLanguageCode(languageCode) ? languageCode : detectLanguage(original);
  return {
    queries:[{ query, ...(relevanceLanguage ? { relevanceLanguage } : {}), ...searchFilters }],
    constraints,
    warnings:[
      ...(original.length > MAX_QUERY_CHARACTERS ? ['A busca foi limitada aos primeiros 500 caracteres do prompt.'] : []),
      'A busca aplica vídeos públicos, incorporáveis e entre 10 minutos e 3 horas. A API não oferece um campo que identifique vídeos exclusivos para membros; esse bloqueio não pode ser garantido apenas pelos metadados públicos.',
      'A marca de vídeo incorporável não garante reprodução em todos os casos: restrições da plataforma ou reclamações de terceiros ainda podem bloquear o player.',
      ...(languageCode ? ['O idioma selecionado é conferido pelo metadado do áudio padrão; vídeos sem idioma de áudio informado são descartados.'] : ['Sem idioma selecionado, a busca pode retornar vídeos em qualquer idioma.']),
      ...(searchFilters.videoCaption === 'closedCaption' ? ['O filtro de legendas exige que o vídeo tenha legendas, mas não garante o idioma delas nem que a TV consiga ativá-las.'] : []),
      ...(searchFilters.order && searchFilters.order !== 'relevance' ? ['Ordenações diferentes de relevância podem retornar menos resultados em algumas buscas.'] : [])
    ]
  };
}

function parseDurationConstraints(prompt) {
  const text = String(prompt || '').toLocaleLowerCase('pt-BR');
  const unit = '(segundos?|seg|seconds?|secs?|s|minutos?|mins?|minutes?|m|horas?|hrs?|hours?|h)';
  const range = text.match(new RegExp(`\\b(?:entre|between)\\s+(\\d+)\\s*${unit}\\s+(?:e|a|até|ate|and|to)\\s+(\\d+)\\s*${unit}\\b`, 'i'));
  if (range) {
    const minDurationSeconds = toSeconds(range[1], range[2]);
    const maxDurationSeconds = toSeconds(range[3], range[4]);
    if (minDurationSeconds !== null && maxDurationSeconds !== null && minDurationSeconds <= maxDurationSeconds) {
      return { minDurationSeconds, maxDurationSeconds };
    }
  }

  const min = text.match(new RegExp(`\\b(?:pelo menos|no mínimo|minimo de|mínimo de|a partir de|at least)\\s+(\\d+)\\s*${unit}\\b`, 'i'));
  const max = text.match(new RegExp(`\\b(?:no máximo|maximo de|máximo de|ate|até|up to)\\s+(\\d+)\\s*${unit}\\b`, 'i'));
  const minDurationSeconds = min ? toSeconds(min[1], min[2]) : null;
  const maxDurationSeconds = max ? toSeconds(max[1], max[2]) : null;
  if (minDurationSeconds !== null && maxDurationSeconds !== null && minDurationSeconds > maxDurationSeconds) return {};
  return {
    ...(minDurationSeconds !== null ? { minDurationSeconds } : {}),
    ...(maxDurationSeconds !== null ? { maxDurationSeconds } : {})
  };
}

function toSeconds(amount, unit) {
  const n = Number(amount);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const value = /^(?:s|seg|sec|second)/.test(unit) ? n
    : /^(?:m|min)/.test(unit) ? n * 60
      : n * 3600;
  return Number.isSafeInteger(value) && value <= 86400 ? value : null;
}

function detectLanguage(text) {
  if (/\b(ingl[eê]s|english)\b/i.test(text)) return 'en';
  if (/\b(portugu[eê]s|portuguese)\b/i.test(text)) return 'pt';
  if (/\b(espanhol|spanish|espa[nñ]ol)\b/i.test(text)) return 'es';
  if (/\b(franc[eê]s|french)\b/i.test(text)) return 'fr';
  if (/\b(alem[aã]o|german)\b/i.test(text)) return 'de';
  if (/\b(italiano|italian)\b/i.test(text)) return 'it';
  return null;
}

function isLanguageCode(value) { return typeof value === 'string' && /^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/.test(value); }

module.exports = { buildYouTubeSearchPlan, parseDurationConstraints, MAX_QUERY_CHARACTERS, MIN_VIDEO_DURATION_SECONDS, MAX_VIDEO_DURATION_SECONDS };
