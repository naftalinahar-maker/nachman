// Registers offline mode and shows an "install" button when the browser allows it.
(function () {
  var root = document.currentScript.src.replace(/pwa\.js(\?.*)?$/, '');
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register(root + 'sw.js', { scope: root }).catch(function () {});
    });
  }
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    var btn = document.getElementById('installBtn');
    if (btn) btn.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', function () {
    var btn = document.getElementById('installBtn');
    if (btn) btn.classList.add('hidden');
  });
  document.addEventListener('click', function (e) {
    if (!e.target || e.target.id !== 'installBtn' || !deferred) return;
    deferred.prompt();
    deferred.userChoice.finally(function () { deferred = null; e.target.classList.add('hidden'); });
  });
})();
