'use strict';

const { GenerationError } = require('./generations.cjs');

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const BR = 'BR';

async function collectYouTubeCandidates(youtube, { queries, constraints = {}, limits = {}, isBlocked = () => false } = {}) {
  if (!youtube || typeof youtube.searchVideos !== 'function' || typeof youtube.getVideos !== 'function') {
    throw new GenerationError(503, 'YOUTUBE_NOT_CONFIGURED', 'A busca do YouTube não está disponível.');
  }
  const maxSearchRequests = positiveLimit(limits.AI_MAX_SEARCH_REQUESTS, 8);
  const maxCandidates = positiveLimit(limits.AI_MAX_CANDIDATES, 400);
  const searchList = Array.isArray(queries) ? queries : [];
  const ids = new Set(), searchMetadata = new Map();
  const usage = { searchRequests:0, videoListRequests:0, candidatesFound:0, candidatesVerified:0, candidatesApproved:0, candidatesRejected:0 };

  searchLoop: for (const queryItem of searchList.slice(0, maxSearchRequests)) {
    if (ids.size >= maxCandidates) break;
    const query = normalizeQuery(queryItem, constraints);
    if (!query) continue;
    let pageToken;
    do {
      if (ids.size >= maxCandidates || usage.searchRequests >= maxSearchRequests) break searchLoop;
      const remaining = maxCandidates - ids.size;
      const options = {
        maxResults:Math.min(50, remaining),
        relevanceLanguage:query.language,
        videoDuration:durationSearchFilter(constraints),
        ...(query.channelId ? { channelId:query.channelId } : {}),
        ...(query.publishedAfter ? { publishedAfter:query.publishedAfter } : {}),
        ...(query.publishedBefore ? { publishedBefore:query.publishedBefore } : {}),
        ...(query.order ? { order:query.order } : {}),
        ...(query.videoCaption ? { videoCaption:query.videoCaption } : {}),
        ...(query.videoDefinition ? { videoDefinition:query.videoDefinition } : {}),
        ...(pageToken ? { pageToken } : {})
      };
      usage.searchRequests++;
      let response;
      try { response = await youtube.searchVideos(query.text, options); }
      catch (error) { throw asYouTubeError(error, usage); }
      const results = Array.isArray(response) ? response : response && Array.isArray(response.items) ? response.items : null;
      if (!results) throw new GenerationError(502, 'YOUTUBE_INVALID_RESPONSE', 'O YouTube retornou resultados inválidos.');
      for (const result of results) {
        const id = typeof result === 'string' ? result : result && (result.videoId || result.id);
        if (!VIDEO_ID.test(id || '') || ids.has(id) || isBlocked(id)) continue;
        if (ids.size >= maxCandidates) break;
        ids.add(id);
        searchMetadata.set(id, typeof result === 'object' ? result : { videoId:id });
      }
      pageToken = response && response.nextPageToken;
    } while (pageToken);
  }
  usage.candidatesFound = ids.size;

  if (!ids.size) return { candidates:[], usage };
  let videos;
  try {
    videos = await youtube.getVideos(Array.from(ids), { onRequest:() => { usage.videoListRequests++; } });
  } catch (error) { throw asYouTubeError(error, usage); }
  if (!Array.isArray(videos)) throw new GenerationError(502, 'YOUTUBE_INVALID_RESPONSE', 'O YouTube retornou metadados inválidos.');

  const metadataById = new Map(videos.filter(video => video && VIDEO_ID.test(video.videoId || '')).map(video => [video.videoId, video]));
  usage.candidatesVerified = Array.from(ids).filter(id => metadataById.has(id)).length;
  const candidates = [];
  for (const id of ids) {
    const video = metadataById.get(id);
    if (!video || isBlocked(id) || !isEligible(video, constraints)) continue;
    const search = searchMetadata.get(id);
    candidates.push({
      videoId:id,
      title:video.title || search.title || '',
      description:video.description || '',
      channelTitle:video.channelTitle || search.channelTitle || '',
      channelId:video.channelId || search.channelId || '',
      defaultAudioLanguage:video.defaultAudioLanguage || null,
      publishedAt:video.publishedAt || search.publishedAt || null,
      url:`https://www.youtube.com/watch?v=${id}`,
      duration:video.duration || null,
      durationSeconds:video.durationSeconds,
      hasCaptions:Boolean(video.hasCaptions),
      definition:video.definition || null,
      isEmbeddable:video.isEmbeddable,
      privacyStatus:video.privacyStatus || null,
      isLive:Boolean(video.isLive),
      regionRestriction:video.regionRestriction || null
    });
  }
  usage.candidatesApproved = candidates.length;
  usage.candidatesRejected = Math.max(0, usage.candidatesFound - candidates.length);
  return { candidates, usage };
}

