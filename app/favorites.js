(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TVFavorites = factory();
}(this, function () {
  'use strict';
  /* A UI depende deste contrato; uma API poderá substituir o adaptador local. */
  function createStore(options) {
    var valid = options.channelIds, ids = [];
    try {
      var saved = JSON.parse(options.read('sintonia.favorites') || '[]');
      if (Array.isArray(saved)) ids = saved.filter(function (id, index) { return valid.indexOf(id) >= 0 && saved.indexOf(id) === index; });
    } catch (error) {}
    return {
      list: function () { return ids.slice(); },
      has: function (id) { return ids.indexOf(id) >= 0; },
      toggle: function (id) {
        if (valid.indexOf(id) < 0) return false;
        var index = ids.indexOf(id);
        if (index < 0) ids.push(id); else ids.splice(index, 1);
        options.write('sintonia.favorites', JSON.stringify(ids));
        return index < 0;
      }
    };
  }
  return { createStore: createStore };
}));
