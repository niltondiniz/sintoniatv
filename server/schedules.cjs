'use strict';

const crypto = require('node:crypto');
const { normalizeSchedule } = require('./schedule-normalization.cjs');
const { dayBounds, parseDate, TIME_ZONE } = require('./dates.cjs');
const { isEmbedBlocked } = require('./video-embed-blocks.cjs');

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

class ScheduleError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function saveSchedule(db, { channelId, date, videoIds, metadata, now = Date.now, generationId = null }) {
  try { parseDate(date); }
  catch { throw new ScheduleError(400, 'INVALID_DATE', 'Informe uma data válida no formato YYYY-MM-DD.'); }
  if (!Array.isArray(videoIds) || videoIds.some(id => typeof id !== 'string' || !VIDEO_ID.test(id))) {
    throw new ScheduleError(400, 'INVALID_VIDEO_IDS', 'A lista de IDs de vídeo é inválida.');
  }
  const channel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!channel) throw new ScheduleError(404, 'CHANNEL_NOT_FOUND', 'Canal não encontrado.');
  rejectBlockedVideos(db, videoIds, now());
  if (generationId !== null) {
    if (typeof generationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(generationId)) {
      throw new ScheduleError(400, 'INVALID_GENERATION_ID', 'A geração associada é inválida.');
    }
    const generation = db.prepare(`SELECT id FROM ai_generations
      WHERE id = ? AND channel_id = ? AND date = ? AND status = 'ready' AND (schedule_id IS NULL OR schedule_id = '')`)
      .get(generationId, channelId, date);
    if (!generation) throw new ScheduleError(409, 'GENERATION_NOT_READY', 'A sugestão não está pronta para ser salva nesta data.');
  }

  let verified;
  try {
    let values;
    try {
      if (typeof metadata.getMany === 'function') {
        values = await metadata.getMany(videoIds);
      } else {
        values = await Promise.all(videoIds.map(videoId => metadata(videoId)));
      }
    } catch (error) {
      const code = error.code || 'YOUTUBE_UNAVAILABLE';
      const message = code === 'METADATA_NOT_CONFIGURED'
        ? 'Configure uma chave da API do YouTube para salvar a programação.'
        : code === 'VIDEO_NOT_FOUND'
          ? 'Um dos vídeos não foi encontrado ou não está acessível.'
          : 'Não foi possível confirmar os metadados de todos os vídeos.';
      throw new ScheduleError(error.status || 502, code, message);
    }
    const byId = new Map(values.map(value => [value.videoId, value]));
    verified = videoIds.map(videoId => {
      const value = byId.get(videoId);
      if (!value) {
        throw new ScheduleError(404, 'VIDEO_NOT_FOUND', 'Um dos vídeos não foi encontrado ou não está acessível.');
      }
      if (!Number.isSafeInteger(value.durationSeconds) || value.durationSeconds <= 0) {
        throw new ScheduleError(422, 'VIDEO_DURATION_UNAVAILABLE', 'Todos os vídeos precisam ter duração conhecida.');
      }
      if (value.isEmbeddable === false) {
        throw new ScheduleError(422, 'VIDEO_NOT_EMBEDDABLE', 'Todos os vídeos precisam permitir reprodução incorporada.');
      }
      return {
        videoId,
        title: value.title || '',
        author: value.channelTitle || '',
        description: value.description || '',
        durationSeconds: value.durationSeconds,
        checkedAt: value.fetchedAt || new Date(now()).toISOString()
      };
    });
  } catch (error) {
    if (error instanceof ScheduleError) throw error;
    throw new ScheduleError(502, 'YOUTUBE_UNAVAILABLE', 'Não foi possível confirmar os metadados dos vídeos.');
  }

  let normalized;
  try { normalized = normalizeSchedule(verified); }
  catch (error) {
    throw new ScheduleError(422, 'INVALID_SCHEDULE_DURATION', error.message);
  }

  const schedule = {
    id: crypto.randomUUID(), channelId, date,
    baseDurationSeconds: normalized.baseDurationSeconds,
    createdAt: new Date(now()).toISOString(),
    isDemo: false,
    items: normalized.items
  };

  db.exec('BEGIN IMMEDIATE');
  try {
    rejectBlockedVideos(db, videoIds, now());
    const putVideo = db.prepare(`INSERT INTO videos (id, title, author, description, duration_seconds, checked_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, author = excluded.author,
        description = excluded.description, duration_seconds = excluded.duration_seconds, checked_at = excluded.checked_at`);
    for (const video of verified) {
      putVideo.run(video.videoId, video.title, video.author, video.description, video.durationSeconds, video.checkedAt);
    }
    db.prepare(`INSERT INTO schedules (id, channel_id, date, base_duration_seconds, created_at, is_demo)
      VALUES (?, ?, ?, ?, ?, 0)`)
      .run(schedule.id, schedule.channelId, schedule.date, schedule.baseDurationSeconds, schedule.createdAt);
    const addItem = db.prepare(`INSERT INTO schedule_items
      (schedule_id, position, video_id, title, author, description, source_duration_seconds, start_second, end_second, is_repeat)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const item of schedule.items) {
      addItem.run(schedule.id, item.position, item.videoId, item.title, item.author, item.description,
        item.sourceDurationSeconds, item.startSecond, item.endSecond, item.isRepeat ? 1 : 0);
    }
    if (generationId) {
      const associated = db.prepare(`UPDATE ai_generations SET schedule_id = ?
        WHERE id = ? AND channel_id = ? AND date = ? AND status = 'ready' AND schedule_id IS NULL`)
        .run(schedule.id, generationId, channelId, date);
      if (Number(associated.changes) !== 1) {
        throw new ScheduleError(409, 'GENERATION_NOT_READY', 'A sugestão foi alterada ou já está associada a outra grade.');
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    if (error instanceof ScheduleError) throw error;
    if (isScheduleConflict(error)) {
      throw new ScheduleError(409, 'SCHEDULE_ALREADY_EXISTS', 'Já existe uma programação salva para esse canal e essa data.');
    }
    throw error;
  }
  return schedule;
}

function getEffectiveSchedule(db, { channelId, date, now = Date.now }) {
  let bounds;
  try { bounds = dayBounds(date); }
  catch { throw new ScheduleError(400, 'INVALID_DATE', 'Informe uma data válida no formato YYYY-MM-DD.'); }
  const channel = db.prepare('SELECT id FROM channels WHERE id = ?').get(channelId);
  if (!channel) throw new ScheduleError(404, 'CHANNEL_NOT_FOUND', 'Canal não encontrado.');

  const timestamp = now();
  const serverNow = new Date(timestamp).toISOString();
  const saved = db.prepare(`SELECT id, date, base_duration_seconds, is_demo
    FROM schedules WHERE channel_id = ? AND date <= ? ORDER BY date DESC LIMIT 1`).get(channelId, date);
  const common = {
    channelId,
    requestedDate: date,
    timeZone: TIME_ZONE,
    dayStart: bounds.dayStart,
    dayEnd: bounds.dayEnd,
    serverNow
  };
  if (!saved) return { ...common, sourceDate: null, isFallback: false, offAir: true, isDemo: false, items: [] };

  const rows = db.prepare(`SELECT item.*, block.video_id IS NOT NULL AS embed_blocked
    FROM schedule_items AS item LEFT JOIN video_embed_blocks AS block
      ON block.video_id = item.video_id AND block.expires_at > ?
    WHERE item.schedule_id = ? ORDER BY item.position ASC`).all(timestamp, saved.id);
  const effectiveRows = replaceBlockedSlots(rows);
  return {
    ...common,
    sourceDate: saved.date,
    isFallback: saved.date !== date,
    offAir: effectiveRows.length === 0,
    ...(rows.length && !effectiveRows.length ? { offAirReason: 'VIDEO_NOT_EMBEDDABLE' } : {}),
    isDemo: saved.is_demo === 1,
    baseDurationSeconds: saved.base_duration_seconds,
    items: effectiveRows.map((row, position) => ({
      position,
      videoId: row.video_id,
      title: row.title,
      author: row.author,
      description: row.description,
      sourceDurationSeconds: row.source_duration_seconds,
      startSecond: row.start_second,
      endSecond: row.end_second,
      isRepeat: row.is_repeat === 1
    }))
  };
}

function rejectBlockedVideos(db, videoIds, timestamp) {
  const blocked = videoIds.find(videoId => isEmbedBlocked(db, videoId, timestamp));
  if (blocked) {
    throw new ScheduleError(422, 'VIDEO_NOT_EMBEDDABLE', `O YouTube bloqueou o vídeo ${blocked} no player. Remova-o da grade.`);
  }
}

function replaceBlockedSlots(rows) {
  if (!rows.some(row => row.embed_blocked)) return rows;
  let replacement = null;
  for (const row of rows) {
    if (!row.embed_blocked && (!replacement || row.source_duration_seconds > replacement.source_duration_seconds)) {
      replacement = row;
    }
  }
  if (!replacement) return [];

  // Reaproveita uma atração do canal sem mudar o horário dos outros programas.
  return rows.flatMap(row => {
    if (!row.embed_blocked) return [row];
    const slots = [];
    for (let start = row.start_second; start < row.end_second; start += replacement.source_duration_seconds) {
      slots.push({
        ...replacement,
        start_second: start,
        end_second: Math.min(row.end_second, start + replacement.source_duration_seconds),
        is_repeat: 1
      });
    }
    return slots;
  });
}

function isScheduleConflict(error) {
  return String(error.message).includes('UNIQUE constraint failed: schedules.channel_id, schedules.date');
}

module.exports = { saveSchedule, getEffectiveSchedule, ScheduleError };
