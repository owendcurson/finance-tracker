var CACHE_NAME = 'payunite-v125';
var ASSETS = [
  './index.html',
  './404.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon-192.svg',
  './icon-512.svg',
  './modules/state.js',
  './modules/constants.js',
  './modules/tax.js',
  './modules/utils.js',
  './modules/firebase.js',
  './modules/payday.js',
  './modules/theme.js',
  './modules/ui.js',
  './modules/pots.js',
  './modules/inbox.js',
  './modules/charts.js',
  './modules/achievements.js',
  './modules/insights.js',
  './modules/tracker.js',
  './modules/history.js',
  './modules/dashboard.js',
  './modules/settings.js',
  './modules/auth.js',
  './modules/notifications.js',
  './modules/payday_modal.js',
  './modules/goals.js',
  './modules/router.js',
  './modules/privacy.js',
  './modules/tax-year.js',
  './modules/budget.js',
  './modules/cost-of-living.js',
  './modules/benefits.js',
  './modules/legal.js',
  './modules/crypto.js',
  './modules/secure-store.js',
  './modules/vault.js',
  './modules/passphrase.js',
  './modules/payslip.js',
  './modules/payslip-ui.js',
  './modules/savings.js',
  './modules/security.js',
  './modules/security-ui.js',
  './modules/passkeys.js',
  './modules/recommend.js',
  './modules/tools.js',
  './modules/planner.js',
  './modules/planner-data.js',
  './modules/planner-ui.js',
  './modules/planner-chat.js',
  './modules/themes.js',
  './modules/invites.js',
  './modules/invites-ui.js',
  './modules/tickets-ui.js',
  './modules/payday-ui.js',
  './modules/themes-ui.js',
  './themes/nye.css',
  './modules/savings-ui.js',
  './modules/onboarding.js',
  './modules/demo.js',
  './modules/offline.js',
  './modules/splash.js',
  './assets/logo-mark.svg',
  './assets/logo-mark-app-icon.svg',
];
var CDN_ASSETS = [
  'https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js'
];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return cache.addAll(ASSETS.map(function(url) { return new Request(url, { cache: 'reload' }); })).then(function() {
        return Promise.all(CDN_ASSETS.map(function(url) {
          return fetch(url, { mode: 'cors' }).then(function(resp) {
            if (resp.ok) return cache.put(url, resp);
          }).catch(function() {});
        }));
      });
    }).then(function() {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(names) {
      return Promise.all(
        names.filter(function(name) { return name !== CACHE_NAME; })
            .map(function(name) { return caches.delete(name); })
      );
    }).then(function() { return self.clients.claim(); })
  );
});

self.addEventListener('push', function(event) {
  var data = {};
  if (event.data) {
    try { data = event.data.json(); } catch (e) { data = { title: 'PayUnite', body: event.data.text() }; }
  }
  var title = data.title || 'PayUnite';
  var options = {
    body: data.body || '',
    icon: './icon-192.svg',
    badge: './icon-192.svg',
    tag: data.tag || 'finance-tracker',
    data: { url: data.url || './index.html' }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  var target = (event.notification.data && event.notification.data.url) || './index.html';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list) {
      for (var i = 0; i < list.length; i++) {
        var client = list[i];
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    })
  );
});

self.addEventListener('message', function(event) {
  var d = event.data || {};
  if (d.type === 'show-notification') {
    var title = d.title || 'PayUnite';
    var options = {
      body: d.body || '',
      icon: './icon-192.svg',
      badge: './icon-192.svg',
      tag: d.tag || 'finance-tracker',
      data: { url: d.url || './index.html' }
    };
    if (self.registration && self.registration.showNotification) {
      self.registration.showNotification(title, options);
    }
  }
});

// Only static files are cached. API responses (Firestore, auth, contact form)
// are never stored.
var STATIC_HOSTS = ['www.gstatic.com', 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('fetch', function(event) {
  var url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  // Email links carry one-time codes, so they are never cached.
  if (url.pathname.indexOf('/auth-action') === 0) return;
  if (url.origin !== self.location.origin && STATIC_HOSTS.indexOf(url.hostname) === -1) return;
  var save = function(response) {
    if (response && response.status === 200 && (response.type === 'basic' || response.type === 'cors')) {
      var clone = response.clone();
      caches.open(CACHE_NAME).then(function(cache) { cache.put(event.request, clone); });
    }
    return response;
  };
  if (url.origin === self.location.origin) {
    // Our own files: network first, so the page, styles and scripts always match.
    // The cache is only for working offline.
    event.respondWith(
      fetch(event.request, { cache: 'no-cache' }).then(save).catch(function() {
        return caches.match(event.request).then(function(cached) {
          return cached || (event.request.mode === 'navigate' ? caches.match('./index.html') : Response.error());
        });
      })
    );
    return;
  }
  // Versioned third-party files never change, so the cache comes first.
  event.respondWith(
    caches.match(event.request).then(function(cached) {
      return cached || fetch(event.request).then(save);
    })
  );
});
