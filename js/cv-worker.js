/* Bộ xử lý ảnh chạy nền (Web Worker): dò mép giấy, nắn thẳng, lọc ảnh.
   Chạy riêng để giao diện luôn mượt. Dùng OpenCV.js. */
/* global cv */
self.Module = {};
importScripts('../vendor/opencv.js');

let ready = null;
function whenReady() {
  if (ready) return ready;
  ready = new Promise((resolve) => {
    const c = self.cv;
    if (c && typeof c.then === 'function') {
      c.then((mod) => { self.cv = mod; resolve(); });
    } else if (c && c.Mat) {
      resolve();
    } else {
      self.Module.onRuntimeInitialized = () => resolve();
    }
  });
  return ready;
}
whenReady().then(() => self.postMessage({ type: 'ready' }));

// ---------- tiện ích ----------
function del(...mats) { for (const m of mats) if (m && !m.isDeleted()) m.delete(); }

function orderQuad(pts) {
  // pts: [[x,y] x4] -> [tl, tr, br, bl]
  const bySum = [...pts].sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]));
  const byDiff = [...pts].sort((a, b) => (a[1] - a[0]) - (b[1] - b[0]));
  return [bySum[0], byDiff[0], bySum[3], byDiff[3]];
}

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = q[i]; const [x2, y2] = q[(i + 1) % 4];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

function matToPts(m) {
  const pts = [];
  for (let i = 0; i < m.rows; i++) pts.push([m.data32S[i * 2], m.data32S[i * 2 + 1]]);
  return pts;
}

async function blobToMat(blob, maxSide) {
  const bmp = await createImageBitmap(blob);
  let w = bmp.width, h = bmp.height;
  const s = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
  w = Math.round(w * s); h = Math.round(h * s);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const id = ctx.getImageData(0, 0, w, h);
  return cv.matFromImageData(id); // RGBA
}

async function matToBlob(mat, quality) {
  let rgba = mat;
  if (mat.type() !== cv.CV_8UC4) {
    rgba = new cv.Mat();
    const code = mat.channels() === 1 ? cv.COLOR_GRAY2RGBA : cv.COLOR_RGB2RGBA;
    cv.cvtColor(mat, rgba, code);
  }
  const c = new OffscreenCanvas(rgba.cols, rgba.rows);
  const id = new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows);
  c.getContext('2d').putImageData(id, 0, 0);
  if (rgba !== mat) rgba.delete();
  return c.convertToBlob({ type: 'image/jpeg', quality });
}

async function scaleBlob(blob, maxSide, quality) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const out = await c.convertToBlob({ type: 'image/jpeg', quality });
  return { blob: out, w, h };
}

