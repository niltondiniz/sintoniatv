'use strict';

const crypto = require('node:crypto');

const STATUSES = Object.freeze(['queued', 'running', 'ready', 'failed', 'interrupted']);
const STAGES = Object.freeze(['searching', 'scheduling']);
const TRANSITIONS = Object.freeze({
  queued: ['running', 'failed', 'interrupted'],
  running: ['ready', 'failed', 'interrupted'],
  ready: [], failed: [], interrupted: []
});

class GenerationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

class GenerationRepository {
  constructor(db, { now = Date.now } = {}) {
    this.db = db;
    this.now = now;
  }

  findById(id) {
    return mapRow(this.db.prepare('SELECT * FROM ai_generations WHERE id = ?').get(id));
  }

  findByIdempotencyKey(key) {
    return mapRow(this.db.prepare('SELECT * FROM ai_generations WHERE idempotency_key = ?').get(key));
  }

  createOrReuse(input) {
    const requestHash = hashRequest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.findByIdempotencyKey(input.idempotencyKey);
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new GenerationError(409, 'IDEMPOTENCY_KEY_CONFLICT', 'A chave de idempotência já foi usada com outro conteúdo.');
        }
        this.db.exec('COMMIT');
        return { generation: existing, reused: true };
      }

      const channel = this.db.prepare('SELECT id FROM channels WHERE id = ?').get(input.channelId);
      if (!channel) throw new GenerationError(404, 'CHANNEL_NOT_FOUND', 'Canal não encontrado.');
      const schedule = this.db.prepare('SELECT id FROM schedules WHERE channel_id = ? AND date = ?').get(input.channelId, input.date);
      if (schedule) throw new GenerationError(409, 'SCHEDULE_ALREADY_EXISTS', 'Já existe uma programação salva para esse canal e essa data.');
      const active = this.db.prepare("SELECT id FROM ai_generations WHERE status IN ('queued', 'running') LIMIT 1").get();
      if (active) throw new GenerationError(409, 'AI_GENERATION_ACTIVE', 'Já existe uma geração em andamento. Aguarde sua conclusão.');

      const id = crypto.randomUUID();
      const createdAt = new Date(this.now()).toISOString();
      this.db.prepare(`INSERT INTO ai_generations
        (id, channel_id, date, prompt, request_hash, status, idempotency_key, created_at, language_code, search_filters_json)
        VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
        .run(id, input.channelId, input.date, input.prompt, requestHash, input.idempotencyKey, createdAt, input.languageCode || null, jsonField(input.searchFilters));
      const generation = this.findById(id);
      this.db.exec('COMMIT');
      return { generation, reused: false };
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      if (String(error.message).includes('ai_generations_single_active_idx')) {
        throw new GenerationError(409, 'AI_GENERATION_ACTIVE', 'Já existe uma geração em andamento. Aguarde sua conclusão.');
      }
      throw error;
    }
  }

  start(id) {
    return this.transition(id, 'running', { stage: 'searching' });
  }

  setStage(id, stage, { constraints, usage, model } = {}) {
    if (!STAGES.includes(stage)) throw new GenerationError(400, 'INVALID_GENERATION_STAGE', 'Etapa de geração inválida.');
    const generation = this.findById(id);
    if (!generation) throw new GenerationError(404, 'GENERATION_NOT_FOUND', 'Geração não encontrada.');
    if (generation.status !== 'running') throw new GenerationError(409, 'INVALID_GENERATION_STATE', 'A geração não está em execução.');
    const values = { stage };
    if (constraints !== undefined) values.constraintsJson = jsonField(constraints);
    if (usage !== undefined) values.usageJson = jsonField(usage);
    if (model !== undefined) values.model = optionalText(model, 200);
    const assignments = Object.keys(values).map(key => `${COLUMN_NAMES[key]} = ?`).join(', ');
    this.db.prepare(`UPDATE ai_generations SET ${assignments} WHERE id = ?`).run(...Object.values(values), id);
    return this.findById(id);
  }

  complete(id, { constraints, result, model, usage } = {}) {
    return this.transition(id, 'ready', {
      constraintsJson: jsonField(constraints), resultJson: jsonField(result),
      model: optionalText(model, 200), usageJson: jsonField(usage), stage: 'scheduling'
    });
  }

  fail(id, code, message, { usage, model } = {}) {
    return this.transition(id, 'failed', {
      errorCode: safeCode(code), errorMessage: optionalText(message, 500) || 'Não foi possível gerar uma sugestão.',
      ...(usage ? { usageJson:jsonField(usage) } : {}), ...(model ? { model:optionalText(model, 200) } : {})
    });
  }

  interruptActive() {
    const finishedAt = new Date(this.now()).toISOString();
    const result = this.db.prepare(`UPDATE ai_generations SET status = 'interrupted', finished_at = ?,
      error_code = 'SERVER_RESTARTED', error_message = 'A geração foi interrompida quando o servidor reiniciou.'
      WHERE status IN ('queued', 'running')`).run(finishedAt);
    return Number(result.changes);
  }

  associateSchedule(id, scheduleId) {
    const generation = this.findById(id);
    if (!generation) throw new GenerationError(404, 'GENERATION_NOT_FOUND', 'Geração não encontrada.');
    if (generation.status !== 'ready') throw new GenerationError(409, 'INVALID_GENERATION_STATE', 'Somente uma sugestão pronta pode ser associada a uma programação.');
    if (generation.scheduleId && generation.scheduleId !== scheduleId) {
      throw new GenerationError(409, 'SCHEDULE_ALREADY_ASSOCIATED', 'A geração já está associada a outra programação.');
    }
    this.db.prepare('UPDATE ai_generations SET schedule_id = ? WHERE id = ?').run(scheduleId, id);
    return this.findById(id);
  }

  transition(id, status, fields = {}) {
    const generation = this.findById(id);
    if (!generation) throw new GenerationError(404, 'GENERATION_NOT_FOUND', 'Geração não encontrada.');
    if (!TRANSITIONS[generation.status]?.includes(status)) {
      throw new GenerationError(409, 'INVALID_GENERATION_STATE', `Não é possível mudar a geração de ${generation.status} para ${status}.`);
    }
    const now = new Date(this.now()).toISOString();
    const values = { ...fields, status };
    if (status === 'running') { values.startedAt = now; values.finishedAt = null; }
    if (['ready', 'failed', 'interrupted'].includes(status)) values.finishedAt = now;
    const assignments = Object.keys(values).map(key => `${COLUMN_NAMES[key]} = ?`).join(', ');
    this.db.prepare(`UPDATE ai_generations SET ${assignments} WHERE id = ?`).run(...Object.entries(values).map(([key, value]) => value), id);
    return this.findById(id);
  }
}

function hashRequest(input) {
  const request = [input.channelId, input.date, input.prompt];
  if (input.languageCode) request.push(input.languageCode);
  if (input.searchFilters && Object.keys(input.searchFilters).length) request.push(input.searchFilters);
  return crypto.createHash('sha256').update(JSON.stringify(request)).digest('hex');
}

const COLUMN_NAMES = Object.freeze({
  constraintsJson: 'constraints_json', resultJson: 'result_json', model: 'model', usageJson: 'usage_json',
  errorCode: 'error_code', errorMessage: 'error_message', status: 'status', stage: 'stage',
  startedAt: 'started_at', finishedAt: 'finished_at'
});

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id, channelId: row.channel_id, date: row.date, prompt: row.prompt, languageCode:row.language_code || null,
    searchFilters:parseJson(row.search_filters_json) || {},
    requestHash: row.request_hash, constraints: parseJson(row.constraints_json), status: row.status,
    stage: row.stage, result: parseJson(row.result_json), model: row.model,
    usage: parseJson(row.usage_json), errorCode: row.error_code, errorMessage: row.error_message,
    idempotencyKey: row.idempotency_key, scheduleId: row.schedule_id,
    createdAt: row.created_at, startedAt: row.started_at, finishedAt: row.finished_at
  };
}

function parseJson(value) {
  if (value === null || value === undefined) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function jsonField(value) {
  if (value === undefined || value === null) return null;
  try { return JSON.stringify(value); }
  catch { throw new GenerationError(400, 'INVALID_GENERATION_DATA', 'Os dados da geração não podem ser serializados.'); }
}

function optionalText(value, maxLength) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new GenerationError(400, 'INVALID_GENERATION_DATA', 'Campo textual inválido.');
  return value.slice(0, maxLength);
}

function safeCode(value) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,80}$/.test(value) ? value : 'GENERATION_FAILED';
}

module.exports = { GenerationRepository, GenerationError, STATUSES, STAGES };
