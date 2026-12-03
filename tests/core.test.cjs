const test = require('node:test');
const assert = require('node:assert/strict');
const { resolve, schedule, ViewMode } = require('../app/core.js');
const channel = { id: 'test', episodes: [{ id: 'a', duration: 10 }, { id: 'b', duration: 20 }] };
test('a grade resolve limites de episódios e repetições sem depender do fuso', () => {
  assert.equal(resolve(channel, 9999).episode.id, 'a');
  assert.equal(resolve(channel, 10000).episode.id, 'b');
  assert.equal(resolve(channel, 30000).episode.id, 'a');
  assert.equal(resolve(channel, -1000).offset, 19);
  assert.equal(resolve(channel, 41000).start, 40000);
});
test('a grade inclui o episódio que começou antes da janela e é contígua', () => {
  const entries = schedule(channel, 5000, 45000);
  assert.equal(entries[0].start, 0);
  assert.equal(entries.at(-1).end, 60000);
  for (let i = 1; i < entries.length; i++) assert.equal(entries[i].start, entries[i - 1].end);
});
function fixture(idleMs = 20000) {
  let now = 0, id = 0; const tasks = new Map(), changes = [];
  const view = new ViewMode({ idleMs, onChange: (...args) => changes.push(args),
    setTimer(fn, delay) { const key = ++id; tasks.set(key, { at: now + delay, fn }); return key; },
    clearTimer(key) { tasks.delete(key); }
  });
  return { view, changes, tick(ms) {
    now += ms;
    for (const [key, task] of tasks) if (task.at <= now) { tasks.delete(key); task.fn(); }
  }};
}
test('inicia na grade e inatividade só entra em vídeo durante reprodução', () => {
  const f = fixture(); f.tick(60000); assert.equal(f.view.mode, 'guide');
  f.view.setPlaying(true); f.tick(19999); assert.equal(f.view.mode, 'guide');
  f.tick(1); assert.equal(f.view.mode, 'watch'); assert.deepEqual(f.changes, [['watch', 'idle']]);
});
test('interação reinicia o prazo e voltar rearma o prazo completo', () => {
  const f = fixture(); f.view.setPlaying(true); f.tick(15000); f.view.activity();
  f.tick(15000); assert.equal(f.view.mode, 'guide'); f.tick(5000); assert.equal(f.view.mode, 'watch');
  f.view.guide(); f.tick(19999); assert.equal(f.view.mode, 'guide'); f.tick(1); assert.equal(f.view.mode, 'watch');
});
test('pausa, app oculto e diálogo suspendem a entrada automática', () => {
  for (const setter of ['setPlaying', 'setVisible', 'setBlocked']) {
    const f = fixture(); f.view.setPlaying(true); f.tick(19000);
    const disabled = setter === 'setBlocked';
    f.view[setter](disabled); f.tick(60000); assert.equal(f.view.mode, 'guide');
    f.view[setter](!disabled); f.tick(19999); assert.equal(f.view.mode, 'guide');
    f.tick(1); assert.equal(f.view.mode, 'watch');
  }
});
test('timer desativado mantém entrada explícita por botão ou tecla', () => {
  const f = fixture(0); f.view.setPlaying(true); f.tick(999999); assert.equal(f.view.mode, 'guide');
  f.view.watch('button'); assert.equal(f.view.mode, 'watch');
  f.view.watch('key'); assert.equal(f.changes.length, 1);
});
