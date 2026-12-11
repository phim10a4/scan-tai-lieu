// Thành phần giao diện dùng chung: thông báo, bảng chọn, hộp xác nhận, màn chờ.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function vibrate(ms = 12) { try { navigator.vibrate && navigator.vibrate(ms); } catch { /* bỏ qua */ } }

// ---------- thông báo ngắn ----------
let toastTimer = null;
export function toast(msg, opts = {}) {
  let t = $('#toast');
  if (!t) {
    t = document.createElement('div');
    t.id = 'toast';
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
  }
  clearTimeout(toastTimer);
  t.innerHTML = `<span>${esc(msg)}</span>${opts.action ? `<button type="button">${esc(opts.action)}</button>` : ''}`;
  t.className = 'show' + (opts.dark === false ? ' light' : '');
  let acted = false;
  if (opts.action) {
    t.querySelector('button').onclick = () => { acted = true; hide(); opts.onAction && opts.onAction(); };
  }
  function hide() {
    t.className = '';
    clearTimeout(toastTimer);
    if (!acted && opts.onClose) opts.onClose();
  }
  toastTimer = setTimeout(hide, opts.duration || (opts.action ? 4500 : 2400));
}

// ---------- lớp phủ chung ----------
export function hideToast() { const t = $('#toast'); if (t) t.className = ''; }

function overlay(html, cls) {
  hideToast();
  const wrap = document.createElement('div');
  wrap.className = `overlay ${cls}`;
  wrap.innerHTML = `<div class="scrim"></div>${html}`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => new Promise((res) => {
    wrap.classList.remove('open');
    setTimeout(() => { wrap.remove(); res(); }, 220);
  });
  return { wrap, close };
}

// ---------- bảng chọn từ dưới lên ----------
export function sheet({ title, items }) {
  return new Promise((resolve) => {
    const html = `<div class="sheet" role="dialog" aria-modal="true">
      <div class="grabber"></div>
      ${title ? `<div class="sheet-title">${esc(title)}</div>` : ''}
      <div class="sheet-items">
        ${items.map((it, i) => `<button type="button" class="sheet-item${it.danger ? ' danger' : ''}" data-i="${i}">
          <span>${esc(it.label)}</span>${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</button>`).join('')}
      </div>
      <button type="button" class="sheet-cancel">Hủy</button>
    </div>`;
    const { wrap, close } = overlay(html, 'ov-sheet');
    const done = async (v) => { await close(); resolve(v); };
    wrap.querySelector('.scrim').onclick = () => done(null);
    wrap.querySelector('.sheet-cancel').onclick = () => done(null);
    wrap.querySelectorAll('.sheet-item').forEach((b) => {
      b.onclick = () => done(items[+b.dataset.i].value ?? +b.dataset.i);
    });
  });
}

// ---------- hộp xác nhận ----------
export function confirmBox({ title, message, ok = 'Đồng ý', cancel = 'Hủy', danger = false }) {
  return new Promise((resolve) => {
    const html = `<div class="dialog" role="alertdialog" aria-modal="true">
      <h3>${esc(title)}</h3>${message ? `<p>${esc(message)}</p>` : ''}
      <div class="dialog-actions">
        <button type="button" class="btn ghost" data-v="0">${esc(cancel)}</button>
        <button type="button" class="btn ${danger ? 'danger' : 'primary'}" data-v="1">${esc(ok)}</button>
      </div></div>`;
    const { wrap, close } = overlay(html, 'ov-dialog');
    const done = async (v) => { await close(); resolve(v); };
    wrap.querySelector('.scrim').onclick = () => done(false);
    wrap.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => done(b.dataset.v === '1'); });
  });
}

// ---------- hộp nhập tên ----------
export function promptBox({ title, value = '', ok = 'Lưu', placeholder = '' }) {
  return new Promise((resolve) => {
    const html = `<div class="dialog" role="dialog" aria-modal="true">
      <h3>${esc(title)}</h3>
      <input class="input" type="text" value="${esc(value)}" placeholder="${esc(placeholder)}" maxlength="120">
      <div class="dialog-actions">
        <button type="button" class="btn ghost" data-v="0">Hủy</button>
        <button type="button" class="btn primary" data-v="1">${esc(ok)}</button>
      </div></div>`;
    const { wrap, close } = overlay(html, 'ov-dialog');
    const input = wrap.querySelector('input');
    setTimeout(() => { input.focus(); input.select(); }, 60);
    const done = async (v) => { await close(); resolve(v); };
    wrap.querySelector('.scrim').onclick = () => done(null);
    wrap.querySelector('[data-v="0"]').onclick = () => done(null);
    wrap.querySelector('[data-v="1"]').onclick = () => done(input.value.trim() || null);
    input.onkeydown = (e) => { if (e.key === 'Enter') done(input.value.trim() || null); };
  });
}

// ---------- màn chờ ----------
let busyEl = null;
export const busy = {
  show(text) {
    if (!busyEl) {
      busyEl = document.createElement('div');
      busyEl.className = 'busy';
      busyEl.innerHTML = '<div class="busy-box"><div class="spinner"></div><span></span></div>';
      document.body.appendChild(busyEl);
    }
    busyEl.querySelector('span').textContent = text || 'Đang xử lý…';
    busyEl.classList.add('show');
  },
  hide() { busyEl && busyEl.classList.remove('show'); },
};

// ---------- định dạng ----------
export function fmtSize(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

export function fmtDate(ts) {
  const d = new Date(ts), now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}`;
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= day0) return `Hôm nay ${time}`;
  if (ts >= day0 - 86400000) return `Hôm qua ${time}`;
  if (d.getFullYear() === now.getFullYear()) return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()}`;
}
