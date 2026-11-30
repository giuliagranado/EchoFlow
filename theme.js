// EchoFlow site theme. Loaded as a blocking script in <head>: applies the saved choice before
// first paint, then connects every [data-theme-toggle] button after DOMContentLoaded.
// Dark is the default for everyone; light only when the visitor picks it.
(function () {
  var KEY = 'echoflow-theme';
  var COLORS = { dark: '#0b0d11', light: '#f3f6f4' };
  var root = document.documentElement;

  function saved() {
    try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark'; } catch (e) { return 'dark'; }
  }
  function save(theme) {
    try { localStorage.setItem(KEY, theme); } catch (e) {}
  }
  function apply(theme) {
    if (theme === 'light') root.setAttribute('data-theme', 'light');
    else root.removeAttribute('data-theme');
    var tc = document.querySelector('meta[name="theme-color"]');
    var cs = document.querySelector('meta[name="color-scheme"]');
    if (tc) tc.setAttribute('content', COLORS[theme]);
    if (cs) cs.setAttribute('content', theme);
    var label = theme === 'light' ? 'Usar tema escuro' : 'Usar tema claro';
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) buttons[i].setAttribute('aria-label', label);
  }

  // Kept here, not read from the page: during a transition the attribute is still the old one.
  var chosen = saved();
  apply(chosen);

  document.addEventListener('DOMContentLoaded', function () {
    apply(chosen);
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].addEventListener('click', function () {
        var next = chosen = chosen === 'light' ? 'dark' : 'light';
        save(next);
        var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!document.startViewTransition || reduce) { apply(next); return; }
        // The new theme opens in a circle from the button. It is a snapshot, so no CSS transition on the page changes.
        var box = this.getBoundingClientRect();
        var x = box.left + box.width / 2, y = box.top + box.height / 2;
        var r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
        document.startViewTransition(function () { apply(next); }).ready.then(function () {
          root.animate(
            { clipPath: ['circle(0px at ' + x + 'px ' + y + 'px)', 'circle(' + r + 'px at ' + x + 'px ' + y + 'px)'] },
            { duration: 620, easing: 'cubic-bezier(0.77, 0, 0.175, 1)', pseudoElement: '::view-transition-new(root)' }
          );
        }).catch(function () { /* skipped by a newer switch: the theme is already applied */ });
      });
    }
  });
})();
