(function () {
  'use strict';
  var config = window.TV_CONFIG, Core = window.TVCore, ProgramGuide = window.TVProgramGuide;
  var isTv = Boolean(window.webOS || window.PalmSystem || /webOS|Web0S/i.test(navigator.userAgent));
  document.body.classList.toggle('tv-env', isTv);
  document.body.setAttribute('data-mobile-tab', 'channels');
  var channels = [], activeChannel = null, activeSlot = null, focusedChannelId = null;
  var epgPage = 0, epgRequest = 0, epgTimer = null, noticeTimer = null;
  var colorPress = { yellow: null, green: null };
  var program = ProgramGuide.create();
  var selectedCategory = storageRead('sintonia.category') || 'Todos', guideOffset = 0, guideStart = 0;
  var guideStep = 600000, guideSpan = guideStep * 3, guideResize = 0;
  var categoryCursor = 0;
  var paused = false, timeshift = false, lastFocus = null, dialogFocus = null, lastGuideKey = '';
  var numberBuffer = '', numberBufferTimer = null, channelInfoTimer = null, channelInfoChannelId = null;
  var captionsEnabled = storageRead('sintonia.captions') === 'true';
  var favorites = null, favoritesOnly = storageRead('sintonia.favoritesOnly') === 'true';
  var activeScheduleDate = '', lastObservedDate = '', channelLoadKey = '', channelLoadToken = 0, refreshInFlight = false, initializing = false;
  var retryAction = null;
  var replacingSlot = null;
  var settings = document.getElementById('settings'), exitDialog = document.getElementById('exit-dialog');
  var detailsDialog = document.getElementById('video-details'), detailsRequest = 0, detailsAbort = null;
  var detailsReturnToWatch = false;
  var playbackState = 'loading';
  var icon = window.TVIcons.icon, lastAudioKey = '', lastAudibleVolume = 100;
  function el(id) { return document.getElementById(id); }
  function text(id, value) { el(id).textContent = value; }
  function storageRead(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function storageWrite(key, value) { try { localStorage.setItem(key, value); } catch (e) {} }
  function compactLayout() { return window.matchMedia('(max-width:899px)').matches; }
  function time(value) { return new Intl.DateTimeFormat('pt-BR', { timeZone: ProgramGuide.TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value)); }
  function mmss(value) { value = Math.max(0, Math.floor(value)); return Math.floor(value / 60) + ':' + ('0' + value % 60).slice(-2); }
  function updateClock() { text('clock', time(Date.now())); }
  var storedIdle = storageRead('sintonia.idleMs');
  var idleMs = storedIdle !== null && /^(0|10000|20000|30000|60000)$/.test(storedIdle) ? Number(storedIdle) : config.idleMs;
  var view = new Core.ViewMode({ idleMs: idleMs, onChange: function (mode) {
    if (mode === 'watch') {
      lastFocus = document.activeElement;
      if (lastFocus && lastFocus.blur) lastFocus.blur();
      document.body.classList.add('watch-mode');
    } else {
      document.body.classList.remove('watch-mode');
      if (lastFocus && document.documentElement.contains(lastFocus)) lastFocus.focus();
      else focusSelectedChannel();
    }
  }});
  function message(title, detail, retry, handler) {
    el('player-message').hidden = false;
    text('player-message-title', title); text('player-message-detail', detail);
    el('retry-button').hidden = !retry;
    retryAction = retry ? (handler || function () { if (activeChannel) tune(activeChannel, true); else initialize(); }) : null;
  }
  var player = new window.TVPlayer(el('media-host'), {
    state: function (state) {
      playbackState = state === 'ready' && player.playing ? 'playing' : state;
      view.setPlaying(state === 'playing');
      if (state === 'playing') {
        el('player-message').hidden = true; paused = false; updatePlayButton();
      } else if (state === 'paused') { paused = true; updatePlayButton(); }
      else if (state === 'loading') { el('media-host').hidden = true; message('Sintonizando ' + (activeChannel ? activeChannel.name : 'canal'), 'Carregando o player do YouTube…', false); }
      else if (state === 'embedded') { el('media-host').hidden = false; el('player-message').hidden = true; }
      else if (state === 'ready') {
        /* A API pode emitir PLAYING antes de onReady. */
        if (player.playing) { view.setPlaying(true); el('player-message').hidden = true; }
        else { el('player-message').hidden = true; text('channel-description', 'Selecione Reproduzir para ativar o vídeo e o som.'); }
      } else if (state === 'autoplay-blocked') { el('player-message').hidden = true; text('channel-description', 'Selecione Reproduzir para ativar o vídeo e o som.'); }
      if (activeSlot) updatePanel();
    },
    error: function (detail, code, slot) {
      if ((code === 101 || code === 150) && slot && activeSlot === slot) {
        replaceBlockedVideo(slot, code, detail);
        return;
      }
      playbackState = 'error';
      view.setPlaying(false); view.guide();
      el('media-host').hidden = true;
      message('Não foi possível sintonizar', detail, true);
    },
    ended: advanceAfterEnded
  });
  function replaceBlockedVideo(slot, code, detail) {
    var channel = activeChannel;
    replacingSlot = slot;
    player.dispose();
    playbackState = 'loading';
    view.setPlaying(false);
    view.guide();
    el('media-host').hidden = true;
    message('Atualizando a programação', 'O YouTube bloqueou este vídeo. Buscando outra atração do canal…', false);
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 10000);
    fetch('/api/videos/' + encodeURIComponent(slot.episode.videoId) + '/embed-block', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Sintonia-Request': '1' },
      body: JSON.stringify({ code: code }),
      signal: controller.signal
    }).then(function (response) {
      if (!response.ok) throw new Error('VIDEO_BLOCK_NOT_SAVED');
      return program.refreshAfterBlock(channel.id, program.currentDate(Date.now()), slot.episode.videoId);
    }).then(function () {
      if (replacingSlot === slot) replacingSlot = null;
      if (activeChannel === channel && activeSlot === slot) tune(channel, true);
      else drawGuide();
    }).catch(function () {
      if (replacingSlot === slot) replacingSlot = null;
      if (activeChannel !== channel || activeSlot !== slot) return;
      playbackState = 'error';
      message('Não foi possível atualizar a programação', detail, true, function () {
        replaceBlockedVideo(slot, code, detail);
      });
    }).finally(function () { clearTimeout(timeout); });
  }
  function updatePlayButton() {
    var playing = player.playing;
    var blocked = player.autoplayFailed;
    el('play-button').innerHTML = icon(playing ? 'pause' : 'play');
    el('play-button').setAttribute('aria-label', playing ? 'Pausar reprodução' : blocked ? 'Iniciar vídeo com som' : 'Iniciar reprodução');
    el('play-button').title = playing ? 'Pausar reprodução' : blocked ? 'Iniciar com som — pressione OK' : 'Iniciar reprodução';
  }
  function applyTheme(theme) {
    theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', theme);
    storageWrite('sintonia.theme', theme);
    el('theme-select').value = theme;
    var themeButton = el('theme-button');
    themeButton.textContent = theme === 'dark' ? '☼' : '☾';
    themeButton.setAttribute('aria-label', theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro');
    themeButton.title = themeButton.getAttribute('aria-label');
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#080e1a' : '#edf2f7';
  }
  function applyFont(size) {
    if (['small', 'normal', 'large', 'extra-large'].indexOf(size) < 0) size = 'normal';
    document.documentElement.setAttribute('data-font', size); storageWrite('sintonia.font', size);
    el('font-select').value = size;
  }
  function updateAudioUI() {
    var audio = player.audio(), effective = audio.muted ? 0 : audio.volume;
    if (audio.volume > 0) lastAudibleVolume = audio.volume;
    text('volume-value', effective + '%');
    var key = audio.volume + ':' + audio.muted;
    if (key !== lastAudioKey) {
      el('mute-button').innerHTML = icon(effective === 0 ? 'muted' : effective <= 35 ? 'quiet' : 'volume');
      el('mute-button').setAttribute('aria-label', effective === 0 ? 'Ativar som do vídeo' : 'Silenciar vídeo');
      el('mute-button').setAttribute('aria-pressed', String(audio.muted || audio.volume === 0));
      el('mute-button').title = (effective === 0 ? 'Ativar som' : 'Silenciar') + ' · M';
      storageWrite('sintonia.volume', String(audio.volume)); storageWrite('sintonia.muted', String(audio.muted));
      storageWrite('sintonia.lastAudibleVolume', String(lastAudibleVolume));
      lastAudioKey = key;
    }
  }
  function setAudioVolume(value) {
    player.setVolume(value); player.setMuted(Number(value) <= 0); updateAudioUI();
  }
  function toggleMute() {
    var audio = player.audio();
    if (audio.muted || audio.volume === 0) {
      if (audio.volume === 0) player.setVolume(lastAudibleVolume || 50);
      player.setMuted(false);
    } else player.setMuted(true);
    updateAudioUI();
  }
  function normalizeChannel(channel) {
    return {
      id: String(channel.id), number: String(channel.number), name: String(channel.name || 'Canal'),
      description: typeof channel.description === 'string' ? channel.description : '',
      category: channel.category || 'Geral', mark: channel.mark || String(channel.name || 'TV').slice(0, 2).toUpperCase(),
      color: channel.color || '#3464f4', episodes: []
    };
  }
  function updateLiveStatus(offset) {
    var live = activeChannel ? program.resolve(activeChannel.id, Date.now()) : null;
    var atLive = Boolean(player.playing && !paused && !timeshift && activeSlot && live && activeSlot.key === live.key && Math.abs(offset - live.offset) <= 8);
    var status = !activeSlot ? 'error' : player.autoplayFailed ? 'waiting' : paused ? 'paused' : playbackState === 'error' ? 'error' : !player.playing ? 'loading' : atLive ? 'live' : 'behind';
    el('playback-status').setAttribute('data-state', status);
    text('playback-status-label', { waiting: 'INICIAR', paused: 'PAUSADO', error: activeSlot ? 'INDISPONÍVEL' : 'FORA DO AR', loading: 'CONECTANDO', live: 'AO VIVO', behind: 'FORA DO AO VIVO' }[status]);
    el('playback-status').setAttribute('data-at-live', String(atLive));
    el('playback-status').setAttribute('aria-pressed', String(atLive));
    el('playback-status').setAttribute('aria-label', !activeSlot ? 'Canal sem programação' : atLive ? 'Você está ao vivo' : 'Voltar ao ponto ao vivo');
    el('playback-status').title = !activeSlot ? 'Este canal não tem programação disponível' : atLive ? 'Você está no ponto ao vivo da grade' : 'Voltar ao ponto ao vivo da grade';
  }
  function showNoChannels() {
    channels = []; activeChannel = null; activeSlot = null; activeScheduleDate = '';
    favorites = window.TVFavorites.createStore({ read: storageRead, write: storageWrite, channelIds: [] });
    favoritesOnly = storageRead('sintonia.favoritesOnly') === 'true';
    selectedCategory = 'Todos'; drawCategories(); drawGuide();
    el('media-host').hidden = true;
    message('Nenhum canal cadastrado', 'Cadastre canais no painel administrativo para iniciar a programação.', true, initialize);
  }
  function showBackendError(error) {
    initializing = false; refreshInFlight = false;
    view.setPlaying(false); view.guide(); player.pause(); paused = false;
    activeSlot = null; playbackState = 'error'; el('media-host').hidden = true;
    message('Programação indisponível', error && error.message ? error.message : 'Não foi possível acessar o servidor da Sintonia.', true, function () {
      if (channels.length) refreshSchedules(true); else initialize();
    });
    if (activeChannel) {
      text('channel-number', 'Canal ' + activeChannel.number); text('channel-name', activeChannel.name); text('watching-channel', activeChannel.name);
      text('channel-description', 'Conecte-se ao servidor para carregar a grade.');
    }
    updateLiveStatus(0);
  }
  function initialize() {
    if (initializing) return;
    initializing = true;
    fetch('/api/channels').then(function (response) {
      if (!response.ok) throw new Error('Não foi possível carregar os canais do servidor.');
      return response.json();
    }).then(function (body) {
      var received = Array.isArray(body.channels) ? body.channels.map(normalizeChannel).filter(function (channel) { return channel.id && channel.name; }) : [];
      if (!received.length) { initializing = false; showNoChannels(); return null; }
      channels = received;
      favorites = window.TVFavorites.createStore({ read: storageRead, write: storageWrite, channelIds: channels.map(function (channel) { return channel.id; }) });
      favoritesOnly = storageRead('sintonia.favoritesOnly') === 'true';
      if (selectedCategory !== 'Todos' && !channels.some(function (channel) { return channel.category === selectedCategory; })) selectedCategory = 'Todos';
      drawCategories();
      var storedChannel = storageRead('sintonia.channel');
      activeChannel = channels.find(function (channel) { return channel.id === storedChannel; }) || channels[0];
      focusedChannelId = activeChannel.id;
      var date = program.currentDate(Date.now());
      return program.loadSchedule(activeChannel.id, date, false).then(function () {
        var correctedDate = program.currentDate(Date.now());
        return correctedDate === date ? null : program.loadSchedule(activeChannel.id, correctedDate, false);
      });
    }).then(function () {
      if (!channels.length || !activeChannel) return;
      initializing = false;
      lastObservedDate = program.currentDate(Date.now());
      activeScheduleDate = lastObservedDate;
      tune(activeChannel, true); focusSelectedChannel();
    }).catch(showBackendError);
  }
  function refreshSchedules(forceCurrentDay) {
    if (!channels.length || refreshInFlight) return;
    refreshInFlight = true;
    var date = program.currentDate(Date.now());
    var targets = activeChannel ? [activeChannel] : [];
    var selected = selectedChannel();
    if (selected && (!activeChannel || selected.id !== activeChannel.id)) targets.push(selected);
    Promise.allSettled(targets.map(function (channel) { return program.loadSchedule(channel.id, date, true); })).then(function (results) {
      if (results.length && results[0].status === 'rejected') throw results[0].reason;
      var correctedDate = program.currentDate(Date.now());
      if (correctedDate !== date && activeChannel) return program.loadSchedule(activeChannel.id, correctedDate, false);
    }).then(function () {
      refreshInFlight = false; lastObservedDate = program.currentDate(Date.now());
      drawGuide();
      if (activeChannel && !paused && !timeshift) tune(activeChannel, false);
      if (forceCurrentDay) activeScheduleDate = lastObservedDate;
    }).catch(showBackendError);
  }
  function setOffAir(channel, date) {
    var schedule = program.getSchedule(channel.id, date);
    var blocked = schedule && schedule.offAirReason === 'VIDEO_NOT_EMBEDDABLE';
    var detail = blocked
      ? 'O YouTube bloqueou a reprodução incorporada de todos os vídeos disponíveis nesta grade.'
      : 'Não há programação salva para hoje nem histórico anterior.';
    activeChannel = channel; activeSlot = null; activeScheduleDate = date;
    showChannelInfo(channel);
    paused = false; timeshift = false; playbackState = 'off-air';
    player.pause(); paused = false; view.setPlaying(false); view.guide(); el('media-host').hidden = true;
    text('channel-number', 'Canal ' + channel.number); text('channel-name', channel.name); text('watching-channel', channel.name);
    text('episode-title', 'Sem programação'); text('episode-author', ''); el('episode-author').hidden = true; document.querySelector('.next-card').hidden = true; text('channel-description', detail);
    text('episode-time', ''); text('remaining', ''); text('next-title', 'Canal fora do ar'); text('next-time', '');
    el('progress-fill').style.width = '0%';
    el('favorite-button').setAttribute('data-favorite-id', channel.id); updateFavoriteButtons(); updatePlayButton(); updateLiveStatus(0);
    message('Canal fora do ar', detail, true, function () { refreshSchedules(true); });
    drawGuide();
  }
  function tune(channel, force) {
    if (!channel) return;
    if (activeChannel === channel && replacingSlot && activeSlot === replacingSlot) return;
    var previousChannel = activeChannel;
    activeChannel = channel;
    if (channelInfoChannelId !== channel.id) showChannelInfo(channel);
    var now = Date.now(), date = program.currentDate(now);
    if (!program.hasSchedule(channel.id, date)) {
      activeSlot = null; activeScheduleDate = date; playbackState = 'loading';
      view.setPlaying(false); view.guide(); player.pause(); el('media-host').hidden = true;
      message('Carregando programação', 'Consultando a grade deste canal no servidor…', false);
      drawGuide();
      if (previousChannel !== channel) revealTunedChannel();
      var key = channel.id + '|' + date;
      if (channelLoadKey !== key) {
        channelLoadKey = key; var token = ++channelLoadToken;
        program.loadSchedule(channel.id, date, false).then(function () {
          if (token !== channelLoadToken) return;
          channelLoadKey = ''; tune(channel, true);
        }).catch(function (error) { if (token === channelLoadToken) { channelLoadKey = ''; showBackendError(error); } });
      }
      return;
    }
    var slot = program.resolve(channel.id, now);
    if (!slot) {
      if (force || previousChannel !== channel || playbackState !== 'off-air' || activeScheduleDate !== date) setOffAir(channel, date);
      if (previousChannel !== channel) revealTunedChannel();
      return;
    }
    var changed = !activeSlot || previousChannel !== channel || activeSlot.key !== slot.key;
    activeScheduleDate = date;
    if (changed || force) {
      paused = false; timeshift = false; activeSlot = slot;
      player.load(slot); storageWrite('sintonia.channel', channel.id); drawGuide();
    }
    if (previousChannel !== channel) revealTunedChannel();
    updatePanel();
  }
  function advanceAfterEnded() {
    view.setPlaying(false); paused = false;
    if (!activeChannel || !activeSlot) { if (activeChannel) tune(activeChannel, true); return; }
    var target = activeSlot.end;
    var wait = target - Date.now();
    if (wait > 1200) {
      playbackState = 'loading';
      message('Aguardando a próxima atração', 'A grade continua às ' + time(target) + '.', false);
      setTimeout(function () { if (activeChannel && !paused) advanceAfterEnded(); }, Math.min(wait, 60000));
      return;
    }
    var next = program.resolve(activeChannel.id, Math.max(Date.now(), target));
    if (next && next.key !== activeSlot.key) {
      activeSlot = next; timeshift = false; activeScheduleDate = program.currentDate(Date.now());
      player.load(next); updatePanel(); drawGuide(); return;
    }
    var channel = activeChannel, date = program.currentDate(Date.now());
    program.loadSchedule(channel.id, date, false).then(function () { tune(channel, true); }).catch(showBackendError);
  }
  function updatePanel() {
    if (!activeSlot || !activeChannel) return;
    var now = Date.now(), slot = activeSlot, current = player.time(), duration = player.duration();
    var probableAd = duration > 0 && duration <= 125 && slot.episode.duration >= 120 && duration < slot.episode.duration * .35;
    /* A grade nunca soma anúncios ao horário. A API não oferece um evento oficial de anúncio. */
    var hasContentTime = typeof current === 'number' && duration > 0 && !probableAd;
    var offset = hasContentTime ? current : Math.max(0, (now - slot.start) / 1000);
    var contentDuration = hasContentTime ? duration : slot.episode.duration;
    var pct = Math.max(0, Math.min(100, offset / contentDuration * 100));
    text('channel-number', 'Canal ' + activeChannel.number); text('channel-name', activeChannel.name); text('watching-channel', activeChannel.name);
    el('favorite-button').setAttribute('data-favorite-id', activeChannel.id); updateFavoriteButtons();
    text('episode-title', slot.episode.title); text('episode-author', slot.episode.author);
    el('episode-author').hidden = !slot.episode.author || slot.episode.author.trim().toLowerCase() === activeChannel.name.trim().toLowerCase();
    text('channel-description', player.autoplayFailed ? 'Pressione Iniciar para reproduzir com som.' : activeChannel.description);
    el('progress-fill').style.width = pct + '%';
    text('episode-time', paused ? 'Pausado em ' + mmss(offset) : timeshift ? 'Fora do ponto ao vivo' : time(slot.start) + ' — ' + time(slot.end));
    text('remaining', Math.ceil(Math.max(0, contentDuration - offset) / 60) + ' min restantes');
    var next = program.resolve(activeChannel.id, slot.end);
    document.querySelector('.next-card').hidden = !next;
    if (next) { text('next-title', next.episode.title); text('next-time', time(next.start)); }
    else {
      text('next-title', 'Programação do próximo dia'); text('next-time', '');
      var nextDate = program.currentDate(slot.end);
      if (!program.hasSchedule(activeChannel.id, nextDate)) program.loadSchedule(activeChannel.id, nextDate, false).then(drawGuide).catch(function () {});
    }
    updatePlayButton(); updateLiveStatus(offset); updateAudioUI();
  }
  function visibleChannels() { return channels.filter(function (c) { return (selectedCategory === 'Todos' || c.category === selectedCategory) && (!favoritesOnly || favorites.has(c.id)); }); }
  function updateFavoriteButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-favorite-id]'), function (button) {
      var id = button.getAttribute('data-favorite-id'), selected = favorites.has(id);
      var channel = channels.find(function (c) { return c.id === id; });
      if (!channel) return;
      if (button.getAttribute('aria-pressed') !== String(selected) || !button.querySelector('svg')) button.innerHTML = icon(selected ? 'star' : 'star-outline');
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute('aria-label', (selected ? 'Remover dos favoritos: ' : 'Favoritar canal: ') + channel.name);
      button.title = selected ? 'Remover dos favoritos' : 'Favoritar canal';
    });
    el('favorites-filter').setAttribute('aria-pressed', String(favoritesOnly));
    el('favorites-filter-icon').innerHTML = icon(favoritesOnly ? 'star' : 'star-outline');
  }
  function toggleFavorite(id) {
    if (!id || !favorites) return;
    var before = visibleChannels(), index = before.findIndex(function (channel) { return channel.id === id; });
    var added = favorites.toggle(id);
    var after = visibleChannels();
    if (!after.some(function (channel) { return channel.id === focusedChannelId; })) {
      focusedChannelId = after.length ? after[Math.min(index < 0 ? 0 : index, after.length - 1)].id : null;
    }
    drawGuide(); focusSelectedChannel();
    showNotice(added ? 'Canal favoritado' : 'Canal removido dos favoritos');
  }
  function selectedChannel() { return channels.find(function (channel) { return channel.id === focusedChannelId; }) || null; }
  function focusSelectedChannel() {
    var row = focusedChannelId && el('channel-' + focusedChannelId);
    if (row && view.mode !== 'watch' && !dialogScope()) { row.focus({ preventScroll: true }); showGuideRow(row, el('channel-rows')); }
  }
  function selectChannel(channel) {
    if (!channel) return;
    focusedChannelId = channel.id; epgPage = 0; view.activity(); drawGuide(); focusSelectedChannel();
  }
  function showNotice(value) {
    var node = el('shortcut-notice');
    if (!node) return;
    node.textContent = value; node.hidden = false;
    clearTimeout(noticeTimer); noticeTimer = setTimeout(function () { node.hidden = true; }, 2200);
  }
  function focusable(scope) {
    return Array.prototype.filter.call((scope || document).querySelectorAll('button:not(:disabled),select,input[type="range"],[tabindex="0"]'), function (node) {
      return !node.hidden && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    });
  }
  function dialogScope() { return !settings.hidden ? settings : !detailsDialog.hidden ? detailsDialog : !exitDialog.hidden ? exitDialog : null; }
  function showGuideRow(row, rows) {
    var bounds = rows.getBoundingClientRect(), position = row.getBoundingClientRect();
    if (position.top < bounds.top) rows.scrollTop += position.top - bounds.top;
    else if (position.bottom > bounds.bottom) rows.scrollTop += position.bottom - bounds.bottom;
  }
  function revealTunedChannel() { focusSelectedChannel(); }
  function moveFocus(direction) {
    var scope = dialogScope(), items = focusable(scope), current = document.activeElement;
    if (items.indexOf(current) < 0) { if (items.length) items[0].focus(); return; }
    var origin = current.getBoundingClientRect(), ox = origin.left + origin.width / 2, oy = origin.top + origin.height / 2;
    var rows = el('channel-rows'), guideBounds = rows.getBoundingClientRect(), inGuide = rows.contains(current);
    var best = null, score = Infinity;
    items.forEach(function (node) {
      if (node === current) return;
      var r = node.getBoundingClientRect(), dx = r.left + r.width / 2 - ox, dy = r.top + r.height / 2 - oy;
      if (!inGuide && rows.contains(node) && (r.bottom <= guideBounds.top || r.top >= guideBounds.bottom)) return;
      var primary = direction === 'right' ? dx : direction === 'left' ? -dx : direction === 'down' ? dy : -dy;
      var secondary = direction === 'right' || direction === 'left' ? Math.abs(dy) : Math.abs(dx);
      if (primary <= 1) return;
      var candidate = primary + secondary * 4;
      if (candidate < score) { score = candidate; best = node; }
    });
    if (best) {
      best.focus({ preventScroll: true });
      if (rows.contains(best)) showGuideRow(best.closest('.channel-row'), rows);
      else if (scope) best.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  function makeButton(label, id, action) {
    var b = document.createElement('button'); b.textContent = label; b.id = id;
    b.addEventListener('click', action); return b;
  }
  function drawCategories() {
    var list = ['Todos'];
    channels.forEach(function (channel) { if (list.indexOf(channel.category) < 0) list.push(channel.category); });
    text('category-label', selectedCategory === 'Todos' ? 'Todos os canais' : selectedCategory);
    el('categories').innerHTML = '';
    el('category-select').innerHTML = '';
    list.forEach(function (category, index) {
      var label = index ? category : 'Todos os canais';
      var button = makeButton(label, 'category-' + index, function () { applyCategory(category); });
      button.setAttribute('role', 'option'); button.setAttribute('aria-selected', String(selectedCategory === category)); button.tabIndex = -1;
      el('categories').appendChild(button);
      var option = document.createElement('option'); option.value = category; option.textContent = label;
      el('category-select').appendChild(option);
    });
    el('category-select').value = selectedCategory;
    categoryCursor = Math.max(0, list.indexOf(selectedCategory));
  }
  function applyCategory(category) {
    selectedCategory = category; storageWrite('sintonia.category', category);
    closeCategoryPicker(); drawCategories(); drawGuide(); focusSelectedChannel();
  }
  function openCategoryPicker() {
    var menu = el('categories');
    if (!menu.hidden) return;
    categoryCursor = Math.max(0, Array.prototype.findIndex.call(menu.children, function (item) { return item.getAttribute('aria-selected') === 'true'; }));
    menu.hidden = false; el('category-button').setAttribute('aria-expanded', 'true');
    view.setBlocked(true);
    focusCategoryCursor();
  }
  function focusCategoryCursor() {
    var options = el('categories').children;
    if (!options.length) return;
    categoryCursor = (categoryCursor + options.length) % options.length;
    Array.prototype.forEach.call(options, function (option, index) { option.setAttribute('data-focus', String(index === categoryCursor)); });
    options[categoryCursor].focus();
  }
  function closeCategoryPicker() {
    el('categories').hidden = true; el('category-button').setAttribute('aria-expanded', 'false');
    view.setBlocked(Boolean(dialogScope()));
  }
  function categoryPickerOpen() { return !el('categories').hidden; }
  function guideWindowStart(now) { return Math.floor((now + guideOffset) / guideStep) * guideStep; }
  function updateLines() {
    var position = (Date.now() - guideStart) / guideSpan * 100;
    Array.prototype.forEach.call(document.querySelectorAll('.live-line'), function (line) {
      line.style.left = position + '%'; line.hidden = position < 0 || position > 100;
    });
  }
  function drawGuide() {
    if (!favorites) return;
    var list = visibleChannels(), rows = el('channel-rows'), oldScroll = rows.scrollTop;
    if (!list.some(function (channel) { return channel.id === focusedChannelId; })) focusedChannelId = list.length ? list[0].id : null;
    rows.innerHTML = '';
    rows.hidden = !list.length;
    el('empty-channels').hidden = Boolean(list.length);
    text('empty-channels', favoritesOnly ? 'Nenhum favorito nesta categoria.' : 'Nenhum canal nesta categoria.');
    list.forEach(function (channel) {
      var row = document.createElement('div'); row.className = 'channel-row';
      var button = makeButton('', 'channel-' + channel.id, function () { selectChannel(channel); });
      button.className = 'channel-label';
      button.setAttribute('aria-selected', String(channel.id === focusedChannelId));
      button.setAttribute('aria-current', String(Boolean(activeChannel && channel.id === activeChannel.id)));
      button.setAttribute('aria-label', 'Canal ' + channel.number + ', ' + channel.name + ', ' + channel.category + (favorites.has(channel.id) ? ', favorito' : ''));
      var numberBox = document.createElement('span'); numberBox.className = 'channel-number-box';
      var number = document.createElement('span'); number.textContent = channel.number;
      var color = document.createElement('i'); color.className = 'channel-color'; color.style.backgroundColor = channel.color;
      numberBox.appendChild(number); numberBox.appendChild(color);
      var nameBox = document.createElement('span'); nameBox.className = 'channel-text';
      var name = document.createElement('span'); name.className = 'channel-list-name'; name.textContent = channel.name;
      var category = document.createElement('small'); category.className = 'channel-category'; category.textContent = channel.category;
      nameBox.appendChild(name); nameBox.appendChild(category);
      button.appendChild(numberBox); button.appendChild(nameBox);
      if (activeChannel && channel.id === activeChannel.id) { var playing = document.createElement('span'); playing.className = 'playing-indicator'; playing.setAttribute('aria-label', 'Reproduzindo'); playing.innerHTML = icon('volume'); button.appendChild(playing); }
      if (favorites.has(channel.id)) { var star = document.createElement('span'); star.className = 'favorite-indicator'; star.innerHTML = icon('star'); button.appendChild(star); }
      row.appendChild(button);
      if (!isTv) {
        var favorite = document.createElement('button'); favorite.className = 'favorite-control'; favorite.type = 'button';
        favorite.setAttribute('data-favorite-id', channel.id); favorite.setAttribute('aria-label', 'Favoritar ' + channel.name);
        favorite.addEventListener('click', function (event) { event.stopPropagation(); toggleFavorite(channel.id); });
        row.appendChild(favorite);
      }
      rows.appendChild(row);
    });
    rows.scrollTop = oldScroll;
    updateFavoriteButtons();
    var selected = selectedChannel();
    el('watch-selected').disabled = !selected;
    if (selected) el('watch-selected').textContent = activeChannel && selected.id === activeChannel.id ? 'Controlar ' + selected.name : 'Assistir ' + selected.name;
    renderEpg();
  }
  var lastEpgMinute = -1;
  function renderEpgClock() { var minute = Math.floor(Date.now() / 60000); if (minute !== lastEpgMinute) { lastEpgMinute = minute; renderEpg(); } }
  function epgPageSize() {
    if (compactLayout()) return 8;
    var list = el('epg-list'), height = list.clientHeight, font = parseFloat(getComputedStyle(document.body).fontSize);
    var row = window.innerWidth >= 1440 && window.innerHeight > 760 ? font * 3.65 : font * 2.45;
    return Math.max(2, Math.min(8, Math.floor(height / row)));
  }
  function dateLabel(timestamp) {
    var today = program.currentDate(Date.now()), tomorrow = program.currentDate(Date.now() + 86400000), day = program.currentDate(timestamp);
    var prefix = day === today ? 'Hoje · ' : day === tomorrow ? 'Amanhã · ' : '';
    var label = new Intl.DateTimeFormat('pt-BR', { timeZone: ProgramGuide.TIME_ZONE, day: 'numeric', month: 'short' }).format(new Date(timestamp));
    return prefix + label.replace(' de ', ' ').replace(/\.$/, '');
  }
  function renderEpg() {
    var channel = selectedChannel(), list = el('epg-list'), status = el('epg-status');
    text('epg-title', channel ? channel.name : 'Nenhum canal');
    text('epg-date', dateLabel(Date.now()));
    list.innerHTML = ''; status.textContent = '';
    if (!channel) return;
    var now = Date.now(), end = now + 48 * 3600000, token = ++epgRequest;
    var slots = program.items(channel.id, now, end);
    var size = epgPageSize(), page = slots.slice(epgPage * size, (epgPage + 1) * size);
    if (page.length) {
      text('epg-date', dateLabel(page[0].start));
      var previousDay = program.currentDate(page[0].start);
      page.forEach(function (slot, index) {
        var item = document.createElement('div'); item.className = 'epg-item';
        var current = now >= slot.start && now < slot.end;
        item.classList.toggle('is-current', current);
        var node = document.createElement('span'); node.className = 'epg-node'; node.setAttribute('aria-hidden', 'true');
        var stamp = document.createElement('time'); stamp.className = 'epg-time'; stamp.dateTime = new Date(slot.start).toISOString(); stamp.textContent = time(slot.start);
        var day = program.currentDate(slot.start);
        var title = document.createElement('strong'); title.textContent = slot.episode.title; title.title = slot.episode.title;
        var duration = document.createElement('span'); duration.className = 'epg-duration'; duration.textContent = Math.max(1, Math.round((slot.end - slot.start) / 60000)) + ' min';
        item.appendChild(node); item.appendChild(stamp); item.appendChild(title); item.appendChild(duration);
        if (current) { var badge = document.createElement('em'); badge.textContent = 'AGORA'; item.appendChild(badge); }
        if (index > 0 && day !== previousDay) { var marker = document.createElement('small'); marker.className = 'epg-date-marker'; marker.textContent = dateLabel(slot.start); item.appendChild(marker); }
        previousDay = day;
        list.appendChild(item);
      });
    } else status.textContent = epgPage ? 'Não há mais programas nesta página.' : 'Carregando programação…';
    clearTimeout(epgTimer);
    epgTimer = setTimeout(function () {
      var pending = program.ensureWindow([channel], now, end);
      if (pending) pending.then(function () { if (token === epgRequest && channel.id === focusedChannelId) renderEpg(); }).catch(function (error) {
        if (token === epgRequest && channel.id === focusedChannelId) status.textContent = error.message || 'Não foi possível carregar a programação.';
      });
      else if (!page.length && !epgPage) status.textContent = 'Sem programação disponível.';
    }, 120);
  }
  function zap(delta) {
    var list = visibleChannels(); if (!list.length) return;
    var index = list.indexOf(activeChannel);
    if (index < 0) { tune(delta > 0 ? list[0] : list[list.length - 1]); return; }
    tune(list[(index + delta + list.length) % list.length]);
  }
  function showChannelInfo(channel) {
    if (!channel) return;
    channelInfoChannelId = channel.id;
    text('channel-info-number', 'CH ' + channel.number);
    text('channel-info-name', channel.name);
    el('channel-info').hidden = false;
    clearTimeout(channelInfoTimer);
    channelInfoTimer = setTimeout(function () { el('channel-info').hidden = true; }, 4500);
  }
  function normalizedChannelNumber(value) { return String(value || '').replace(/^0+(?=\d)/, ''); }
  function channelForNumber(value) {
    var normalized = normalizedChannelNumber(value);
    return channels.find(function (channel) { return normalizedChannelNumber(channel.number) === normalized; }) || null;
  }
  function appendChannelDigit(digit, direct) {
    if (!/^\d$/.test(digit)) return;
    numberBuffer = (numberBuffer + digit).slice(-6);
    if (!direct) return;
    var exact = channelForNumber(numberBuffer);
    text('channel-info-number', 'CH ' + numberBuffer);
    text('channel-info-name', exact ? exact.name : 'Selecionando canal…');
    el('channel-info').hidden = false;
    if (exact) {
      if (!visibleChannels().some(function (item) { return item.id === exact.id; })) { selectedCategory = 'Todos'; favoritesOnly = false; drawCategories(); }
      selectChannel(exact);
    }
    clearTimeout(numberBufferTimer); clearTimeout(channelInfoTimer);
    numberBufferTimer = setTimeout(function () { numberBuffer = ''; el('channel-info').hidden = true; }, config.numericEntryMs || 2000);
  }
  function openDialog(dialog, focusId) {
    view.guide(); dialogFocus = document.activeElement; view.setBlocked(true);
    dialog.hidden = false; el(focusId).focus();
    el('app').inert = true;
  }
  function closeDialog(dialog) {
    var returnToWatch = dialog === detailsDialog && detailsReturnToWatch;
    if (dialog === detailsDialog) { detailsRequest++; if (detailsAbort) detailsAbort.abort(); }
    el('app').inert = false;
    dialog.hidden = true; view.setBlocked(false);
    if (dialogFocus && document.documentElement.contains(dialogFocus) && el('channel-rows').contains(dialogFocus)) dialogFocus.focus();
    else focusSelectedChannel();
    if (returnToWatch) { detailsReturnToWatch = false; view.watch('details-close'); }
  }
  function back() {
    if (numberBuffer) { numberBuffer = ''; clearTimeout(numberBufferTimer); el('channel-info').hidden = true; return; }
    if (!settings.hidden) { closeDialog(settings); return; }
    if (!detailsDialog.hidden) { closeDialog(detailsDialog); return; }
    if (!exitDialog.hidden) { closeDialog(exitDialog); return; }
    if (view.mode === 'watch') { view.guide(); return; }
    openDialog(exitDialog, 'cancel-exit');
  }
  function togglePlayback() {
    if (!player.ready) { tune(activeChannel, true); return; }
    if (player.playing) { paused = true; player.pause(); }
    else {
      if (player.autoplayFailed) { if (player.volume === 0) player.setVolume(lastAudibleVolume || 50); player.setMuted(false); }
      timeshift = true; player.play();
    }
  }
  function syncToLive() {
    if (!activeChannel) return;
    var slot = program.resolve(activeChannel.id, Date.now()); paused = false; timeshift = false;
    if (slot && player.ready && activeSlot && activeSlot.key === slot.key) player.seek(slot.offset);
    else tune(activeChannel, true);
  }
  function updateCaptionsButton() {
    var button = el('captions-button');
    button.setAttribute('aria-pressed', String(captionsEnabled));
    button.setAttribute('aria-label', captionsEnabled ? 'Desativar legendas' : 'Ativar legendas');
    button.title = (captionsEnabled ? 'Desativar legendas' : 'Ativar legendas') + ' · C';
  }
  function toggleCaptions() {
    captionsEnabled = !captionsEnabled;
    storageWrite('sintonia.captions', String(captionsEnabled));
    player.setCaptionsEnabled(captionsEnabled); updateCaptionsButton();
  }
  function renderDetails(episode, metadata, status) {
    text('details-title', metadata.title || episode.title);
    text('details-channel', metadata.channelTitle || episode.author || 'Canal não informado');
    var date = metadata.publishedAt ? new Date(metadata.publishedAt) : null;
    text('details-date', date && !isNaN(date.getTime()) ? date.toLocaleDateString('pt-BR', { timeZone: 'UTC', day: '2-digit', month: 'long', year: 'numeric' }) : 'Não disponível');
    var count = metadata.viewCount;
    text('details-views', count !== undefined && count !== null && /^\d+$/.test(String(count)) ? Number(count).toLocaleString('pt-BR') : 'Não disponíveis');
    var iso = typeof metadata.duration === 'string' && /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(metadata.duration);
    var seconds = iso ? Number(iso[1] || 0) * 3600 + Number(iso[2] || 0) * 60 + Number(iso[3] || 0) : episode.duration;
    text('details-duration', mmss(seconds));
    text('details-description', metadata.description || episode.description || 'A descrição deste vídeo não está disponível no momento.');
    text('details-video-id', episode.videoId);
    text('details-status', status || '');
  }
  function showDetails() {
    if (!activeSlot) return;
    detailsReturnToWatch = view.mode === 'watch';
    var episode = activeSlot.episode, request = ++detailsRequest;
    if (detailsAbort) detailsAbort.abort();
    detailsAbort = new AbortController();
    renderDetails(episode, episode, 'Carregando informações do YouTube…');
    el('details-description').scrollTop = 0;
    openDialog(detailsDialog, 'close-details');
    var timer = setTimeout(function () { if (detailsAbort && request === detailsRequest) detailsAbort.abort(); }, 10000);
    fetch('/api/videos/' + encodeURIComponent(episode.videoId), { signal: detailsAbort.signal }).then(function (response) {
      if (!response.ok) throw new Error('unavailable');
      return response.json();
    }).then(function (metadata) {
      if (request === detailsRequest && !detailsDialog.hidden) renderDetails(episode, metadata, 'Informações fornecidas pelo YouTube.');
    }).catch(function () {
      if (request === detailsRequest && !detailsDialog.hidden) renderDetails(episode, episode, 'Não foi possível obter os detalhes adicionais do YouTube.');
    }).finally(function () { clearTimeout(timer); });
  }
  el('details-button').onclick = showDetails;
  el('favorite-button').onclick = function () { toggleFavorite(activeChannel.id); };
  el('favorites-filter').onclick = function () {
    favoritesOnly = !favoritesOnly; storageWrite('sintonia.favoritesOnly', String(favoritesOnly));
    el('favorites-toggle').checked = favoritesOnly; drawGuide(); focusSelectedChannel();
  };
  el('favorites-toggle').onchange = function () { el('favorites-filter').click(); };
  el('mute-button').onclick = toggleMute;
  el('close-details').onclick = function () { closeDialog(detailsDialog); };
  el('theme-select').onchange = function () { applyTheme(this.value); };
  el('category-select').onchange = function () { applyCategory(this.value); };
  el('font-select').onchange = function () { applyFont(this.value); refreshGuideLayout(); };
  el('fullscreen-button').onclick = function () { view.watch('button'); };
  el('category-button').onclick = openCategoryPicker;
  el('watch-selected').onclick = function () { var selected = selectedChannel(); if (selected) { if (activeChannel && selected.id === activeChannel.id) togglePlayback(); else tune(selected); } };
  el('epg-prev').onclick = function () { epgPage = Math.max(0, epgPage - 1); renderEpg(); };
  el('epg-next').onclick = function () { epgPage += 1; renderEpg(); };
  function switchMobileTab(name) {
    document.body.setAttribute('data-mobile-tab', name);
    el('tab-channels').setAttribute('aria-selected', String(name === 'channels'));
    el('tab-epg').setAttribute('aria-selected', String(name === 'epg'));
    if (name === 'epg') renderEpg();
  }
  el('tab-channels').onclick = function () { switchMobileTab('channels'); };
  el('tab-epg').onclick = function () { switchMobileTab('epg'); };
  ['theme-button','settings-button','category-button','watch-selected','epg-prev','epg-next'].forEach(function (id) { if (isTv) el(id).tabIndex = -1; });
  if (isTv) Array.prototype.forEach.call(document.querySelector('.desktop-controls').querySelectorAll('button'), function (button) { button.tabIndex = -1; });
  el('previous-channel').onclick = function () { zap(-1); };
  el('next-channel').onclick = function () { zap(1); };
  el('play-button').onclick = togglePlayback;
  el('captions-button').onclick = toggleCaptions;
  el('playback-status').onclick = syncToLive;
  el('fullscreen-button').innerHTML = icon('fullscreen');
  el('retry-button').onclick = function () { if (retryAction) retryAction(); };
  el('settings-button').onclick = function () { openDialog(settings, 'theme-select'); };
  el('theme-button').onclick = function () { applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); };
  el('favorites-toggle').checked = favoritesOnly;
  el('close-settings').onclick = function () { closeDialog(settings); };
  el('idle-select').value = String(idleMs);
  el('idle-select').onchange = function () { view.idleMs = Number(this.value); storageWrite('sintonia.idleMs', String(view.idleMs)); view.activity(); };
  el('cancel-exit').onclick = function () { closeDialog(exitDialog); };
  el('confirm-exit').onclick = function () {
    if (window.webOS && window.webOS.platformBack) window.webOS.platformBack();
    else if (window.PalmSystem) window.close();
    else { closeDialog(exitDialog); message('Você está no navegador', 'Feche esta aba para sair. Na TV, este botão encerra o app.', false); player.pause(); }
  };
  el('guide-back').onclick = function () { guideOffset = Math.max(-86400000, guideOffset - guideSpan); drawGuide(); };
  el('guide-forward').onclick = function () { guideOffset = Math.min(86400000, guideOffset + guideSpan); drawGuide(); };
  el('guide-now').onclick = function () { guideOffset = 0; drawGuide(); revealTunedChannel(); };
  function colorKey(code, key) {
    if (code === config.remoteCodes.yellow || key === 'ColorF2Yellow' || key === 'Yellow') return 'yellow';
    if (code === config.remoteCodes.green || key === 'ColorF1Green' || key === 'Green') return 'green';
    return null;
  }
  function cancelColorPresses() { ['yellow', 'green'].forEach(function (color) { if (colorPress[color]) clearTimeout(colorPress[color].timer); colorPress[color] = null; }); }
  function startColorPress(color) {
    if (colorPress[color] || dialogScope()) return;
    var press = { long: false, timer: null };
    colorPress[color] = press;
    press.timer = setTimeout(function () {
      if (colorPress[color] !== press) return;
      press.long = true;
      if (color === 'yellow') { if (activeSlot) { toggleCaptions(); showNotice(captionsEnabled ? 'Legendas ativadas quando disponíveis' : 'Legendas desativadas'); } else showNotice('Legendas indisponíveis'); }
      else openDialog(settings, 'theme-select');
    }, config.longPressMs || 800);
  }
  document.addEventListener('keyup', function (event) {
    var color = colorKey(event.keyCode || event.which, event.key);
    if (!color || !colorPress[color]) return;
    event.preventDefault(); var press = colorPress[color]; clearTimeout(press.timer); colorPress[color] = null;
    if (press.long) return;
    if (color === 'yellow') toggleFavorite(focusedChannelId);
    else if (!detailsDialog.hidden) closeDialog(detailsDialog);
    else if (!dialogScope()) showDetails();
  });
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which, key = event.key, scope = dialogScope();
    if (!scope && !isTv && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.isContentEditable)) return;
    if (!scope && !numberBuffer && code !== 38 && code !== 40 && code !== 37 && code !== 39) view.activity();
    var color = colorKey(code, key);
    if (color === 'green' && scope === detailsDialog) { event.preventDefault(); if (!event.repeat) closeDialog(detailsDialog); return; }
    if (color && !scope) { event.preventDefault(); if (!event.repeat) startColorPress(color); return; }
    if (categoryPickerOpen()) {
      if (code === config.remoteCodes.back || key === 'Escape' || key === 'BrowserBack' || key === 'Backspace') { event.preventDefault(); closeCategoryPicker(); focusSelectedChannel(); return; }
      if (code === config.remoteCodes.up || code === config.remoteCodes.down) { event.preventDefault(); categoryCursor += code === config.remoteCodes.up ? -1 : 1; focusCategoryCursor(); return; }
      if (code === config.remoteCodes.ok) { event.preventDefault(); el('categories').children[categoryCursor].click(); return; }
      return;
    }
    if (code === config.remoteCodes.back || key === 'Escape' || key === 'BrowserBack' || key === 'Backspace') { event.preventDefault(); back(); return; }
    if (scope) {
      if ((config.infoKeyCodes || []).indexOf(code) >= 0 || (config.infoKeys || []).indexOf(key) >= 0) { if (scope === detailsDialog) { event.preventDefault(); closeDialog(detailsDialog); } return; }
      if (event.target === el('details-description') && (code === config.remoteCodes.up || code === config.remoteCodes.down)) { event.preventDefault(); event.target.scrollTop += code === config.remoteCodes.down ? 100 : -100; return; }
      if (event.target.tagName === 'SELECT') {
        if (code === config.remoteCodes.up || code === config.remoteCodes.down) { event.preventDefault(); moveFocus(code === config.remoteCodes.up ? 'up' : 'down'); return; }
        if (code === config.remoteCodes.left || code === config.remoteCodes.right) { event.preventDefault(); event.target.selectedIndex = Math.max(0, Math.min(event.target.options.length - 1, event.target.selectedIndex + (code === config.remoteCodes.right ? 1 : -1))); event.target.dispatchEvent(new Event('change', { bubbles: true })); return; }
      }
      if (code === config.remoteCodes.up || code === config.remoteCodes.down) { event.preventDefault(); moveFocus(code === config.remoteCodes.up ? 'up' : 'down'); return; }
      if (key === 'Tab') { var nodes = focusable(scope), index = nodes.indexOf(document.activeElement); event.preventDefault(); if (nodes.length) nodes[(index + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length].focus(); }
      return;
    }
    if (code === config.remoteCodes.red || key === 'ColorF0Red' || key === 'Red') { event.preventDefault(); if (!event.repeat) syncToLive(); return; }
    if (code === config.remoteCodes.blue || key === 'ColorF3Blue' || key === 'Blue') { event.preventDefault(); if (!event.repeat) { if (view.mode === 'watch') view.guide(); else view.watch('key'); } return; }
    if ((config.infoKeyCodes || []).indexOf(code) >= 0 || (config.infoKeys || []).indexOf(key) >= 0) { event.preventDefault(); if (!event.repeat) showDetails(); return; }
    if (key === 'c' || key === 'C') { event.preventDefault(); if (!event.repeat) toggleCaptions(); return; }
    var digit = /^\d$/.test(key) ? key : /^(?:Digit|Numpad)(\d)$/.test(key) ? key.slice(-1) : code >= 48 && code <= 57 ? String(code - 48) : code >= 96 && code <= 105 ? String(code - 96) : '';
    if (digit) { event.preventDefault(); if (!event.repeat) appendChannelDigit(digit, true); return; }
    if (code === config.remoteCodes.ok) {
      if (!isTv && event.target !== document.body && !event.target.classList.contains('channel-label') && !numberBuffer) return;
      event.preventDefault(); if (event.repeat) return;
      if (numberBuffer) { var channel = channelForNumber(numberBuffer); clearTimeout(numberBufferTimer); numberBuffer = ''; el('channel-info').hidden = true; if (!channel) { showNotice('Canal não encontrado'); return; } selectChannel(channel); }
      var selected = selectedChannel(); if (!selected) return;
      if (activeChannel && selected.id === activeChannel.id) togglePlayback(); else tune(selected);
      return;
    }
    if (code === config.remoteCodes.left || code === config.remoteCodes.up || code === config.remoteCodes.right || code === config.remoteCodes.down) {
      if (!isTv && event.target !== document.body && !event.target.classList.contains('channel-label')) return;
      event.preventDefault(); if (view.mode === 'watch') { view.guide(); return; }
      if (code === config.remoteCodes.left || code === config.remoteCodes.right) { view.activity(); epgPage = Math.max(0, epgPage + (code === config.remoteCodes.right ? 1 : -1)); renderEpg(); focusSelectedChannel(); return; }
      var list = visibleChannels(), current = list.findIndex(function (channel) { return channel.id === focusedChannelId; });
      selectChannel(list[Math.max(0, Math.min(list.length - 1, current + (code === config.remoteCodes.down ? 1 : -1)))]); return;
    }
    if (key === 'Tab') { if (isTv) { event.preventDefault(); focusSelectedChannel(); } return; }
    if (!isTv && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT' || event.target.isContentEditable)) return;
    if (!isTv && event.target.tagName === 'BUTTON' && !event.target.classList.contains('channel-label') && key === ' ') return;
    if (key === 'm' || key === 'M') { event.preventDefault(); if (!event.repeat) toggleMute(); return; }
    if (config.fullscreenKeyCodes.indexOf(code) >= 0 || config.fullscreenKeys.indexOf(key) >= 0) { event.preventDefault(); if (!event.repeat) { if (view.mode === 'watch') view.guide(); else view.watch('key'); } return; }
    if (config.channelUpKeyCodes.indexOf(code) >= 0 || key === 'PageUp') { event.preventDefault(); if (!event.repeat) zap(1); return; }
    if (config.channelDownKeyCodes.indexOf(code) >= 0 || key === 'PageDown') { event.preventDefault(); if (!event.repeat) zap(-1); return; }
    if (code === config.remoteCodes.play || key === 'MediaPlay') { event.preventDefault(); if (!event.repeat) { timeshift = true; player.play(); } }
    else if (code === config.remoteCodes.pause || key === 'MediaPause') { event.preventDefault(); if (!event.repeat) player.pause(); }
    else if (key === 'MediaPlayPause' || key === ' ') { event.preventDefault(); if (!event.repeat) togglePlayback(); }
    else if (code === 413 || key === 'MediaStop') { event.preventDefault(); player.pause(); view.guide(); }
  });
  var mouseX = null, mouseY = null;
  document.addEventListener('mousemove', function (event) {
    if (mouseX === null || Math.abs(event.clientX - mouseX) + Math.abs(event.clientY - mouseY) >= 6) {
      mouseX = event.clientX; mouseY = event.clientY; view.activity();
      // Um movimento acidental do Magic Remote não tira o vídeo de tela cheia.
    }
  });
  document.addEventListener('click', function (event) {
    if (categoryPickerOpen() && !el('category-picker').contains(event.target)) {
      var restoreFocus = el('categories').contains(document.activeElement) || document.activeElement === document.body;
      closeCategoryPicker();
      if (restoreFocus) el('category-button').focus();
    }
    view.activity();
  }, true);
  document.addEventListener('wheel', function () { view.activity(); }, { passive: true });
  document.addEventListener('pointerdown', function (event) {
    if (view.mode === 'watch' && event.target.tagName !== 'IFRAME') { event.preventDefault(); view.guide(); }
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) cancelColorPresses();
    view.setVisible(!document.hidden);
    if (!document.hidden && channels.length) refreshSchedules(true);
  });
  window.addEventListener('offline', function () { view.setPlaying(false); view.guide(); message('Sem conexão', 'Verifique a internet da TV e tente novamente.', true); });
  window.addEventListener('online', function () { if (channels.length) refreshSchedules(true); else initialize(); });
  function refreshGuideLayout() {
    cancelAnimationFrame(guideResize);
    guideResize = requestAnimationFrame(function () { renderEpg(); if (isTv) revealTunedChannel(); });
  }
  window.addEventListener('resize', refreshGuideLayout);
  window.addEventListener('blur', cancelColorPresses);
  window.addEventListener('pagehide', cancelColorPresses);
  applyTheme(document.documentElement.getAttribute('data-theme'));
  applyFont(document.documentElement.getAttribute('data-font'));
  var savedVolume = storageRead('sintonia.volume');
  var savedAudible = Number(storageRead('sintonia.lastAudibleVolume'));
  if (savedAudible > 0 && savedAudible <= 100) lastAudibleVolume = savedAudible;
  if (savedVolume !== null && /^\d{1,3}$/.test(savedVolume)) player.setVolume(Number(savedVolume));
  // A abertura sempre prioriza som ligado, conforme a preferência do produto.
  if (player.volume === 0) player.setVolume(lastAudibleVolume || 50);
  player.setCaptionsEnabled(captionsEnabled); updateCaptionsButton();
  player.setMuted(false);
  updateAudioUI();
  drawCategories(); updateClock();
  initialize();
  setInterval(function () {
    updateClock();
    if (document.hidden) return;
    var date = program.currentDate(Date.now());
    if (channels.length && date !== lastObservedDate) { lastObservedDate = date; refreshSchedules(true); }
    var slot = activeChannel ? program.resolve(activeChannel.id, Date.now()) : null;
    if (!paused && !timeshift && activeChannel && (!activeSlot || !slot || slot.key !== activeSlot.key)) tune(activeChannel);
    else updatePanel();
    if (view.mode !== 'watch' && !dialogScope() && !numberBuffer) renderEpgClock();
  }, 1000);
  setInterval(function () { if (!document.hidden && channels.length) refreshSchedules(false); }, 60000);
}());
