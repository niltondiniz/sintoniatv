'use strict';

const CONTRACTS = Object.freeze({
  youtube: ['searchVideos', 'getVideos']
});

function createAIClients(clients = {}) {
  return Object.freeze({ youtube: adaptClient('YouTube', clients.youtube, CONTRACTS.youtube) });
}

function adaptClient(name, client, methods) {
  if (client === undefined || client === null) return null;
  if (typeof client !== 'object') throw new TypeError(`${name} client must be an object`);
  const adapter = {};
  for (const method of methods) {
    if (typeof client[method] !== 'function') throw new TypeError(`${name} client must implement ${method}()`);
    adapter[method] = (...args) => client[method](...args);
  }
  if (name === 'YouTube' && typeof client.resolveChannelHandle === 'function') {
    adapter.resolveChannelHandle = (...args) => client.resolveChannelHandle(...args);
  }
  return Object.freeze(adapter);
}

module.exports = { createAIClients, CONTRACTS };
