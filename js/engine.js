// Cầu nối tới bộ xử lý ảnh chạy nền.
import { CONFIG } from './config.js';

const worker = new Worker(new URL('./cv-worker.js', import.meta.url));
let seq = 0;
const pending = new Map();
let readyResolve;
const readyP = new Promise((r) => { readyResolve = r; });
let isReady = false;

worker.onmessage = (e) => {
  const d = e.data;
  if (d.type === 'ready') { isReady = true; readyResolve(); return; }
  const p = pending.get(d.id);
  if (!p) return;
  pending.delete(d.id);
  d.ok ? p.resolve(d.result) : p.reject(new Error(d.error));
};

function call(type, msg = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, type, ...msg }, transfer);
  });
}

const P = CONFIG.processing;
const FULL = [[0, 0], [1, 0], [1, 1], [0, 1]];
const isFull = (q) => JSON.stringify(q) === JSON.stringify(FULL);
// khóa nhận diện ảnh đã nắn: đổi ảnh, góc cắt hoặc hướng xoay thì khóa đổi
const partKey = (page, i) => {
  const p = page.parts[i];
  return `${page.id}:${i}:${p.blob.size}:${p.quad.flat().map((v) => v.toFixed(4)).join(',')}:${p.rotation || 0}:${page.kind}`;
};

export const engine = {
  ready: readyP,
  get isReady() { return isReady; },
  FULL,
  detect(imageData) {
    return call('detect', { imageData, minAreaRatio: CONFIG.detection.minAreaRatio }, [imageData.data.buffer]);
  },
  async detectBlob(blob) {
    try { return await call('detectBlob', { blob, minAreaRatio: CONFIG.detection.minAreaRatio, refineSide: CONFIG.detection.refineMaxSide }); } catch { return null; }
  },
  // xử lý 1 trang: trả về { blob, thumb, w, h }
  process(page) {
    return call('process', {
      parts: page.parts.map((p, i) => ({ blob: p.blob, quad: p.quad, rotation: p.rotation || 0, full: isFull(p.quad), key: partKey(page, i) })),
      filter: page.filter, kind: page.kind,
      outMaxSide: P.outputMaxSide, jpeg: P.jpegQuality, thumbMax: P.thumbMaxSide,
      idCard: CONFIG.idCard, trim: P.edgeTrim, binding: P.removeBinding, borderBand: P.borderClean, shape: P.shape,
    });
  },
  previews(page, partIndex = 0) {
    const part = page.parts[partIndex];
    return call('previews', {
      part: { blob: part.blob, quad: part.quad, rotation: part.rotation || 0, full: isFull(part.quad) },
      kind: page.kind, filters: CONFIG.filters.map((f) => f.id),
      maxSide: P.previewMaxSide, idCard: CONFIG.idCard, trim: P.edgeTrim, binding: P.removeBinding, borderBand: P.borderClean, shape: P.shape,
    });
  },
  // ảnh gốc đã cắt (chưa lọc), cỡ vừa màn hình: dùng cho nút "So gốc"
  async cropped(page, maxSide) {
    const part = page.parts[0];
    const r = await call('previews', {
      part: { blob: part.blob, quad: part.quad, rotation: part.rotation || 0, full: isFull(part.quad) },
      kind: page.kind, filters: ['original'], maxSide, idCard: CONFIG.idCard,
      trim: P.edgeTrim, binding: P.removeBinding, borderBand: P.borderClean, shape: P.shape,
    });
    return r.original;
  },
  // tinh chỉnh khung (từ khung xanh lúc chụp) trên ảnh lớn
  async refine(blob, quad) {
    try { return await call('refine', { blob, quad, refineSide: CONFIG.detection.refineMaxSide }); } catch { return quad; }
  },
  // ảnh đã nắn thẳng cỡ nhỏ, dùng cho hiệu ứng ngay sau khi chụp
  async quick(blob, quad, filter) {
    const r = await call('previews', {
      part: { blob, quad, rotation: 0, full: isFull(quad) },
      kind: 'page', filters: [filter], maxSide: P.quickMaxSide, idCard: CONFIG.idCard,
      trim: P.edgeTrim, binding: P.removeBinding, borderBand: P.borderClean, shape: P.shape,
    });
    return r[filter];
  },
  scale(blob, maxSide, quality) { return call('scale', { blob, maxSide, quality }); },
};
