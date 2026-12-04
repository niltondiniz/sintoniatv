(function () {
  'use strict';
  var apiPromise = null;
  function youtubeAPI() {
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { apiPromise = null; reject(new Error('O YouTube não respondeu. Verifique a conexão e tente novamente.')); }, 18000);
      window.onYouTubeIframeAPIReady = function () { clearTimeout(timer); resolve(window.YT); };
      var previous = document.getElementById('youtube-api');
      if (previous) previous.parentNode.removeChild(previous);
      var script = document.createElement('script');
      script.id = 'youtube-api';
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = function () { clearTimeout(timer); apiPromise = null; reject(new Error('Não foi possível carregar o player do YouTube.')); };
      document.head.appendChild(script);
    });
    return apiPromise;
  }
  function Player(host, events) {
    this.host = host; this.events = events; this.player = null; this.epoch = 0;
    this.playing = false; this.ready = false; this.slot = null;
    this.volume = 100; this.muted = false; this.captionsEnabled = false;
    this.autoplayPending = false; this.autoplayTimer = null;
    this.autoplayRetried = false; this.autoplayFailed = false; this.userPaused = false;
  }
  Player.prototype.dispose = function () {
    clearTimeout(this.autoplayTimer); this.autoplayTimer = null;
    this.autoplayPending = false;
    this.epoch++; this.ready = false; this.playing = false;
    if (this.player) { try { this.player.destroy(); } catch (e) {} }
    this.player = null;
    this.host.innerHTML = '';
  };
  Player.prototype.load = function (slot, options) {
    options = options || {};
    this.dispose();
    var self = this, epoch = this.epoch;
    this.slot = slot;
    var resume = options.resume !== false;
    this.autoplayPending = resume; this.autoplayRetried = false; this.autoplayFailed = false; this.userPaused = !resume;
    this.events.state('loading');
    if (location.protocol !== 'https:' && location.protocol !== 'http:') {
      this.events.error('Para reproduzir YouTube, abra a interface por HTTP na rede interna ou por HTTPS. O player pode recusar a origem local do pacote.');
      return;
    }
    youtubeAPI().then(function (YT) {
      if (epoch !== self.epoch) return;
      var target = document.createElement('div'); self.host.appendChild(target);
      self.events.state('embedded');
      self.player = new YT.Player(target, {
        width: '100%', height: '100%', videoId: slot.episode.videoId,
        playerVars: { autoplay: resume ? 1 : 0, mute: self.muted ? 1 : 0, playsinline: 1, controls: 1, disablekb: 1, fs: 0, rel: 0,
          cc_load_policy: self.captionsEnabled ? 1 : 0, cc_lang_pref: 'pt-BR',
          start: Math.floor(options.startAt === undefined ? slot.offset : options.startAt), origin: location.origin, hl: 'pt-BR' },
        events: {
          onReady: function () {
            if (epoch !== self.epoch) return;
            self.ready = true;
            self.player.setVolume(self.volume);
            if (self.muted) self.player.mute(); else self.player.unMute();
            // Reposiciona pelo relógio da grade após o player estar pronto.
            var startAt = options.startAt === undefined ? Math.max(0, (Date.now() - slot.start) / 1000) : Math.max(0, options.startAt);
            self.player.seekTo(startAt, true);
            /* Mantém os controles e anúncios oficiais do YouTube acessíveis. */
            var frame = self.player.getIframe();
            frame.title = slot.episode.title + ' — YouTube'; frame.tabIndex = -1;
            var permissions = frame.getAttribute('allow') || '';
            if (!/(^|;)\s*autoplay\b/.test(permissions)) frame.setAttribute('allow', permissions + (permissions ? '; ' : '') + 'autoplay');
            if (resume) self.player.playVideo(); else self.player.pauseVideo();
            if (self.autoplayPending && !self.userPaused) {
              self.autoplayTimer = setTimeout(function () {
                if (epoch !== self.epoch || !self.autoplayPending || self.userPaused || document.hidden) return;
                var state = typeof self.player.getPlayerState === 'function' ? self.player.getPlayerState() : -1;
                if (state !== 1 && state !== 3 && !self.autoplayRetried) {
                  self.autoplayRetried = true; self.player.playVideo();
                }
              }, 1800);
            }
            self.events.state(self.autoplayFailed ? 'autoplay-blocked' : 'ready');
          },
          onAutoplayBlocked: function () {
            if (epoch !== self.epoch || self.userPaused) return;
            self.autoplayFailed = true; self.autoplayPending = false; clearTimeout(self.autoplayTimer);
            if (self.ready) self.events.state('autoplay-blocked');
          },
          onStateChange: function (event) {
            if (epoch !== self.epoch) return;
            self.playing = event.data === YT.PlayerState.PLAYING;
            if (event.data === YT.PlayerState.PLAYING) {
              self.autoplayPending = false; clearTimeout(self.autoplayTimer);
              self.autoplayFailed = false;
              self.events.state('playing');
            }
            else if (event.data === YT.PlayerState.PAUSED) self.events.state('paused');
            else if (event.data === YT.PlayerState.BUFFERING) self.events.state('buffering');
            else if (event.data === YT.PlayerState.ENDED) self.events.ended();
          },
          onError: function (event) {
            if (epoch !== self.epoch) return;
            self.playing = false;
            self.autoplayPending = false; clearTimeout(self.autoplayTimer);
            var message = event.data === 153 ? 'O YouTube recusou a identificação desta página. Confira a hospedagem HTTPS e a política de referência.' :
              (event.data === 101 || event.data === 150) ? 'O autor não permite reproduzir este vídeo em outros apps. Escolha outro canal.' :
              event.data === 100 ? 'Este vídeo foi removido ou está privado. Escolha outro canal.' : 'Não foi possível reproduzir este vídeo. Tente novamente ou escolha outro canal.';
            self.events.error(message, event.data, slot);
          }
        }
      });
    }).catch(function (error) { if (epoch === self.epoch) self.events.error(error.message); });
  };
  Player.prototype.pause = function () {
    this.userPaused = true; this.autoplayPending = false; clearTimeout(this.autoplayTimer);
    if (this.ready) this.player.pauseVideo();
  };
  Player.prototype.play = function () { this.userPaused = false; this.autoplayFailed = false; if (this.ready) this.player.playVideo(); };
  Player.prototype.seek = function (second) { if (this.ready) { this.player.seekTo(second, true); this.player.playVideo(); } };
  Player.prototype.time = function () { return this.ready ? this.player.getCurrentTime() : null; };
  Player.prototype.duration = function () { return this.ready ? this.player.getDuration() : null; };
  Player.prototype.setVolume = function (value) {
    this.volume = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    if (this.ready) this.player.setVolume(this.volume);
  };
  Player.prototype.setMuted = function (value) {
    this.muted = Boolean(value);
    if (this.ready) { if (this.muted) this.player.mute(); else this.player.unMute(); }
  };
  Player.prototype.setCaptionsEnabled = function (value) {
    value = Boolean(value);
    if (this.captionsEnabled === value) return;
    this.captionsEnabled = value;
    if (this.ready && this.player && this.slot) {
      var currentTime = this.player.getCurrentTime();
      var resume = this.playing && !this.userPaused;
      this.load(this.slot, { startAt: currentTime, resume: resume });
      return;
    }
  };
  Player.prototype.audio = function () {
    if (this.ready) {
      var volume = this.player.getVolume();
      if (typeof volume === 'number' && isFinite(volume)) this.volume = Math.max(0, Math.min(100, Math.round(volume)));
      this.muted = this.player.isMuted();
    }
    return { volume: this.volume, muted: this.muted };
  };
  window.TVPlayer = Player;
}());
