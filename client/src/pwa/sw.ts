/// <reference lib="webworker" />

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: unknown };

// Point d'injection requis par vite-plugin-pwa (injectManifest). On ne fait pas de
// précache offline ici : l'objectif est surtout de recevoir les notifications push.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _manifest = self.__WB_MANIFEST;
void _manifest;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Réception d'une notification push (rappel de publication).
self.addEventListener('push', (event) => {
  const data = (() => {
    try {
      return event.data?.json() ?? {};
    } catch {
      return {};
    }
  })() as { title?: string; body?: string; url?: string };

  event.waitUntil(
    self.registration.showNotification(data.title ?? 'Feed Studio', {
      body: data.body ?? '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url ?? '/' },
    }),
  );
});

// Clic sur la notification -> ouvre le post prêt à publier.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data as { url?: string })?.url ?? '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        void client.focus();
        if ('navigate' in client) void (client as WindowClient).navigate(url);
        return;
      }
      return self.clients.openWindow(url);
    }),
  );
});
