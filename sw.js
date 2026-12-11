// Lưu app vào máy để mở nhanh và dùng được khi không có mạng.
// Đổi VERSION mỗi lần cập nhật để máy người dùng tải bản mới.
const VERSION = 'quet-pdf-1.7.4';
// File nhẹ, đổi theo từng bản: tải lại mỗi lần cập nhật.
const ASSETS = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/config.js', 'js/db.js', 'js/engine.js', 'js/icons.js', 'js/pdf.js', 'js/ui.js', 'js/cv-worker.js', 'js/detect.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];
// File nặng, gần như không bao giờ đổi (OpenCV ~10MB, phông chữ): giữ trong kho riêng, không tải lại
// mỗi lần cập nhật nên bản mới cài xong trong vài giây. Khi nào thay các file này thì đổi STATIC.
const STATIC = 'quet-pdf-static-1';
const STATIC_ASSETS = [
  'vendor/opencv.js', 'vendor/Sortable.min.js',
  'fonts/be-vietnam-pro-vietnamese-400-normal.woff2', 'fonts/be-vietnam-pro-vietnamese-500-normal.woff2',
  'fonts/be-vietnam-pro-vietnamese-600-normal.woff2', 'fonts/be-vietnam-pro-vietnamese-700-normal.woff2',
  'fonts/be-vietnam-pro-latin-400-normal.woff2', 'fonts/be-vietnam-pro-latin-500-normal.woff2',
  'fonts/be-vietnam-pro-latin-600-normal.woff2', 'fonts/be-vietnam-pro-latin-700-normal.woff2',
];

async function fillStatic() {
  const st = await caches.open(STATIC);
  await Promise.all(STATIC_ASSETS.map(async (u) => {
    if (await st.match(u)) return;
    // máy đã có từ bản cũ (kho theo phiên bản trước đây) thì chép sang, khỏi tải lại
    const old = await caches.match(u);
    if (old) return st.put(u, old);
    const res = await fetch(new Request(u, { cache: 'reload' }));
    if (!res.ok) throw new Error('tải không được ' + u);
    return st.put(u, res);
  }));
}

self.addEventListener('install', (e) => {
  // cache: 'reload' = luôn tải bản mới nhất từ máy chủ, không lấy bản cũ trong bộ nhớ tạm của trình duyệt
  e.waitUntil(Promise.all([
    caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))),
    fillStatic(),
  ]).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== STATIC).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
      return res;
    })),
  );
});
