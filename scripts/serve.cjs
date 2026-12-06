'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createMetadataService } = require('./video-metadata.cjs');
const { createDatabase, DEFAULT_DATABASE_PATH } = require('../server/database.cjs');
const { saveSchedule, getEffectiveSchedule, ScheduleError } = require('../server/schedules.cjs');
const { isEmbedBlocked, recordEmbedBlock } = require('../server/video-embed-blocks.cjs');
const { createAIConfig } = require('../server/ai/config.cjs');
const { createAIClients } = require('../server/ai/clients.cjs');
const { createYouTubeAIClient } = require('./youtube-ai-client.cjs');
const { GenerationRepository, GenerationError } = require('../server/ai/generations.cjs');
const { validateGenerationRequest } = require('../server/ai/generation-requests.cjs');
const { createGenerationRunner } = require('../server/ai/generation-runner.cjs');

const root = path.resolve(__dirname, '../app');
const adminRoot = path.resolve(__dirname, '../dist/admin');
const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.mjs':'application/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.woff2':'font/woff2' };
const SESSION_COOKIE = 'sintonia_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const DEFAULT_CHANNEL_COLOR = '#3464f4';
const DEFAULT_PORT = 3000;

function createServer(options = {}) {
  const env = options.env || process.env;
  if (env.NODE_ENV === 'production' &&
      (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16)) {
    throw new Error('Configure ADMIN_PASSWORD com pelo menos 16 caracteres.');
  }
  const adminUsername = env.ADMIN_USERNAME || 'admin';
  const adminPassword = env.ADMIN_PASSWORD || 'admin';
  const revision = readDeploymentRevision(options.revisionFile || path.resolve(__dirname, '../REVISION'));
  const aiConfig = options.aiConfig || createAIConfig(env);
  const codespacesProxy = getCodespacesProxy(env);
  const publicUrl = env.PUBLIC_ORIGIN ? new URL(env.PUBLIC_ORIGIN) : null;
  const cookieSecurity = publicUrl?.protocol === 'https:' ? '; Secure' : '';
  const acceptsJson = request => hasJsonContentType(request) && (
    hasCompatibleOrigin(request, codespacesProxy) ||
    (publicUrl &&
      request.headers.origin === publicUrl.origin &&
      request.headers.host === publicUrl.host &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress))
  );
  const youtubeApiKey = options.key ?? aiConfig.youtubeApiKey;
  const metadata = createMetadataService({
    key: youtubeApiKey,
    fetcher: options.fetcher,
    now: options.now
  });
  const injectedAIClients = options.aiClients || {};
  const youtubeAI = injectedAIClients.youtube || createYouTubeAIClient({
    key: youtubeApiKey, fetcher:options.fetcher, metadataService:metadata
  });
  const aiClients = createAIClients({ youtube:youtubeAI });
  const ownsDatabase = !options.db;
  const db = options.db || createDatabase({ filename: options.databasePath || ':memory:' });
  const now = options.now || Date.now;
  const sessionTtlMs = options.sessionTtlMs ?? SESSION_TTL_MS;
  const sessions = new Map();
  const generations = new GenerationRepository(db, { now });
  generations.interruptActive();
  const isBlocked = videoId => isEmbedBlocked(db, videoId, now());
  const generationRunner = createGenerationRunner({ repository:generations, clients:aiClients, config:aiConfig, now, isBlocked });

  const server = http.createServer(async (request, response) => {
    try {
    let pathname;
    let searchParams;
    try {
      const requestUrl = new URL(request.url, 'http://localhost');
      pathname = decodeURIComponent(requestUrl.pathname);
      searchParams = requestUrl.searchParams;
    } catch {
      sendJson(response, 400, apiError('INVALID_REQUEST', 'A requisição não é válida.'));
      return;
    }

    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/health' && ['GET', 'HEAD'].includes(request.method)) {
        const payload = JSON.stringify(revision ? { ok:true, revision } : { ok:true });
        response.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*', 'Content-Length':Buffer.byteLength(payload) });
        response.end(request.method === 'HEAD' ? undefined : payload);
        return;
      }
      const blockReport = pathname.match(/^\/api\/videos\/([A-Za-z0-9_-]{11})\/embed-block$/);
      if (blockReport && request.method === 'POST') {
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok || ![101, 150].includes(body.value.code)) {
          sendJson(response, 400, apiError('INVALID_EMBED_ERROR', 'Informe um erro de incorporação do YouTube.'));
          return;
        }
        if (!recordEmbedBlock(db, blockReport[1], now())) {
          sendJson(response, 404, apiError('VIDEO_NOT_SCHEDULED', 'O vídeo não está cadastrado em uma grade.'));
          return;
        }
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        response.end();
        return;
      }
      if (pathname.startsWith('/api/videos/') && ['GET', 'HEAD'].includes(request.method)) {
        let status = 200, body;
        try { body = await metadata(pathname.slice('/api/videos/'.length)); }
        catch (error) { status = error.status || 502; body = { error: error.code || 'YOUTUBE_UNAVAILABLE' }; }
        const json = JSON.stringify(body);
        response.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'Content-Length':Buffer.byteLength(json) });
        response.end(request.method === 'HEAD' ? undefined : json);
        return;
      }

      if (pathname === '/api/admin/login' && request.method === 'POST') {
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok) { sendJson(response, 400, apiError('INVALID_JSON', 'O corpo deve ser um objeto JSON válido.')); return; }
        if (body.value.username !== adminUsername || body.value.password !== adminPassword) {
          sendJson(response, 401, apiError('INVALID_CREDENTIALS', 'Usuário ou senha inválidos.'));
          return;
        }
        const token = crypto.randomBytes(32).toString('base64url');
        sessions.set(token, { username: adminUsername, expiresAt: now() + sessionTtlMs });
        response.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict${cookieSecurity}; Max-Age=${Math.floor(sessionTtlMs / 1000)}`);
        sendJson(response, 200, { user: { username: adminUsername } });
        return;
      }

      if (pathname === '/api/admin/session' && request.method === 'GET') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        sendJson(response, 200, { user: { username: session.username } });
        return;
      }

      if (pathname === '/api/admin/logout' && request.method === 'POST') {
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const session = getSessionEntry(request, sessions, now());
        response.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict${cookieSecurity}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`);
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        sessions.delete(session.token);
        response.writeHead(204, { 'Cache-Control':'no-store' });
        response.end();
        return;
      }

      if (pathname === '/api/channels' && request.method === 'GET') {
        const channels = db.prepare('SELECT id, number, name, description, category, mark, color, created_at FROM channels ORDER BY number ASC')
          .all().map(row => ({
            id: row.id, number: row.number, name: row.name, description: row.description,
            category: row.category, mark: row.mark, color: row.color, createdAt: row.created_at
          }));
        sendJson(response, 200, { channels });
        return;
      }

      const publicSchedule = pathname.match(/^\/api\/channels\/([^/]+)\/schedule$/);
      if (publicSchedule && request.method === 'GET') {
        try {
          const schedule = getEffectiveSchedule(db, { channelId: publicSchedule[1], date: searchParams.get('date'), now });
          sendJson(response, 200, schedule);
        } catch (error) {
          if (error instanceof ScheduleError) sendJson(response, error.status, apiError(error.code, error.message));
          else sendJson(response, 500, apiError('INTERNAL_ERROR', 'Não foi possível consultar a programação.'));
        }
        return;
      }

      if (pathname === '/api/admin/channels' && request.method === 'POST') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok) { sendJson(response, 400, apiError('INVALID_JSON', 'O corpo deve ser um objeto JSON válido.')); return; }
        const input = body.value;
        if (!Number.isSafeInteger(input.number) || input.number <= 0 || typeof input.name !== 'string' || !input.name.trim()) {
          sendJson(response, 400, apiError('INVALID_CHANNEL', 'Informe um número positivo e o nome do canal.'));
          return;
        }
        const optional = ['description', 'category', 'mark', 'color'];
        if (optional.some(key => input[key] !== undefined && typeof input[key] !== 'string')) {
          sendJson(response, 400, apiError('INVALID_CHANNEL', 'Os campos visuais e a descrição devem ser texto.'));
          return;
        }
        const channel = {
          id: crypto.randomUUID(), number: input.number, name: input.name.trim(),
          description: input.description || '', category: input.category || 'Geral',
          mark: input.mark || input.name.trim().slice(0, 2).toUpperCase(), color: input.color || DEFAULT_CHANNEL_COLOR,
          createdAt: new Date(now()).toISOString()
        };
        try {
          db.prepare('INSERT INTO channels (id, number, name, description, category, mark, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(channel.id, channel.number, channel.name, channel.description, channel.category, channel.mark, channel.color, channel.createdAt);
        } catch (error) {
          if (String(error.message).includes('channels.number')) {
            sendJson(response, 409, apiError('CHANNEL_NUMBER_CONFLICT', 'Esse número de canal já está em uso.'));
            return;
          }
          throw error;
        }
        sendJson(response, 201, { channel });
        return;
      }

      const adminSchedule = pathname.match(/^\/api\/admin\/channels\/([^/]+)\/schedules$/);
      if (adminSchedule && request.method === 'POST') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok) { sendJson(response, 400, apiError('INVALID_JSON', 'O corpo deve ser um objeto JSON válido.')); return; }
        try {
          const schedule = await saveSchedule(db, {
            channelId: adminSchedule[1], date: body.value.date, videoIds: body.value.videoIds, metadata, now,
            generationId:body.value.generationId
          });
          sendJson(response, 201, { schedule });
        } catch (error) {
          if (error instanceof ScheduleError) sendJson(response, error.status, apiError(error.code, error.message));
          else sendJson(response, 500, apiError('SCHEDULE_SAVE_FAILED', 'Não foi possível salvar a programação; nenhuma alteração foi mantida.'));
        }
        return;
      }

      if (pathname === '/api/admin/ai/generations' && request.method === 'POST') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok) { sendJson(response, 400, apiError('INVALID_JSON', 'O corpo deve ser um objeto JSON válido.')); return; }
        try {
          const input = validateGenerationRequest(db, body.value, aiConfig, { checkConfiguration:false, checkSchedule:false });
          if (generations.findByIdempotencyKey(input.idempotencyKey)) {
            const repeated = generations.createOrReuse(input);
            sendJson(response, 200, { generation: withoutBlockedVideos(repeated.generation, isBlocked) });
            return;
          }
          validateGenerationRequest(db, body.value, aiConfig);
          const created = generations.createOrReuse(input);
          if (!created.reused) generationRunner.start(created.generation.id);
          sendJson(response, created.reused ? 200 : 202, { generation:created.generation });
        } catch (error) {
          if (error instanceof GenerationError) sendJson(response, error.status, apiError(error.code, error.message));
          else sendJson(response, 500, apiError('INTERNAL_ERROR', 'Não foi possível iniciar a geração.'));
        }
        return;
      }

      const generationRoute = pathname.match(/^\/api\/admin\/ai\/generations\/([0-9a-f-]{36})$/i);
      if (generationRoute && request.method === 'GET') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        const generation = generations.findById(generationRoute[1]);
        if (!generation) { sendJson(response, 404, apiError('GENERATION_NOT_FOUND', 'Geração não encontrada.')); return; }
        sendJson(response, 200, { generation: withoutBlockedVideos(generation, isBlocked) });
        return;
      }

      if (pathname === '/api/admin/videos/resolve' && request.method === 'POST') {
        const session = getSession(request, sessions, now());
        if (!session) { sendJson(response, 401, apiError('AUTH_REQUIRED', 'Entre para acessar a administração.')); return; }
        if (!acceptsJson(request)) {
          sendJson(response, 403, apiError('REQUEST_REJECTED', 'Envie JSON pela mesma origem do servidor.'));
          return;
        }
        const body = await readJson(request);
        if (!body.ok) { sendJson(response, 400, apiError('INVALID_JSON', 'O corpo deve ser um objeto JSON válido.')); return; }
        if (!Array.isArray(body.value.urls) || body.value.urls.some(url => typeof url !== 'string')) {
          sendJson(response, 400, apiError('INVALID_URLS', 'Informe uma lista de URLs em texto.'));
          return;
        }
        const results = await Promise.all(body.value.urls.map(async url => {
          const videoId = extractYouTubeId(url);
          if (!videoId) return { url, ok: false, error: { code: 'INVALID_VIDEO_URL', message: 'URL do YouTube inválida ou não suportada.' } };
          try {
            if (isBlocked(videoId)) {
              throw Object.assign(new Error('VIDEO_NOT_EMBEDDABLE'), { code: 'VIDEO_NOT_EMBEDDABLE' });
            }
            const video = await metadata(videoId);
            if (!Number.isSafeInteger(video.durationSeconds) || video.durationSeconds <= 0) {
              throw Object.assign(new Error('VIDEO_DURATION_UNAVAILABLE'), { code: 'VIDEO_DURATION_UNAVAILABLE' });
            }
            if (video.isEmbeddable === false || isBlocked(videoId)) {
              throw Object.assign(new Error('VIDEO_NOT_EMBEDDABLE'), { code: 'VIDEO_NOT_EMBEDDABLE' });
            }
            return { url, videoId, ok: true, video };
          } catch (error) {
            const code = ['VIDEO_DURATION_UNAVAILABLE', 'VIDEO_NOT_EMBEDDABLE'].includes(error.code)
              ? error.code : error.code || 'YOUTUBE_UNAVAILABLE';
            return { url, videoId, ok: false, error: { code, message: videoErrorMessage(code) } };
          }
        }));
        sendJson(response, 200, { results });
        return;
      }

      sendJson(response, 404, apiError('NOT_FOUND', 'Rota da API não encontrada.'));
      return;
    }

    if (pathname === '/admin' && ['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(308, { Location: '/admin/', 'Cache-Control': 'no-store' });
      response.end();
      return;
    }
    if (pathname === '/admin/' || pathname.startsWith('/admin/')) {
      if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405); response.end(); return; }
      if (!fs.existsSync(adminRoot)) {
        response.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end('Painel ainda não compilado. Execute npm run build:admin.');
        return;
      }
      const adminPath = pathname === '/admin/' ? '/index.html' : pathname.slice('/admin'.length);
      let file = path.resolve(adminRoot, '.' + adminPath);
      if (!file.startsWith(adminRoot + path.sep)) { response.writeHead(403); response.end(); return; }
      if (!fs.existsSync(file) && !adminPath.startsWith('/assets/')) file = path.join(adminRoot, 'index.html');
      fs.stat(file, (error, stat) => {
        if (error || !stat.isFile()) { response.writeHead(404); response.end('Não encontrado'); return; }
        response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream',
          'Content-Length': stat.size, 'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
        if (request.method === 'HEAD') response.end();
        else fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
      });
      return;
    }

    if (!['GET','HEAD'].includes(request.method)) { response.writeHead(405); response.end(); return; }
    const file = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(root + path.sep)) { response.writeHead(403); response.end(); return; }
    fs.stat(file, (error, stat) => {
      if (error || !stat.isFile()) { response.writeHead(404); response.end('Não encontrado'); return; }
      response.writeHead(200, { 'Content-Type':types[path.extname(file)] || 'application/octet-stream',
        'Content-Length':stat.size, 'Cache-Control':'no-store', 'Referrer-Policy':'strict-origin-when-cross-origin' });
      if (request.method === 'HEAD') response.end();
      else fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
    });
    } catch {
      if (!response.headersSent) sendJson(response, 500, apiError('INTERNAL_ERROR', 'O servidor não conseguiu concluir a requisição.'));
      else response.destroy();
    }
  });

  // Dependências ficam no processo do servidor e nunca são incluídas nas respostas HTTP.
  server.ai = Object.freeze({ config: aiConfig, clients: aiClients, generations, runner:generationRunner });
  if (ownsDatabase) server.on('close', () => db.close());
  return server;
}

