'use strict';

const DEFAULTS = Object.freeze({
  AI_MAX_SEARCH_REQUESTS: 8,
  AI_MAX_CANDIDATES: 400,
  AI_JOB_TIMEOUT_SECONDS: 180
});

function createAIConfig(env = process.env) {
  const configurationErrors = [];
  const limits = {};
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    const raw = env[name];
    if (raw === undefined || raw === '') {
      limits[name] = fallback;
      continue;
    }
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value <= 0) {
      configurationErrors.push(name);
      limits[name] = fallback;
    } else limits[name] = value;
  }

  const youtubeApiKey = stringValue(env.YOUTUBE_API_KEY);
  return Object.freeze({
    youtubeApiKey,
    limits: Object.freeze(limits),
    configurationErrors: Object.freeze(configurationErrors),
    youtubeConfigured: Boolean(youtubeApiKey),
    integrationsConfigured: Boolean(youtubeApiKey && configurationErrors.length === 0)
  });
}

function stringValue(value) { return typeof value === 'string' ? value.trim() : ''; }

module.exports = { createAIConfig, DEFAULTS };
