// Applies the theme this browser last used before the page first paints, so a
// light-mode user does not see the dark default flash while the app loads.
// A classic blocking script (CSP allows only same-origin scripts, no inline
// ones). Mirrors applyTheme() in src/web/theme.ts; the app re-applies the
// account's theme once it knows who is signed in.
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem('muster_theme_device') || 'null');
    if (!saved || typeof saved !== 'object') return;
    var html = document.documentElement;
    var mode = saved.mode;
    if (mode === 'system') {
      mode = window.matchMedia && !window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark';
    }
    if (mode === 'dark' || mode === 'light') {
      html.classList.toggle('dark', mode === 'dark');
      html.classList.toggle('light', mode === 'light');
    }
    if (/^[a-z]+$/.test(saved.profile || '')) html.setAttribute('data-profile', saved.profile);
    if (/^[a-z]+$/.test(saved.style || '')) html.setAttribute('data-theme', saved.style);
  } catch (e) {
    // Unreadable storage: keep the defaults in index.html.
  }
})();
