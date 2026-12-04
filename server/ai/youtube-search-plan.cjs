'use strict';

const MAX_QUERY_CHARACTERS = 500;

function buildYouTubeSearchPlan(prompt) {
  const original = typeof prompt === 'string' ? prompt.trim().replace(/\s+/g, ' ') : '';
  if (!original) throw new TypeError('prompt must be a non-empty string');
  const query = original.slice(0, MAX_QUERY_CHARACTERS).trim();
  const constraints = parseDurationConstraints(original);
  const relevanceLanguage = detectLanguage(original);
  return {
    queries:[{ query, ...(relevanceLanguage ? { relevanceLanguage } : {}) }],
    constraints,
    warnings:[
      ...(original.length > MAX_QUERY_CHARACTERS ? ['A busca foi limitada aos primeiros 500 caracteres do prompt.'] : []),
      'A relevância de idioma, nível e temas depende do texto indexado pelo YouTube; a API não analisa o áudio nem o conteúdo integral do vídeo.'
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

module.exports = { buildYouTubeSearchPlan, parseDurationConstraints, MAX_QUERY_CHARACTERS };
