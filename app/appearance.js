/* Aplica preferências antes do primeiro desenho para evitar flashes de tema. */
(function () {
  var theme = 'light', font = 'normal';
  try { theme = localStorage.getItem('sintonia.theme') || theme; font = localStorage.getItem('sintonia.font') || font; } catch (e) {}
  document.documentElement.setAttribute('data-theme', theme === 'dark' ? 'dark' : 'light');
  document.documentElement.setAttribute('data-font', ['small', 'normal', 'large', 'extra-large'].indexOf(font) >= 0 ? font : 'normal');
}());