function apiError(code, message) { return { error: { code, message } }; }

function sendJson(response, status, body) {
  const json = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(json)
  });
  response.end(json);
}

function hasJsonContentType(request) {
  return /^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '');
}

function getCodespacesProxy(env) {
  const { CODESPACES, CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN } = env;
  const port = Number(env.TV_PORT || DEFAULT_PORT);
  if (CODESPACES !== 'true' || !CODESPACE_NAME || !GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN ||
      !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = `${CODESPACE_NAME}-${port}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
  return { host, publicOrigin: `https://${host}`, localOrigin: `http://localhost:${port}` };
}

function hasCompatibleOrigin(request, codespacesProxy) {
  const { origin, host, referer, 'sec-fetch-site': fetchSite } = request.headers;
  // The tunnel can rewrite or remove origin headers. A browser on a different
  // origin needs a CORS preflight to set this header, and write routes deny it.
  if (codespacesProxy && request.headers['x-sintonia-request'] === '1' &&
      (!fetchSite || fetchSite === 'same-origin')) return true;

  if (!origin || !host) return false;
  const protocol = request.socket.encrypted ? 'https:' : 'http:';
  if (origin === `${protocol}//${host}` || origin === codespacesProxy?.publicOrigin) return true;

  // Codespaces can rewrite Origin to localhost while preserving Host and Referer.
  if (!codespacesProxy || host !== codespacesProxy.host || origin !== codespacesProxy.localOrigin ||
      (fetchSite && fetchSite !== 'same-origin')) return false;
  return URL.parse(referer || '')?.origin === codespacesProxy.publicOrigin;
}

function readJson(request) {
  return new Promise(resolve => {
    let raw = '';
    let tooLarge = false;
    request.setEncoding('utf8');
    request.on('data', chunk => {
      raw += chunk;
      if (Buffer.byteLength(raw) > 1024 * 1024) tooLarge = true;
    });
    request.on('end', () => {
      if (tooLarge) { resolve({ ok: false }); return; }
      try {
        const value = JSON.parse(raw);
        resolve({ ok: value !== null && typeof value === 'object' && !Array.isArray(value), value });
      } catch { resolve({ ok: false }); }
    });
    request.on('error', () => resolve({ ok: false }));
  });
}

function getSessionEntry(request, sessions, timestamp) {
  const token = (request.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session || session.expiresAt <= timestamp) {
    sessions.delete(token);
    return null;
  }
  return { token, session };
}

function getSession(request, sessions, timestamp) {
  return getSessionEntry(request, sessions, timestamp)?.session || null;
}

function extractYouTubeId(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) return null;
  const host = url.hostname.toLowerCase();
  let id = null;
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(host)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else if (/^\/shorts\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) id = url.pathname.split('/')[2];
  } else if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = url.pathname.split('/').filter(Boolean)[0] || null;
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

