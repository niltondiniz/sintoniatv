'use strict';

const { GenerationError } = require('./generations.cjs');
const { collectYouTubeCandidates } = require('./youtube-candidates.cjs');
const { selectSchedule } = require('./schedule-selection.cjs');
const { buildYouTubeSearchPlan } = require('./youtube-search-plan.cjs');

const ENGINE = 'YouTube Data API v3 + seleção Node.js';

function createGenerationRunner({ repository, clients, config, now = Date.now, isBlocked } = {}) {
  if (!repository || !clients || !config) throw new TypeError('generation runner dependencies are required');
  const run = async id => {
    const generation = repository.start(id);
    const started = now();
    const deadline = started + config.limits.AI_JOB_TIMEOUT_SECONDS * 1000;
    const usage = {
      youtube:{ searchRequests:0, videoListRequests:0, candidatesFound:0, candidatesVerified:0, candidatesApproved:0, candidatesRejected:0 },
      durationMs:0, reason:null
    };
    let constraints = {};
    try {
      const plan = buildYouTubeSearchPlan(generation.prompt, { languageCode:generation.languageCode });
      constraints = { ...plan.constraints, query:plan.queries[0].query };
      repository.setStage(id, 'searching', { constraints, usage, model:ENGINE });

      const found = await withTimeout(collectYouTubeCandidates(clients.youtube, {
        queries:plan.queries, constraints:plan.constraints, limits:config.limits, isBlocked
      }), remaining(deadline, now()));
      usage.youtube = found.usage;
      if (!found.candidates.length) {
        throw new GenerationError(422, 'INSUFFICIENT_CANDIDATES', 'O YouTube não retornou vídeos disponíveis com duração compatível. Ajuste o prompt ou tente outra busca.');
      }

      repository.setStage(id, 'scheduling', { constraints, usage, model:ENGINE });
      const selected = selectSchedule(found.candidates, { constraints:plan.constraints });
      selected.warnings = [...plan.warnings, ...selected.warnings];
      usage.durationMs = Math.max(0, now() - started);
      usage.reason = 'ready';
      repository.complete(id, {
        constraints,
        result:{
          ...selected,
          query:plan.queries[0].query,
          videoIds:selected.videos.map(video=>video.videoId),
          usage:{ youtube:usage.youtube, durationMs:usage.durationMs }
        },
        model:ENGINE,
        usage
      });
    } catch (error) {
      if (error.usage && typeof error.usage === 'object') usage.youtube = error.usage;
      usage.durationMs = Math.max(0, now() - started);
      usage.reason = error.code || 'GENERATION_FAILED';
      const current = repository.findById(id);
      if (current && current.status === 'running') {
        repository.fail(id, error.code || 'GENERATION_FAILED', error.message, { usage, model:ENGINE });
      }
    }
  };

  return Object.freeze({
    start(id) {
      // The queued row is committed before work starts; a restart never repeats a paid search.
      setImmediate(() => run(id).catch(() => {}));
    },
    run
  });
}

function withTimeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new GenerationError(504, 'AI_JOB_TIMEOUT', 'A busca excedeu o tempo limite configurado.')), timeoutMs);
      timer.unref?.();
    })
  ]).finally(() => clearTimeout(timer));
}

function remaining(deadline, timestamp) {
  const value = deadline - timestamp;
  if (value <= 0) throw new GenerationError(504, 'AI_JOB_TIMEOUT', 'A busca excedeu o tempo limite configurado.');
  return value;
}

module.exports = { createGenerationRunner, withTimeout, ENGINE };
