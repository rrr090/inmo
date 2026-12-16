// Loaded first in <head>: applies the saved light or dark theme before the page
// draws, so it doesn't flash dark first. theme.js keeps it up to date.
(function () {
  var choice = 'dark';
  try { choice = localStorage.getItem('inmo-theme') || 'dark'; } catch (e) { /* storage blocked */ }
  var light = choice === 'light' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  // The floating timer follows a change made in the main window, and Windows
  // switching between light and dark while that's the choice.
  var media = window.matchMedia('(prefers-color-scheme: light)');
  function apply(next) {
    var isLight = next === 'light' || (next === 'system' && media.matches);
    document.documentElement.dataset.theme = isLight ? 'light' : 'dark';
  }
  window.addEventListener('storage', function (event) {
    if (event.key !== 'inmo-theme') return;
    choice = event.newValue || 'dark';
    apply(choice);
  });
  media.addEventListener('change', function () { if (choice === 'system') apply(choice); });
})();
