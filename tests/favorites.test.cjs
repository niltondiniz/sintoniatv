const test = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../app/favorites.js');
function store(saved) {
  let value = saved;
  return { options: { channelIds:['a','b'], read:() => value, write:(_,next) => {value=next;} }, value:() => value };
}
test('favoritos usam IDs válidos, sem duplicatas, e persistem no adaptador', () => {
  const data = store('["a","a","removed",42]');
  const favorites = createStore(data.options);
  assert.deepEqual(favorites.list(),['a']);
  assert.equal(favorites.toggle('b'),true); assert.equal(favorites.has('b'),true);
  assert.deepEqual(createStore(data.options).list(),['a','b']);
  favorites.toggle('a'); assert.deepEqual(favorites.list(),['b']);
  assert.equal(favorites.toggle('unknown'),false);
  const copied = favorites.list(); copied.push('a'); assert.deepEqual(favorites.list(),['b']);
});
test('dados locais inválidos não impedem usar favoritos', () => {
  for (const value of ['bad-json','{}','null','false']) assert.deepEqual(createStore(store(value).options).list(),[]);
});
