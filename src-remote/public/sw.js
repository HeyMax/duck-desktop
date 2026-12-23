/**
 * duck-remote PWA service worker（v0.7）
 * - 离线壳：导航请求 network-first，断网回退缓存的 index.html
 * - 静态资源 cache-first（vite 产物带 hash，天然不冲突）
 * - push 事件入口（WP5：generic 文案，不带任何对话内容）
 */
const CACHE = 'duck-remote-v1';
const SHELL = ['/duck/remote/', '/duck/remote/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.pathname.startsWith('/duck/remote/')) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/duck/remote/', copy));
          return res;
        })
        .catch(() => caches.match('/duck/remote/')),
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(
      (hit) =>
        hit ||
        fetch(event.request).then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy));
          return res;
        }),
    ),
  );
});

self.addEventListener('push', (event) => {
  // 零知识推送：payload 永远是 generic 文案，详情打开 PWA 后经 E2E 拉取
  let title = '达客';
  let body = '有新动态';
  try {
    const data = event.data?.json();
    if (data?.title) title = data.title;
    if (data?.body) body = data.body;
  } catch {
    // 非 JSON payload 用默认文案
  }
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/duck/remote/icons/icon-192.png',
      badge: '/duck/remote/icons/icon-192.png',
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if (client.url.includes('/duck/remote/') && 'focus' in client) return client.focus();
      }
      return self.clients.openWindow('/duck/remote/');
    }),
  );
});
