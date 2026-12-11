/* Bộ xử lý ảnh chạy nền (Web Worker): dò mép giấy, nắn thẳng, lọc ảnh.
   Chạy riêng để giao diện luôn mượt. Dùng OpenCV.js. */
/* global cv */
self.Module = {};
importScripts('../vendor/opencv.js', 'detect.js');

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

// ---------- dò mép giấy: xem detect.js ----------
function findQuad(rgba, minAreaRatio) {
  const r = self.QuetDetect.findQuad(cv, rgba, { minAreaRatio });
  return r ? r.quad : null;
}

// tinh chỉnh khung trên ảnh lớn
async function refineQuad(blob, quad, side) {
  const m = await blobToMat(blob, side);
  try { return self.QuetDetect.refineHiRes(cv, m, quad); } catch (e) { return quad; } finally { m.delete(); }
}

// ---------- nắn thẳng ----------
function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1]); }

// Tỉ lệ rộng/cao thật của tờ giấy, tính ngược từ phối cảnh (Zhang & He, 2007).
// Chụp nghiêng thì cạnh xa bị co lại: đo thẳng cạnh sẽ ra tờ giấy bè ra.
function trueAspect(q, W, H) {
  const P = q.map(([x, y]) => [x - W / 2, y - H / 2, 1]);
  const [m1, m2, m4, m3] = P; // tl, tr, br, bl
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const c = cross(m1, m4);
  const d2 = dot(cross(m2, m4), m3), d3 = dot(cross(m3, m4), m2);
  if (!d2 || !d3) return 0;
  const k2 = dot(c, m3) / d2, k3 = dot(c, m2) / d3;
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  const diag = Math.hypot(W, H);
  // tiêu cự: ước lượng từ ảnh; nếu vô lý thì dùng tiêu cự camera điện thoại thường gặp
  let f2 = n2[2] * n3[2] ? -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]) : 0;
  const lo = (0.5 * diag) ** 2, hi = (2.5 * diag) ** 2;
  if (!(f2 >= lo && f2 <= hi)) f2 = (0.8 * diag) ** 2;
  const a = Math.sqrt((n2[0] ** 2 + n2[1] ** 2) / f2 + n2[2] ** 2);
  const b = Math.sqrt((n3[0] ** 2 + n3[1] ** 2) / f2 + n3[2] ** 2);
  const r = a / b;
  return Number.isFinite(r) && r > 0 ? r : 0;
}

// cấu hình nắn khổ giấy / xoay thẳng (engine gửi kèm mỗi lần xử lý)
let SHAPE = null;

function snapRatio(w, h) {
  if (!SHAPE || !SHAPE.snapRatios) return [w, h];
  const long = Math.max(w, h), short = Math.min(w, h), r = long / short;
  let best = 0, bd = SHAPE.snapTol;
  for (const s of SHAPE.snapRatios) { const d = Math.abs(r / s - 1); if (d <= bd) { bd = d; best = s; } }
  if (!best) return [w, h];
  // giữ cạnh dài, chỉnh cạnh ngắn
  return w >= h ? [w, w / best] : [h / best, h];
}