function videoErrorMessage(code) {
  const messages = {
    METADATA_NOT_CONFIGURED: 'Configure uma chave da API do YouTube para consultar vídeos.',
    YOUTUBE_UNAVAILABLE: 'Não foi possível consultar os metadados do YouTube.',
    VIDEO_NOT_FOUND: 'O vídeo não foi encontrado ou não está acessível.',
    VIDEO_DURATION_UNAVAILABLE: 'O vídeo não tem uma duração conhecida e não pode entrar na programação.',
    VIDEO_NOT_EMBEDDABLE: 'O vídeo não permite reprodução incorporada.'
  };
  return messages[code] || 'Não foi possível resolver esta URL do YouTube.';
}

function withoutBlockedVideos(generation, isBlocked) {
  const result = generation.result;
  if (generation.status !== 'ready' || !Array.isArray(result?.videos)) return generation;
  const videos = result.videos.filter(video => !isBlocked(video.videoId));
  if (videos.length === result.videos.length) return generation;
  return {
    ...generation,
    result: {
      ...result,
      videos,
      videoIds: videos.map(video => video.videoId),
      items: [],
      baseDurationSeconds: videos.reduce((total, video) => total + video.durationSeconds, 0),
      totalDurationSeconds: null,
      adjustment: null,
      summary: { ...result.summary, selectedCount: videos.length },
      warnings: ['O YouTube bloqueou parte dos vídeos. Complete a lista antes de salvar.']
    }
  };
}

