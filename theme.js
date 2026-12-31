(function () {
  var h = new Date().getHours(), t = h >= 7 && h < 19 ? 'light' : 'dark';   // Auto, unless a choice is saved
  try { var v = localStorage.getItem('prayerTrackerTheme'); if (v === 'light' || v === 'dark') t = v; } catch (e) {}
  document.documentElement.setAttribute('data-theme', t);
  var m = document.querySelector('meta[name="color-scheme"]');
  if (m) m.setAttribute('content', t === 'dark' ? 'dark' : 'only light');
})();