// Ước lượng góc nghiêng của chữ/dòng kẻ: xoay thử, chọn góc làm các hàng (hoặc cột) chữ thẳng hàng nhất.
function skewAngle(m) {
  const cfg = SHAPE;
  const s = Math.min(1, 520 / Math.max(m.cols, m.rows));
  const g = new cv.Mat(), b = new cv.Mat(), r = new cv.Mat();
  try {
    const sm = new cv.Mat();
    cv.resize(m, sm, new cv.Size(Math.max(1, Math.round(m.cols * s)), Math.max(1, Math.round(m.rows * s))), 0, 0, cv.INTER_AREA);
    cv.cvtColor(sm, g, cv.COLOR_RGBA2GRAY); sm.delete();
    cv.adaptiveThreshold(g, b, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 25, 15);
    const W = b.cols, H = b.rows, c = new cv.Point(W / 2, H / 2);
    // bỏ 8% mép (bóng, mép giấy khác)
    const x0 = Math.round(W * 0.08), x1 = Math.round(W * 0.92), y0 = Math.round(H * 0.08), y1 = Math.round(H * 0.92);
    const sharp = (deg) => {
      const M = cv.getRotationMatrix2D(c, deg, 1);
      cv.warpAffine(b, r, M, new cv.Size(W, H), cv.INTER_NEAREST, cv.BORDER_CONSTANT, new cv.Scalar(0));
      M.delete();
      const d = r.data, rows = new Float64Array(H), cols = new Float64Array(W);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (d[y * W + x]) { rows[y]++; cols[x]++; }
      const v = (a, lo, hi) => { let t = 0, t2 = 0; for (let i = lo + 1; i < hi; i++) { const e = a[i] - a[i - 1]; t2 += e * e; } return t2; };
      return Math.max(v(rows, y0, y1), v(cols, x0, x1));
    };
    const base = sharp(0);
    if (!base) return 0;
    let best = 0, bv = base;
    for (let a = -cfg.deskewMaxDeg; a <= cfg.deskewMaxDeg + 1e-9; a += 1) {
      if (Math.abs(a) < 1e-9) continue;
      const v = sharp(a); if (v > bv) { bv = v; best = a; }
    }
    const c1 = best;
    for (const a of [c1 - 0.5, c1 + 0.5]) {
      if (Math.abs(a) > cfg.deskewMaxDeg) continue;
      const v = sharp(a); if (v > bv) { bv = v; best = a; }
    }
    const c2 = best;
    for (const a of [c2 - 0.25, c2 + 0.25]) {
      if (Math.abs(a) > cfg.deskewMaxDeg) continue;
      const v = sharp(a); if (v > bv) { bv = v; best = a; }
    }
    if (Math.abs(best) < cfg.deskewMinDeg || bv < base * cfg.deskewGain) return 0;
    return best;
  } finally { g.delete(); b.delete(); r.delete(); }
}

function deskew(m) {
  if (!SHAPE || !SHAPE.deskewMaxDeg) return m;
  let a = 0;
  try { a = skewAngle(m); } catch (e) { a = 0; }
  if (!a) return m;
  const out = new cv.Mat();
  const M = cv.getRotationMatrix2D(new cv.Point(m.cols / 2, m.rows / 2), a, 1);
  cv.warpAffine(m, out, M, new cv.Size(m.cols, m.rows), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  M.delete(); m.delete();
  return out;
}

function warp(rgba, quadN, maxSide, forceAspect, trim = 0, snap = true) {
  const W = rgba.cols, H = rgba.rows;
  const q = quadN.map(([x, y]) => [x * W, y * H]);
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  if (forceAspect) {
    // giữ đúng tỉ lệ thẻ, theo chiều dài hơn
    if (w >= h) h = w / forceAspect; else w = h / forceAspect;
  } else {
    const r = trueAspect(q, W, H);
    const naive = w / h;
    if (r && r / naive < 1.6 && naive / r < 1.6) {
      // giữ cạnh dài nhất đo được, cạnh kia theo tỉ lệ thật
      if (w / r >= h) h = w / r; else w = h * r;
    }
    if (snap) [w, h] = snapRatio(w, h);
  }
  const s = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s));
  const src = cv.matFromArray(4, 1, cv.CV_32FC2, q.flat());
  // cắt bớt một viền mỏng để không dính mép bàn, bóng ở rìa giấy
  const tx = w * trim, ty = h * trim;
  const dst = cv.matFromArray(4, 1, cv.CV_32FC2, [-tx, -ty, w + tx, -ty, w + tx, h + ty, -tx, h + ty]);
  const M = cv.getPerspectiveTransform(src, dst);
  const out = new cv.Mat();
  cv.warpPerspective(rgba, out, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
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
function flattenLight(src, white = 255) {
  const small = new cv.Mat(), bg = new cv.Mat(), bgFull = new cv.Mat();
  // nền sáng (bóng, ánh đèn) thay đổi chậm nên tính trên ảnh nhỏ cho nhanh;
  // nhân kích thước bộ lọc theo tỉ lệ để kết quả như khi tính ở nửa kích thước gốc
  const scale = Math.min(0.5, 520 / Math.max(src.cols, src.rows));
  const f = scale / 0.5;
  const odd = (v) => Math.max(3, Math.round(v) | 1);
  cv.resize(src, small, new cv.Size(Math.round(src.cols * scale), Math.round(src.rows * scale)), 0, 0, cv.INTER_AREA);
  const kk = odd(7 * f);
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kk, kk));
  cv.dilate(small, bg, k);
  cv.medianBlur(bg, bg, odd(21 * f));
  cv.resize(bg, bgFull, new cv.Size(src.cols, src.rows), 0, 0, cv.INTER_LINEAR);
  const out = new cv.Mat();
  cv.divide(src, bgFull, out, white);
  del(small, bg, bgFull, k);
  return out;
}