if (require.main === module) {
  try { process.loadEnvFile(path.resolve(__dirname, '../.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const port = Number(process.env.TV_PORT || DEFAULT_PORT);
  const server = createServer({ databasePath: process.env.SINTONIA_DATABASE_PATH || DEFAULT_DATABASE_PATH });
  server.on('error', error => { console.error('Não foi possível iniciar o servidor: ' + error.message); process.exitCode = 1; });
  server.listen(port, process.env.TV_HOST || '0.0.0.0', () => {
    console.log('Sintonia no computador: http://localhost:' + port + '/');
    const addresses = Object.values(os.networkInterfaces()).flat().filter(address => address.family === 'IPv4' && !address.internal);
    for (const address of addresses) console.log('Endereço para testar na TV: http://' + address.address + ':' + port + '/');
    console.log('Detalhes YouTube: ' + (process.env.YOUTUBE_API_KEY ? 'API configurada' : 'defina YOUTUBE_API_KEY em .env para descrição, data e visualizações'));
    console.log('Mantenha este terminal aberto. Encerre com Ctrl+C.');
  });
}

function readDeploymentRevision(filename) {
  let revision;
  try { revision = fs.readFileSync(filename, 'utf8').trim(); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('REVISION inválida.');
  return revision;
}

module.exports = { createServer, extractYouTubeId, readDeploymentRevision };
