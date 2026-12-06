(function () {
  'use strict';
  var config = window.TV_CONFIG, Core = window.TVCore, ProgramGuide = window.TVProgramGuide;
  var channels = [], activeChannel = null, activeSlot = null;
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
  var channelDialog = document.getElementById('channel-entry-dialog');
  var detailsDialog = document.getElementById('video-details'), detailsRequest = 0, detailsAbort = null;
  var detailsReturnToWatch = false;
  var playbackState = 'loading';
  var icon = window.TVIcons.icon, lastAudioKey = '', lastAudibleVolume = 100;
  function el(id) { return document.getElementById(id); }
  function text(id, value) { el(id).textContent = value; }
  function storageRead(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function storageWrite(key, value) { try { localStorage.setItem(key, value); } catch (e) {} }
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
      else el('fullscreen-button').focus();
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
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#080b12' : '#f4f5f8';
  }
  function applyFont(size) {
    if (['small', 'normal', 'large', 'extra-large'].indexOf(size) < 0) size = 'normal';
    document.documentElement.setAttribute('data-font', size); storageWrite('sintonia.font', size);
    el('font-select').value = size;
  }
  function updateAudioUI() {
    var audio = player.audio(), effective = audio.muted ? 0 : audio.volume;
    if (audio.volume > 0) lastAudibleVolume = audio.volume;
    el('volume-slider').value = String(effective);
    el('volume-slider').setAttribute('aria-valuetext', audio.muted ? 'Silenciado' : audio.volume + '%');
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
      text('channel-number', 'Canal ' + activeChannel.number); text('channel-name', activeChannel.name);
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
      var date = program.currentDate(Date.now());
      return program.refreshDate(channels, date).then(function () {
        var correctedDate = program.currentDate(Date.now());
        return correctedDate === date ? null : program.refreshDate(channels, correctedDate);
      });
    }).then(function () {
      if (!channels.length || !activeChannel) return;
      initializing = false;
      lastObservedDate = program.currentDate(Date.now());
      activeScheduleDate = lastObservedDate;
      tune(activeChannel, true); revealTunedChannel(); el('fullscreen-button').focus();
    }).catch(showBackendError);
  }
  function refreshSchedules(forceCurrentDay) {
    if (!channels.length || refreshInFlight) return;
    refreshInFlight = true;
    var date = program.currentDate(Date.now());
    program.refreshDate(channels, date).then(function () {
      var correctedDate = program.currentDate(Date.now());
      if (correctedDate !== date) return program.refreshDate(channels, correctedDate).then(function () { date = correctedDate; });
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
    text('channel-number', 'Canal ' + channel.number); text('channel-name', channel.name);
    text('episode-title', 'Sem programação'); text('episode-author', ''); text('channel-description', detail);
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
    text('channel-number', 'Canal ' + activeChannel.number); text('channel-name', activeChannel.name);
    el('favorite-button').setAttribute('data-favorite-id', activeChannel.id); updateFavoriteButtons();
    text('episode-title', slot.episode.title); text('episode-author', slot.episode.author);
    text('channel-description', player.autoplayFailed ? 'Pressione Iniciar para reproduzir com som.' : activeChannel.description);
    el('progress-fill').style.width = pct + '%';
    text('episode-time', paused ? 'Pausado em ' + mmss(offset) : timeshift ? 'Fora do ponto ao vivo' : time(slot.start) + ' — ' + time(slot.end));
    text('remaining', Math.ceil(Math.max(0, contentDuration - offset) / 60) + ' min restantes');
    var next = program.resolve(activeChannel.id, slot.end);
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
    favorites.toggle(id);
    if (favoritesOnly) {
      drawGuide();
      if (document.activeElement === document.body) {
        var first = visibleChannels()[0];
        (first ? el('channel-' + first.id) : el('favorites-filter')).focus();
      }
    }
    updateFavoriteButtons();
  }
  function focusable(scope) {
    return Array.prototype.filter.call((scope || document).querySelectorAll('button:not(:disabled),select,input[type="range"],[tabindex="0"]'), function (node) {
      return !node.hidden && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    });
  }
  function dialogScope() { return !channelDialog.hidden ? channelDialog : !settings.hidden ? settings : !detailsDialog.hidden ? detailsDialog : !exitDialog.hidden ? exitDialog : null; }
  function showGuideRow(row, rows) {
    var bounds = rows.getBoundingClientRect(), position = row.getBoundingClientRect();
    if (position.top < bounds.top) rows.scrollTop += position.top - bounds.top;
    else if (position.bottom > bounds.bottom) rows.scrollTop += position.bottom - bounds.bottom;
  }
  function revealTunedChannel() {
    if (!activeChannel) return;
    var button = el('channel-' + activeChannel.id);
    if (!button) return;
    var rows = el('channel-rows');
    showGuideRow(button.closest('.channel-row'), rows);
    var focused = document.activeElement;
    if (rows.contains(focused)) {
      var bounds = rows.getBoundingClientRect(), position = focused.getBoundingClientRect();
      if (position.top < bounds.top || position.bottom > bounds.bottom) button.focus({ preventScroll: true });
    }
  }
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
    channels.forEach(function (c) { if (list.indexOf(c.category) < 0) list.push(c.category); });
    text('category-label', selectedCategory === 'Todos' ? 'Todas as categorias' : selectedCategory);
    el('categories').innerHTML = '';
    list.forEach(function (category, index) {
      var button = makeButton(index ? category : 'Todas as categorias', 'category-' + index, function () {
        applyCategory(category);
      });
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(selectedCategory === category));
      button.tabIndex = -1;
      el('categories').appendChild(button);
    });
    categoryCursor = Math.max(0, list.indexOf(selectedCategory));
  }
  function applyCategory(category) {
    selectedCategory = category; storageWrite('sintonia.category', category);
    closeCategoryPicker(); drawCategories(); drawGuide(); revealTunedChannel(); el('category-button').focus();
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
    view.setBlocked(false);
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
    var focusedId = document.activeElement && document.activeElement.id;
    var rows = el('channel-rows'), ruler = el('time-ruler');
    var scroll = rows.scrollTop, laneWidth = ruler.clientWidth;
    var baseFont = parseFloat(getComputedStyle(rows).fontSize);
    var now = Date.now();
    guideStep = (laneWidth >= 1300 ? 30 : laneWidth >= 800 ? 15 : 10) * 60000;
    guideSpan = guideStep * 3;
    guideStart = guideWindowStart(now);
    var guideEnd = guideStart + guideSpan;
    var windowKey = guideStart + ':' + guideSpan;
    lastGuideKey = windowKey;
    var list = visibleChannels();
    ruler.innerHTML = '';
    for (var i = 0; i < 3; i++) {
      var label = document.createElement('span'); label.className = 'time-tick';
      label.textContent = time(guideStart + i * guideStep);
      label.style.left = i * 100 / 3 + '%'; ruler.appendChild(label);
    }
    var marker = document.createElement('span'); marker.className = 'live-line ruler-marker';
    marker.setAttribute('aria-hidden', 'true'); ruler.appendChild(marker);
    rows.innerHTML = '';
    rows.hidden = list.length === 0;
    el('empty-channels').hidden = !rows.hidden;
    text('empty-channels', favoritesOnly ? (favorites.list().length ? 'Nenhum favorito nesta categoria.' : 'Marque a estrela de um canal para encontrá-lo aqui.') : 'Nenhum canal nesta categoria.');
    list.forEach(function (channel) {
      var row = document.createElement('div'); row.className = 'channel-row';
      var tuned = Boolean(activeChannel && channel.id === activeChannel.id);
      row.classList.toggle('tuned', tuned);
      var button = makeButton('', 'channel-' + channel.id, function () { tune(channel); revealTunedChannel(); });
      button.className = 'channel-label'; button.setAttribute('aria-current', String(tuned));
      button.setAttribute('aria-label', 'Sintonizar canal ' + channel.number + ', ' + channel.name);
      var mark = document.createElement('span'); mark.className = 'channel-mark'; mark.textContent = channel.mark; mark.style.background = channel.color;
      var number = document.createElement('small'), name = document.createElement('strong');
      number.textContent = channel.number; name.textContent = channel.name;
      button.appendChild(mark); button.appendChild(name); button.appendChild(number);
      var heading = document.createElement('div'); heading.className = 'channel-heading'; heading.appendChild(button);
      row.appendChild(heading);
      var lane = document.createElement('div'); lane.className = 'program-lane';
      program.items(channel.id, guideStart, guideEnd).forEach(function (slot, index) {
        var start = Math.max(guideStart, slot.start), end = Math.min(guideEnd, slot.end);
        var fraction = (end - start) / guideSpan, width = laneWidth * fraction;
        var cell = makeButton('', 'program-' + channel.id + '-' + index, function () { tune(channel); revealTunedChannel(); });
        cell.className = width < baseFont * 2 ? 'program program-narrow' : 'program';
        cell.style.left = (start - guideStart) / guideSpan * 100 + '%';
        cell.style.width = 'calc(' + fraction * 100 + '% - ' + Math.min(5, width * .15) + 'px)';
        cell.setAttribute('aria-current', String(now >= slot.start && now < slot.end));
        cell.setAttribute('data-tuned', String(Boolean(tuned && activeSlot && activeSlot.key === slot.key)));
        var range = time(slot.start) + ' — ' + time(slot.end);
        cell.title = slot.episode.title + ' · ' + range;
        cell.setAttribute('aria-label', channel.name + ': ' + cell.title + '. Sintonizar canal ao vivo');
        var title = document.createElement('strong'); title.textContent = slot.episode.title;
        cell.appendChild(title);
        if (width >= baseFont * 6) {
          var stamp = document.createElement('small'); stamp.textContent = range;
          cell.appendChild(stamp);
        }
        lane.appendChild(cell);
      });
      var line = document.createElement('span'); line.className = 'live-line'; lane.appendChild(line); row.appendChild(lane); el('channel-rows').appendChild(row);
    });
    updateLines(); updateFavoriteButtons(); rows.scrollTop = scroll;
    if (focusedId && el(focusedId)) el(focusedId).focus({ preventScroll: true });
    var missingWindow = program.ensureWindow(list, guideStart, guideEnd);
    if (missingWindow) missingWindow.then(function () { if (lastGuideKey === windowKey) drawGuide(); }).catch(showBackendError);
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
  function updateChannelEntry() {
    var exact = numberBuffer ? channelForNumber(numberBuffer) : null;
    el('channel-entry-value').textContent = numberBuffer || 'Digite o número';
    el('channel-entry-message').textContent = !numberBuffer ? '' : exact ? 'CH ' + exact.number + ' · ' + exact.name : channels.some(function (channel) { return normalizedChannelNumber(channel.number).indexOf(normalizedChannelNumber(numberBuffer)) === 0; }) ? 'Continue digitando…' : 'Nenhum canal com esse número.';
    el('channel-entry-tune').disabled = !exact;
  }
  function appendChannelDigit(digit, direct) {
    if (!/^\d$/.test(digit)) return;
    numberBuffer = (numberBuffer + digit).slice(-6);
    updateChannelEntry();
    if (!direct) return;
    el('channel-info-number').textContent = 'CH ' + numberBuffer;
    var exact = channelForNumber(numberBuffer);
    el('channel-info-name').textContent = exact ? exact.name : 'Sintonizando canal…';
    el('channel-info').hidden = false;
    clearTimeout(channelInfoTimer); clearTimeout(numberBufferTimer);
    numberBufferTimer = setTimeout(function () {
      var channel = channelForNumber(numberBuffer), requested = numberBuffer;
      numberBuffer = ''; updateChannelEntry();
      if (channel) tuneNumberChannel(channel);
      else {
        el('channel-info-number').textContent = 'CH ' + requested;
        el('channel-info-name').textContent = 'Canal não encontrado';
        channelInfoTimer = setTimeout(function () { el('channel-info').hidden = true; }, 2200);
      }
    }, 1100);
  }
  function openChannelEntry() {
    clearTimeout(numberBufferTimer); numberBuffer = ''; updateChannelEntry();
    openDialog(channelDialog, 'channel-entry-digit-1');
  }
  function tuneNumberChannel(channel) {
    if (!channel) return;
    if (!visibleChannels().some(function (item) { return item.id === channel.id; })) {
      selectedCategory = 'Todos'; favoritesOnly = false;
      storageWrite('sintonia.category', selectedCategory); storageWrite('sintonia.favoritesOnly', 'false');
      drawCategories(); drawGuide();
    }
    numberBuffer = ''; updateChannelEntry(); showChannelInfo(channel); tune(channel); revealTunedChannel();
  }
  function commitChannelNumber() {
    if (!numberBuffer) return;
    clearTimeout(numberBufferTimer);
    var requested = numberBuffer, channel = channelForNumber(requested);
    numberBuffer = ''; updateChannelEntry();
    if (channel) tuneNumberChannel(channel);
    else {
      el('channel-info-number').textContent = 'CH ' + requested;
      el('channel-info-name').textContent = 'Canal não encontrado';
      el('channel-info').hidden = false;
      clearTimeout(channelInfoTimer); channelInfoTimer = setTimeout(function () { el('channel-info').hidden = true; }, 2200);
    }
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
    if (dialogFocus && document.documentElement.contains(dialogFocus)) dialogFocus.focus();
    if (returnToWatch) { detailsReturnToWatch = false; view.watch('details-close'); }
  }
  function back() {
    if (!channelDialog.hidden) { closeDialog(channelDialog); return; }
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
    drawGuide(); revealTunedChannel();
  };
  el('mute-button').onclick = toggleMute;
  el('volume-slider').addEventListener('input', function () { setAudioVolume(this.value); });
  el('close-details').onclick = function () { closeDialog(detailsDialog); };
  el('theme-select').onchange = function () { applyTheme(this.value); };
  el('font-select').onchange = function () { applyFont(this.value); refreshGuideLayout(); };
  el('fullscreen-button').onclick = function () { view.watch('button'); };
  el('category-button').onclick = openCategoryPicker;
  el('previous-channel').onclick = function () { zap(-1); };
  el('next-channel').onclick = function () { zap(1); };
  el('channel-entry-button').onclick = openChannelEntry;
  Array.prototype.forEach.call(channelDialog.querySelectorAll('[data-channel-digit]'), function (button) {
    button.onclick = function () { appendChannelDigit(button.getAttribute('data-channel-digit'), false); };
  });
  el('channel-entry-clear').onclick = function () { numberBuffer = ''; updateChannelEntry(); };
  el('channel-entry-delete').onclick = function () { numberBuffer = numberBuffer.slice(0, -1); updateChannelEntry(); };
  el('channel-entry-cancel').onclick = function () { numberBuffer = ''; closeDialog(channelDialog); };
  el('channel-entry-tune').onclick = function () {
    var channel = channelForNumber(numberBuffer);
    if (channel) { closeDialog(channelDialog); tuneNumberChannel(channel); }
  };
  el('play-button').onclick = togglePlayback;
  el('captions-button').onclick = toggleCaptions;
  el('playback-status').onclick = syncToLive;
  el('fullscreen-button').innerHTML = icon('fullscreen');
  el('retry-button').onclick = function () { if (retryAction) retryAction(); };
  el('settings-button').onclick = function () { openDialog(settings, 'idle-select'); };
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
  document.addEventListener('keydown', function (event) {
    var code = event.keyCode || event.which, key = event.key;
    view.activity();
    if (categoryPickerOpen()) {
      if (code === 461 || key === 'Escape' || key === 'BrowserBack' || key === 'Backspace') {
        event.preventDefault(); closeCategoryPicker(); el('category-button').focus(); return;
      }
      if (code === 37 || code === 38 || code === 39 || code === 40) {
        event.preventDefault(); categoryCursor += (code === 37 || code === 38) ? -1 : 1; focusCategoryCursor(); return;
      }
      if (code === 13 || code === 32) {
        event.preventDefault(); var option = el('categories').children[categoryCursor];
        if (option) option.click();
        return;
      }
      if (key === 'Tab') { closeCategoryPicker(); el('category-button').focus(); }
      return;
    }
    if (code === 461 || key === 'Escape' || key === 'BrowserBack' || (key === 'Backspace' && event.target.tagName !== 'INPUT')) { event.preventDefault(); back(); return; }
    if ((config.infoKeyCodes || []).indexOf(code) >= 0 || (config.infoKeys || []).indexOf(key) >= 0) {
      event.preventDefault();
      if (!event.repeat) { if (!detailsDialog.hidden) closeDialog(detailsDialog); else if (!dialogScope()) showDetails(); }
      return;
    }
    if (code === 403 || key === 'ColorF0Red' || key === 'Red') { event.preventDefault(); if (!event.repeat) syncToLive(); return; }
    if (code === 404 || key === 'ColorF1Green' || key === 'Green') { event.preventDefault(); if (!event.repeat) { if (!detailsDialog.hidden) closeDialog(detailsDialog); else if (!dialogScope()) showDetails(); } return; }
    if (code === 405 || key === 'ColorF2Yellow' || key === 'Yellow') { event.preventDefault(); if (!event.repeat && activeChannel) toggleFavorite(activeChannel.id); return; }
    if (code === 406 || key === 'ColorF3Blue' || key === 'Blue') { event.preventDefault(); if (!event.repeat) { if (view.mode === 'watch') view.guide(); else view.watch('key'); } return; }
    if (!dialogScope() && (key === 'c' || key === 'C')) { event.preventDefault(); if (!event.repeat) toggleCaptions(); return; }
    var numericKey = /^\d$/.test(key) ? key : /^(?:Digit|Numpad)(\d)$/.exec(key);
    var digit = typeof numericKey === 'string' ? numericKey : numericKey ? numericKey[1] : code >= 48 && code <= 57 ? String(code - 48) : code >= 96 && code <= 105 ? String(code - 96) : '';
    if (digit) {
      if (!dialogScope() || dialogScope() === channelDialog) {
        event.preventDefault(); if (!event.repeat) appendChannelDigit(digit, !dialogScope()); return;
      }
    }
    if (numberBuffer && !dialogScope() && code === 13) { event.preventDefault(); commitChannelNumber(); return; }
    if (dialogScope() && event.target.tagName === 'SELECT') {
      if (code === 38 || code === 40) { event.preventDefault(); moveFocus(code === 38 ? 'up' : 'down'); }
      else if (code === 37 || code === 39) {
        event.preventDefault(); var select = event.target;
        select.selectedIndex = Math.max(0, Math.min(select.options.length - 1, select.selectedIndex + (code === 39 ? 1 : -1)));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return;
    }
    if (event.target === el('details-description') && (code === 38 || code === 40)) {
      var region = event.target, delta = code === 40 ? 100 : -100;
      if ((delta > 0 && region.scrollTop + region.clientHeight < region.scrollHeight - 2) || (delta < 0 && region.scrollTop > 0)) {
        event.preventDefault(); region.scrollTop += delta; return;
      }
    }
    if (event.target === el('volume-slider')) {
      if (code === 37 || code === 39) { event.preventDefault(); setAudioVolume(Number(event.target.value) + (code === 39 ? 5 : -5)); return; }
      if (code === 36 || code === 35) { event.preventDefault(); setAudioVolume(code === 36 ? 0 : 100); return; }
      if (code === 13) { event.preventDefault(); toggleMute(); return; }
    }
    var direction = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[code];
    if (direction) { event.preventDefault(); if (view.mode === 'watch') view.guide(); else moveFocus(direction); return; }
    if (key === 'Tab') {
      if (view.mode === 'watch') { event.preventDefault(); view.guide(); return; }
      var scope = dialogScope();
      if (scope) {
        var nodes = focusable(scope), index = nodes.indexOf(document.activeElement);
        event.preventDefault(); nodes[(index + (event.shiftKey ? -1 : 1) + nodes.length) % nodes.length].focus();
      }
      return;
    }
    if (dialogScope()) return;
    if (key === 'm' || key === 'M') { event.preventDefault(); if (!event.repeat) toggleMute(); return; }
    if (config.fullscreenKeyCodes.indexOf(code) >= 0 || config.fullscreenKeys.indexOf(key) >= 0) {
      event.preventDefault(); if (!event.repeat) { if (view.mode === 'watch') view.guide(); else view.watch('key'); } return;
    }
    if (config.channelUpKeyCodes.indexOf(code) >= 0 || key === 'PageUp') { event.preventDefault(); zap(1); return; }
    if (config.channelDownKeyCodes.indexOf(code) >= 0 || key === 'PageDown') { event.preventDefault(); zap(-1); return; }
    if (code === 13 && view.mode === 'watch') { event.preventDefault(); view.guide(); return; }
    if (code === 13 && event.target === document.body) { event.preventDefault(); el('fullscreen-button').focus(); return; }
    if (code === 415 || key === 'MediaPlay') { event.preventDefault(); timeshift = true; player.play(); }
    else if (code === 19 || key === 'MediaPause') { event.preventDefault(); player.pause(); }
    else if (key === 'MediaPlayPause' || key === ' ') { event.preventDefault(); togglePlayback(); }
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
    view.setVisible(!document.hidden);
    if (!document.hidden && channels.length) refreshSchedules(true);
  });
  window.addEventListener('offline', function () { view.setPlaying(false); view.guide(); message('Sem conexão', 'Verifique a internet da TV e tente novamente.', true); });
  window.addEventListener('online', function () { if (channels.length) refreshSchedules(true); else initialize(); });
  function refreshGuideLayout() {
    cancelAnimationFrame(guideResize);
    guideResize = requestAnimationFrame(function () { drawGuide(); revealTunedChannel(); });
  }
  window.addEventListener('resize', refreshGuideLayout);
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
    var guideKey = guideWindowStart(Date.now()) + ':' + guideSpan;
    if (guideKey !== lastGuideKey && view.mode !== 'watch' && !dialogScope()) drawGuide();
    updateLines();
  }, 1000);
  setInterval(function () { if (!document.hidden && channels.length) refreshSchedules(false); }, 60000);
}());