function levels(mat, black, white) {
  // kéo dãn độ tương phản: [black..white] -> [0..255]
  const a = 255 / Math.max(1, white - black);
  mat.convertTo(mat, -1, a, -black * a);
}

// Vùng sáng (giấy) thì bỏ ám màu: hết viền vàng quanh nét mực do ảnh JPEG nhòe màu.
function neutralPaper(rgb, vMin) {
  const d = rgb.data;
  for (let i = 0; i < d.length; i += 3) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = Math.max(r, g, b);
    if (mx < vMin) continue;
    const mn = Math.min(r, g, b);
    if (mx - mn > 70) continue; // màu đậm thật (dấu đỏ, chữ màu) thì giữ
    const t = Math.min(1, (mx - vMin) / (255 - vMin) * 1.5);
    const y = (r * 0.3 + g * 0.59 + b * 0.11);
    d[i] = r + (y - r) * t; d[i + 1] = g + (y - g) * t; d[i + 2] = b + (y - b) * t;
  }
}

// làm nét nhẹ (unsharp mask)
function sharpen(mat, amount) {
  const blur = new cv.Mat();
  cv.GaussianBlur(mat, blur, new cv.Size(5, 5), 1.1);
  cv.addWeighted(mat, 1 + amount, blur, -amount, 0, mat);
  blur.delete();
}

// tăng độ đậm màu mực (xanh, đỏ…) mà nền trắng vẫn trắng
function boostInk(rgb, k) {
  // kéo màu ra xa màu xám cùng độ sáng nhất (giống tăng bão hòa HSV, nhanh hơn nhiều)
  const d = rgb.data;
  for (let i = 0; i < d.length; i += 3) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    if (mx - mn < 3) continue; // xám/trắng: giữ nguyên
    // giữ kênh sáng nhất (V), kéo các kênh còn lại ra xa nó: S tăng k lần
    const t = Math.min(k, mx / (mx - mn)); // không cho vượt quá màu thuần
    d[i] = mx - (mx - r) * t; d[i + 1] = mx - (mx - g) * t; d[i + 2] = mx - (mx - b) * t;
  }
}

