'use strict';

const { createMetadataService, youtubeAPIError } = require('./video-metadata.cjs');

function createYouTubeAIClient({ key = '', fetcher = fetch, metadataService = null } = {}) {
  const metadata = metadataService || createMetadataService({ key, fetcher });

  async function searchVideos(query, options = {}) {
    if (!key) throw Object.assign(new Error('Configure uma chave da API do YouTube.'), { status:503, code:'YOUTUBE_NOT_CONFIGURED' });
    if (typeof query !== 'string' || (!query.trim() && !isChannelId(options.channelId))) throw Object.assign(new Error('A busca do YouTube está vazia.'), { status:400, code:'INVALID_SEARCH_QUERY' });
    const params = new URLSearchParams({
      part:'snippet', type:'video', regionCode:'BR', videoEmbeddable:'true',
      videoSyndicated:'true', safeSearch:'moderate', maxResults:String(clamp(options.maxResults, 1, 50, 50)), key
    });
    if (query.trim()) params.set('q', query.trim());
    if (isLanguageCode(options.relevanceLanguage)) params.set('relevanceLanguage', options.relevanceLanguage);
    if (['short', 'medium', 'long'].includes(options.videoDuration)) params.set('videoDuration', options.videoDuration);
    if (isChannelId(options.channelId)) params.set('channelId', options.channelId);
    for (const name of ['publishedAfter', 'publishedBefore']) {
      if (isPublicationTime(options[name])) params.set(name, options[name]);
    }
    if (['relevance', 'date', 'viewCount', 'rating', 'title'].includes(options.order)) params.set('order', options.order);
    if (options.videoCaption === 'closedCaption') params.set('videoCaption', 'closedCaption');
    if (options.videoDefinition === 'high') params.set('videoDefinition', 'high');
    if (typeof options.pageToken === 'string' && options.pageToken) params.set('pageToken', options.pageToken);
    const url = new URL('https://youtube.googleapis.com/youtube/v3/search');
    url.search = params.toString();

    let response;
    try { response = await fetcher(url, { signal:AbortSignal.timeout(8000) }); }
    catch { throw Object.assign(new Error('Não foi possível consultar o YouTube.'), { status:502, code:'YOUTUBE_UNAVAILABLE' }); }
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok) throw youtubeAPIError(response.status, body);
    if (!body || !Array.isArray(body.items)) throw Object.assign(new Error('O YouTube retornou uma resposta inválida.'), { status:502, code:'YOUTUBE_INVALID_RESPONSE' });
    const results = body.items.map(item => ({
      videoId: item && item.id && item.id.videoId,
      title: item && item.snippet && item.snippet.title || '',
      description: item && item.snippet && item.snippet.description || '',
      channelTitle: item && item.snippet && item.snippet.channelTitle || '',
      channelId: item && item.snippet && item.snippet.channelId || '',
      publishedAt: item && item.snippet && item.snippet.publishedAt || null
    })).filter(item => typeof item.videoId === 'string');
    Object.defineProperty(results, 'nextPageToken', { value:typeof body.nextPageToken === 'string' ? body.nextPageToken : null });
    return results;
  }

  async function resolveChannelHandle(handle) {
    if (!key) throw Object.assign(new Error('Configure uma chave da API do YouTube.'), { status:503, code:'YOUTUBE_NOT_CONFIGURED' });
    if (typeof handle !== 'string' || !/^@[\p{L}\p{N}._-]{3,100}$/u.test(handle)) return null;
    const url = new URL('https://youtube.googleapis.com/youtube/v3/channels');
    url.search = new URLSearchParams({ part:'id', forHandle:handle, key }).toString();
    let response;
    try { response = await fetcher(url, { signal:AbortSignal.timeout(8000) }); }
    catch { throw Object.assign(new Error('Não foi possível consultar o canal do YouTube.'), { status:502, code:'YOUTUBE_UNAVAILABLE' }); }
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok) throw youtubeAPIError(response.status, body);
    if (!body || !Array.isArray(body.items)) throw Object.assign(new Error('O YouTube retornou um canal inválido.'), { status:502, code:'YOUTUBE_INVALID_RESPONSE' });
    const id = body.items[0]?.id;
    return isChannelId(id) ? id : null;
  }

  function getVideos(ids, options) { return metadata.getMany(ids, options); }

  return Object.freeze({ searchVideos, getVideos, resolveChannelHandle });
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) ? Math.max(min, Math.min(max, number)) : fallback;
}

function isLanguageCode(value) { return typeof value === 'string' && /^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/.test(value); }
function isChannelId(value) { return typeof value === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(value); }
function isPublicationTime(value) { return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value); }

module.exports = { createYouTubeAIClient };