// ---------- dò mép giấy ----------
function findQuad(rgba, minAreaRatio) {
  const W = rgba.cols, H = rgba.rows, imgArea = W * H;
  const gray = new cv.Mat(), work = new cv.Mat(), edges = new cv.Mat();
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
  const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
  let best = null, bestArea = minAreaRatio * imgArea;

  const consider = (contours) => {
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const area = cv.contourArea(c);
      if (area < bestArea * 0.8) { c.delete(); continue; }
      const hull = new cv.Mat();
      cv.convexHull(c, hull);
      const peri = cv.arcLength(hull, true);
      for (const eps of [0.02, 0.03, 0.045, 0.06]) {
        const ap = new cv.Mat();
        cv.approxPolyDP(hull, ap, eps * peri, true);
        if (ap.rows === 4 && cv.isContourConvex(ap)) {
          const q = orderQuad(matToPts(ap));
          const a = quadArea(q);
          if (a > bestArea) { bestArea = a; best = q; }
          ap.delete();
          break;
        }
        ap.delete();
      }
      hull.delete(); c.delete();
    }
  };

  try {
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    // xóa chữ trên giấy để chỉ còn mép giấy
    cv.morphologyEx(gray, work, cv.MORPH_CLOSE, k, new cv.Point(-1, -1), 2);

    // cách 1: dò cạnh
    for (const [lo, hi] of [[30, 90], [60, 160]]) {
      cv.Canny(work, edges, lo, hi);
      cv.dilate(edges, edges, k3);
      const contours = new cv.MatVector(), hier = new cv.Mat();
      cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      consider(contours);
      contours.delete(); hier.delete();
      if (best) break;
    }
    // cách 2: giấy sáng hơn nền
    if (!best) {
      cv.threshold(work, edges, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
      const contours = new cv.MatVector(), hier = new cv.Mat();
      cv.findContours(edges, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      consider(contours);
      contours.delete(); hier.delete();
    }
  } finally {
    del(gray, work, edges, k, k3);
  }
  // bỏ khung trùng sát viền ảnh (không phải giấy thật)
  if (best) {
    const m = 3;
    const touching = best.filter(([x, y]) => x <= m || y <= m || x >= W - m || y >= H - m).length;
    if (touching === 4 && bestArea > imgArea * 0.97) best = null;
  }
  return best ? best.map(([x, y]) => [x / W, y / H]) : null;
}

// ---------- nắn thẳng ----------
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

function warp(rgba, quadN, maxSide, forceAspect) {
  const W = rgba.cols, H = rgba.rows;
  const q = quadN.map(([x, y]) => [x * W, y * H]);
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  if (forceAspect) {
    // giữ đúng tỉ lệ thẻ, theo chiều dài hơn
    if (w >= h) h = w / forceAspect; else w = h / forceAspect;
  }
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
  const src = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
  const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(src, dst);
  const out = new cv.Mat();
  cv.warpPerspective(rgba, out, M, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE);
  del(src, dst, M);
  return out;
}

function rotate(mat, deg) {
  deg = ((deg % 360) + 360) % 360;
  if (!deg) return mat;
  const out = new cv.Mat();
  const code = deg === 90 ? cv.ROTATE_90_CLOCKWISE : deg === 180 ? cv.ROTATE_180 : cv.ROTATE_90_COUNTERCLOCKWISE;
  cv.rotate(mat, out, code);
  mat.delete();
  return out;
}

// ---------- bộ lọc ----------
// Ước lượng nền giấy (đã xóa chữ) rồi chia ra để nền trắng đều, hết bóng đổ.
function flattenLight(src) {
  const small = new cv.Mat(), bg = new cv.Mat(), bgFull = new cv.Mat();
  const scale = 0.5;
  cv.resize(src, small, new cv.Size(0, 0), scale, scale, cv.INTER_AREA);
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));
  cv.dilate(small, bg, k);
  cv.medianBlur(bg, bg, 21);
  cv.resize(bg, bgFull, new cv.Size(src.cols, src.rows), 0, 0, cv.INTER_LINEAR);
  const out = new cv.Mat();
  cv.divide(src, bgFull, out, 255);
  del(small, bg, bgFull, k);
  return out;
}

function levels(mat, black, white) {
  // kéo dãn độ tương phản: [black..white] -> [0..255]
  const a = 255 / Math.max(1, white - black);
  mat.convertTo(mat, -1, a, -black * a);
}

function applyFilter(rgba, filter) {
  const rgb = new cv.Mat();
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  if (filter === 'original') return rgb;

  if (filter === 'doc') {
    const flat = flattenLight(rgb);
    levels(flat, 40, 235);
    rgb.delete();
    return flat;
  }
  const gray = new cv.Mat();
  cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
  rgb.delete();
  const flat = flattenLight(gray);
  gray.delete();
  if (filter === 'gray') { levels(flat, 35, 240); return flat; }
  // đen trắng
  const bw = new cv.Mat();
  cv.adaptiveThreshold(flat, bw, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY, 25, 18);
  flat.delete();
  return bw;
}

