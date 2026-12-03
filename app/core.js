(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TVCore = factory();
}(this, function () {
  'use strict';
  function resolve(channel, timestamp) {
    var episodes = channel.episodes;
    var total = episodes.reduce(function (n, ep) { return n + ep.duration; }, 0);
    if (!episodes.length || !isFinite(total) || total <= 0) throw new Error('Canal sem programação válida');
    var second = Math.floor(timestamp / 1000);
    var cursor = ((second % total) + total) % total;
    for (var i = 0; i < episodes.length; i++) {
      if (cursor < episodes[i].duration) {
        var start = (second - cursor) * 1000;
        return { episode: episodes[i], index: i, offset: cursor, start: start,
          end: start + episodes[i].duration * 1000, key: channel.id + ':' + start };
      }
      cursor -= episodes[i].duration;
    }
  }
  function schedule(channel, start, end) {
    var entries = [], slot = resolve(channel, start);
    while (slot.start < end && entries.length < 300) {
      entries.push(slot);
      slot = resolve(channel, slot.end);
    }
    return entries;
  }
  /* A UI pode ocupar a tela toda sem entrar no modo só vídeo.
     O timer só é armado com reprodução ativa e sem diálogos. */
  function ViewMode(options) {
    this.idleMs = options.idleMs;
    this.onChange = options.onChange;
    this.setTimer = options.setTimer || function (fn, delay) { return setTimeout(fn, delay); };
    this.clearTimer = options.clearTimer || function (id) { clearTimeout(id); };
    this.mode = 'guide';
    this.playing = false;
    this.visible = true;
    this.blocked = false;
    this.timer = null;
  }
  ViewMode.prototype.arm = function () {
    var self = this;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    if (this.mode !== 'guide' || !this.playing || !this.visible || this.blocked || this.idleMs <= 0) return;
    this.timer = this.setTimer(function () { self.timer = null; self.watch('idle'); }, this.idleMs);
  };
  ViewMode.prototype.activity = function () { this.arm(); };
  ViewMode.prototype.setPlaying = function (value) {
    if (this.playing === value) return;
    this.playing = value;
    this.arm();
  };
  ViewMode.prototype.setVisible = function (value) { this.visible = value; this.arm(); };
  ViewMode.prototype.setBlocked = function (value) { this.blocked = value; this.arm(); };
  ViewMode.prototype.watch = function (reason) {
    if (this.blocked || !this.visible || this.mode === 'watch') return;
    this.mode = 'watch'; this.arm(); this.onChange('watch', reason);
  };
  ViewMode.prototype.guide = function () {
    if (this.mode !== 'guide') { this.mode = 'guide'; this.onChange('guide', 'user'); }
    this.arm();
  };
  return { resolve: resolve, schedule: schedule, ViewMode: ViewMode };
}));
