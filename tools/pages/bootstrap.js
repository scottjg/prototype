// A first navigation to Pages lacks the isolation headers required by KiCad.
// Wait before starting Claude CAD so a reload can never discard a user's edits.
async function start() {
  const key = 'bench-isolation:' + new URL('.', location.href).pathname;
  if ('serviceWorker' in navigator && window.isSecureContext) {
    try {
      const sw = navigator.serviceWorker;
      if (crossOriginIsolated) {
        sessionStorage.removeItem(key);
      } else if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, '1');
        const ready = async () => {
          await sw.register('./isolate.js', { scope: './', updateViaCache: 'none' });
          await sw.ready;
          if (!sw.controller)
            await new Promise((resolve) =>
              sw.addEventListener('controllerchange', resolve, { once: true }),
            );
        };
        await Promise.race([
          ready(),
          new Promise((_, reject) => setTimeout(() => reject(Error('Isolation timed out')), 8000)),
        ]);
        location.reload();
        return;
      }
    } catch (error) {
      console.warn('KiCad isolation unavailable', error);
    }
  }
  await import('./ui.js');
}
start().catch((error) => {
  document.getElementById('run').textContent = 'Load failed. Refresh to retry.';
  console.error(error);
});
