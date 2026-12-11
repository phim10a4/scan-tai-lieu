// Tạo file PDF từ các ảnh JPEG. Không cần thư viện ngoài.
import { CONFIG } from './config.js';

const enc = new TextEncoder();

function utf16Hex(str) {
  let hex = 'FEFF';
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      hex += (0xd800 + (v >> 10)).toString(16).padStart(4, '0');
      hex += (0xdc00 + (v & 0x3ff)).toString(16).padStart(4, '0');
    } else {
      hex += cp.toString(16).padStart(4, '0');
    }
  }
  return `<${hex.toUpperCase()}>`;
}

function pdfDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `(D:${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())})`;
}

/**
 * images: [{ bytes: Uint8Array (JPEG), w, h }]
 * pageSizeId: 'a4' | 'fit' | 'letter'
 */
export function buildPdf(images, pageSizeId, title) {
  const size = CONFIG.pageSizes.find((s) => s.id === pageSizeId) || CONFIG.pageSizes[0];
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = (data) => {
    const b = typeof data === 'string' ? enc.encode(data) : data;
    chunks.push(b); pos += b.length;
  };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // số thứ tự object: 1 catalog, 2 pages, 3 info, rồi mỗi trang 3 object
  const pageIds = images.map((_, i) => 4 + i * 3);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${images.length} >>`));
  obj(3, () => push(`<< /Title ${utf16Hex(title || 'Tai lieu')} /Producer (${CONFIG.appName.normalize('NFD').replace(/[̀-ͯ]/g, '').replace('đ', 'd')}) /CreationDate ${pdfDate()} >>`));

  images.forEach((img, i) => {
    const pId = pageIds[i], cId = pId + 1, iId = pId + 2;
    let pw, ph;
    if (size.id === 'fit') {
      pw = 595.28; ph = (img.h / img.w) * pw;
    } else {
      pw = size.w; ph = size.h;
      if (img.w > img.h) [pw, ph] = [ph, pw]; // ảnh ngang thì trang ngang
    }
    const m = size.id === 'fit' ? 0 : CONFIG.pageMarginPt;
    const s = Math.min((pw - 2 * m) / img.w, (ph - 2 * m) / img.h);
    const dw = img.w * s, dh = img.h * s;
    const dx = (pw - dw) / 2, dy = (ph - dh) / 2;
    const f = (n) => n.toFixed(2);

    obj(pId, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pw)} ${f(ph)}] /Resources << /XObject << /Im0 ${iId} 0 R >> >> /Contents ${cId} 0 R >>`));
    const content = `q\n${f(dw)} 0 0 ${f(dh)} ${f(dx)} ${f(dy)} cm\n/Im0 Do\nQ\n`;
    obj(cId, () => push(`<< /Length ${content.length} >>\nstream\n${content}endstream`));
    obj(iId, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);
      push(img.bytes);
      push('\nendstream');
    });
  });

  const count = 4 + images.length * 3;
  const xref = pos;
  let x = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) x += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(x);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
