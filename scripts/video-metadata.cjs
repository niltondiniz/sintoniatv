const ID = /^[A-Za-z0-9_-]{11}$/;
function problem(status, code) { return Object.assign(new Error(code), { status, code }); }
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
  async function load(id) {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.search = new URLSearchParams({ part: 'snippet,statistics,contentDetails,status', id, key }).toString();
    let response;
    try { response = await fetcher(url, { signal: AbortSignal.timeout(8000) }); }
    catch { throw problem(502, 'YOUTUBE_UNAVAILABLE'); }
    if (!response.ok) throw problem(502, 'YOUTUBE_UNAVAILABLE');
    let body;
    try { body = await response.json(); } catch { throw problem(502, 'YOUTUBE_UNAVAILABLE'); }
    const video = body.items?.find(item => item.id === id);
    if (!video) throw problem(404, 'VIDEO_NOT_FOUND');
    const snippet = video.snippet || {}, stats = video.statistics || {};
    const duration = video.contentDetails?.duration || null;
    const metadata = {
      videoId: id, title: snippet.title || '', description: snippet.description || '',
      channelTitle: snippet.channelTitle || '', channelId: snippet.channelId || '',
      publishedAt: snippet.publishedAt || null,
      viewCount: /^\d+$/.test(String(stats.viewCount)) ? String(stats.viewCount) : null,
      duration,
      durationSeconds: durationInSeconds(duration),
      isEmbeddable: video.status?.embeddable !== false,
      isLive: snippet.liveBroadcastContent === 'live',
      fetchedAt: new Date(now()).toISOString()
    };
    if (cache.size >= 100) cache.delete(cache.keys().next().value);
    cache.set(id, { value: metadata, expires: now() + 15 * 60 * 1000 });
    return metadata;
  }
  return async function metadata(id) {
    if (!ID.test(id)) throw problem(400, 'INVALID_VIDEO_ID');
    if (!key) throw problem(503, 'METADATA_NOT_CONFIGURED');
    const entry = cache.get(id);
    if (entry && entry.expires > now()) return entry.value;
    if (!pending.has(id)) pending.set(id, load(id).finally(() => pending.delete(id)));
    return pending.get(id);
  };
}
module.exports = { createMetadataService, durationInSeconds };