// ---------- ghép CCCD 2 mặt lên trang A4 ----------
function composeIdPage(cards, idCfg) {
  const mm = idCfg.pageDpi / 25.4;
  const PW = Math.round(210 * mm), PH = Math.round(297 * mm);
  const cw = Math.round(idCfg.widthMm * mm), ch = Math.round(idCfg.heightMm * mm);
  const gap = Math.round(idCfg.gapMm * mm);
  const page = new cv.Mat(PH, PW, cv.CV_8UC3, new cv.Scalar(255, 255, 255));
  const total = cards.length * ch + (cards.length - 1) * gap;
  let y = Math.round((PH - total) / 2);
  const x = Math.round((PW - cw) / 2);
  for (const card of cards) {
    let c3 = card;
    if (card.channels() === 1) { c3 = new cv.Mat(); cv.cvtColor(card, c3, cv.COLOR_GRAY2RGB); }
    const r = new cv.Mat();
    cv.resize(c3, r, new cv.Size(cw, ch), 0, 0, cv.INTER_AREA);
    const roi = page.roi(new cv.Rect(x, y, cw, ch));
    r.copyTo(roi);
    roi.delete(); r.delete();
    if (c3 !== card) c3.delete();
    y += ch + gap;
  }
  return page;
}

// ---------- xử lý 1 trang ----------
async function processPage({ parts, filter, kind, outMaxSide, jpeg, thumbMax, idCard }) {
  const outs = [];
  try {
    for (const p of parts) {
      const src = await blobToMat(p.blob);
      const aspect = kind === 'id' ? idCard.widthMm / idCard.heightMm : 0;
      let m = warp(src, p.quad, outMaxSide, aspect);
      src.delete();
      let rot = p.rotation || 0;
      if (kind === 'id' && m.rows > m.cols) rot += 90; // thẻ chụp dọc thì xoay ngang
      m = rotate(m, rot);
      const f = applyFilter(m, filter);
      m.delete();
      outs.push(f);
    }
    let result;
    if (kind === 'id') {
      result = composeIdPage(outs, idCard);
    } else {
      result = outs[0]; outs.length = 0;
    }
    const blob = await matToBlob(result, jpeg);
    const w = result.cols, h = result.rows;
    result.delete();
    const thumb = (await scaleBlob(blob, thumbMax, 0.8)).blob;
    return { blob, thumb, w, h };
  } finally {
    for (const o of outs) del(o);
  }
}

async function previews({ part, kind, filters, maxSide, idCard }) {
  // ảnh nhỏ cho thanh bộ lọc
  const src = await blobToMat(part.blob, maxSide * 3);
  const aspect = kind === 'id' ? idCard.widthMm / idCard.heightMm : 0;
  let m = warp(src, part.quad, maxSide, aspect);
  src.delete();
  let rot = part.rotation || 0;
  if (kind === 'id' && m.rows > m.cols) rot += 90;
  m = rotate(m, rot);
  const out = {};
  for (const f of filters) {
    const r = applyFilter(m, f);
    out[f] = await matToBlob(r, 0.8);
    r.delete();
  }
  m.delete();
  return out;
}

// ---------- nhận tin nhắn ----------
const handlers = {
  async detect({ imageData, minAreaRatio }) {
    const m = cv.matFromImageData(imageData);
    try { return findQuad(m, minAreaRatio); } finally { m.delete(); }
  },
  async detectBlob({ blob, minAreaRatio }) {
    const m = await blobToMat(blob, 640);
    try { return findQuad(m, minAreaRatio); } finally { m.delete(); }
  },
  async process(msg) { return processPage(msg); },
  async previews(msg) { return previews(msg); },
  async scale({ blob, maxSide, quality }) { return scaleBlob(blob, maxSide, quality); },
};

self.onmessage = async (e) => {
  const { id, type, ...msg } = e.data;
  try {
    // scale chỉ cần canvas, không phải chờ OpenCV
    if (type !== 'scale') await whenReady();
    const result = await handlers[type](msg);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
