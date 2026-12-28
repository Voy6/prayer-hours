(function () {
  var t = 'dark';
  try { var v = localStorage.getItem('prayerTrackerTheme'); if (v === 'light' || v === 'dark') t = v; } catch (e) {}
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="color-scheme"]');
  if (m) m.setAttribute('content', t === 'dark' ? 'dark' : 'only light');
})();
