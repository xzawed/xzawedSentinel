// Dashboard theme controller: light/dark mode + accent color, persisted in localStorage.
// The <head> in App.razor applies the saved choice BEFORE first paint (no flash); this file
// wires the topbar controls and keeps their pressed-state in sync. Clicks are handled by
// event delegation so it works regardless of when Blazor renders the buttons.
(function () {
  var root = document.documentElement;
  var ACCENTS = ['teal', 'blue', 'violet', 'pink'];

  function currentTheme() {
    var t = localStorage.getItem('sentinel-theme');
    if (t === 'light' || t === 'dark') return t;
    return (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  function currentAccent() {
    var a = localStorage.getItem('sentinel-accent');
    return ACCENTS.indexOf(a) >= 0 ? a : 'teal';
  }

  // Apply immediately (App.razor's head script normally already did this — harmless to repeat).
  root.setAttribute('data-theme', currentTheme());
  root.setAttribute('data-accent', currentAccent());

  function syncPressed() {
    var theme = root.getAttribute('data-theme');
    var accent = root.getAttribute('data-accent');
    document.querySelectorAll('[data-set-theme]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-set-theme') === theme));
    });
    document.querySelectorAll('[data-set-accent]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-set-accent') === accent));
    });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target.closest('[data-set-theme]') : null;
    if (t) {
      root.setAttribute('data-theme', t.getAttribute('data-set-theme'));
      localStorage.setItem('sentinel-theme', t.getAttribute('data-set-theme'));
      syncPressed();
      return;
    }
    var a = e.target.closest ? e.target.closest('[data-set-accent]') : null;
    if (a && ACCENTS.indexOf(a.getAttribute('data-set-accent')) >= 0) {
      root.setAttribute('data-accent', a.getAttribute('data-set-accent'));
      localStorage.setItem('sentinel-accent', a.getAttribute('data-set-accent'));
      syncPressed();
    }
  });

  if (document.readyState !== 'loading') syncPressed();
  else document.addEventListener('DOMContentLoaded', syncPressed);
  window.addEventListener('load', syncPressed);
})();