function isEligible(video, constraints) {
  if (!Number.isSafeInteger(video.durationSeconds) || video.durationSeconds <= 0) return false;
  if (video.isEmbeddable !== true || video.privacyStatus !== 'public' || video.isLive) return false;
  const searchFilters = constraints.searchFilters || {};
  if (searchFilters.channelId && video.channelId !== searchFilters.channelId) return false;
  if (searchFilters.publishedAfter || searchFilters.publishedBefore) {
    const publishedAt = Date.parse(video.publishedAt || '');
    if (!Number.isFinite(publishedAt)) return false;
    if (searchFilters.publishedAfter && publishedAt < Date.parse(searchFilters.publishedAfter)) return false;
    if (searchFilters.publishedBefore && publishedAt > Date.parse(searchFilters.publishedBefore)) return false;
  }
  if (searchFilters.videoCaption === 'closedCaption' && video.hasCaptions !== true) return false;
  if (searchFilters.videoDefinition === 'high' && video.definition !== 'hd') return false;
  const language = constraints.languageCode;
  if (language && (!video.defaultAudioLanguage || video.defaultAudioLanguage.toLowerCase().split('-')[0] !== language.toLowerCase().split('-')[0])) return false;
  if (!availableInBrazil(video.regionRestriction)) return false;
  const min = durationConstraint(constraints.minDurationSeconds, constraints.minimumDurationSeconds);
  const max = durationConstraint(constraints.maxDurationSeconds, constraints.maximumDurationSeconds);
  if (min !== null && video.durationSeconds < min) return false;
  if (max !== null && video.durationSeconds > max) return false;
  return true;
}

function availableInBrazil(restriction) {
  if (!restriction || typeof restriction !== 'object') return true;
  if (Array.isArray(restriction.blocked) && restriction.blocked.includes(BR)) return false;
  if (Array.isArray(restriction.allowed) && !restriction.allowed.includes(BR)) return false;
  return true;
}

function normalizeQuery(value, constraints) {
  const text = typeof value === 'string' ? value.trim() : value && typeof value.query === 'string' ? value.query.trim() : '';
  if (!text && !(value && typeof value === 'object' && value.channelId)) return null;
  const language = value && typeof value === 'object' ? value.language || value.relevanceLanguage : null;
  const constraintLanguage = constraints.languageCode || constraints.language;
  return { text, language:isLanguageCode(language) ? language : isLanguageCode(constraintLanguage) ? constraintLanguage : undefined,
    ...(value && typeof value === 'object' ? {
      channelId:value.channelId, publishedAfter:value.publishedAfter, publishedBefore:value.publishedBefore,
      order:value.order, videoCaption:value.videoCaption, videoDefinition:value.videoDefinition
    } : {}) };
}

function durationSearchFilter(constraints) {
  const min = durationConstraint(constraints.minDurationSeconds, constraints.minimumDurationSeconds);
  const max = durationConstraint(constraints.maxDurationSeconds, constraints.maximumDurationSeconds);
  if (min !== null && min >= 1200) return 'long';
  if (max !== null && max <= 240) return 'short';
  if (min !== null && min >= 240 && max !== null && max <= 1200) return 'medium';
  return 'any';
}

function durationConstraint(...values) {
  const value = values.find(item => Number.isSafeInteger(item) && item >= 0);
  return value === undefined ? null : value;
}

function isLanguageCode(value) { return typeof value === 'string' && /^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/.test(value); }
function positiveLimit(value, fallback) { return Number.isSafeInteger(value) && value > 0 ? value : fallback; }

function asYouTubeError(error, usage) {
  const allowed = new Set(['YOUTUBE_NOT_CONFIGURED', 'YOUTUBE_AUTH_FAILED', 'YOUTUBE_QUOTA_EXCEEDED', 'YOUTUBE_RATE_LIMITED', 'YOUTUBE_INVALID_RESPONSE', 'YOUTUBE_UNAVAILABLE']);
  const code = allowed.has(error && error.code) ? error.code : 'YOUTUBE_UNAVAILABLE';
  const status = Number.isInteger(error && error.status) ? error.status : code === 'YOUTUBE_NOT_CONFIGURED' ? 503 : 502;
  const messages = {
    YOUTUBE_NOT_CONFIGURED:'Configure a API do YouTube para buscar vídeos.',
    YOUTUBE_AUTH_FAILED:'A chave ou a API do YouTube não está configurada corretamente.',
    YOUTUBE_QUOTA_EXCEEDED:'A cota da API do YouTube foi atingida. Não houve nova tentativa automática.',
    YOUTUBE_RATE_LIMITED:'O YouTube limitou as consultas. Não houve nova tentativa automática.',
    YOUTUBE_INVALID_RESPONSE:'O YouTube retornou uma resposta inválida.',
    YOUTUBE_UNAVAILABLE:'Não foi possível consultar o YouTube.'
  };
  return Object.assign(new GenerationError(status, code, messages[code]), { usage });
}

module.exports = { collectYouTubeCandidates, isEligible, availableInBrazil, durationSearchFilter, MAX_VIDEO_ID_LENGTH:11 };
