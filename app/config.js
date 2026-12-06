/* Edite este arquivo para trocar canais, fontes e comportamento do controle. */
window.TV_CONFIG = {
  idleMs: 20000,
  longPressMs: 800,
  numericEntryMs: 2000,
  remoteCodes: { ok:13, left:37, up:38, right:39, down:40, back:461, red:403, green:404, yellow:405, blue:406, play:415, pause:19 },
  fullscreenKeyCodes: [], // A tecla dedicada do controle ainda não foi definida.
  fullscreenKeys: ['f', 'F'], // Atalho somente para testar com teclado.
  channelUpKeyCodes: [33, 427],
  channelDownKeyCodes: [34, 428],
  infoKeyCodes: [457], // Se o controle/webOS repassar Info ao app.
  infoKeys: ['Info', 'i', 'I'],
  channels: [
    {
      id: 'blender', number: '101', name: 'Seleção Blender', category: 'Animação', mark: 'B', color: '#3464f4',
      description: 'Histórias feitas para a tela grande.',
      episodes: [
        { id: 'bunny', title: 'Big Buck Bunny', author: 'Blender Foundation', duration: 596, type: 'youtube', videoId: 'aqz-KE-bpKQ' },
        { id: 'sintel', title: 'Sintel', author: 'Blender Foundation', duration: 888, type: 'youtube', videoId: 'eRsGyueVLvQ' }
      ]
    },
    {
      id: 'bunny', number: '102', name: 'Big Buck Bunny', category: 'Animação', mark: 'BB', color: '#21856e',
      description: 'Um pequeno encontro. Uma grande aventura.',
      episodes: [{ id: 'bunny', title: 'Big Buck Bunny', author: 'Blender Foundation', duration: 596, type: 'youtube', videoId: 'aqz-KE-bpKQ' }]
    },
    {
      id: 'sintel', number: '103', name: 'Sintel', category: 'Curtas', mark: 'S', color: '#a45c3b',
      description: 'Uma jornada pelo universo dos filmes abertos.',
      episodes: [{ id: 'sintel', title: 'Sintel', author: 'Blender Foundation', duration: 888, type: 'youtube', videoId: 'eRsGyueVLvQ' }]
    }
  ]
};