// Xóa các mảng tối dính vào mép ảnh (góc giấy quăn, bóng, mép bàn còn sót):
// chỉ xét trong một dải hẹp sát mép, mảng nào chạm mép thì tô trắng.
function cleanBorder(img, band) {
  if (!band) return;
  const W = img.cols, H = img.rows, ch = img.channels();
  const bw = Math.max(2, Math.round(W * band)), bh = Math.max(2, Math.round(H * band));
  let gray = img;
  if (ch !== 1) { gray = new cv.Mat(); cv.cvtColor(img, gray, ch === 4 ? cv.COLOR_RGBA2GRAY : cv.COLOR_RGB2GRAY); }
  const mask = new cv.Mat();
  cv.threshold(gray, mask, 175, 255, cv.THRESH_BINARY_INV);
  if (gray !== img) gray.delete();
  // chỉ giữ dải mép
  const inner = mask.roi(new cv.Rect(bw, bh, W - 2 * bw, H - 2 * bh));
  inner.setTo(new cv.Scalar(0));
  inner.delete();
  const labels = new cv.Mat(), stats = new cv.Mat(), cent = new cv.Mat();
  const n = cv.connectedComponentsWithStats(mask, labels, stats, cent, 8, cv.CV_32S);
  mask.delete(); cent.delete();
  if (n > 1) {
    const L = labels.data32S, S = stats.data32S; // mỗi mảng: x, y, w, h, diện tích
    const erase = new Uint8Array(n);
    for (let i = 1; i < n; i++) {
      const x = S[i * 5], y = S[i * 5 + 1], w = S[i * 5 + 2], h = S[i * 5 + 3], area = S[i * 5 + 4];
      const touchX = x === 0 || x + w === W, touchY = y === 0 || y + h === H;
      if (!touchX && !touchY) continue;
      // chỉ xóa thứ không phải nội dung: dải tối dài chạy dọc mép (mép bàn, bóng, giấy quăn)
      // hoặc mảng tối đặc lớn ở góc. Chữ, số, logo sát mép đều nhỏ hoặc rỗng nên được giữ.
      const along = Math.max(touchY ? w / W : 0, touchX ? h / H : 0);
      const solid = area / (w * h);
      if (area >= W * H * 0.0015 && solid >= 0.6) erase[i] = 1; // mảng đặc: xóa cả mảng
      else if (along >= 0.15) erase[i] = 2;                      // dải dài: chỉ xóa phần sát mép
    }
    const d = img.data;
    const white = (idx) => { const o = idx * ch; for (let c = 0; c < ch; c++) d[o + c] = 255; };
    // mảng đặc: xóa cả mảng
    for (let i = 0; i < L.length; i++) if (erase[L[i]] === 1) white(i);
    // dải dài: chỉ xóa những điểm nối thẳng từ mép vào (tối liền từ mép), phần dính sang ngang như chữ, số thì giữ
    const maxIn = Math.max(bw, bh);
    const walk = (start, step, count) => {
      let idx = start;
      const lab = L[idx];
      if (!lab || erase[lab] !== 2) return;
      for (let k = 0; k < count && L[idx] === lab; k++, idx += step) white(idx);
    };
    for (let x = 0; x < W; x++) { walk(x, W, Math.min(H, maxIn)); walk((H - 1) * W + x, -W, Math.min(H, maxIn)); }
    for (let y = 0; y < H; y++) { walk(y * W, 1, Math.min(W, maxIn)); walk(y * W + W - 1, -1, Math.min(W, maxIn)); }
  }
  stats.delete();
  labels.delete();
}

