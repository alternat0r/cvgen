// Runs before the page paints, so dark mode users don't see a flash of light.
// A plain script (not a module) because modules are deferred. Light is the default.
(function () {
  var saved = null;
  try {
    saved = localStorage.getItem('cvgen.theme');
  } catch (e) {
    // Storage blocked: stay on the default.
  }
  document.documentElement.dataset.theme = saved === 'dark' ? 'dark' : 'light';
})();
