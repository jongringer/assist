/* 피클 비서실 service worker
   - data.json과 페이지는 네트워크 우선 → 매일 06:00 갱신분이 열자마자 반영
   - 이미지·아이콘은 캐시 우선 후 백그라운드 갱신
*/
var VERSION = 'pickle-office-v234';
var PRECACHE = [
  './',
  './index.html',
  './css/style.css',
  './js/app.js',
  './data.json',
  './data/apartments.json',
  './data/re-news.json',
  './img/re-news/momentum-11-fig1-chart.jpg',
  './img/re-news/momentum-11-fig2-map.jpg',
  './img/re-news/momentum-11-fig3-turning.jpg',
  './shanghai.html',
  './outfit.html',
  './thememap.html',
  './outfit-img/model-base.jpg',
  './outfit-img/tryon-default.jpg',
  './outfit-img/tryon-olive-khaki.jpg',
  './outfit-img/tryon-brentwood-black.jpg',
  './outfit-img/tryon-denim-beige.jpg',
  './outfit-img/tryon-fleece-nb.jpg',
  './outfit-img/tryon-navy-charcoal.jpg',
  './outfit-img/tryon-block-brentwood-wing.jpg',
  './outfit-img/tryon-block-charcoal-wing.jpg',
  './outfit-img/tryon-brentwood-jkt-derby.jpg',
  './outfit-img/tryon-brentwood-slacks.jpg',
  './outfit-img/tryon-brown-olive-wing.jpg',
  './outfit-img/tryon-check-belt-wing.jpg',
  './outfit-img/tryon-check-brentwood-derby.jpg',
  './outfit-img/tryon-check-brentwood-stone.jpg',
  './outfit-img/tryon-check-olive-derby.jpg',
  './outfit-img/tryon-check-olive-indigo.jpg',
  './outfit-img/tryon-denim-brentwood-wing.jpg',
  './outfit-img/tryon-grey-fleece-humtto.jpg',
  './outfit-img/tryon-grey-fleece-wing.jpg',
  './outfit-img/tryon-grey-hood-lemouton.jpg',
  './outfit-img/tryon-knit-brentwood-wing.jpg',
  './outfit-img/tryon-navy-brentwood-wing.jpg',
  './outfit-img/tryon-renoma-black-derby.jpg',
  './outfit-img/tryon-renoma-brentwood-derby.jpg',
  './outfit-img/tryon-sky-brentwood-derby.jpg',
  './outfit-img/tryon-sky-gray-derby.jpg',
  './outfit-img/tryon-sweat-brentwood-wing.jpg',
  './outfit-img/tryon-sweat-fleece-humtto.jpg',
  './outfit-img/tryon-sweat-mid-nb.jpg',
  './outfit-img/tryon-tee-brentwood-wing.jpg',
  './outfit-img/tryon-tee-hood-nb.jpg',
  './outfit-img/tryon-tee-hood-wing.jpg',
  './outfit-img/tryon-tee-light-lemouton.jpg',
  './outfit-img/tryon-tee-summer-white.jpg',
  './outfit-img/tryon-white-brentwood-derby.jpg',
  './outfit-img/tryon-white-olive-derby.jpg',
  './outfit-img/tryon-checkreal-belt-coat-wing.jpg',
  './outfit-img/tryon-checkreal-slacks-hb-derby.jpg',
  './outfit-img/tryon-checkreal-blackjean-coat-derby.jpg',
  './outfit-img/tryon-checkreal-charcoal-coat-wing.jpg',
  './outfit-img/tryon-checkreal-charcoal-fleece-wing.jpg',
  './outfit-img/tryon-checkreal-gray-hb-wing.jpg',
  './outfit-img/tryon-checkreal-gray-coat-wing.jpg',
  './outfit-img/tryon-checkreal-gray-fleece-loafer.jpg',
  './outfit-img/tryon-checkreal-indigo-hb-derby.jpg',
  './outfit-img/tryon-checkreal-indigo-coat-wing.jpg',
  './outfit-img/tryon-checkreal-mid-coat-derby.jpg',
  './outfit-img/tryon-checkreal-chino-coat-wing.jpg',
  './outfit-img/tryon-beige-beigept-hb-derby.jpg',
  './outfit-img/tryon-beige-belt-hb-derby.jpg',
  './outfit-img/tryon-beige-slacks-hb-loafer.jpg',
  './outfit-img/tryon-beige-slacks-hb-wing.jpg',
  './outfit-img/tryon-beige-slacks-fleece-derby.jpg',
  './outfit-img/tryon-beige-slacks-hood-derby.jpg',
  './outfit-img/tryon-beige-blackjean-hb-wing.jpg',
  './outfit-img/tryon-beige-blackjean-coat-wing.jpg',
  './outfit-img/tryon-beige-charcoal-hb-derby.jpg',
  './outfit-img/tryon-beige-charcoal-coat-wing.jpg',
  './outfit-img/tryon-beige-gray-hb-derby.jpg',
  './outfit-img/tryon-beige-gray-fleece-loafer.jpg',
  './outfit-img/tryon-beige-indigo-hb-derby.jpg',
  './outfit-img/tryon-beige-mid-hb-wing.jpg',
  './outfit-img/tryon-beige-chino-hb-derby.jpg',
  './outfit-img/tryon-beige-chino-hb-wing.jpg',
  './outfit-img/tryon-brent-charcoal-coat-wing.jpg',
  './outfit-img/tryon-brent-gray-fleece-loafer.jpg',
  './outfit-img/tryon-brown-belt-fleece-loafer.jpg',
  './outfit-img/tryon-brown-belt-fleece-derby.jpg',
  './outfit-img/tryon-brown-charcoal-hb-derby.jpg',
  './outfit-img/tryon-grey-belt-fleece-loafer.jpg',
  './outfit-img/tryon-grey-slacks-hb-loafer.jpg',
  './outfit-img/tryon-grey-slacks-hb-wing.jpg',
  './outfit-img/tryon-grey-slacks-fleece-loafer.jpg',
  './outfit-img/tryon-grey-slacks-fleece-wing.jpg',
  './outfit-img/tryon-grey-blackjean-fleece-loafer.jpg',
  './outfit-img/tryon-grey-charcoal-coat-derby.jpg',
  './outfit-img/tryon-grey-charcoal-coat-humtto.jpg',
  './outfit-img/tryon-grey-charcoal-fleece-loafer.jpg',
  './outfit-img/tryon-grey-charcoal-fleece-wing.jpg',
  './outfit-img/tryon-grey-gray-fleece-wing.jpg',
  './outfit-img/tryon-grey-indigo-fleece-loafer.jpg',
  './outfit-img/tryon-grey-mid-fleece-loafer.jpg',
  './outfit-img/tryon-grey-chino-fleece-loafer.jpg',
  './outfit-img/tryon-grey-chino-fleece-lemouton.jpg',
  './outfit-img/tryon-grey-chino-fleece-nb.jpg',
  './outfit-img/tryon-grey-chino-fleece-whiteshoe.jpg',
  './outfit-img/tryon-grey-chino-hood-humtto.jpg',
  './outfit-img/tryon-block-beigept-fleece-loafer.jpg',
  './outfit-img/tryon-block-charcoal-hb-loafer.jpg',
  './outfit-img/tryon-block-gray-coat-loafer.jpg',
  './outfit-img/tryon-block-gray-coat-wing.jpg',
  './outfit-img/tryon-block-chino-fleece-humtto.jpg',
  './outfit-img/tryon-block-stone-fleece-loafer.jpg',
  './outfit-img/tryon-denim-beigept-fleece-derby.jpg',
  './outfit-img/tryon-denim-gray-coat-loafer.jpg',
  './outfit-img/tryon-navyzip-beigept-coat-wing.jpg',
  './outfit-img/tryon-navyzip-charcoal-hb-loafer.jpg',
  './outfit-img/tryon-navyzip-gray-coat-loafer.jpg',
  './outfit-img/tryon-navyzip-gray-coat-wing.jpg',
  './outfit-img/tryon-navyzip-chino-fleece-humtto.jpg',
  './outfit-img/tryon-navyzip-stone-coat-wing.jpg',
  './outfit-img/tryon-white-charcoal-coat-derby.jpg',
  './outfit-img/tryon-white-charcoal-coat-wing.jpg',
  './outfit-img/tryon-white-mid-fleece-loafer.jpg',
  './outfit-img/tryon-knit-belt-coat-loafer.jpg',
  './outfit-img/tryon-knit-belt-coat-wing.jpg',
  './outfit-img/tryon-knit-slacks-hb-loafer.jpg',
  './outfit-img/tryon-knit-chino-fleece-humtto.jpg',
  './outfit-img/tryon-sky-gray-coat-wing.jpg',
  './outfit-img/tryon-sky-mid-fleece-loafer.jpg',
  './outfit-img/tryon-tee-belt-fleece-humtto.jpg',
  './outfit-img/tryon-tee-belt-hood-loafer.jpg',
  './outfit-img/tryon-tee-slacks-hb-loafer.jpg',
  './outfit-img/tryon-tee-slacks-hb-humtto.jpg',
  './outfit-img/tryon-tee-slacks-coat-lemouton.jpg',
  './outfit-img/tryon-tee-slacks-coat-nb.jpg',
  './outfit-img/tryon-tee-slacks-coat-whiteshoe.jpg',
  './outfit-img/tryon-tee-charcoal-coat-loafer.jpg',
  './outfit-img/tryon-tee-charcoal-coat-wing.jpg',
  './outfit-img/tryon-sweat-belt-hb-lemouton.jpg',
  './outfit-img/tryon-sweat-belt-hb-nb.jpg',
  './outfit-img/tryon-sweat-belt-hb-whiteshoe.jpg',
  './outfit-img/tryon-sweat-belt-coat-loafer.jpg',
  './outfit-img/tryon-sweat-slacks-hb-loafer.jpg',
  './outfit-img/tryon-sweat-slacks-coat-loafer.jpg',
  './outfit-img/tryon-sweat-charcoal-hb-loafer.jpg',
  './outfit-img/tryon-sweat-charcoal-coat-loafer.jpg',
  './outfit-img/tryon-sweat-charcoal-coat-wing.jpg',
  './outfit-img/tryon-sweat-gray-hb-loafer.jpg',
  './outfit-img/tryon-sweat-gray-coat-loafer.jpg',
  './outfit-img/tryon-renoma-belt-coat-wing.jpg',
  './outfit-img/tryon-renoma-mid-fleece-loafer.jpg',
  './outfit-img/look-1-check-black.jpg',
  './outfit-img/look-2-grey-black.jpg',
  './outfit-img/look-3-brown-beige.jpg',
  './outfit-img/look-1-check-black.jpg',
  './outfit-img/wardrobe/ac-belt-black.jpg',
  './outfit-img/wardrobe/ac-belt-leather-black.jpg',
  './outfit-img/wardrobe/ac-belt-leather-brown.jpg',
  './outfit-img/wardrobe/ac-belt-brown.jpg',
  './outfit-img/wardrobe/ac-glasses.jpg',
  './outfit-img/wardrobe/ac-scarf.jpg',
  './outfit-img/suggest/new-navy-knit.jpg',
  './outfit-img/suggest/new-cream-cord.jpg',
  './outfit-img/suggest/new-suede-belt.jpg',
  './outfit-img/suggest/new-quilt-vest.jpg',
  './outfit-img/wardrobe/b-beige.jpg',
  './outfit-img/wardrobe/b-black-belt.jpg',
  './outfit-img/wardrobe/b-black.jpg',
  './outfit-img/wardrobe/b-black-slacks.jpg',
  './outfit-img/wardrobe/b-charcoal-warm.jpg',
  './outfit-img/wardrobe/b-gray-slacks.jpg',
  './outfit-img/wardrobe/b-jean-indigo.jpg',
  './outfit-img/wardrobe/b-jean-light.jpg',
  './outfit-img/wardrobe/b-jean-mid.jpg',
  './outfit-img/wardrobe/b-olive-chino.jpg',
  './outfit-img/wardrobe/b-stone-slacks.jpg',
  './outfit-img/wardrobe/b-summer-beige.jpg',
  './outfit-img/wardrobe/o-brentwood-hb.jpg',
  './outfit-img/wardrobe/o-olive-jkt.jpg',
  './outfit-img/wardrobe/o-olzen-fleece.jpg',
  './outfit-img/wardrobe/o-ucla-hood.jpg',
  './outfit-img/wardrobe/sh-dark-derby.jpg',
  './outfit-img/wardrobe/sh-humtto-black.jpg',
  './outfit-img/wardrobe/sh-lemouton.jpg',
  './outfit-img/wardrobe/sh-nb-gray.jpg',
  './outfit-img/wardrobe/sh-rockport-white.jpg',
  './outfit-img/wardrobe/sh-rockport-wing.jpg',
  './outfit-img/wardrobe/t-beige.jpg',
  './outfit-img/wardrobe/t-brentwood.jpg',
  './outfit-img/wardrobe/t-brown.jpg',
  './outfit-img/wardrobe/t-grey.jpg',
  './outfit-img/wardrobe/t-hazzys-block.jpg',
  './outfit-img/wardrobe/t-hazzys-denim.jpg',
  './outfit-img/wardrobe/t-navy-zip.jpg',
  './outfit-img/wardrobe/t-olzen-white.jpg',
  './outfit-img/wardrobe/t-orig-knit.jpg',
  './outfit-img/wardrobe/t-polo-sky.jpg',
  './outfit-img/wardrobe/t-polo-tee.jpg',
  './outfit-img/wardrobe/t-polo-white.jpg',
  './outfit-img/wardrobe/t-renoma.jpg',
  './img/shanghai-bund.jpg',
  './img/shanghai-linshi.jpg',
  './img/shanghai-wukang.jpg',
  './img/shanghai-yuyuan.jpg',
  './img/shanghai-tea.jpg',
  './img/shanghai-northbund.jpg',
  './manifest.json',
  './img/room.jpg',
  './img/pickle.png',
  './img/mk-masthead.png',
  './img/hk-masthead.png',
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
  var p = url.pathname;
  return p.endsWith('/data.json') ||
         p.endsWith('/re-news.json') ||          /* 부동산 뉴스 — 새 소식이 배포 즉시 보이게 (2026-12-08) */
         p.endsWith('/apartments.json') ||
         p.endsWith('/apt_search_index.json') ||
         p.indexOf('/data/map_chunks/') !== -1 ||   /* 지도 일반 단지(세대수·호가) — 배포 즉시 새 타일 */
         p.indexOf('/data/geo/') !== -1 ||          /* 고속도로·IC·터미널·역 — 배포 즉시 새 데이터 */
         p.indexOf('/files/') !== -1 ||             /* 할 일에서 내려받는 실행파일·확장 ZIP — 올린 즉시 새 파일 */
         p.endsWith('.js') ||
         p.endsWith('.css') ||
         p.endsWith('/') ||
         p.endsWith('/index.html') ||
         p.endsWith('/sw.js');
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
