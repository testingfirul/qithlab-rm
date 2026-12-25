// Dipasang sebelum halaman digambar supaya tema tidak berkedip.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('qithlab_rm_theme'); } catch (_) {}
  var dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
