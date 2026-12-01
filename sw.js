/* 피클 비서실 service worker
   - data.json과 페이지는 네트워크 우선 → 매일 06:00 갱신분이 열자마자 반영
   - 이미지·아이콘은 캐시 우선 후 백그라운드 갱신
*/
var VERSION = 'pickle-office-v65';
var PRECACHE = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './data.json',
  './data/apartments.json',
  './manifest.json',
  './img/room.jpg',
  './img/pickle.png',
  './img/illo_tasks.png',
  './img/illo_alarm.png',
  './img/illo_notes.png',
  './img/illo_ai.png',
  './img/gemini.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(VERSION).then(function (c) {
      return Promise.all(PRECACHE.map(function (u) {
        return c.add(new Request(u, { cache: 'reload' })).catch(function () {});
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isFresh(url) {
  return url.pathname.endsWith('/data.json') ||
         url.pathname.endsWith('/apartments.json') ||
         url.pathname.endsWith('.js') ||
         url.pathname.endsWith('.css') ||
         url.pathname.endsWith('/') ||
         url.pathname.endsWith('/index.html') ||
         url.pathname.endsWith('/sw.js');
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 외부 CDN 등은 그대로

  if (req.mode === 'navigate' || isFresh(url)) {
    // 네트워크 우선, 실패하면 캐시
    e.respondWith((async function () {
      try {
        var net = await fetch(req, { cache: 'no-store' });
        var c = await caches.open(VERSION);
        c.put(req, net.clone());
        return net;
      } catch (err) {
        var cached = await caches.match(req, { ignoreSearch: true });
        return cached || (await caches.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // 정적 자원: 캐시 우선 + 백그라운드 갱신
  e.respondWith((async function () {
    var cached = await caches.match(req, { ignoreSearch: true });
    if (cached) {
      fetch(req).then(function (net) {
        if (net && net.ok) caches.open(VERSION).then(function (c) { c.put(req, net.clone()); });
      }).catch(function () {});
      return cached;
    }
    try {
      var net2 = await fetch(req);
      if (net2 && net2.ok) {
        var c2 = await caches.open(VERSION);
        c2.put(req, net2.clone());
      }
      return net2;
    } catch (err2) {
      return Response.error();
    }
  })());
});
