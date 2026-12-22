// Loaded before the page hydrates: the browser may offer installing at any
// moment, so keep its offer until the page chooses to show it.
(function () {
  function changed() { window.dispatchEvent(new Event("openjury:install-prompt")); }
  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    window.__openjuryInstallPrompt = event;
    changed();
  });
  window.addEventListener("appinstalled", function () {
    window.__openjuryInstallPrompt = null;
    window.__openjuryInstalled = true;
    changed();
  });
})();
