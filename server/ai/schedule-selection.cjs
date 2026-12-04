'use strict';

const { normalizeSchedule, MIN_BASE_DURATION_SECONDS, MAX_BASE_DURATION_SECONDS, DAY_SECONDS } = require('../schedule-normalization.cjs');
const { GenerationError } = require('./generations.cjs');

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_SELECTION_CANDIDATES = 400;

/**
 * Select a deterministic, one-time-use base playlist and pass it through the
 * existing day normalizer. Candidate durations always come from YouTube data.
 */
function selectSchedule(candidates, { constraints = {}, preferences = [] } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw insufficient('Não há candidatos suficientes para montar uma programação de 24 horas.');
  }
  if (candidates.length > MAX_SELECTION_CANDIDATES) {
    throw new GenerationError(422, 'TOO_MANY_CANDIDATES', `A seleção aceita no máximo ${MAX_SELECTION_CANDIDATES} candidatos.`);
  }

  const byId = new Map();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || !VIDEO_ID.test(candidate.videoId || '') || byId.has(candidate.videoId)) {
      throw new GenerationError(422, 'INVALID_CANDIDATES', 'A lista de candidatos contém IDs inválidos ou duplicados.');
    }
    if (!Number.isSafeInteger(candidate.durationSeconds) || candidate.durationSeconds <= 0) {
      throw new GenerationError(422, 'INVALID_CANDIDATE_DURATION', 'A duração verificada de um candidato é inválida.');
    }
    byId.set(candidate.videoId, candidate);
  }

  const eligible = youtubeRankEntries(candidates)
    .map(row => ({ candidate:byId.get(row.videoId), ranking:row }))
    .filter(({ candidate }) => durationAllowed(candidate.durationSeconds, constraints));

  if (!eligible.length) {
    throw new GenerationError(422, 'NO_ELIGIBLE_CANDIDATES', 'Nenhum vídeo avaliado atende às restrições verificáveis da solicitação.');
  }

  const picked = chooseSubset(eligible);
  if (!picked) {
    throw insufficient('Os vídeos que atendem às restrições não somam entre 85.800 e 87.000 segundos sem repetição na lista-base.');
  }

  const ordered = picked
    .sort((a, b) => comparePosition(a.ranking.suggestedPosition, b.ranking.suggestedPosition)
      || b.ranking.score - a.ranking.score
      || compareText(a.candidate.videoId, b.candidate.videoId))
    .map(({ candidate }) => ({
      videoId:candidate.videoId,
      url:`https://www.youtube.com/watch?v=${candidate.videoId}`,
      title:typeof candidate.title === 'string' ? candidate.title : '',
      author:typeof candidate.channelTitle === 'string' ? candidate.channelTitle : (typeof candidate.author === 'string' ? candidate.author : ''),
      description:typeof candidate.description === 'string' ? candidate.description : '',
      channelId:typeof candidate.channelId === 'string' ? candidate.channelId : '',
      publishedAt:typeof candidate.publishedAt === 'string' ? candidate.publishedAt : null,
      duration:typeof candidate.duration === 'string' ? candidate.duration : null,
      durationSeconds:candidate.durationSeconds
    }));

  let normalized;
  try { normalized = normalizeSchedule(ordered); }
  catch (error) {
    throw new GenerationError(422, 'SCHEDULE_NORMALIZATION_FAILED', 'Não foi possível fechar a programação em 24 horas.');
  }

  const adjustment = normalized.baseDurationSeconds < DAY_SECONDS
    ? { type:'repeat', seconds:DAY_SECONDS - normalized.baseDurationSeconds }
    : normalized.baseDurationSeconds > DAY_SECONDS
      ? { type:'cut', seconds:normalized.baseDurationSeconds - DAY_SECONDS }
      : { type:'none', seconds:0 };
  const warnings = [];
  if (adjustment.type === 'repeat') warnings.push(`O último vídeo será repetido por ${adjustment.seconds} segundos para completar o dia.`);
  if (adjustment.type === 'cut') warnings.push(`A programação será cortada em ${DAY_SECONDS} segundos, removendo ${adjustment.seconds} segundos finais.`);
  if (hasSubjectiveConstraints(constraints, preferences)) {
    warnings.push('Idioma, nível, temas e preferências foram avaliados somente pelos metadados; não houve análise integral dos vídeos.');
  }

  return {
    videos:ordered,
    items:normalized.items,
    baseDurationSeconds:normalized.baseDurationSeconds,
    totalDurationSeconds:DAY_SECONDS,
    adjustment,
    warnings,
    summary:{ candidateCount:candidates.length, eligibleCount:eligible.length, selectedCount:ordered.length }
  };
}

