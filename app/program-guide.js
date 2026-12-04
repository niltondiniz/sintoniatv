(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TVProgramGuide = factory();
}(this, function () {
  'use strict';

  var TIME_ZONE = 'America/Sao_Paulo';
  var dateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  });

  function create(options) {
    options = options || {};
    var fetcher = options.fetcher || fetch;
    var now = options.now || Date.now;
    var serverOffsetMs = 0;
    var schedules = Object.create(null);
    var pending = Object.create(null);

    function currentDate(timestamp) {
      return dateForInstant(Number(timestamp) + serverOffsetMs);
    }

    function loadSchedule(channelId, date, force) {
      var key = cacheKey(channelId, date);
      if (pending[key]) return pending[key];
      if (!force && schedules[key]) return Promise.resolve(schedules[key]);
      var controller = new AbortController();
      var timeout = setTimeout(function () { controller.abort(); }, 10000);
      pending[key] = fetcher('/api/channels/' + encodeURIComponent(channelId) + '/schedule?date=' + encodeURIComponent(date), { signal: controller.signal })
        .then(function (response) {
          if (!response.ok) return response.json().catch(function () { return {}; }).then(function (body) {
            var error = body.error || {};
            throw Object.assign(new Error(error.message || 'Não foi possível carregar a programação.'), { code: error.code || 'SCHEDULE_UNAVAILABLE', status: response.status });
          });
          return response.json();
        }).then(function (body) {
          var receivedAt = now();
          var serverNow = Date.parse(body.serverNow);
          if (!Number.isFinite(serverNow)) throw new Error('O servidor não enviou um horário válido.');
          serverOffsetMs = serverNow - receivedAt;
          body.clientReceivedAt = receivedAt;
          schedules[key] = body;
          return body;
        }).catch(function (error) {
          delete schedules[key];
          throw error;
        }).finally(function () { clearTimeout(timeout); delete pending[key]; });
      return pending[key];
    }

    function ensureWindow(channels, start, end) {
      if (!(end > start)) return null;
      var first = Number(start) + serverOffsetMs;
      var last = Number(end) - 1 + serverOffsetMs;
      var dates = dateRange(dateForInstant(first), dateForInstant(last));
      var requests = [];
      channels.forEach(function (channel) {
        dates.forEach(function (date) {
          var key = cacheKey(channel.id, date);
          if (!schedules[key] && !pending[key]) requests.push(loadSchedule(channel.id, date, false));
          else if (pending[key]) requests.push(pending[key]);
        });
      });
      return requests.length ? Promise.all(requests) : null;
    }

    function refreshDate(channels, date) {
      return Promise.all(channels.map(function (channel) {
        return loadSchedule(channel.id, date, true);
      }));
    }

    function refreshAfterBlock(channelId, date, videoId) {
      // Loads started before the report may still return the old schedule.
      return Promise.allSettled(Object.values(pending)).then(function () {
        var activeKey = cacheKey(channelId, date);
        var affected = Object.keys(schedules).filter(function (key) {
          return key !== activeKey && schedules[key].items.some(function (item) { return item.videoId === videoId; });
        });
        var refreshes = affected.map(function (key) {
          var schedule = schedules[key];
          return loadSchedule(schedule.channelId, schedule.requestedDate, true);
        });
        return Promise.all([loadSchedule(channelId, date, true), Promise.allSettled(refreshes)]);
      });
    }

    function hasSchedule(channelId, date) {
      return Boolean(schedules[cacheKey(channelId, date)]);
    }

    function getSchedule(channelId, date) {
      return schedules[cacheKey(channelId, date)] || null;
    }

    function resolve(channelId, timestamp) {
      var correctedNow = Number(timestamp) + serverOffsetMs;
      var date = dateForInstant(correctedNow);
      var data = schedules[cacheKey(channelId, date)];
      if (!data || data.offAir || !Array.isArray(data.items)) return null;
      var startOfDay = Date.parse(data.dayStart);
      if (!Number.isFinite(startOfDay)) return null;
      var second = Math.floor((correctedNow - startOfDay) / 1000);
      for (var index = 0; index < data.items.length; index++) {
        var item = data.items[index];
        if (second >= item.startSecond && second < item.endSecond) return makeSlot(channelId, data, item, index, correctedNow, serverOffsetMs);
      }
      return null;
    }

    function items(channelId, start, end) {
      if (!(end > start)) return [];
      var correctedStart = Number(start) + serverOffsetMs;
      var correctedEnd = Number(end) + serverOffsetMs;
      var dates = dateRange(dateForInstant(correctedStart), dateForInstant(correctedEnd - 1));
      var result = [];
      dates.forEach(function (date) {
        var data = schedules[cacheKey(channelId, date)];
        if (!data || data.offAir || !Array.isArray(data.items)) return;
        data.items.forEach(function (item, index) {
          var slot = makeSlot(channelId, data, item, index, correctedStart, serverOffsetMs);
          if (slot.end > start && slot.start < end) result.push(slot);
        });
      });
      return result;
    }

    return {
      currentDate: currentDate,
      dateForInstant: dateForInstant,
      loadSchedule: loadSchedule,
      ensureWindow: ensureWindow,
      refreshDate: refreshDate,
      refreshAfterBlock: refreshAfterBlock,
      hasSchedule: hasSchedule,
      getSchedule: getSchedule,
      resolve: resolve,
      items: items,
      serverOffset: function () { return serverOffsetMs; },
      clear: function () { schedules = Object.create(null); pending = Object.create(null); serverOffsetMs = 0; }
    };
  }

  function makeSlot(channelId, data, item, index, correctedNow, offsetMs) {
    var dayStart = Date.parse(data.dayStart);
    var start = dayStart + item.startSecond * 1000 - offsetMs;
    var end = dayStart + item.endSecond * 1000 - offsetMs;
    return {
      episode: {
        id: channelId + ':' + data.requestedDate + ':' + item.position,
        videoId: item.videoId,
        title: item.title || '',
        author: item.author || '',
        description: item.description || '',
        duration: item.sourceDurationSeconds,
        type: 'youtube',
        isRepeat: Boolean(item.isRepeat)
      },
      index: index,
      position: item.position,
      offset: Math.max(0, (correctedNow - (dayStart + item.startSecond * 1000)) / 1000),
      start: start,
      end: end,
      key: channelId + ':' + data.requestedDate + ':' + item.startSecond + ':' + item.endSecond + ':' + item.videoId
    };
  }

  function dateForInstant(timestamp) {
    var parts = dateFormatter.formatToParts(new Date(timestamp));
    var values = Object.create(null);
    parts.forEach(function (part) { values[part.type] = part.value; });
    return values.year + '-' + values.month + '-' + values.day;
  }

  function dateRange(first, last) {
    var dates = [], date = first, limit = 0;
    while (date <= last && limit < 4) {
      dates.push(date);
      date = addCivilDays(date, 1);
      limit++;
    }
    return dates;
  }

  function addCivilDays(date, amount) {
    var pieces = date.split('-').map(Number);
    var next = new Date(Date.UTC(pieces[0], pieces[1] - 1, pieces[2] + amount));
    return next.toISOString().slice(0, 10);
  }

  function cacheKey(channelId, date) { return channelId + '|' + date; }

  return { create: create, dateForInstant: dateForInstant, TIME_ZONE: TIME_ZONE };
}));
