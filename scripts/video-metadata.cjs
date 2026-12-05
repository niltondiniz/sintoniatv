'use strict';

const ID = /^[A-Za-z0-9_-]{11}$/;
const BATCH_SIZE = 50;
const CACHE_TTL_MS = 15 * 60 * 1000;

function problem(status, code, message = code) { return Object.assign(new Error(message), { status, code }); }

function durationInSeconds(duration) {
  if (typeof duration !== 'string') return null;
  const match = duration.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!match || !match.slice(1).some(value => value !== undefined) ||
      (duration.endsWith('T') && !match[2] && !match[3] && !match[4])) return null;
  const seconds = Number(match[1] || 0) * 86400 + Number(match[2] || 0) * 3600 +
    Number(match[3] || 0) * 60 + Number(match[4] || 0);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

function createMetadataService({ key = '', fetcher = fetch, now = Date.now } = {}) {
  const cache = new Map(), pending = new Map();

  async function fetchBatch(ids) {
    const url = new URL('https://youtube.googleapis.com/youtube/v3/videos');
    url.search = new URLSearchParams({
      part: 'snippet,statistics,contentDetails,status', id: ids.join(','), key
    }).toString();
    let response;
    try { response = await fetcher(url, { signal: AbortSignal.timeout(8000) }); }
    catch { throw problem(502, 'YOUTUBE_UNAVAILABLE', 'Não foi possível consultar o YouTube.'); }
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok) throw youtubeAPIError(response.status, body);
    if (!body || !Array.isArray(body.items)) throw problem(502, 'YOUTUBE_INVALID_RESPONSE', 'O YouTube retornou uma resposta inválida.');
    return body.items.filter(item => item && ID.test(item.id || '')).map(item => normalizeVideo(item, now));
  }

  async function getMany(videoIds, { onRequest } = {}) {
    if (!Array.isArray(videoIds) || videoIds.some(id => typeof id !== 'string' || !ID.test(id))) {
      throw problem(400, 'INVALID_VIDEO_ID', 'Um ID de vídeo é inválido.');
    }
    if (!key) throw problem(503, 'METADATA_NOT_CONFIGURED', 'Configure uma chave da API do YouTube.');
    const ids = Array.from(new Set(videoIds));
    const missing = ids.filter(id => !hasFreshCache(id) && !pending.has(id));
    for (let offset = 0; offset < missing.length; offset += BATCH_SIZE) {
      const batchIds = missing.slice(offset, offset + BATCH_SIZE);
      if (onRequest) onRequest(batchIds.length);
      const batch = fetchBatch(batchIds).then(videos => {
        const byId = new Map(videos.map(video => [video.videoId, video]));
        for (const id of batchIds) remember(id, byId.get(id) || null);
        return byId;
      });
      for (const id of batchIds) {
        const request = batch.then(byId => byId.get(id) || null);
        pending.set(id, request);
        request.then(() => clearPending(id, request), () => clearPending(id, request));
      }
    }

    const resolved = await Promise.all(ids.map(async id => validCache(id) || await pending.get(id) || null));
    return resolved.filter(Boolean);
  }

  function validCache(id) {
    const entry = cache.get(id);
    return entry && entry.expires > now() ? entry.value : null;
  }

  function hasFreshCache(id) {
    const entry = cache.get(id);
    return Boolean(entry && entry.expires > now());
  }

  function remember(id, value) {
    if (cache.size >= 100 && !cache.has(id)) cache.delete(cache.keys().next().value);
    cache.set(id, { value, expires: now() + CACHE_TTL_MS });
  }

  function clearPending(id, request) {
    if (pending.get(id) === request) pending.delete(id);
  }

  async function metadata(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw problem(400, 'INVALID_VIDEO_ID', 'O ID do vídeo é inválido.');
    const video = (await getMany([id]))[0];
    if (!video) throw problem(404, 'VIDEO_NOT_FOUND', 'O vídeo não foi encontrado ou não está acessível.');
    return video;
  }

  metadata.getMany = getMany;
  metadata.cacheSize = () => cache.size;
  return metadata;
}

function normalizeVideo(item, now) {
  const snippet = item.snippet || {}, stats = item.statistics || {};
  const contentDetails = item.contentDetails || {}, status = item.status || {};
  return {
    videoId: item.id,
    title: snippet.title || '',
    description: snippet.description || '',
    channelTitle: snippet.channelTitle || '',
    channelId: snippet.channelId || '',
    defaultAudioLanguage: snippet.defaultAudioLanguage || null,
    publishedAt: snippet.publishedAt || null,
    viewCount: /^\d+$/.test(String(stats.viewCount)) ? String(stats.viewCount) : null,
    duration: contentDetails.duration || null,
    durationSeconds: durationInSeconds(contentDetails.duration),
    hasCaptions: contentDetails.caption === 'true',
    definition: contentDetails.definition || null,
    isEmbeddable: typeof status.embeddable === 'boolean' ? status.embeddable : null,
    privacyStatus: status.privacyStatus || null,
    isLive: snippet.liveBroadcastContent === 'live',
    regionRestriction: contentDetails.regionRestriction || null,
    fetchedAt: new Date(now()).toISOString()
  };
}

function youtubeAPIError(status, body) {
  const reason = body && body.error && Array.isArray(body.error.errors) && body.error.errors[0] && body.error.errors[0].reason;
  if (['quotaExceeded', 'dailyLimitExceeded', 'userRateLimitExceeded', 'rateLimitExceeded'].includes(reason)) {
    return problem(429, 'YOUTUBE_QUOTA_EXCEEDED', 'A cota da API do YouTube foi atingida.');
  }
  if (reason === 'keyInvalid' || reason === 'accessNotConfigured') {
    return problem(503, 'YOUTUBE_AUTH_FAILED', 'A chave ou a API do YouTube não está configurada corretamente.');
  }
  if (status === 429) return problem(429, 'YOUTUBE_RATE_LIMITED', 'O YouTube limitou temporariamente as consultas.');
  return problem(502, 'YOUTUBE_UNAVAILABLE', 'Não foi possível consultar o YouTube.');
}

module.exports = { createMetadataService, durationInSeconds, youtubeAPIError, BATCH_SIZE, CACHE_TTL_MS };