function chooseSubset(candidates) {
  const max = MAX_BASE_DURATION_SECONDS;
  const score = new Float64Array(max + 1);
  const reachable = new Uint8Array(max + 1);
  reachable[0] = 1;
  const decisions = [];
  const countWeight = candidates.length + 1;
  const maximumDiversityTotal = candidates.length * candidates.length;
  const relevanceWeight = maximumDiversityTotal * countWeight + candidates.length + 1;
  const topicCounts = new Map();
  for (const entry of candidates) {
    const topic = normalizeTopic(entry.ranking.topic);
    topicCounts.set(topic, (topicCounts.get(topic) || 0) + 1);
  }

  for (const entry of candidates) {
    const duration = entry.candidate.durationSeconds;
    const decision = new Uint8Array(max + 1);
    if (duration <= max) {
      const topicFrequency = topicCounts.get(normalizeTopic(entry.ranking.topic));
      const diversityBonus = candidates.length - topicFrequency + 1;
      const candidateValue = entry.ranking.score * relevanceWeight + diversityBonus * countWeight + 1;
      for (let total = max; total >= duration; total -= 1) {
        const previous = total - duration;
        if (!reachable[previous]) continue;
        const proposed = score[previous] + candidateValue;
        if (!reachable[total] || proposed > score[total]) {
          reachable[total] = 1;
          score[total] = proposed;
          decision[total] = 1;
        }
      }
    }
    decisions.push(decision);
  }

  let bestTotal = -1;
  let bestScore = -1;
  for (let total = MIN_BASE_DURATION_SECONDS; total <= max; total += 1) {
    if (!reachable[total]) continue;
    const distance = Math.abs(DAY_SECONDS - total);
    const bestDistance = bestTotal < 0 ? Infinity : Math.abs(DAY_SECONDS - bestTotal);
    if (score[total] > bestScore || (score[total] === bestScore && (distance < bestDistance || (distance === bestDistance && total < bestTotal)))) {
      bestTotal = total;
      bestScore = score[total];
    }
  }
  if (bestTotal < 0) return null;

  const selected = [];
  let total = bestTotal;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (!decisions[index][total]) continue;
    const entry = candidates[index];
    selected.push(entry);
    total -= entry.candidate.durationSeconds;
  }
  return selected;
}

function durationAllowed(duration, constraints) {
  const min = Number.isSafeInteger(constraints.minDurationSeconds) ? constraints.minDurationSeconds : null;
  const max = Number.isSafeInteger(constraints.maxDurationSeconds) ? constraints.maxDurationSeconds : null;
  return (min === null || duration >= min) && (max === null || duration <= max);
}

function youtubeRankEntries(candidates) {
  return candidates.map((candidate, index) => ({
    videoId:candidate.videoId,
    score:MAX_SELECTION_CANDIDATES - index,
    topic:candidate.channelId || candidate.channelTitle || null,
    suggestedPosition:index + 1
  }));
}

function comparePosition(a, b) {
  const left = Number.isSafeInteger(a) ? a : Number.MAX_SAFE_INTEGER;
  const right = Number.isSafeInteger(b) ? b : Number.MAX_SAFE_INTEGER;
  return left - right;
}

function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
function normalizeTopic(topic) { return typeof topic === 'string' && topic.trim() ? topic.trim().toLowerCase() : '(sem tema)'; }

function hasSubjectiveConstraints(constraints, preferences) {
  return Boolean(constraints.language || constraints.level
    || (constraints.requiredTopics && constraints.requiredTopics.length)
    || (constraints.excludedTopics && constraints.excludedTopics.length)
    || (Array.isArray(preferences) && preferences.length));
}

function insufficient(message) {
  return new GenerationError(422, 'INSUFFICIENT_CANDIDATES', message);
}

module.exports = { selectSchedule, MAX_SELECTION_CANDIDATES };
