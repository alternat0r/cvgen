// Turns on offline use. Without it (or if it fails) the app still works while online.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Offline use isn’t available:', error));
}
