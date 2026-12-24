// PFM Service Worker — پشتیبانی آفلاین
// Copyright (c) 2026 Seyed Sadegh Majedi. All rights reserved. See LICENSE.
var CACHE_NAME = 'pfm-cache-v1.39.2';
var SHARE_CACHE = 'pfm-share';   // v1.20.0: متن اشتراک‌گذاری‌شده (اندروید) تا صفحه آن را بخواند
var NET_TIMEOUT_MS = 4000;   // v1.38.2: حداکثر انتظار برای شبکه پیش از نشان دادن نسخه‌ی کش‌شده
var CACHE_FILES = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-180.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png'
];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      // v1.39.1: cache:'reload' تا فایل کهنه از کش HTTP وارد کش نسخه‌ی جدید نشود
      return cache.addAll(CACHE_FILES.map(function(f) { return new Request(f, { cache: 'reload' }); }));
    }).then(function() {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function(event) {
  event.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.filter(function(key) { return key.indexOf('pfm-cache-') === 0 && key !== CACHE_NAME; })   // فقط کش‌های همین اپ
            .map(function(key) { return caches.delete(key); })
      );
    }).then(function() {
      return self.clients.claim();
    })
  );
});

// استراتژی: برای version.json همیشه شبکه (برای تشخیص آپدیت)
// برای بقیه فایل‌ها: شبکه اول، اگر نبود از کش (و کش را هم به‌روز کن)
self.addEventListener('fetch', function(event) {
  var url = event.request.url;

  // v1.20.0 — Web Share Target (اندروید): پیامکی که از اپ پیامک به PFM اشتراک‌گذاری شده.
  // همین‌جا جواب داده می‌شود و هرگز به شبکه نمی‌رود (متن پیامک بانک نباید به سرور برسد).
  if (event.request.method === 'POST' && new URL(url).pathname.slice(-13) === '/share-target') {
    event.respondWith(
      event.request.formData().then(function(fd) {
        var parts = [fd.get('title'), fd.get('text'), fd.get('url')].filter(function(x){ return x && String(x).trim(); });
        return caches.open(SHARE_CACHE).then(function(cache) {
          return cache.put('./__shared-sms', new Response(parts.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
        });
      }).catch(function() {}).then(function() {
        return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
      })
    );
    return;
  }

  if (event.request.method === 'GET' && new URL(url).search.indexOf('?u=') === 0) return;   // v1.39.1: دریافت نسخه‌ی تازه (fetchNewVersion): همیشه مستقیم از شبکه، نه از کش و نه در کش

  // v1.23.0 — نرخ ارز: همیشه از شبکه و بدون کش (هر درخواست ?t= دارد و نباید کش را پر کند)
  if (url.indexOf('rates.json') !== -1) {
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
    return;
  }

  if (url.indexOf('version.json') !== -1) {
    var bustedUrl = url.split('?')[0] + '?_sw=' + Date.now();
    event.respondWith(
      fetch(bustedUrl, { cache: 'no-store' }).catch(function() {
        return caches.match(event.request);
      })
    );
    return;
  }

  // v1.38.3 — فونت Vazirmatn از Google Fonts. قبلاً پاسخ آن opaque بود و هرگز کش نمی‌شد؛ با اینترنت راکد
  // درخواست CSS فونت (که در head بود و نمایش را نگه می‌داشت) تا ابد منتظر می‌ماند و صفحه حتی با v1.38.2 سفید می‌ماند.
  // حالا: اول کش (و به‌روزرسانی در پس‌زمینه)؛ اگر کش نبود، شبکه تا NET_TIMEOUT_MS و بعد CSS خالی (= فونت پیش‌فرض).
  var fhost = new URL(url).hostname;
  if (event.request.method === 'GET' && (fhost === 'fonts.googleapis.com' || fhost === 'fonts.gstatic.com')) {
    var origReq = event.request;
    var fnet = fetch(new Request(url, { mode: 'cors', credentials: 'omit' }))
      .catch(function() { return fetch(origReq); })   // اگر CORS نپذیرفت، همان درخواست اصلی (کش نمی‌شود)
      .then(function(r) {
        if (r && r.status === 200) {
          var rc = r.clone();
          caches.open(CACHE_NAME).then(function(cache) { cache.put(url, rc); });
        }
        return r;
      });
    event.respondWith(caches.match(url).then(function(cached) {
      if (cached) return cached;
      return new Promise(function(resolve) {
        var done = false;
        var giveUp = function() {
          if (done) return; done = true;
          resolve(fhost === 'fonts.googleapis.com'
            ? new Response('', { headers: { 'Content-Type': 'text/css' } })
            : Response.error());
        };
        fnet.then(function(r) { if (!done) { done = true; resolve(r); } }, giveUp);
        setTimeout(giveUp, NET_TIMEOUT_MS);
      });
    }));
    event.waitUntil(fnet.catch(function() {}));
    return;
  }

  // v1.38.2 (گزارش صادق: صفحه‌ی سفید): قبلاً «اول شبکه» بدون مهلت بود؛ اگر اینترنت وصل ولی راکد باشد
  // (اختلال یا فیلتر — درخواست نه جواب می‌گیرد نه خطا می‌دهد)، صفحه تا ابد سفید می‌ماند و کش هیچ‌وقت استفاده نمی‌شد.
  // حالا: اگر شبکه تا NET_TIMEOUT_MS سرآیند پاسخ را نداد و نسخه‌ی کش‌شده هست، همان نشان داده می‌شود؛
  // دریافت از شبکه در پس‌زمینه ادامه می‌یابد و اگر رسید کش را به‌روز می‌کند. خطای شبکه = کش (مثل قبل).
  var req = event.request;
  var settled = false;
  var net = fetch(req).then(function(response) {
    if (response && response.status === 200 && req.method === 'GET') {
      var responseClone = response.clone();
      caches.open(CACHE_NAME).then(function(cache) { cache.put(req, responseClone); });
    }
    return response;
  });
  var fromCache = function() {
    return caches.match(req).then(function(cached) {
      return cached || (req.mode === 'navigate' ? caches.match('./index.html') : undefined);   // v1.39.2: HTML فقط برای خود صفحه
    });
  };
  event.respondWith(new Promise(function(resolve) {
    net.then(function(r) {
      if (settled) return;
      if (r.status < 400 || new URL(url).origin !== self.location.origin) { settled = true; resolve(r); return; }
      // v1.39.2: خطای سرور (مثل 503) هم مثل قطع شبکه است؛ اگر کش سالم هست همان باز شود
      fromCache().then(function(c) { if (!settled) { settled = true; resolve(c || r); } });
    }, function() {
      fromCache().then(function(c) { if (!settled) { settled = true; resolve(c || Response.error()); } });
    });
    setTimeout(function() {
      if (settled) return;
      // فقط نسخه‌ی کش‌شده‌ی همین درخواست (برای صفحه: index.html)؛ چیزی که کش نشده (مثل فونت بیرونی) منتظر شبکه می‌ماند
      caches.match(req).then(function(c) {
        return c || (req.mode === 'navigate' ? caches.match('./index.html') : null);
      }).then(function(c) { if (c && !settled) { settled = true; resolve(c); } });
    }, NET_TIMEOUT_MS);
  }));
  event.waitUntil(net.catch(function() {}));
});
