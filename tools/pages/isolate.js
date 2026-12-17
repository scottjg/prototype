// This worker has no cache. Only change responses inside this project.
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const documentOrWorker = ['document', 'iframe', 'worker', 'sharedworker'].includes(
    request.destination,
  );
  const path = new URL(request.url).pathname;
  const mime = path.endsWith('.wasm')
    ? 'application/wasm'
    : path.endsWith('.mjs')
      ? 'text/javascript'
      : null;
  if (!documentOrWorker && !mime) return;
  event.respondWith(
    (async () => {
      const response = await fetch(request);
      if (
        !response.ok ||
        response.status === 206 ||
        !response.url.startsWith(self.registration.scope)
      )
        return response;
      const headers = new Headers(response.headers);
      if (documentOrWorker) {
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
      }
      if (mime) headers.set('Content-Type', mime);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    })(),
  );
});
