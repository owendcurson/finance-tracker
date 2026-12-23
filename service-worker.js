// Maintenance: remove the cached app. Saved data is not touched.
self.addEventListener('install', function () { self.skipWaiting(); });

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) { return Promise.all(keys.map(function (k) { return caches.delete(k); })); })
      .then(function () { return self.clients.claim(); })
      .then(function () { return self.clients.matchAll({ type: 'window' }); })
      .then(function (pages) {
        pages.forEach(function (page) { page.navigate(page.url).catch(function () {}); });
      })
  );
});