function applyFilter(rgba, filter, band) {
  const rgb = new cv.Mat();
  cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
  if (filter === 'original') return rgb;

  // màu: không bóng / tăng cường / thần kỳ
  if (filter === 'noshadow' || filter === 'enhance' || filter === 'doc') {
    const flat = flattenLight(rgb, filter === 'noshadow' ? 238 : 255);
    rgb.delete();
    if (filter === 'noshadow') return flat; // chỉ xóa bóng, giữ màu giấy tự nhiên
    if (filter === 'enhance') {
      levels(flat, 35, 242);
      sharpen(flat, 0.4);
      neutralPaper(flat, 200);
      return flat;
    }
    // thần kỳ: nền trắng tinh, mực đậm và tươi như bản in
    levels(flat, 70, 228);
    sharpen(flat, 0.8);
    boostInk(flat, 1.6);
    cleanBorder(flat, band);
    return flat;
  }
  const gray = new cv.Mat();
  if (filter === 'bw') {
    // đen trắng: lấy kênh màu tối nhất để chữ/số màu đỏ, xanh cũng thành đen, không bị mất
    const chs = new cv.MatVector();
    cv.split(rgb, chs);
    const r = chs.get(0), g = chs.get(1), b = chs.get(2);
    cv.min(r, g, gray); cv.min(gray, b, gray);
    r.delete(); g.delete(); b.delete(); chs.delete();
  } else {
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
  }
  rgb.delete();
  const flat = flattenLight(gray);
  gray.delete();
  if (filter === 'gray') { levels(flat, 50, 235); sharpen(flat, 0.6); cleanBorder(flat, band); return flat; }
  // đen trắng
  const bw = new cv.Mat();
  // nền đã được làm phẳng nên dùng 1 ngưỡng chung: nét to (thân nến, chữ đậm) không bị rỗng ruột
  cv.GaussianBlur(flat, flat, new cv.Size(3, 3), 0);
  cv.threshold(flat, bw, 200, 255, cv.THRESH_BINARY);
  flat.delete();
  cleanBorder(bw, band);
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

// ---------- bỏ gáy lò xo / dải tối dính ở mép trang ----------
// Quét dọc từng mép: các cột (hàng) sát mép có nhiều điểm tối liền nhau từ mép vào
// (vòng lò xo, lỗ bấm, mép bàn) thì cắt bỏ. Chữ trong lề luôn cách mép một khoảng trắng nên không bị cắt.
function bindingCuts(rgba, cfg) {
  const S = 600 / Math.max(rgba.cols, rgba.rows);
  const w = Math.max(1, Math.round(rgba.cols * S)), h = Math.max(1, Math.round(rgba.rows * S));
  const small = new cv.Mat(), gray = new cv.Mat();
  cv.resize(rgba, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
  cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
  small.delete();
  // nền giấy ước lượng từ phần giữa trang (tránh bị mép tối kéo xuống)
  const inner = gray.roi(new cv.Rect(Math.round(w * 0.25), Math.round(h * 0.25), Math.round(w * 0.5), Math.round(h * 0.5)));
  const hist = Array.from(inner.data).sort((a, b) => a - b);
  inner.delete();
  const paper = hist[Math.floor(hist.length * 0.8)] || 255;
  const thr = paper * cfg.darkRatio;
  const d = gray.data;
  const dark = (x, y) => d[y * w + x] < thr;

  // 1 đường song song với mép, cách mép k điểm ảnh: có phải gáy/dải tối không?
  // - dải tối liền (mép bàn, bóng): phần lớn đường là điểm tối
  // - gáy lò xo, lỗ bấm: các đốm tối lặp lại đều đặn dọc theo mép
  // Logo, tiêu đề, chữ sát mép không lặp đều nên không bị cắt.
  function isBinding(side, k) {
    const vert = side === 'left' || side === 'right';
    const n = vert ? h : w;
    const fixed = side === 'left' || side === 'top' ? k : (vert ? w : h) - 1 - k;
    let c = 0;
    const starts = [];
    let inRun = false, gap = 0;
    for (let i = 0; i < n; i++) {
      const dk = vert ? dark(fixed, i) : dark(i, fixed);
      if (dk) {
        c++;
        if (!inRun) { if (gap > 2 || !starts.length) starts.push(i); inRun = true; }
        gap = 0;
      } else { gap++; if (gap > 2) inRun = false; }
    }
    const f = c / n;
    if (f > cfg.solidDark) return true;
    if (f < cfg.minDark || starts.length < cfg.minRings) return false;
    const diffs = [];
    for (let i = 1; i < starts.length; i++) diffs.push(starts[i] - starts[i - 1]);
    const sorted = [...diffs].sort((x, y) => x - y);
    const med = sorted[Math.floor(sorted.length / 2)];
    const regular = diffs.filter((v) => Math.abs(v - med) <= med * 0.35).length / diffs.length;
    return regular >= cfg.regularity;
  }
  const cuts = {};
  for (const side of ['left', 'right', 'top', 'bottom']) {
    const len = side === 'left' || side === 'right' ? w : h;
    const depth = Math.round(len * cfg.maxDepth);
    const gapMax = Math.max(2, Math.round(len * cfg.maxGap));
    let last = -1, gap = 0;
    for (let k = 0; k < depth; k++) {
      if (isBinding(side, k)) { last = k; gap = 0; } else if (++gap > gapMax) break;
      if (last < 0 && k > gapMax) break; // dải tối phải bắt đầu sát mép
    }
    cuts[side] = last >= 0 ? Math.min(cfg.maxDepth, (last + 1) / len + cfg.extra) : 0;
  }
  gray.delete();
  return cuts;
}

function trimBinding(m, cfg) {
  if (!cfg) return m;
  const c = bindingCuts(m, cfg);
  if (!c.left && !c.right && !c.top && !c.bottom) return m;
  const x = Math.round(m.cols * c.left), y = Math.round(m.rows * c.top);
  const w = Math.round(m.cols * (1 - c.left - c.right)), h = Math.round(m.rows * (1 - c.top - c.bottom));
  if (w < m.cols * 0.6 || h < m.rows * 0.6) return m;
  const roi = m.roi(new cv.Rect(x, y, w, h));
  const out = roi.clone();
  roi.delete(); m.delete();
  return out;
}

// ---------- bộ nhớ đệm ảnh đã nắn thẳng ----------
// Đổi bộ lọc không cần đọc lại ảnh gốc và nắn lại: lấy ngay bản đã nắn.
const warpCache = new Map();
const CACHE_MAX = 4;
function cacheGet(key) {
  const m = key && warpCache.get(key);
  if (!m) return null;
  warpCache.delete(key); warpCache.set(key, m); // đánh dấu vừa dùng
  return m.clone();
}
function cachePut(key, mat) {
  if (!key) return;
  if (warpCache.has(key)) warpCache.get(key).delete();
  warpCache.set(key, mat.clone());
  while (warpCache.size > CACHE_MAX) {
    const [k, v] = warpCache.entries().next().value;
    v.delete(); warpCache.delete(k);
  }
}

async function warpedPart(p, kind, maxSide, idCard, trim, binding) {
  const key = p.key ? `${p.key}|${maxSide}` : null;
  const hit = cacheGet(key);
  if (hit) return hit;
  const src = await blobToMat(p.blob, kind === 'preview' ? maxSide * 3 : 0);
  const aspect = kind === 'id' ? idCard.widthMm / idCard.heightMm : 0;
  let m = warp(src, p.quad, maxSide, aspect, p.full ? 0 : trim, !p.full);
  src.delete();
  if (kind !== 'id' && !p.full) m = deskew(trimBinding(m, binding));
  let rot = p.rotation || 0;
  if (kind === 'id' && m.rows > m.cols) rot += 90; // thẻ chụp dọc thì xoay ngang
  m = rotate(m, rot);
  cachePut(key, m);
  return m;
}

// ---------- xử lý 1 trang ----------
async function processPage({ parts, filter, kind, outMaxSide, jpeg, thumbMax, idCard, trim, binding, borderBand, shape }) {
  if (shape) SHAPE = shape;
  const outs = [];
  try {
    for (const p of parts) {
      const m = await warpedPart(p, kind, outMaxSide, idCard, trim, binding);
      const f = applyFilter(m, filter, kind === 'id' || p.full ? 0 : borderBand);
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

async function previews({ part, kind, filters, maxSide, idCard, trim, binding, borderBand, shape }) {
  if (shape) SHAPE = shape;
  // ảnh xem trước của 4 bộ lọc, dùng cho thanh bộ lọc và để đổi bộ lọc tức thì
  const src = await blobToMat(part.blob, maxSide * 2.5);
  const aspect = kind === 'id' ? idCard.widthMm / idCard.heightMm : 0;
  let m = warp(src, part.quad, maxSide, aspect, part.full ? 0 : trim, !part.full);
  src.delete();
  if (kind !== 'id' && !part.full) m = deskew(trimBinding(m, binding));
  let rot = part.rotation || 0;
  if (kind === 'id' && m.rows > m.cols) rot += 90;
  m = rotate(m, rot);
  const out = {};
  for (const f of filters) {
    const r = applyFilter(m, f, kind === 'id' || part.full ? 0 : borderBand);
    out[f] = await matToBlob(r, 0.82);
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
  async detectBlob({ blob, minAreaRatio, refineSide }) {
    const m = await blobToMat(blob, 640);
    let q;
    try { q = findQuad(m, minAreaRatio); } finally { m.delete(); }
    return q && refineSide ? refineQuad(blob, q, refineSide) : q;
  },
  async refine({ blob, quad, refineSide }) { return refineQuad(blob, quad, refineSide); },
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
