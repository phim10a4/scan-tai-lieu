import { CONFIG } from './config.js';
import { db, uid } from './db.js';
import { engine } from './engine.js';
import { buildPdf } from './pdf.js';
import { icon } from './icons.js';
import { $, $$, esc, toast, hideToast, sheet, confirmBox, promptBox, busy, fmtSize, fmtDate, vibrate } from './ui.js';

const app = $('#app');

// =============== cài đặt người dùng ===============
const settings = {
  filter: CONFIG.processing.defaultFilter,
  auto: CONFIG.autoCapture.enabledByDefault,
  pageSize: CONFIG.defaultPageSize,
  quality: CONFIG.defaultQuality,
  shotMode: 'single', // 'single' | 'batch'
  applyAll: false,
};
async function saveSettings() { await db.setKV('settings', { ...settings }); }

// =============== quản lý ảnh tạm ===============
const urls = [];
function objURL(blob) { const u = URL.createObjectURL(blob); urls.push(u); return u; }
function releaseURLs() { urls.splice(0).forEach((u) => URL.revokeObjectURL(u)); }

// =============== hàng đợi xử lý ảnh ===============
let queue = Promise.resolve();
const processing = new Set();
const listeners = new Set();
const notify = (id) => listeners.forEach((fn) => fn(id));

const queued = new Map(); // số lần đang chờ xử lý của mỗi trang

function reprocess(pageId) {
  processing.add(pageId);
  queued.set(pageId, (queued.get(pageId) || 0) + 1);
  notify(pageId);
  queue = queue.then(async () => {
    const left = queued.get(pageId) - 1;
    queued.set(pageId, left);
    // bấm đổi liên tục: bỏ qua lượt cũ, chỉ xử lý lượt mới nhất
    if (left > 0) return;
    queued.delete(pageId);
    const page = await db.getPage(pageId);
    if (!page) { processing.delete(pageId); notify(pageId); return; }
    const v = page.v;
    try {
      const r = await engine.process(page);
      const latest = await db.getPage(pageId);
      if (!latest) { processing.delete(pageId); notify(pageId); return; }
      Object.assign(latest, { out: r.blob, thumb: r.thumb, w: r.w, h: r.h, doneV: v });
      await db.putPage(latest);
      if (latest.v === v && !queued.has(pageId)) processing.delete(pageId);
    } catch (e) {
      console.error(e);
      if (!queued.has(pageId)) processing.delete(pageId);
      toast('Không xử lý được một trang ảnh');
    }
    notify(pageId);
  });
}

function waitIdle(ids) {
  return new Promise((resolve) => {
    const check = () => {
      if (!ids.some((id) => processing.has(id))) { listeners.delete(check); resolve(); }
    };
    listeners.add(check);
    check();
  });
}

// =============== XUẤT FILE: PDF hoặc ảnh JPG ===============
const safeName = (s) => (s || 'Tai lieu').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 100) || 'Tai lieu';
const FMT = {
  pdf: { label: 'PDF', unit: 'trang', mime: 'application/pdf' },
  jpg: { label: 'ảnh', unit: 'ảnh', mime: 'image/jpeg' },
};
const outKey = (doc, pages, fmt) => JSON.stringify([fmt, pages.map((p) => `${p.id}:${p.v}`), fmt === 'pdf' ? doc.pageSize : '', doc.quality, doc.name]);

function imageNames(name, n) {
  const base = safeName(name);
  if (n === 1) return [`${base}.jpg`];
  const w = String(n).length > 1 ? 2 : 1;
  return Array.from({ length: n }, (_, i) => `${base}-${String(i + 1).padStart(w, '0')}.jpg`);
}

// tạo file xuất: { files: [File], size }
async function makeOutput(doc, fmt, onProgress) {
  await waitIdle(doc.pageIds);
  const pages = await db.pagesOf(doc);
  const q = CONFIG.quality.find((x) => x.id === doc.quality) || CONFIG.quality[1];
  const scaled = [];
  for (let i = 0; i < pages.length; i++) {
    onProgress && onProgress(i + 1, pages.length);
    scaled.push(await engine.scale(pages[i].out, q.maxSide, q.jpeg));
  }
  let files;
  if (fmt === 'jpg') {
    const names = imageNames(doc.name, scaled.length);
    files = scaled.map((r, i) => new File([r.blob], names[i], { type: 'image/jpeg' }));
  } else {
    const images = [];
    for (const r of scaled) images.push({ bytes: new Uint8Array(await r.blob.arrayBuffer()), w: r.w, h: r.h });
    const blob = buildPdf(images, doc.pageSize, doc.name);
    files = [new File([blob], `${safeName(doc.name)}.pdf`, { type: 'application/pdf' })];
  }
  const out = { key: outKey(doc, pages, fmt), files, size: files.reduce((t, f) => t + f.size, 0) };
  const fresh = await db.getDoc(doc.id);
  if (fresh) {
    fresh.out = { ...(fresh.out || {}), [fmt]: out };
    if (fmt === 'pdf') fresh.pdfSize = out.size;
    await db.putDoc(fresh);
  }
  return out;
}

async function cachedOutput(doc, fmt) {
  const c = doc.out && doc.out[fmt];
  if (!c) return null;
  const pages = await db.pagesOf(doc);
  return c.key === outKey(doc, pages, fmt) ? c : null;
}

// Chrome bỏ tên file có dấu khi tải về (lưu thành "download", mất cả đuôi), nên tải về thì dùng tên không dấu
const asciiName = (n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7E]/g, '');

async function downloadFiles(files) {
  for (let i = 0; i < files.length; i++) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(files[i]);
    a.download = asciiName(files[i].name);
    document.body.appendChild(a);
    a.click();
    const href = a.href;
    setTimeout(() => { URL.revokeObjectURL(href); a.remove(); }, 4000);
    // trình duyệt cần khoảng nghỉ giữa các lần tải
    if (i < files.length - 1) await new Promise((r) => setTimeout(r, 400));
  }
  toast(files.length > 1 ? `Đã tải ${files.length} ảnh về máy` : files[0].type === 'application/pdf' ? 'Đã tải PDF về máy' : 'Đã tải ảnh về máy');
}

const canShare = (mime) => {
  try {
    return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], mime === 'application/pdf' ? 'x.pdf' : 'x.jpg', { type: mime })] }));
  } catch { return false; }
};
const canShareFmt = { pdf: canShare(FMT.pdf.mime), jpg: canShare(FMT.jpg.mime) };

async function shareOutput(out, fmt, title) {
  const data = { files: out.files, title };
  if (canShareFmt[fmt] && (!navigator.canShare || navigator.canShare(data))) {
    try {
      await navigator.share(data);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
      if (e.name === 'NotAllowedError') {
        // trình duyệt đòi một lần bấm mới sau khi tạo file xong
        const what = fmt === 'pdf' ? out.files[0].name : `${out.files.length} ảnh`;
        const ok = await confirmBox({ title: fmt === 'pdf' ? 'PDF đã sẵn sàng' : 'Ảnh đã sẵn sàng', message: `${what} · ${fmtSize(out.size)}`, ok: 'Gửi' });
        if (ok) { try { await navigator.share(data); } catch { /* người dùng đóng */ } }
        return;
      }
    }
  }
  await downloadFiles(out.files);
}

async function getOutputWithBusy(doc, fmt) {
  const cached = await cachedOutput(doc, fmt);
  if (cached) return { out: cached, fresh: false };
  const what = fmt === 'pdf' ? 'PDF' : 'ảnh';
  busy.show(`Đang tạo ${what}…`);
  try {
    return { out: await makeOutput(doc, fmt, (i, n) => busy.show(`Đang tạo ${what} · trang ${i}/${n}`)), fresh: true };
  } finally { busy.hide(); }
}

// =============== tài liệu ===============
function defaultName() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `Tài liệu ${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}.${p(d.getMinutes())}`;
}

async function createDoc() {
  const doc = {
    id: uid(), name: defaultName(), category: null,
    pageSize: settings.pageSize, quality: settings.quality,
    pageIds: [], createdAt: Date.now(), updatedAt: Date.now(), draft: true,
  };
  await db.putDoc(doc);
  return doc;
}

async function touchDoc(doc) { doc.updatedAt = Date.now(); await db.putDoc(doc); }

async function deleteDocFlow(doc) {
  const ok = await confirmBox({ title: 'Xóa tài liệu?', message: `"${doc.name}" sẽ bị xóa khỏi máy.`, ok: 'Xóa', danger: true });
  if (!ok) return false;
  await db.deleteDoc(doc.id);
  toast('Đã xóa tài liệu');
  return true;
}

// =============== chọn ảnh từ thư viện ===============
function pickImages() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*'; input.multiple = true;
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}

async function fileToPart(file) {
  const { blob } = await engine.scale(file, CONFIG.processing.originalMaxSide, 0.92);
  const quad = (await engine.detectBlob(blob)) || engine.FULL;
  return { blob, quad, rotation: 0 };
}

// =============== phiên chụp ===============
// session: { docId, isNewDoc, mode: 'scan'|'retake', idMode, idFront, added: [], retakePageId }
let session = null;

async function addPart(part) {
  const s = session;
  if (s.mode === 'retake') {
    const page = await db.getPage(s.retakePageId);
    if (page.kind === 'id') {
      if (!s.idFront) { s.idFront = part; return { needBack: true }; }
      page.parts = [s.idFront, part]; s.idFront = null;
    } else {
      page.parts = [part];
    }
    page.v++;
    await db.putPage(page);
    reprocess(page.id);
    return { retakeDone: true };
  }
  if (s.idMode && !s.idFront) { s.idFront = part; return { needBack: true }; }
  const parts = s.idMode ? [s.idFront, part] : [part];
  s.idFront = null;
  return { page: await savePage(parts, s.idMode ? 'id' : 'page') };
}

async function savePage(parts, kind) {
  const s = session;
  let doc = s.docId ? await db.getDoc(s.docId) : null;
  if (!doc) { doc = await createDoc(); s.docId = doc.id; s.isNewDoc = true; }
  const page = {
    id: uid(), docId: doc.id, kind, parts, filter: settings.filter,
    v: 1, createdAt: Date.now(),
  };
  await db.putPage(page);
  doc.pageIds.push(page.id);
  await touchDoc(doc);
  s.added.push(page.id);
  reprocess(page.id);
  return page;
}

async function finishSession({ replace = true } = {}) {
  const s = session;
  if (s.idFront) {
    // chỉ chụp 1 mặt: vẫn giữ lại
    const front = s.idFront; s.idFront = null;
    await savePage([front], 'id');
  }
  const doc = await db.getDoc(s.docId);
  if (!doc) { session = null; history.back(); return; }
  doc.draft = false;
  await touchDoc(doc);
  const index = Math.max(0, doc.pageIds.indexOf(s.added[0]));
  const from = s.from;
  session = null;
  if (from === 'export') {
    history.back();
  } else {
    go('edit', { docId: doc.id, index }, { replace });
  }
}

async function discardSession() {
  const s = session;
  if (!s) return;
  const doc = s.docId ? await db.getDoc(s.docId) : null;
  if (doc) {
    if (s.isNewDoc) {
      await db.deleteDoc(doc.id);
    } else {
      doc.pageIds = doc.pageIds.filter((id) => !s.added.includes(id));
      await db.putDoc(doc);
      for (const id of s.added) await db.deletePage(id);
    }
  }
  session = null;
}

async function importIntoNewDoc() {
  const files = await pickImages();
  if (!files.length) return;
  session = { docId: null, isNewDoc: true, mode: 'scan', idMode: false, idFront: null, added: [] };
  busy.show('Đang nhập ảnh…');
  try {
    for (let i = 0; i < files.length; i++) {
      busy.show(`Đang nhập ảnh ${i + 1}/${files.length}`);
      await addPart(await fileToPart(files[i]));
    }
  } catch (e) {
    console.error(e);
    toast('Có ảnh không đọc được');
  } finally { busy.hide(); }
  if (!session.added.length) { session = null; return; }
  await finishSession({ replace: false });
}

function startScan(opts = {}) {
  session = { docId: null, isNewDoc: false, mode: 'scan', idMode: false, idFront: null, added: [], ...opts };
  go('camera');
}

// =============== điều hướng ===============
let current = null;

function go(name, params = {}, { replace = false } = {}) {
  const st = { name, params };
  if (replace) history.replaceState(st, ''); else history.pushState(st, '');
  show(st);
}

async function show(st) {
  if (current && current.guard) {
    const leave = await current.guard();
    if (!leave) { history.pushState(current.state, ''); return; }
  }
  if (current && current.cleanup) { try { current.cleanup(); } catch (e) { console.error(e); } }
  listeners.clear();
  releaseURLs();
  const name = screens[st.name] ? st.name : 'home';
  const el = document.createElement('section');
  el.className = `screen scr-${name}`;
  app.replaceChildren(el);
  current = { name, state: st };
  const ctx = current;
  const res = await screens[name](el, st.params || {}, ctx);
  if (res && typeof res === 'object') Object.assign(ctx, res);
}

window.addEventListener('popstate', (e) => show(e.state || { name: 'home', params: {} }));

// =============== MÀN 1: TRANG CHÍNH ===============
const view = { query: '', cat: 'all' };

// dung lượng của 1 tài liệu trên máy
function docBytes(doc, pages) {
  let n = 0;
  for (const p of pages) {
    for (const part of p.parts || []) n += part.blob ? part.blob.size : 0;
    n += (p.out ? p.out.size : 0) + (p.thumb ? p.thumb.size : 0);
  }
  for (const o of Object.values(doc.out || {})) n += o.size || 0;
  return n;
}

async function homeScreen(el, params) {
  el.innerHTML = `
    <header class="appbar">
      <div class="brand"><span class="brand-mark">${icon('doc', 20)}</span><span>Quét<b>PDF</b></span></div>
      <button class="icon-btn" data-act="settings" aria-label="Cài đặt" title="Cài đặt">${icon('settings')}</button>
    </header>
    <header class="selbar" hidden>
      <button class="icon-btn" data-act="selClose" aria-label="Thôi chọn" title="Thôi chọn">${icon('close')}</button>
      <h2 class="sel-count" aria-live="polite"></h2>
      <button class="text-btn accent" data-act="selAll">Chọn tất cả</button>
    </header>
    <div class="home-tools">
      <label class="search">${icon('search', 20)}<input type="search" placeholder="Tìm tài liệu" value="${esc(view.query)}" aria-label="Tìm tài liệu"></label>
      <div class="chips" role="tablist">
        ${['all', ...CONFIG.categories].map((c) => `<button class="chip${view.cat === c ? ' on' : ''}" data-cat="${esc(c)}" role="tab">${c === 'all' ? 'Tất cả' : esc(c)}</button>`).join('')}
      </div>
    </div>
    <main class="doc-list" aria-live="polite"></main>
    <footer class="bottom-bar main-foot">
      <button class="btn secondary" data-act="import">Từ thư viện</button>
      <button class="btn primary grow" data-act="scan">Quét tài liệu</button>
    </footer>
    <footer class="bottom-bar sel-foot" hidden>
      <button class="btn secondary" data-act="selShare">Gửi PDF</button>
      <button class="btn danger grow" data-act="selDelete"></button>
    </footer>`;

  const list = $('.doc-list', el);
  let docs = await db.allDocs();
  let sel = null;            // Set id đang chọn; null = không ở chế độ chọn
  let bySize = false;        // xếp tài liệu nặng nhất lên đầu
  let sizes = new Map();
  const hiddenIds = new Set(); // đã xóa, đang chờ hoàn tác

  async function loadSizes() {
    sizes = new Map();
    for (const d of docs) sizes.set(d.id, docBytes(d, await db.pagesOf(d)));
  }

  function shownDocs() {
    const q = view.query.trim().toLowerCase();
    let arr = docs.filter((d) => !hiddenIds.has(d.id) && (view.cat === 'all' || d.category === view.cat) && (!q || d.name.toLowerCase().includes(q)));
    if (bySize) arr = [...arr].sort((a, b) => (sizes.get(b.id) || 0) - (sizes.get(a.id) || 0));
    return arr;
  }

  function updateSelUI() {
    const on = !!sel;
    el.classList.toggle('selecting', on);
    $('.appbar', el).hidden = on;
    $('.selbar', el).hidden = !on;
    $('.main-foot', el).hidden = on;
    $('.sel-foot', el).hidden = !on;
    if (!on) return;
    const n = sel.size;
    $('.sel-count', el).textContent = n ? `Đã chọn ${n}` : 'Chọn tài liệu';
    const all = shownDocs();
    $('[data-act="selAll"]', el).textContent = all.length && all.every((d) => sel.has(d.id)) ? 'Bỏ chọn tất cả' : 'Chọn tất cả';
    const del = $('[data-act="selDelete"]', el);
    del.textContent = n ? `Xóa ${n} tài liệu` : 'Xóa';
    del.disabled = !n;
    $('[data-act="selShare"]', el).disabled = !n;
    $$('.doc-row', list).forEach((r) => {
      const on2 = sel.has(r.dataset.id);
      r.classList.toggle('sel', on2);
      r.querySelector('.tick').classList.toggle('on', on2);
      r.setAttribute('aria-selected', on2);
    });
  }

  function enterSelect(firstId) {
    sel = new Set(firstId ? [firstId] : []);
    vibrate(15);
    renderList();
  }
  function exitSelect() { sel = null; bySize = false; renderList(); }

  async function renderList() {
    const shown = shownDocs();
    const visible = docs.filter((d) => !hiddenIds.has(d.id));
    if (!visible.length) {
      sel = null;
      list.innerHTML = `<div class="empty">
        <div class="empty-art">${emptyArt()}</div>
        <h2>Chưa có tài liệu nào</h2>
        <p>Bấm <b>Quét tài liệu</b> để chụp trang đầu tiên. Ảnh được tự cắt, nắn thẳng và làm trắng nền.</p>
      </div>`;
      updateSelUI();
      return;
    }
    if (!shown.length) {
      list.innerHTML = `<div class="empty small"><h2>Không tìm thấy</h2><p>Thử từ khóa hoặc nhóm khác.</p></div>`;
      updateSelUI();
      return;
    }
    const meta = (d) => bySize
      ? `${d.pageIds.length} trang · ${fmtSize(sizes.get(d.id) || 0)}`
      : `${d.pageIds.length} trang${d.pdfSize ? ` · ${fmtSize(d.pdfSize)}` : ''} · ${fmtDate(d.updatedAt)}`;
    list.innerHTML = `<div class="list-head"><span>${shown.length} tài liệu${bySize ? ' · nặng nhất ở trên' : ''}</span>${sel ? '' : '<button class="text-btn small" data-act="selStart">Chọn</button>'}</div>` + shown.map((d) => `
      <div class="doc-row" data-id="${d.id}">
        <span class="tick" aria-hidden="true">${icon('check', 16)}</span>
        <button class="doc-open" data-act="open">
          <span class="doc-thumb"><img alt="" data-thumb="${d.pageIds[0] || ''}"></span>
          <span class="doc-text">
            <span class="doc-name">${esc(d.name)}</span>
            <span class="doc-meta">${meta(d)}</span>
            ${d.category ? `<span class="tag">${esc(d.category)}</span>` : ''}
          </span>
        </button>
        <button class="icon-btn row-more" data-act="more" aria-label="Thêm thao tác" title="Thêm thao tác">${icon('more')}</button>
      </div>`).join('');
    updateSelUI();
    for (const img of $$('img[data-thumb]', list)) {
      const p = img.dataset.thumb && await db.getPage(img.dataset.thumb);
      if (p && p.thumb) img.src = objURL(p.thumb);
    }
  }

  if (params && params.select) {
    sel = new Set();
    bySize = !!params.bySize;
    if (bySize) await loadSizes();
  }
  await renderList();

  $('.search input', el).addEventListener('input', (e) => { view.query = e.target.value; renderList(); });
  $$('.chip', el).forEach((c) => c.addEventListener('click', () => {
    view.cat = c.dataset.cat;
    $$('.chip', el).forEach((x) => x.classList.toggle('on', x === c));
    renderList();
  }));

  // giữ tay lên 1 tài liệu để vào chế độ chọn
  let lpTimer = 0, lpStart = null, lpFired = false;
  el.addEventListener('pointerdown', (e) => {
    lpFired = false;
    const row = e.target.closest('.doc-row');
    if (!row || sel || e.target.closest('.row-more')) return;
    lpStart = [e.clientX, e.clientY];
    lpTimer = setTimeout(() => { lpFired = true; enterSelect(row.dataset.id); }, 480);
  });
  const lpCancel = (e) => {
    if (!lpTimer) return;
    if (e.type === 'pointermove' && lpStart && Math.hypot(e.clientX - lpStart[0], e.clientY - lpStart[1]) < 10) return;
    clearTimeout(lpTimer); lpTimer = 0;
  };
  ['pointerup', 'pointercancel', 'pointermove'].forEach((t) => list.addEventListener(t, lpCancel));
  list.addEventListener('contextmenu', (e) => { if (e.target.closest('.doc-row')) e.preventDefault(); });

  async function deleteSelected() {
    const ids = [...sel];
    if (!ids.length) return;
    const ok = await confirmBox({ title: `Xóa ${ids.length} tài liệu?`, message: 'Các tài liệu đã chọn sẽ bị xóa khỏi máy.', ok: 'Xóa', danger: true });
    if (!ok) return;
    ids.forEach((id) => hiddenIds.add(id));
    sel = null; bySize = false;
    renderList();
    toast(`Đã xóa ${ids.length} tài liệu`, {
      action: 'Hoàn tác',
      onAction() { ids.forEach((id) => hiddenIds.delete(id)); if (current && current.name === 'home') renderList(); },
      async onClose() {
        for (const id of ids) if (hiddenIds.has(id)) { await db.deleteDoc(id); hiddenIds.delete(id); }
        docs = await db.allDocs();
      },
    });
  }

  async function shareSelected() {
    const chosen = docs.filter((d) => sel.has(d.id));
    const files = [];
    let size = 0;
    for (let i = 0; i < chosen.length; i++) {
      const { out } = await getOutputWithBusy(chosen[i], 'pdf');
      files.push(...out.files); size += out.size;
    }
    docs = await db.allDocs();
    const out = { files, size };
    const ok = await confirmBox({ title: `${files.length} file PDF đã sẵn sàng`, message: fmtSize(size), ok: canShareFmt.pdf ? 'Gửi' : 'Tải về' });
    if (ok) await shareOutput(out, 'pdf', files.length === 1 ? chosen[0].name : `${files.length} tài liệu`);
  }

  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    const row = btn.closest('.doc-row');
    const doc = row && docs.find((d) => d.id === row.dataset.id);
    if (sel) {
      if (act === 'open' && doc) {
        if (lpFired) { lpFired = false; return; }
        if (sel.has(doc.id)) sel.delete(doc.id); else sel.add(doc.id);
        updateSelUI();
      } else if (act === 'selClose') exitSelect();
      else if (act === 'selAll') {
        const all = shownDocs();
        if (all.every((d) => sel.has(d.id))) sel.clear(); else all.forEach((d) => sel.add(d.id));
        updateSelUI();
      } else if (act === 'selDelete') deleteSelected();
      else if (act === 'selShare') shareSelected();
      return;
    }
    if (lpFired) { lpFired = false; return; }
    if (act === 'scan') startScan();
    else if (act === 'import') importIntoNewDoc();
    else if (act === 'settings') openSettings();
    else if (act === 'selStart') enterSelect();
    else if (act === 'open' && doc) go('export', { docId: doc.id });
    else if (act === 'more' && doc) {
      const choice = await sheet({
        title: doc.name,
        items: [
          { label: 'Gửi dạng PDF', value: 'share:pdf' },
          { label: 'Gửi dạng ảnh', value: 'share:jpg' },
          { label: 'Tải PDF về máy', value: 'download:pdf' },
          { label: 'Tải ảnh về máy', value: 'download:jpg' },
          { label: 'Đổi tên', value: 'rename' },
          { label: 'Chọn nhiều', value: 'select' },
          { label: 'Xóa', value: 'delete', danger: true },
        ],
      });
      const [action, fmt] = String(choice).split(':');
      if (action === 'share') {
        const { out, fresh } = await getOutputWithBusy(doc, fmt);
        if (!fresh) shareOutput(out, fmt, doc.name);
        else {
          // tạo file mất thời gian: cần một lần bấm mới để mở bảng chia sẻ
          const what = fmt === 'pdf' ? out.files[0].name : `${out.files.length} ảnh`;
          const ok = await confirmBox({ title: fmt === 'pdf' ? 'PDF đã sẵn sàng' : 'Ảnh đã sẵn sàng', message: `${what} · ${fmtSize(out.size)}`, ok: 'Gửi' });
          if (ok) shareOutput(out, fmt, doc.name);
          docs = await db.allDocs(); renderList();
        }
      } else if (action === 'download') {
        const { out } = await getOutputWithBusy(doc, fmt);
        await downloadFiles(out.files);
        docs = await db.allDocs(); renderList();
      } else if (action === 'rename') {
        const name = await promptBox({ title: 'Đổi tên tài liệu', value: doc.name });
        if (name) { doc.name = name; await touchDoc(doc); docs = await db.allDocs(); renderList(); }
      } else if (action === 'select') {
        enterSelect(doc.id);
      } else if (action === 'delete') {
        if (await deleteDocFlow(doc)) { docs = await db.allDocs(); renderList(); }
      }
    }
  });

  // mở từ Cài đặt › Xóa bớt tài liệu
  homeApi = {
    async selectBySize() {
      docs = await db.allDocs();
      await loadSizes();
      bySize = true; sel = new Set();
      renderList();
    },
    async reload() { docs = await db.allDocs(); if (bySize) await loadSizes(); renderList(); },
  };
  return { cleanup() { homeApi = null; clearTimeout(lpTimer); } };
}
let homeApi = null;

function emptyArt() {
  return `<svg width="148" height="120" viewBox="0 0 148 120" fill="none" aria-hidden="true">
    <rect x="34" y="10" width="80" height="100" rx="8" fill="#fff" stroke="#D5DBE6" stroke-width="2"/>
    <rect x="48" y="28" width="52" height="5" rx="2.5" fill="#E3E8F0"/>
    <rect x="48" y="42" width="40" height="5" rx="2.5" fill="#E3E8F0"/>
    <rect x="48" y="56" width="52" height="5" rx="2.5" fill="#E3E8F0"/>
    <rect x="48" y="70" width="30" height="5" rx="2.5" fill="#E3E8F0"/>
    <path d="M22 30V18a6 6 0 016-6h12M126 30V18a6 6 0 00-6-6h-12M22 90v12a6 6 0 006 6h12M126 90v12a6 6 0 01-6 6h-12" stroke="var(--primary)" stroke-width="3" stroke-linecap="round"/>
    <rect x="26" y="62" width="96" height="3" rx="1.5" fill="var(--primary)" opacity=".55"/>
  </svg>`;
}

// =============== CÀI ĐẶT ===============
async function storageStats() {
  const docs = await db.allDocsRaw();
  const r = { orig: 0, done: 0, cache: 0, app: 0, docs: 0, pages: 0 };
  for (const d of docs) {
    if (d.draft) continue;
    r.docs++;
    for (const o of Object.values(d.out || {})) r.cache += o.size || 0;
    for (const p of await db.pagesOf(d)) {
      r.pages++;
      for (const part of p.parts || []) r.orig += part.blob ? part.blob.size : 0;
      r.done += (p.out ? p.out.size : 0) + (p.thumb ? p.thumb.size : 0);
    }
  }
  const data = r.orig + r.done + r.cache;
  let usage = data;
  try { if (navigator.storage && navigator.storage.estimate) usage = (await navigator.storage.estimate()).usage || data; } catch { /* bỏ qua */ }
  r.app = Math.max(0, usage - data);
  r.total = data + r.app;
  return r;
}

// xóa file PDF/ảnh đã tạo sẵn (tạo lại được bất cứ lúc nào)
async function clearOutputCache() {
  let freed = 0;
  for (const d of await db.allDocsRaw()) {
    if (!d.out) continue;
    for (const o of Object.values(d.out)) freed += o.size || 0;
    delete d.out;
    await db.putDoc(d);
  }
  return freed;
}

let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; });

async function openSettings() {
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const seg = (key, opts) => `<div class="seg" data-key="${key}">${opts.map((o) => `<button class="${settings[key] === o.id ? 'on' : ''}" data-v="${o.id}">${esc(o.short || o.label)}</button>`).join('')}</div>`;

  hideToast();
  const wrap = document.createElement('div');
  wrap.className = 'overlay ov-sheet';
  wrap.innerHTML = `<div class="scrim"></div>
    <div class="sheet settings" role="dialog" aria-modal="true" aria-label="Cài đặt">
      <div class="grabber"></div>
      <div class="sheet-head"><h3>Cài đặt</h3><button class="icon-btn" data-close aria-label="Đóng">${icon('close')}</button></div>
      <div class="set-group">
        <div class="set-label">Bộ lọc mặc định</div>${seg('filter', CONFIG.filters.filter((f) => f.inSettings || f.id === settings.filter))}
      </div>
      <div class="set-group">
        <div class="set-label">Khổ giấy mặc định</div>${seg('pageSize', CONFIG.pageSizes)}
      </div>
      <div class="set-group">
        <div class="set-label">Dung lượng mặc định</div>${seg('quality', CONFIG.quality)}
      </div>
      <label class="set-row">
        <span><b>Tự chụp khi giữ yên</b><small>Máy tự bấm chụp khi đã thấy rõ tờ giấy</small></span>
        <span class="switch"><input type="checkbox" ${settings.auto ? 'checked' : ''} data-key="auto"><i></i></span>
      </label>
      ${!standalone ? `<div class="set-row col">
        <span><b>Cài lên màn hình chính</b><small>${installPrompt ? 'Mở nhanh như một app, dùng được khi không có mạng' : isIOS ? 'Trong Safari, bấm nút Chia sẻ rồi chọn "Thêm vào MH chính"' : 'Mở menu trình duyệt rồi chọn "Cài đặt ứng dụng" hoặc "Thêm vào màn hình chính"'}</small></span>
        ${installPrompt ? '<button class="btn secondary sm" data-install>Cài đặt</button>' : ''}
      </div>` : ''}
      <div class="set-group">
        <div class="set-label">Bộ nhớ trên máy</div>
        <div class="store"><div class="store-wait">Đang tính dung lượng…</div></div>
      </div>
      <div class="set-foot">
        Phiên bản ${CONFIG.version}<br>
        Tài liệu chỉ lưu trên máy này, không gửi lên mạng.
      </div>
    </div>`;
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 220); };
  wrap.querySelector('.scrim').onclick = close;
  wrap.querySelector('[data-close]').onclick = close;
  $$('.seg', wrap).forEach((sg) => sg.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    settings[sg.dataset.key] = b.dataset.v;
    $$('button', sg).forEach((x) => x.classList.toggle('on', x === b));
    saveSettings();
  }));
  wrap.querySelector('[data-key="auto"]').onchange = (e) => { settings.auto = e.target.checked; saveSettings(); };

  // ----- bộ nhớ -----
  const box = wrap.querySelector('.store');
  async function fillStorage() {
    const r = await storageStats();
    const parts = [
      { k: 'orig', c: '#2357E0', label: 'Ảnh gốc', note: 'Giữ lại để cắt góc, đổi bộ lọc sau này' },
      { k: 'done', c: '#6F9BFF', label: 'Trang đã xử lý', note: '' },
      { k: 'cache', c: '#F79009', label: 'File PDF, ảnh đã tạo sẵn', note: 'Xóa được, tự tạo lại khi gửi' },
      { k: 'app', c: '#98A2B3', label: 'Phần mềm', note: 'Để app chạy được khi không có mạng' },
    ];
    const pct = (v) => (r.total ? Math.max(v ? 1 : 0, (v / r.total) * 100) : 0).toFixed(2);
    box.innerHTML = `
      <div class="store-tot"><b>${fmtSize(r.total)}</b><span>${r.docs} tài liệu · ${r.pages} trang</span></div>
      <div class="store-bar" aria-hidden="true">${parts.map((p) => `<i style="width:${pct(r[p.k])}%;background:${p.c}"></i>`).join('')}</div>
      ${parts.map((p) => `<div class="store-row"><i class="dot" style="background:${p.c}"></i><span>${p.label}${p.note ? `<small>${p.note}</small>` : ''}</span><b>${r[p.k] ? fmtSize(r[p.k]) : '0 KB'}</b></div>`).join('')}
      <div class="store-acts">
        <button class="btn secondary" data-store="cache" ${r.cache ? '' : 'disabled'}>${r.cache ? `Dọn file đã tạo sẵn · ${fmtSize(r.cache)}` : 'Không có file tạo sẵn cần dọn'}</button>
        <button class="btn secondary" data-store="docs" ${r.docs ? '' : 'disabled'}>Xóa bớt tài liệu…</button>
      </div>`;
  }
  fillStorage();
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-store]');
    if (!b) return;
    if (b.dataset.store === 'cache') {
      b.disabled = true;
      const freed = await clearOutputCache();
      toast(`Đã dọn ${fmtSize(freed)}`);
      fillStorage();
      if (homeApi) homeApi.reload();
    } else {
      close();
      if (homeApi) homeApi.selectBySize(); else go('home', { select: true, bySize: true });
    }
  });
  const ib = wrap.querySelector('[data-install]');
  if (ib) ib.onclick = async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; close(); };
}

// =============== MÀN 2: CHỤP ===============
async function cameraScreen(el, params, ctx) {
  if (!session) { go('home', {}, { replace: true }); return; }
  const s = session;
  const retake = s.mode === 'retake';
  if (retake) {
    const p = await db.getPage(s.retakePageId);
    s.idMode = p && p.kind === 'id';
  }
  const auto = settings.auto;

  el.innerHTML = `
    <div class="cam-top">
      <button class="icon-btn on-dark" data-act="close" aria-label="Đóng" title="Đóng">${icon('close')}</button>
      <button class="icon-btn on-dark" data-act="torch" aria-label="Bật đèn" title="Đèn" hidden>${icon('flash')}</button>
      <div class="grow"></div>
    </div>
    <div class="viewport">
      <video playsinline muted autoplay></video>
      <canvas class="cam-overlay"></canvas>
      <div class="hint"><span class="hint-dot"></span><span class="hint-text">Đang mở camera…</span><span class="hint-bar"><i></i></span></div>
      <div class="cam-flash"></div>
      <div class="cam-error" hidden></div>
    </div>
    <div class="cam-modes" ${retake ? 'hidden' : ''}>
      <div class="shot-pill" role="radiogroup" aria-label="Kiểu chụp"><button data-shot="single" role="radio">Đơn</button><button data-shot="batch" role="radio">Hàng loạt</button></div>
      <div class="kind-tabs" role="tablist"><button data-mode="doc" role="tab" class="${!s.idMode ? 'on' : ''}">Tài liệu</button><button data-mode="id" role="tab" class="${s.idMode ? 'on' : ''}">CCCD 2 mặt</button></div>
    </div>
    <div class="cam-bottom">
      <button class="icon-btn on-dark lg" data-act="gallery" aria-label="Chọn ảnh từ thư viện" title="Chọn ảnh từ thư viện">${icon('image', 26)}</button>
      <button class="shutter" data-act="shutter" aria-label="Chụp"><span></span></button>
      <button class="done" data-act="done" aria-label="Xong">
        <span class="done-stack"><img alt=""><b class="done-count">0</b></span>
        <span class="done-label">Xong</span>
      </button>
      <span class="cam-spacer"></span>
    </div>`;

  let batch = !retake && settings.shotMode === 'batch';
  function applyShotMode() {
    $$('[data-shot]', el).forEach((x) => { const on = (x.dataset.shot === 'batch') === batch; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); });
    $('.done', el).hidden = !batch || retake;
    $('.cam-spacer', el).hidden = batch && !retake;
  }
  applyShotMode();

  const video = $('video', el);
  const canvas = $('.cam-overlay', el);
  const cctx = canvas.getContext('2d');
  const hintEl = $('.hint', el), hintText = $('.hint-text', el), hintBar = $('.hint-bar i', el);
  const doneBtn = $('.done', el), doneImg = $('.done-stack img', el), doneCount = $('.done-count', el);
  const small = document.createElement('canvas');
  const sctx = small.getContext('2d', { willReadFrequently: true });
  const tiny = document.createElement('canvas'); tiny.width = tiny.height = 24;
  const tctx = tiny.getContext('2d', { willReadFrequently: true });

  let stream = null, track = null, running = true, timer = 0, raf = 0;
  let target = null, shown = null, alpha = 0, lastSeen = 0;
  const hist = []; // các lần dò gần nhất, để chỉ tin khung khi vài lần liền khớp nhau
  let anchor = null, stableSince = 0, progress = 0;
  let armed = true, captureSig = null, lostSince = 0, lastCaptureAt = 0, capturing = false;
  let detectBusy = false, torchOn = false;

  function updateDone() {
    const n = s.added.length;
    doneCount.textContent = n;
    doneBtn.classList.toggle('has', n > 0);
    const last = s.added[n - 1];
    if (last) db.getPage(last).then((p) => { if (p && p.thumb) doneImg.src = objURL(p.thumb); });
  }
  listeners.add((id) => { if (s.added.includes(id)) updateDone(); });
  updateDone();

  function setHint(text, state = '') {
    hintText.textContent = text;
    hintEl.dataset.state = state;
  }

  function refreshHint() {
    if (!stream) return;
    const side = s.idMode ? (s.idFront ? 'Mặt sau · ' : 'Mặt trước · ') : '';
    if (!engine.isReady) return setHint(`${side}Đang khởi động bộ nhận diện…`, 'wait');
    if (!target) return setHint(`${side}${s.idMode ? 'Đưa thẻ vào khung hình' : 'Đưa tài liệu vào khung hình'}`, '');
    if (!armed) return setHint(s.idMode ? `${side}Đã chụp · lật thẻ` : batch ? `Đã chụp trang ${s.added.length}` : 'Đã chụp', 'done');
    if (auto) return setHint(`${side}Giữ yên máy…`, 'hold');
    if (batch && !s.idMode) return setHint(`Trang ${s.added.length + 1} · bấm nút để chụp`, 'found');
    return setHint(`${side}Đã thấy mép giấy · bấm nút để chụp`, 'found');
  }

  // ----- camera -----
  async function start() {
    try {
      const c = CONFIG.camera;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: c.idealWidth }, height: { ideal: c.idealHeight } },
        });
      } catch (e) {
        if (e.name === 'OverconstrainedError') stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        else throw e;
      }
      if (!running) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      await video.play().catch(() => {});
      track = stream.getVideoTracks()[0];
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      if (caps.torch) $('[data-act="torch"]', el).hidden = false;
      refreshHint();
      engine.ready.then(refreshHint);
      tick();
    } catch (e) {
      console.error(e);
      showError(e);
    }
  }

  function showError(e) {
    const box = $('.cam-error', el);
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    box.hidden = false;
    hintEl.hidden = true;
    box.innerHTML = `<div class="cam-error-box">
      <h3>${denied ? 'Chưa được phép dùng camera' : 'Không mở được camera'}</h3>
      <p>${denied ? 'Vào cài đặt của trình duyệt, cho phép trang này dùng camera, rồi thử lại.' : 'Camera đang bận hoặc máy không có camera. Có thể chọn ảnh có sẵn trong thư viện.'}</p>
      <div class="row"><button class="btn secondary dark" data-act="retry">Thử lại</button><button class="btn primary" data-act="gallery">Chọn ảnh</button></div>
    </div>`;
  }

  // ----- dò mép liên tục -----
  function signature() {
    tctx.drawImage(small, 0, 0, 24, 24);
    const d = tctx.getImageData(0, 0, 24, 24).data;
    const out = new Uint8Array(576);
    for (let i = 0; i < 576; i++) out[i] = (d[i * 4] + d[i * 4 + 1] * 2 + d[i * 4 + 2]) >> 2;
    return out;
  }
  const sigDiff = (a, b) => { let t = 0; for (let i = 0; i < a.length; i++) t += Math.abs(a[i] - b[i]); return t / a.length; };
  // tứ giác lồi, không góc nào quá nhọn/quá tù (loại hình tam giác, hình bị bóp méo)
  const goodShape = (q, minDeg) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1];
      const cr = ux * vy - uy * vx, sg = Math.sign(cr);
      if (!sg || (sign && sg !== sign)) return false;
      sign = sg;
      const ang = Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1)))) * 180 / Math.PI;
      if (ang < minDeg || ang > 180 - minDeg) return false;
    }
    return true;
  };
  const maxDelta = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1])));

  async function tick() {
    if (!running) return;
    if (engine.isReady && video.readyState >= 2 && !detectBusy && !capturing && video.videoWidth) {
      detectBusy = true;
      try {
        const vw = video.videoWidth, vh = video.videoHeight;
        const sc = CONFIG.camera.detectWidth / Math.max(vw, vh);
        small.width = Math.round(vw * sc); small.height = Math.round(vh * sc);
        sctx.drawImage(video, 0, 0, small.width, small.height);
        const sig = signature();
        const img = sctx.getImageData(0, 0, small.width, small.height);
        const q = await engine.detect(img);
        if (running) onDetect(q, sig);
      } catch (e) { console.error(e); }
      detectBusy = false;
    }
    timer = setTimeout(tick, CONFIG.camera.detectIntervalMs);
  }

  function onDetect(q, sig) {
    const now = performance.now();
    const A = CONFIG.autoCapture;
    const ST = CONFIG.camera.stabilize;
    q = q && goodShape(q, ST.minAngle) ? q : null;
    hist.push(q);
    if (hist.length > ST.window) hist.shift();
    let ok = null;
    if (q) {
      // chỉ nhận khung khi ít nhất needAgree lần dò gần đây cho cùng một khung: hết nhảy loạn
      const agree = hist.filter((h) => h && maxDelta(h, q) < ST.agreeTol);
      if (agree.length >= ST.needAgree) ok = q.map((_, i) => [0, 1].map((k) => agree.reduce((t, h) => t + h[i][k], 0) / agree.length));
    }
    if (ok) { target = ok; lastSeen = now; lostSince = 0; } else {
      if (!q && !lostSince) lostSince = now;
      if (now - lastSeen > ST.holdMs) target = null; // giữ khung cũ một chút, không chớp tắt
    }
    if (!armed) {
      const changed = captureSig && sigDiff(sig, captureSig) > 16;
      const lostLong = lostSince && now - lostSince > 600;
      if ((changed || lostLong) && now - lastCaptureAt > 900) armed = true;
    }
    if (auto && armed && target && !capturing) {
      if (anchor && maxDelta(target, anchor) < A.stableTolerance) {
        progress = Math.min(1, (now - stableSince) / A.holdMs);
      } else {
        anchor = target; stableSince = now; progress = 0;
      }
      if (progress >= 1) { capture(sig); }
    } else {
      anchor = null; progress = 0;
    }
    hintBar.style.transform = `scaleX(${progress})`;
    refreshHint();
  }

  // ----- vẽ khung xanh -----
  function draw() {
    if (!running) return;
    raf = requestAnimationFrame(draw);
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    if (canvas.width !== Math.round(cw * dpr)) { canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr); }
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cctx.clearRect(0, 0, cw, ch);
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw) return;
    const k = CONFIG.camera.smoothing;
    if (target) {
      // khung mới khác hẳn khung đang vẽ: nhảy thẳng sang, không "biến hình" qua các hình méo/tam giác
      if (shown && maxDelta(shown, target) > CONFIG.camera.stabilize.jumpTol) shown = null;
      shown = shown ? shown.map((p, i) => [p[0] + (target[i][0] - p[0]) * k, p[1] + (target[i][1] - p[1]) * k]) : target.map((p) => [...p]);
      alpha = Math.min(1, alpha + 0.15);
    } else {
      alpha = Math.max(0, alpha - 0.08);
    }
    if (!shown || alpha <= 0) return;
    // video dùng object-fit: cover
    const sc = Math.max(cw / vw, ch / vh);
    const ox = (cw - vw * sc) / 2, oy = (ch - vh * sc) / 2;
    const pts = shown.map(([x, y]) => [ox + x * vw * sc, oy + y * vh * sc]);
    cctx.globalAlpha = alpha;
    cctx.beginPath();
    pts.forEach(([x, y], i) => (i ? cctx.lineTo(x, y) : cctx.moveTo(x, y)));
    cctx.closePath();
    cctx.fillStyle = `rgba(34,197,94,${0.1 + 0.22 * progress})`;
    cctx.fill();
    cctx.lineWidth = 3;
    cctx.lineJoin = 'round';
    cctx.strokeStyle = armed ? '#22C55E' : 'rgba(255,255,255,.85)';
    cctx.stroke();
    cctx.fillStyle = '#fff';
    for (const [x, y] of pts) { cctx.beginPath(); cctx.arc(x, y, 5, 0, Math.PI * 2); cctx.fill(); }
    cctx.globalAlpha = 1;
  }

  // ----- chụp -----
  function videoFrame() {
    const vw = video.videoWidth, vh = video.videoHeight;
    const sc = Math.min(1, CONFIG.processing.originalMaxSide / Math.max(vw, vh));
    const c = document.createElement('canvas');
    c.width = Math.round(vw * sc); c.height = Math.round(vh * sc);
    c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
    return new Promise((r) => c.toBlob((blob) => r({ blob, w: c.width, h: c.height, photo: false }), 'image/jpeg', 0.92));
  }

  // Chụp bằng toàn bộ độ phân giải của cảm biến (như app camera), nét hơn nhiều so với khung hình video.
  async function grabPhoto() {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (CONFIG.camera.fullResPhoto && track && 'ImageCapture' in window) {
      try {
        const ic = new ImageCapture(track);
        const raw = await Promise.race([
          ic.takePhoto(),
          new Promise((_, rej) => setTimeout(() => rej(new Error('takePhoto timeout')), CONFIG.camera.photoTimeoutMs)),
        ]);
        if (raw && raw.size) {
          const s = await engine.scale(raw, CONFIG.processing.originalMaxSide, 0.92);
          // ảnh ra sai chiều so với video (một số máy) thì dùng khung hình video cho chắc
          if ((s.w > s.h) === (vw > vh) && Math.max(s.w, s.h) > Math.max(vw, vh)) return { ...s, photo: true };
        }
      } catch (e) { console.warn(e); }
      if (torchOn && track) track.applyConstraints({ advanced: [{ torch: true }] }).catch(() => {});
    }
    return videoFrame();
  }

  // quy đổi khung xanh từ khung video sang ảnh chụp (video thường là phần giữa của ảnh)
  function mapQuad(q, shot) {
    const av = video.videoWidth / video.videoHeight, ap = shot.w / shot.h;
    if (Math.abs(av / ap - 1) < 0.02) return q;
    if (av > ap) { const f = ap / av, o = (1 - f) / 2; return q.map(([x, y]) => [x, o + y * f]); }
    const f = av / ap, o = (1 - f) / 2;
    return q.map(([x, y]) => [o + x * f, y]);
  }

  // Ảnh vừa chụp hiện ra đã nắn thẳng giữa màn hình rồi bay vào xấp trang: biết chắc là đã chụp.
  async function playCaptureAnim(blob, quad, screenQuad) {
    const vp = $('.viewport', el);
    let url;
    try {
      const out = await Promise.race([
        engine.quick(blob, quad, s.idMode ? 'original' : settings.filter),
        new Promise((r) => setTimeout(() => r(null), 1500)),
      ]);
      if (!out || !running) return;
      url = objURL(out);
    } catch { return; }
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { return; }
    if (!running) return;
    const W = vp.clientWidth, H = vp.clientHeight;
    // vị trí khung xanh trên màn hình (video dùng object-fit: cover)
    const vw = video.videoWidth || W, vh = video.videoHeight || H;
    const sc = Math.max(W / vw, H / vh), ox = (W - vw * sc) / 2, oy = (H - vh * sc) / 2;
    const xs = screenQuad.map((p) => ox + p[0] * vw * sc), ys = screenQuad.map((p) => oy + p[1] * vh * sc);
    const qx = Math.min(...xs), qy = Math.min(...ys), qw = Math.max(...xs) - qx, qh = Math.max(...ys) - qy;
    // khung giữa màn hình, đúng tỉ lệ trang
    const ar = img.naturalWidth / img.naturalHeight;
    let fw = W * 0.62, fh = fw / ar;
    if (fh > H * 0.66) { fh = H * 0.66; fw = fh * ar; }
    const fx = (W - fw) / 2, fy = (H - fh) / 2;
    const fly = document.createElement('div');
    fly.className = 'cap-fly';
    Object.assign(fly.style, { left: `${fx}px`, top: `${fy}px`, width: `${fw}px`, height: `${fh}px` });
    fly.appendChild(img);
    const dim = document.createElement('div');
    dim.className = 'cap-dim';
    vp.append(dim, fly);
    const from = `translate(${qx + qw / 2 - (fx + fw / 2)}px,${qy + qh / 2 - (fy + fh / 2)}px) scale(${qw / fw},${qh / fh})`;
    const stack = $('.done-stack', el);
    let to = 'translate(0,40px) scale(.6)', fade = 0;
    if (stack && !doneBtn.hidden) {
      const sr = stack.getBoundingClientRect(), vr = vp.getBoundingClientRect();
      const tx = sr.left + sr.width / 2 - vr.left - (fx + fw / 2), ty = sr.top + sr.height / 2 - vr.top - (fy + fh / 2);
      to = `translate(${tx}px,${ty}px) scale(${sr.width / fw})`; fade = 0.9;
    }
    const D = CONFIG.camera.captureAnimMs;
    dim.animate([{ opacity: 0 }, { opacity: 1, offset: 0.25 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: D, easing: 'ease-out' });
    const a = fly.animate([
      { transform: from, opacity: 0.6 },
      { transform: 'none', opacity: 1, offset: 0.35 },
      { transform: 'none', opacity: 1, offset: 0.62 },
      { transform: to, opacity: fade },
    ], { duration: D, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'forwards' });
    try { await a.finished; } catch { /* bỏ qua */ }
    fly.remove(); dim.remove();
    if (stack && !doneBtn.hidden) {
      stack.classList.remove('pop'); void stack.offsetWidth; stack.classList.add('pop');
    }
  }

  async function capture(sig) {
    if (capturing || !video.videoWidth) return;
    capturing = true;
    const flash = $('.cam-flash', el);
    flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
    vibrate(25);
    try {
      const recent = target && performance.now() - lastSeen < 400;
      const live = recent ? target.map((p) => [...p]) : null;
      const shot = await grabPhoto();
      // Luôn dò lại mép trên ảnh vừa chụp (ảnh lớn, rõ hơn khung xem trước), không phụ thuộc khung xanh lúc bấm:
      // bấm chụp lúc nào cũng được, miễn tờ giấy nằm trong ảnh. Không thấy mép thì mới dùng khung xanh.
      const liveQ = live && (shot.photo ? mapQuad(live, shot) : live);
      const quad = (await engine.detectBlob(shot.blob)) || (liveQ && await engine.refine(shot.blob, liveQ)) || engine.FULL;
      const blob = shot.blob;
      armed = false; captureSig = sig || signature(); lastCaptureAt = performance.now();
      anchor = null; progress = 0; hintBar.style.transform = 'scaleX(0)';
      const anim = playCaptureAnim(blob, quad, live || quad);
      const res = await addPart({ blob, quad, rotation: 0 });
      if (res.needBack) { toast('Đã chụp mặt trước · lật thẻ để chụp mặt sau'); }
      if (res.retakeDone) { await anim; finishRetake(); return; }
      if (res.page && !batch) { ctx.guard = null; await anim; running = false; await finishSession(); return; }
      anim.then(updateDone);
      refreshHint();
    } catch (e) {
      console.error(e);
      toast('Chụp không thành công, thử lại');
    } finally {
      capturing = false;
    }
  }

  function finishRetake() {
    session = null;
    ctx.guard = null;
    history.back();
  }

  async function importFromGallery() {
    const files = await pickImages();
    if (!files.length) return;
    busy.show('Đang nhập ảnh…');
    try {
      for (let i = 0; i < files.length; i++) {
        busy.show(`Đang nhập ảnh ${i + 1}/${files.length}`);
        const res = await addPart(await fileToPart(files[i]));
        if (res.retakeDone) { busy.hide(); finishRetake(); return; }
      }
    } catch (e) { console.error(e); toast('Có ảnh không đọc được'); } finally { busy.hide(); }
    if (!batch && s.added.length) { ctx.guard = null; running = false; await finishSession(); return; }
    refreshHint();
  }

  async function askLeave() {
    if (!session || session !== s) return true;
    const n = s.added.length + (s.idFront ? 1 : 0);
    if (!n || retake) { session = null; return true; }
    const choice = await sheet({
      title: `Bạn đã chụp ${s.added.length} trang`,
      items: [
        { label: 'Lưu các trang đã chụp', value: 'keep' },
        { label: 'Bỏ các trang đã chụp', value: 'discard', danger: true },
      ],
    });
    if (choice === 'keep') { ctx.guard = null; await finishSession({ replace: true }); return false; }
    if (choice === 'discard') { await discardSession(); return true; }
    return false;
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act],[data-mode],[data-shot]');
    if (!b) return;
    if (b.dataset.shot) {
      batch = b.dataset.shot === 'batch';
      settings.shotMode = b.dataset.shot; saveSettings();
      applyShotMode(); refreshHint();
      return;
    }
    if (b.dataset.mode) {
      const idMode = b.dataset.mode === 'id';
      if (s.idFront && !idMode) s.idFront = null;
      s.idMode = idMode;
      $$('[data-mode]', el).forEach((x) => x.classList.toggle('on', x === b));
      refreshHint();
      return;
    }
    const act = b.dataset.act;
    if (act === 'shutter') capture();
    else if (act === 'done') {
      if (!s.added.length && !s.idFront) { toast('Chưa chụp trang nào'); return; }
      ctx.guard = null;
      finishSession();
    } else if (act === 'close') history.back();
    else if (act === 'gallery') importFromGallery();
    else if (act === 'retry') { $('.cam-error', el).hidden = true; hintEl.hidden = false; start(); }
    else if (act === 'torch' && track) {
      torchOn = !torchOn;
      track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => {});
      b.classList.toggle('on', torchOn);
    }
  });

  start();
  draw();

  return {
    guard: askLeave,
    cleanup() {
      running = false;
      clearTimeout(timer); cancelAnimationFrame(raf);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    },
  };
}

// =============== MÀN 3: CHỈNH TRANG ===============
async function editScreen(el, params) {
  const doc = await db.getDoc(params.docId);
  if (!doc || !doc.pageIds.length) { go('home', {}, { replace: true }); return; }
  let pages = await db.pagesOf(doc);
  let index = Math.max(0, Math.min(params.index || 0, pages.length - 1));
  const fromExport = params.from === 'export';

  el.innerHTML = `
    <header class="bar dark">
      <button class="icon-btn on-dark" data-act="back" aria-label="Quay lại" title="Quay lại">${icon('back')}</button>
      <h1 class="bar-title doc-title">${esc(doc.name)}</h1>
      <button class="text-btn accent" data-act="next">${fromExport ? 'Xong' : 'Tiếp tục'}</button>
    </header>
    <div class="stage" aria-label="Các trang"><div class="track"></div><div class="orig-tag">Ảnh gốc · thả tay để xem bản đã sửa</div></div>
    <div class="pager">
      <div class="pager-box">
        <button class="pager-btn" data-act="prev" aria-label="Trang trước" title="Trang trước">${icon('back', 22)}</button>
        <span class="pager-num" aria-live="polite"></span>
        <button class="pager-btn" data-act="nextPage" aria-label="Trang sau" title="Trang sau">${icon('forward', 22)}</button>
      </div>
      <button class="cmp-btn" aria-label="Giữ để xem ảnh gốc" title="Giữ để xem ảnh gốc">${icon('compare', 20)}<span>So gốc</span></button>
    </div>
    <div class="edit-panel">
      <label class="apply-all-row"><span class="check"><input type="checkbox" ${settings.applyAll ? 'checked' : ''}><i>${icon('check', 14)}</i></span>Áp dụng bộ lọc cho tất cả trang</label>
      <div class="filters" role="radiogroup" aria-label="Bộ lọc">
        ${CONFIG.filters.map((f) => `<button class="ftile" data-filter="${f.id}" role="radio"><span class="fimg"><img alt=""></span><span class="flabel">${esc(f.label)}</span></button>`).join('')}
      </div>
      <div class="toolbar">
        <button class="icon-btn on-dark" data-act="retake" aria-label="Chụp lại" title="Chụp lại">${icon('retake')}</button>
        <button class="icon-btn on-dark" data-act="rotate" aria-label="Xoay" title="Xoay">${icon('rotate')}</button>
        <button class="icon-btn on-dark" data-act="crop" aria-label="Cắt góc" title="Cắt góc">${icon('crop')}</button>
        <button class="icon-btn on-dark" data-act="delete" aria-label="Xóa trang" title="Xóa trang">${icon('trash')}</button>
      </div>
    </div>`;

  const stage = $('.stage', el);
  const track = $('.track', el);
  const numEl = $('.pager-num', el);
  const applyAllBox = $('.apply-all-row input', el);
  applyAllBox.onchange = () => { settings.applyAll = applyAllBox.checked; saveSettings(); };

  // ----- bộ lật trang: trang giữa, hai trang bên ló ra ở mép -----
  const GAP = 14;
  let slideW = 0, dragX = 0;
  function geometry() {
    const W = stage.clientWidth;
    slideW = Math.round(W * (pages.length > 1 ? 0.8 : 0.88));
    return W;
  }
  function place(animate) {
    const W = geometry();
    const offset = (W - slideW) / 2 - index * (slideW + GAP) + dragX;
    track.style.transition = animate ? 'transform .28s cubic-bezier(.2,.8,.2,1)' : 'none';
    track.style.transform = `translate3d(${offset}px,0,0)`;
    $$('.slide', track).forEach((s, i) => {
      s.style.width = `${slideW}px`;
      s.style.left = `${i * (slideW + GAP)}px`;
      s.classList.toggle('current', i === index);
    });
  }

  function slideHTML(p) {
    return `<div class="slide" data-id="${p.id}"><div class="slide-inner"><img alt="" draggable="false"><img class="orig" alt="" draggable="false"><div class="slide-busy"><div class="spinner"></div></div><div class="slide-refine"><span class="spinner xs light"></span>Đang làm nét</div></div></div>`;
  }
  function renderSlides() {
    track.innerHTML = pages.map(slideHTML).join('');
    pages.forEach(updateSlide);
    place(false);
  }
  function updateSlide(p) {
    const s = track.querySelector(`.slide[data-id="${p.id}"]`);
    if (!s) return;
    const img = s.querySelector('img');
    const busyNow = processing.has(p.id) || !p.out;
    // đang hiện ảnh xem trước của bộ lọc mới thì giữ tới khi có bản nét
    const showingPreview = img.dataset.v === 'preview';
    if (p.out && (!showingPreview || !busyNow) && img.dataset.v !== String(p.doneV)) {
      img.src = objURL(p.out); img.dataset.v = p.doneV;
    }
    s.classList.toggle('busy', busyNow);
    s.classList.toggle('has-img', !!img.getAttribute('src'));
  }

  function goTo(i, animate = true) {
    showOrig(false);
    i = Math.max(0, Math.min(pages.length - 1, i));
    const changed = i !== index;
    index = i;
    dragX = 0;
    place(animate);
    if (changed) updatePanel(); else updatePager();
  }

  function updatePager() {
    numEl.textContent = `${index + 1}/${pages.length}`;
    $('[data-act="prev"]', el).disabled = index === 0;
    $('[data-act="nextPage"]', el).disabled = index >= pages.length - 1;
  }

  // vuốt ngang
  let startX = 0, startY = 0, startT = 0, dragging = false, decided = false, horizontal = false;
  stage.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    startX = e.clientX; startY = e.clientY; startT = performance.now();
    dragging = true; decided = false; horizontal = false;
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX, dy = e.clientY - startY;
    if (!decided && Math.hypot(dx, dy) > 8) {
      decided = true; horizontal = Math.abs(dx) > Math.abs(dy);
      if (horizontal) stage.setPointerCapture(e.pointerId);
    }
    if (!horizontal) return;
    // kéo quá trang đầu/cuối thì chậm lại
    const edge = (index === 0 && dx > 0) || (index === pages.length - 1 && dx < 0);
    dragX = edge ? dx * 0.3 : dx;
    place(false);
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    if (!horizontal) return;
    const dx = e.clientX - startX;
    const v = dx / Math.max(1, performance.now() - startT); // px/ms
    let i = index;
    if (dx < -slideW * 0.22 || v < -0.45) i = index + 1;
    else if (dx > slideW * 0.22 || v > 0.45) i = index - 1;
    goTo(i);
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  // bấm vào trang ló ra ở mép để sang trang đó
  stage.addEventListener('click', (e) => {
    if (horizontal) return;
    const s = e.target.closest('.slide');
    if (!s) return;
    const i = pages.findIndex((p) => p.id === s.dataset.id);
    if (i >= 0 && i !== index) goTo(i);
  });
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') goTo(index - 1);
    else if (e.key === 'ArrowRight') goTo(index + 1);
  };
  window.addEventListener('keydown', onKey);
  const onResize = () => place(false);
  window.addEventListener('resize', onResize);

  // ----- bộ lọc -----
  const previewCache = new Map();
  const previewKey = (p) => p.id + JSON.stringify(p.parts.map((x) => [x.quad, x.rotation]));
  let previewToken = 0;
  async function updatePanel() {
    const p = pages[index];
    if (!p) return;
    updatePager();
    $$('.ftile', el).forEach((t) => { const on = t.dataset.filter === p.filter; t.classList.toggle('on', on); t.setAttribute('aria-checked', on); });
    cmpBtn.hidden = p.filter === 'original';
    const key = previewKey(p);
    const tok = ++previewToken;
    let prev = previewCache.get(key);
    if (!prev) {
      $$('.fimg img', el).forEach((i) => i.removeAttribute('src'));
      try { prev = await engine.previews(p); } catch { return; }
      previewCache.set(key, prev);
    }
    if (tok !== previewToken) return;
    $$('.ftile', el).forEach((t) => { const b = prev[t.dataset.filter]; if (b) t.querySelector('img').src = objURL(b); });
  }

  // ----- nút "So gốc": giữ để xem ảnh gốc đã cắt, thả ra về bản đã sửa -----
  const cmpBtn = $('.cmp-btn', el);
  const origTag = $('.orig-tag', el);
  const origCache = new Map(); // ảnh gốc nét, theo khung cắt của trang
  let holding = false;
  async function showOrig(on) {
    if (holding === on) return;
    holding = on;
    cmpBtn.classList.toggle('on', on);
    origTag.classList.toggle('show', on);
    const p = pages[index];
    const s = p && track.querySelector(`.slide[data-id="${p.id}"]`);
    $$('.slide.orig-on', track).forEach((x) => x.classList.remove('orig-on'));
    if (!on || !s) return;
    const o = s.querySelector('img.orig');
    const key = previewKey(p);
    if (o.dataset.k !== key) {
      // hiện ngay ảnh xem trước (nhỏ) nếu có, rồi thay bằng ảnh nét khi xong
      const pre = previewCache.get(key);
      if (pre && pre.original) { o.src = objURL(pre.original); o.dataset.k = ''; }
    }
    s.classList.add('orig-on');
    if (o.dataset.k === key) return;
    let big = origCache.get(key);
    if (!big) {
      try { big = await engine.cropped(p, CONFIG.processing.compareMaxSide); } catch { return; }
      origCache.set(key, big);
    }
    o.src = objURL(big); o.dataset.k = key;
  }
  cmpBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { cmpBtn.setPointerCapture(e.pointerId); } catch { /* bỏ qua */ }
    showOrig(true);
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) cmpBtn.addEventListener(ev, () => showOrig(false));
  cmpBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  renderSlides();
  requestAnimationFrame(() => { place(false); updatePanel(); });

  listeners.add(async (id) => {
    const i = pages.findIndex((p) => p.id === id);
    if (i < 0) return;
    const fresh = await db.getPage(id);
    if (!fresh) return;
    pages[i] = fresh;
    updateSlide(fresh);
  });

  async function savePageEdit(p) {
    p.v++;
    await db.putPage(p);
    await touchDoc(doc);
    reprocess(p.id);
  }

  function showPreview(p) {
    const prev = previewCache.get(previewKey(p));
    const slide = track.querySelector(`.slide[data-id="${p.id}"]`);
    if (prev && prev[p.filter] && slide) {
      const img = slide.querySelector('img');
      img.src = objURL(prev[p.filter]); img.dataset.v = 'preview';
      slide.classList.add('has-img');
    }
  }

  async function removeCurrent() {
    const p = pages[index];
    if (pages.length === 1) {
      const ok = await confirmBox({ title: 'Xóa trang cuối cùng?', message: 'Tài liệu chỉ còn trang này nên sẽ bị xóa luôn.', ok: 'Xóa', danger: true });
      if (!ok) return;
      await db.deleteDoc(doc.id);
      toast('Đã xóa tài liệu');
      go('home', {}, { replace: true });
      return;
    }
    const pos = doc.pageIds.indexOf(p.id);
    doc.pageIds.splice(pos, 1);
    await touchDoc(doc);
    pages.splice(index, 1);
    index = Math.min(index, pages.length - 1);
    renderSlides();
    updatePanel();
    toast('Đã xóa trang', {
      action: 'Hoàn tác',
      async onAction() {
        const d = await db.getDoc(doc.id);
        if (!d) return;
        d.pageIds.splice(pos, 0, p.id); await touchDoc(d);
        doc.pageIds = d.pageIds;
        if (current && current.name === 'edit') { pages.splice(pos, 0, p); index = pos; renderSlides(); updatePanel(); }
      },
      async onClose() {
        const d = await db.getDoc(doc.id);
        if (d && !d.pageIds.includes(p.id)) await db.deletePage(p.id);
      },
    });
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act],[data-filter]');
    if (!b) return;
    const p = pages[index];
    if (b.dataset.filter) {
      const f = b.dataset.filter;
      const targets = settings.applyAll ? pages.filter((q) => q.filter !== f) : (p.filter === f ? [] : [p]);
      if (!targets.length) return;
      $$('.ftile', el).forEach((t) => { const on = t.dataset.filter === f; t.classList.toggle('on', on); t.setAttribute('aria-checked', on); });
      for (const q of targets) {
        q.filter = f;
        showPreview(q); // trang nào đã có ảnh xem trước thì đổi ngay
        await savePageEdit(q);
      }
      if (targets.length > 1) toast(`Đã đổi bộ lọc cho ${targets.length} trang`);
      return;
    }
    switch (b.dataset.act) {
      case 'back': history.back(); break;
      case 'next':
        if (fromExport) history.back(); else go('export', { docId: doc.id });
        break;
      case 'prev': goTo(index - 1); break;
      case 'nextPage': goTo(index + 1); break;
      case 'rotate':
        if (p.kind === 'id') {
          const side = await sheet({ title: 'Xoay mặt nào?', items: [{ label: 'Xoay mặt trước', value: 0 }, ...(p.parts[1] ? [{ label: 'Xoay mặt sau', value: 1 }] : [])] });
          if (side == null) return;
          p.parts[side].rotation = ((p.parts[side].rotation || 0) + 180) % 360;
        } else {
          p.parts[0].rotation = ((p.parts[0].rotation || 0) + 90) % 360;
        }
        await savePageEdit(p);
        updatePanel();
        break;
      case 'crop': go('crop', { pageId: p.id }); break;
      case 'retake':
        session = { docId: doc.id, mode: 'retake', retakePageId: p.id, idMode: p.kind === 'id', idFront: null, added: [] };
        go('camera');
        break;
      case 'delete': removeCurrent(); break;
    }
  });

  return {
    cleanup() {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
    },
  };
}

// =============== MÀN CẮT GÓC ===============
async function cropScreen(el, params) {
  const page = await db.getPage(params.pageId);
  if (!page) { history.back(); return; }
  const quads = page.parts.map((p) => p.quad.map((q) => [...q]));
  let part = 0;
  let bmp = null;
  const isId = page.kind === 'id' && page.parts.length > 1;

  el.innerHTML = `
    <header class="bar dark">
      <button class="text-btn" data-act="cancel">Hủy</button>
      <h1 class="bar-title">Cắt góc</h1>
      <button class="text-btn accent" data-act="apply">Áp dụng</button>
    </header>
    ${isId ? '<div class="crop-seg"><div class="seg dark"><button class="on" data-part="0">Mặt trước</button><button data-part="1">Mặt sau</button></div></div>' : ''}
    <div class="crop-stage"><canvas></canvas><canvas class="loupe" width="240" height="240"></canvas></div>
    ${localStorage.getItem('hint.crop.v17') ? '' : '<div class="crop-hint"><span>Mới: kéo <b>thanh giữa mỗi cạnh</b> để dời cả cạnh. Thả tay gần mép giấy thì khung tự bám vào mép.</span><button data-act="hint-ok">Đã hiểu</button></div>'}
    <div class="crop-tools">
      <button class="btn secondary dark" data-act="auto">Tự nhận mép</button>
      <button class="btn secondary dark" data-act="full">Lấy cả ảnh</button>
    </div>`;

  const stage = $('.crop-stage', el);
  const cv = $('canvas', stage);
  const g = cv.getContext('2d');
  const loupe = $('.loupe', el);
  const lg = loupe.getContext('2d');
  const CC = CONFIG.crop;
  let box = null; // vùng vẽ ảnh
  let drag = null; // { type: 'corner' | 'side', i, x0, y0, q0 }
  let edges = null; // bản đồ độ dốc sáng để bám mép giấy
  let green = [false, false, false, false]; // cạnh đang bám mép thật
  let snapTag = null; // vị trí nhãn "Đã bám mép giấy"

  async function loadPart() {
    if (bmp) bmp.close();
    bmp = await createImageBitmap(page.parts[part].blob);
    edges = null;
    green = [false, false, false, false];
    layout();
    setTimeout(buildEdges, 30);
  }

  // Ảnh xám thu nhỏ + đạo hàm Sobel, dùng để tìm mép giấy gần chỗ ngón tay thả
  function buildEdges() {
    if (!bmp) return;
    const s = Math.min(1, CC.edgeMaxSide / Math.max(bmp.width, bmp.height));
    const w = Math.max(8, Math.round(bmp.width * s)), h = Math.max(8, Math.round(bmp.height * s));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(bmp, 0, 0, w, h);
    const d = cx.getImageData(0, 0, w, h).data;
    const gr = new Float32Array(w * h);
    for (let i = 0, j = 0; i < gr.length; i++, j += 4) gr[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const tl = gr[i - w - 1], t = gr[i - w], tr = gr[i - w + 1];
        const l = gr[i - 1], r = gr[i + 1];
        const bl = gr[i + w - 1], b = gr[i + w], br = gr[i + w + 1];
        gx[i] = (tr + 2 * r + br - tl - 2 * l - bl) / 8;
        gy[i] = (bl + 2 * b + br - tl - 2 * t - tr) / 8;
      }
    }
    edges = { w, h, gx, gy };
  }

  // Tìm đường mép mạnh nhất gần đoạn P0-P1 (toạ độ 0..1).
  // r0, r1: khoảng dò (pixel màn hình) theo pháp tuyến ở hai đầu đoạn.
  function bestLine(P0, P1, r0, r1) {
    if (!edges) return null;
    const { w, h, gx, gy } = edges;
    const k = w / box.w; // pixel màn hình -> pixel bản đồ mép
    const ax = P0[0] * w, ay = P0[1] * h, bx = P1[0] * w, by = P1[1] * h;
    const L = Math.hypot(bx - ax, by - ay);
    if (L < 20) return null;
    const nx = -(by - ay) / L, ny = (bx - ax) / L;
    const R0 = r0 * k, R1 = r1 * k;
    const step = Math.max(1, Math.max(R0, R1) / 18);
    const nA = Math.floor(R0 / step), nB = Math.floor(R1 / step);
    const GA = 2 * nA + 1, GB = 2 * nB + 1;
    const grid = new Float32Array(GA * GB).fill(-1);
    const N = 40;
    for (let ia = 0; ia < GA; ia++) {
      const a = (ia - nA) * step;
      for (let ib = 0; ib < GB; ib++) {
        const b = (ib - nB) * step;
        const x0 = ax + nx * a, y0 = ay + ny * a, x1 = bx + nx * b, y1 = by + ny * b;
        const ll = Math.hypot(x1 - x0, y1 - y0);
        const mx = -(y1 - y0) / ll, my = (x1 - x0) / ll;
        let sum = 0, cnt = 0;
        for (let t = 0; t < N; t++) {
          const u = 0.08 + 0.84 * t / (N - 1);
          const px = Math.round(x0 + (x1 - x0) * u), py = Math.round(y0 + (y1 - y0) * u);
          if (px < 1 || py < 1 || px >= w - 1 || py >= h - 1) continue;
          const i = py * w + px;
          sum += gx[i] * mx + gy[i] * my; cnt++;
        }
        if (cnt >= N * 0.6) grid[ia * GB + ib] = Math.abs(sum) / cnt;
      }
    }
    const vals = Array.from(grid).filter((v) => v >= 0).sort((p, q) => p - q);
    if (!vals.length) return null;
    const floor = Math.max(CC.snapMinEdge, vals[vals.length >> 1] * CC.snapContrast);
    // Chọn mép GẦN ngón tay nhất (không phải mép đậm nhất): xấp giấy có nhiều mép song song,
    // mép tờ trên cùng thường mờ hơn mép xấp bên dưới.
    let best = null, bd = Infinity;
    for (let ia = 0; ia < GA; ia++) {
      for (let ib = 0; ib < GB; ib++) {
        const v = grid[ia * GB + ib];
        if (v < floor) continue;
        let peak = true;
        for (let da = -1; da <= 1 && peak; da++) for (let db = -1; db <= 1; db++) {
          const ja = ia + da, jb = ib + db;
          if ((da || db) && ja >= 0 && jb >= 0 && ja < GA && jb < GB && grid[ja * GB + jb] > v) { peak = false; break; }
        }
        if (!peak) continue;
        const d = Math.abs(ia - nA) * step / Math.max(R0, 1e-6) + Math.abs(ib - nB) * step / Math.max(R1, 1e-6) - v * 1e-4;
        if (d < bd) { bd = d; best = [ia, ib]; }
      }
    }
    if (!best) return null;
    const a = (best[0] - nA) * step, b = (best[1] - nB) * step;
    return [[(ax + nx * a) / w, (ay + ny * a) / h], [(bx + nx * b) / w, (by + ny * b) / h]];
  }

  function cross(P, Q, R, S) {
    const d1x = Q[0] - P[0], d1y = Q[1] - P[1], d2x = S[0] - R[0], d2y = S[1] - R[1];
    const den = d1x * d2y - d1y * d2x;
    if (Math.abs(den) < 1e-9) return null;
    const t = ((R[0] - P[0]) * d2y - (R[1] - P[1]) * d2x) / den;
    return [P[0] + d1x * t, P[1] + d1y * t];
  }
  const clamp01 = ([x, y]) => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];

  function layout() {
    const dpr = window.devicePixelRatio || 1;
    const W = stage.clientWidth, H = stage.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const pad = 28;
    const s = Math.min((W - pad * 2) / bmp.width, (H - pad * 2) / bmp.height);
    box = { x: (W - bmp.width * s) / 2, y: (H - bmp.height * s) / 2, w: bmp.width * s, h: bmp.height * s, dpr };
    draw();
  }

  const toScreen = ([x, y]) => [box.x + x * box.w, box.y + y * box.h];
  const valid = (q) => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      const sg = Math.sign(cr);
      if (!sg) return false;
      if (sign && sg !== sign) return false;
      sign = sg;
    }
    let area = 0;
    for (let i = 0; i < 4; i++) area += q[i][0] * q[(i + 1) % 4][1] - q[(i + 1) % 4][0] * q[i][1];
    return Math.abs(area) / 2 > 0.02;
  };
  const mid = (q, i) => { const a = q[i], b = q[(i + 1) % 4]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; };

  function draw() {
    if (!box) return;
    const q = quads[part];
    const ok = valid(q);
    const BLUE = ok ? '#4C82FF' : '#F25555', GREEN = '#22C55E';
    g.setTransform(box.dpr, 0, 0, box.dpr, 0, 0);
    g.clearRect(0, 0, cv.width, cv.height);
    g.drawImage(bmp, box.x, box.y, box.w, box.h);
    const pts = q.map(toScreen);
    // làm tối phần ngoài khung
    g.save();
    g.fillStyle = 'rgba(8,12,20,.55)';
    g.beginPath();
    g.rect(box.x, box.y, box.w, box.h);
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
    g.fill('evenodd');
    g.restore();
    // 4 cạnh (cạnh đã bám mép giấy thì màu xanh lá)
    g.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]);
      g.lineWidth = green[i] && ok ? 3.5 : 2.5;
      g.strokeStyle = green[i] && ok ? GREEN : BLUE;
      g.stroke();
    }
    // thanh giữa mỗi cạnh: kéo để dời cả cạnh
    for (let i = 0; i < 4; i++) {
      const a = pts[i], b = pts[(i + 1) % 4];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 70) continue;
      const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      const cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
      const half = drag && drag.type === 'side' && drag.i === i ? 17 : 14;
      const col = green[i] && ok ? GREEN : (ok ? '#2F6BFF' : '#F25555');
      g.beginPath(); g.moveTo(cx - ux * half, cy - uy * half); g.lineTo(cx + ux * half, cy + uy * half);
      g.lineWidth = 13; g.strokeStyle = col; g.stroke();
      g.lineWidth = 7; g.strokeStyle = 'rgba(255,255,255,.97)'; g.stroke();
    }
    pts.forEach(([x, y], i) => {
      const on = drag && drag.type === 'corner' && drag.i === i;
      const gc = green[i] && green[(i + 3) % 4] && ok;
      g.beginPath(); g.arc(x, y, on ? 15 : 12, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,.95)'; g.fill();
      g.lineWidth = 3; g.strokeStyle = gc ? GREEN : (ok ? '#2F6BFF' : '#F25555'); g.stroke();
    });
    if (snapTag && ok) {
      const txt = '✓ Đã bám mép giấy';
      g.font = '600 13px system-ui, sans-serif';
      const tw = g.measureText(txt).width + 22, th = 28;
      let tx = Math.min(Math.max(snapTag[0] - tw / 2, 6), stage.clientWidth - tw - 6);
      let ty = Math.max(snapTag[1] - 58, 6);
      g.fillStyle = GREEN;
      g.beginPath();
      const r = 14;
      g.moveTo(tx + r, ty); g.arcTo(tx + tw, ty, tx + tw, ty + th, r); g.arcTo(tx + tw, ty + th, tx, ty + th, r);
      g.arcTo(tx, ty + th, tx, ty, r); g.arcTo(tx, ty, tx + tw, ty, r); g.closePath(); g.fill();
      g.fillStyle = '#fff'; g.textBaseline = 'middle';
      g.fillText(txt, tx + 11, ty + th / 2 + 1);
    }
    $('[data-act="apply"]', el).disabled = !ok;
  }

  // Kính lúp: phóng to quanh góc (hoặc giữa cạnh) đang kéo, vẽ cả khung để thấy rõ mép
  function drawLoupe() {
    const q = quads[part];
    const c = drag.type === 'corner' ? q[drag.i] : mid(q, drag.i);
    const [sx] = toScreen(c);
    const left = sx < stage.clientWidth / 2;
    loupe.style.left = left ? 'auto' : '16px';
    loupe.style.right = left ? '16px' : 'auto';
    loupe.classList.add('show');
    const zoom = 2.4;
    const srcSize = 120 / zoom / box.w * bmp.width;
    const cx = c[0] * bmp.width, cy = c[1] * bmp.height;
    const L = ([x, y]) => [120 + (x * bmp.width - cx) * 240 / srcSize, 120 + (y * bmp.height - cy) * 240 / srcSize];
    lg.clearRect(0, 0, 240, 240);
    lg.save();
    lg.beginPath(); lg.arc(120, 120, 120, 0, Math.PI * 2); lg.clip();
    lg.fillStyle = '#111'; lg.fillRect(0, 0, 240, 240);
    lg.drawImage(bmp, cx - srcSize / 2, cy - srcSize / 2, srcSize, srcSize, 0, 0, 240, 240);
    lg.lineCap = 'round';
    for (let i = 0; i < 4; i++) {
      const a = L(q[i]), b = L(q[(i + 1) % 4]);
      lg.beginPath(); lg.moveTo(a[0], a[1]); lg.lineTo(b[0], b[1]);
      lg.lineWidth = 3; lg.strokeStyle = green[i] ? '#22C55E' : '#4C82FF'; lg.stroke();
    }
    if (drag.type === 'corner') {
      lg.strokeStyle = 'rgba(255,255,255,.9)'; lg.lineWidth = 1.5;
      lg.beginPath(); lg.moveTo(120, 104); lg.lineTo(120, 136); lg.moveTo(104, 120); lg.lineTo(136, 120); lg.stroke();
    }
    lg.restore();
  }

  function hideHint() {
    const h = $('.crop-hint', el);
    if (h) h.remove();
    try { localStorage.setItem('hint.crop.v17', '1'); } catch (e) { /* bỏ qua */ }
  }

  cv.addEventListener('pointerdown', (e) => {
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const q = quads[part];
    let best = null, bd = CC.handleHitPx;
    q.forEach((p, i) => {
      const [px, py] = toScreen(p); const d = Math.hypot(px - x, py - y) - 6; // ưu tiên góc
      if (d < bd) { bd = d; best = { type: 'corner', i }; }
    });
    for (let i = 0; i < 4; i++) {
      const [px, py] = toScreen(mid(q, i)); const d = Math.hypot(px - x, py - y);
      if (d < bd) { bd = d; best = { type: 'side', i }; }
    }
    if (!best) return;
    drag = { ...best, x0: x, y0: y, q0: q.map((p) => [...p]) };
    if (!edges) buildEdges();
    hideHint();
    cv.setPointerCapture(e.pointerId);
    draw(); drawLoupe();
  });

  cv.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const r = cv.getBoundingClientRect();
    const dx = (e.clientX - r.left - drag.x0) / box.w, dy = (e.clientY - r.top - drag.y0) / box.h;
    const q0 = drag.q0, q = q0.map((p) => [...p]);
    const R = CC.snapRadiusPx;
    snapTag = null;
    if (drag.type === 'corner') {
      // kéo tương đối: góc đi theo độ dời của ngón tay, không nhảy tới dưới ngón tay
      const i = drag.i, ip = (i + 3) % 4, inx = (i + 1) % 4;
      const P = clamp01([q0[i][0] + dx, q0[i][1] + dy]);
      const la = bestLine(q0[ip], P, R * CC.cornerFarRatio, R);
      const lb = bestLine(q0[inx], P, R * CC.cornerFarRatio, R);
      let C = P;
      if (la && lb) {
        const X = cross(la[0], la[1], lb[0], lb[1]);
        const far = X && Math.hypot((X[0] - P[0]) * box.w, (X[1] - P[1]) * box.h) > R * 1.6;
        C = X && !far ? X : la[1];
      } else if (la) C = la[1];
      else if (lb) C = lb[1];
      q[i] = clamp01(C);
      green[ip] = !!la; green[i] = !!lb;
      if (la || lb) snapTag = toScreen(q[i]);
    } else {
      // dời cả cạnh song song, hai góc trượt theo hai cạnh kề
      const i = drag.i, j = (i + 1) % 4, ip = (i + 3) % 4, jn = (j + 1) % 4;
      const A = toScreen(q0[i]), B = toScreen(q0[j]);
      const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      const nx = -(B[1] - A[1]) / L, ny = (B[0] - A[0]) / L;
      const off = dx * box.w * nx + dy * box.h * ny;
      const toN = ([sx, sy]) => [(sx - box.x) / box.w, (sy - box.y) / box.h];
      let a = toN([A[0] + nx * off, A[1] + ny * off]), b = toN([B[0] + nx * off, B[1] + ny * off]);
      const sl = bestLine(a, b, R, R);
      if (sl) { [a, b] = sl; }
      const ci = cross(a, b, q0[ip], q0[i]), cj = cross(a, b, q0[j], q0[jn]);
      if (ci && cj) { q[i] = clamp01(ci); q[j] = clamp01(cj); }
      green[i] = !!sl;
      if (sl) snapTag = toScreen(mid(q, i));
    }
    quads[part] = q;
    draw(); drawLoupe();
  });
  const end = () => { drag = null; snapTag = null; loupe.classList.remove('show'); draw(); };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  const onResize = () => bmp && layout();
  window.addEventListener('resize', onResize);

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act],[data-part]');
    if (!b) return;
    if (b.dataset.part) {
      part = +b.dataset.part;
      $$('[data-part]', el).forEach((x) => x.classList.toggle('on', x === b));
      await loadPart();
      return;
    }
    switch (b.dataset.act) {
      case 'cancel': history.back(); break;
      case 'hint-ok': hideHint(); break;
      case 'full': quads[part] = engine.FULL.map((p) => [...p]); green = [false, false, false, false]; draw(); break;
      case 'auto': {
        const q = await engine.detectBlob(page.parts[part].blob);
        if (q) { quads[part] = q; green = [false, false, false, false]; draw(); } else toast('Không tìm thấy mép giấy, hãy kéo 4 góc');
        break;
      }
      case 'apply': {
        page.parts.forEach((p, i) => { p.quad = quads[i]; });
        page.v++;
        await db.putPage(page);
        reprocess(page.id);
        history.back();
        break;
      }
    }
  });

  await loadPart();
  return { cleanup() { window.removeEventListener('resize', onResize); if (bmp) bmp.close(); } };
}

// =============== MÀN 4: XUẤT PDF ===============
async function exportScreen(el, params) {
  let doc = await db.getDoc(params.docId);
  if (!doc) { go('home', {}, { replace: true }); return; }
  if (!doc.pageIds.length) { await db.deleteDoc(doc.id); go('home', {}, { replace: true }); return; }
  if (!FMT[doc.format]) doc.format = 'pdf';
  let pages = await db.pagesOf(doc);
  const seg = (key, opts) => `<div class="seg" data-key="${key}">${opts.map((o) => `<button type="button" class="${doc[key] === o.id ? 'on' : ''}" data-v="${o.id}">${esc(o.label)}</button>`).join('')}</div>`;

  el.innerHTML = `
    <header class="bar">
      <button class="icon-btn" data-act="back" aria-label="Quay lại" title="Quay lại">${icon('back')}</button>
      <h1 class="bar-title">Xuất tài liệu</h1>
      <span class="bar-spacer"></span>
    </header>
    <main class="scroll">
      <div class="card format-card">
        <div class="field">
          <span class="field-label">Định dạng</span>${seg('format', [{ id: 'pdf', label: 'PDF' }, { id: 'jpg', label: 'Ảnh JPG' }])}
        </div>
      </div>
      <div class="grid"></div>
      <p class="muted center">Giữ và kéo để đổi thứ tự · chạm để chỉnh</p>
      <div class="card">
        <label class="field">
          <span class="field-label">Tên file</span>
          <span class="input-wrap"><input class="input" type="text" maxlength="120" value="${esc(doc.name)}"><span class="suffix"></span></span>
        </label>
        <div class="field">
          <span class="field-label">Phân loại</span>
          <div class="chips wrap">${CONFIG.categories.map((c) => `<button type="button" class="chip${doc.category === c ? ' on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
        </div>
        <div class="field" data-only="pdf">
          <span class="field-label">Khổ giấy</span>${seg('pageSize', CONFIG.pageSizes)}
        </div>
        <div class="field">
          <span class="field-label">Dung lượng</span>${seg('quality', CONFIG.quality)}
          <div class="estimate" aria-live="polite"></div>
        </div>
      </div>
    </main>
    <footer class="bottom-bar">
      <button class="btn secondary" data-act="download">Tải về</button>
      <button class="btn primary grow" data-act="share"></button>
    </footer>`;

  const grid = $('.grid', el);
  const estEl = $('.estimate', el);
  const suffix = $('.suffix', el);
  const secondaryBtn = $('.bottom-bar .btn.secondary', el);
  const primaryBtn = $('.bottom-bar .btn.primary', el);

  // cập nhật các phần phụ thuộc định dạng
  function applyFormat() {
    const fmt = doc.format;
    const n = doc.pageIds.length;
    $$('[data-only]', el).forEach((x) => { x.hidden = x.dataset.only !== fmt; });
    suffix.textContent = fmt === 'pdf' ? '.pdf' : n > 1 ? `-${'1'.padStart(String(n).length > 1 ? 2 : 1, '0')}.jpg, …` : '.jpg';
    if (canShareFmt[fmt]) {
      secondaryBtn.hidden = false;
      primaryBtn.textContent = fmt === 'pdf' ? 'Gửi PDF' : 'Gửi ảnh';
      primaryBtn.dataset.act = 'share';
    } else {
      // máy không có bảng chia sẻ (máy tính): chỉ còn nút tải
      secondaryBtn.hidden = true;
      primaryBtn.textContent = fmt === 'pdf' ? 'Tải PDF' : (n > 1 ? `Tải ${n} ảnh` : 'Tải ảnh');
      primaryBtn.dataset.act = 'download';
    }
  }
  applyFormat();

  function renderGrid() {
    grid.innerHTML = pages.map((p, i) => `
      <button type="button" class="tile${processing.has(p.id) || !p.thumb ? ' busy' : ''}" data-id="${p.id}" aria-label="Trang ${i + 1}">
        <span class="tile-img"><img alt="" ${p.thumb ? `src="${objURL(p.thumb)}"` : ''}></span>
        <span class="tile-num">${i + 1}</span>
        <span class="tile-busy"><span class="spinner sm"></span></span>
      </button>`).join('') +
      `<button type="button" class="tile add" data-act="add" aria-label="Thêm trang" title="Thêm trang">${icon('plus', 28)}</button>`;
  }
  renderGrid();

  // kéo thả đổi thứ tự
  // eslint-disable-next-line no-undef
  const sortable = new Sortable(grid, {
    animation: 180, delay: 180, delayOnTouchOnly: true, filter: '.add', draggable: '.tile:not(.add)',
    ghostClass: 'tile-ghost', chosenClass: 'tile-chosen',
    onMove: (evt) => !evt.related.classList.contains('add'),
    async onEnd() {
      const ids = $$('.tile[data-id]', grid).map((t) => t.dataset.id);
      if (ids.join() === doc.pageIds.join()) return;
      doc.pageIds = ids;
      pages = ids.map((id) => pages.find((p) => p.id === id));
      await touchDoc(doc);
      $$('.tile[data-id] .tile-num', grid).forEach((n, i) => { n.textContent = i + 1; });
      scheduleBuild();
    },
  });

  // giữ bản file vừa tạo trong doc đang mở, để lần lưu sau không ghi đè mất
  function remember(fmt, out) {
    doc.out = { ...(doc.out || {}), [fmt]: out };
    if (fmt === 'pdf') doc.pdfSize = out.size;
  }

  // ước tính dung lượng = tạo thật file ở nền
  let buildTimer = 0, buildId = 0, output = null;
  function showEstimate(out) {
    const heavy = out.size > CONFIG.shareSizeHintBytes;
    const unit = FMT[doc.format].unit;
    estEl.innerHTML = `<span class="${heavy ? 'warn' : 'ok'}">Khoảng ${fmtSize(out.size)} · ${doc.pageIds.length} ${unit}</span>${heavy ? '<small>File khá nặng, chọn "Nhỏ" để gửi Zalo, email nhanh hơn</small>' : ''}`;
  }
  function scheduleBuild() {
    output = null;
    estEl.innerHTML = '<span class="spinner xs"></span> Đang tính dung lượng…';
    clearTimeout(buildTimer);
    buildTimer = setTimeout(async () => {
      const my = ++buildId;
      const fmt = doc.format;
      try {
        const out = await makeOutput({ ...doc }, fmt);
        if (my !== buildId || fmt !== doc.format) return;
        output = out;
        remember(fmt, out);
        showEstimate(out);
      } catch (e) {
        console.error(e);
        if (my === buildId) estEl.textContent = 'Chưa tính được dung lượng';
      }
    }, 350);
  }
  async function loadOrBuild() {
    const cached = await cachedOutput(doc, doc.format);
    if (cached) { clearTimeout(buildTimer); buildId++; output = cached; showEstimate(cached); } else scheduleBuild();
  }
  await loadOrBuild();

  listeners.add(async (id) => {
    const i = pages.findIndex((p) => p.id === id);
    if (i < 0) return;
    pages[i] = await db.getPage(id);
    const t = grid.querySelector(`.tile[data-id="${id}"]`);
    if (t) {
      t.classList.toggle('busy', processing.has(id));
      if (pages[i].thumb && !processing.has(id)) t.querySelector('img').src = objURL(pages[i].thumb);
    }
  });

  let nameTimer = 0;
  $('.input', el).addEventListener('input', (e) => {
    clearTimeout(nameTimer);
    nameTimer = setTimeout(async () => {
      doc.name = e.target.value.trim() || defaultName();
      await touchDoc(doc);
      scheduleBuild();
    }, 400);
  });

  async function getOutput() {
    if (output) return output;
    clearTimeout(buildTimer); buildId++;
    const what = doc.format === 'pdf' ? 'PDF' : 'ảnh';
    busy.show(`Đang tạo ${what}…`);
    try {
      output = await makeOutput({ ...doc }, doc.format, (i, n) => busy.show(`Đang tạo ${what} · trang ${i}/${n}`));
      remember(doc.format, output);
      showEstimate(output);
      return output;
    } finally { busy.hide(); }
  }

  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act],[data-cat],.seg button,.tile[data-id]');
    if (!b) return;
    if (b.matches('.tile[data-id]')) {
      go('edit', { docId: doc.id, index: doc.pageIds.indexOf(b.dataset.id), from: 'export' });
      return;
    }
    if (b.dataset.cat) {
      doc.category = doc.category === b.dataset.cat ? null : b.dataset.cat;
      $$('[data-cat]', el).forEach((c) => c.classList.toggle('on', c.dataset.cat === doc.category));
      await touchDoc(doc);
      return;
    }
    if (b.closest('.seg')) {
      const key = b.closest('.seg').dataset.key;
      if (doc[key] === b.dataset.v) return;
      doc[key] = b.dataset.v;
      $$('button', b.closest('.seg')).forEach((x) => x.classList.toggle('on', x === b));
      await touchDoc(doc);
      if (key === 'format') { applyFormat(); await loadOrBuild(); } else scheduleBuild();
      return;
    }
    switch (b.dataset.act) {
      case 'back': history.back(); break;
      case 'add': {
        const c = await sheet({ items: [{ label: 'Chụp thêm trang', value: 'cam' }, { label: 'Chọn ảnh từ thư viện', value: 'lib' }] });
        if (c === 'cam') startScan({ docId: doc.id, from: 'export' });
        else if (c === 'lib') {
          const files = await pickImages();
          if (!files.length) return;
          session = { docId: doc.id, isNewDoc: false, mode: 'scan', idMode: false, idFront: null, added: [] };
          busy.show('Đang nhập ảnh…');
          try {
            for (let i = 0; i < files.length; i++) { busy.show(`Đang nhập ảnh ${i + 1}/${files.length}`); await addPart(await fileToPart(files[i])); }
          } catch (err) { console.error(err); toast('Có ảnh không đọc được'); } finally { busy.hide(); }
          session = null;
          doc = await db.getDoc(doc.id);
          if (!FMT[doc.format]) doc.format = 'pdf';
          pages = await db.pagesOf(doc);
          renderGrid();
          applyFormat();
          scheduleBuild();
        }
        break;
      }
      case 'download': {
        const out = await getOutput();
        await downloadFiles(out.files);
        break;
      }
      case 'share': {
        const out = await getOutput();
        await shareOutput(out, doc.format, doc.name);
        break;
      }
    }
  });

  return { cleanup() { clearTimeout(buildTimer); clearTimeout(nameTimer); buildId++; sortable.destroy(); } };
}

// =============== khởi động ===============
const screens = { home: homeScreen, camera: cameraScreen, edit: editScreen, crop: cropScreen, export: exportScreen };

async function boot() {
  const saved = (await db.getKV('settings')) || {};
  // từ 1.3.0: tự chụp tắt mặc định (vẫn bật lại được trong Cài đặt)
  if (!saved.v13) { saved.auto = CONFIG.autoCapture.enabledByDefault; saved.v13 = true; }
  Object.assign(settings, saved);
  settings.v13 = true;
  await recoverDrafts();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  history.replaceState({ name: 'home', params: {} }, '');
  show({ name: 'home', params: {} });
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      // mỗi lần mở app và mỗi khi quay lại app: kiểm tra bản mới
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
    // bản mới đã cài xong: tải lại ngay nếu đang ở trang chính, còn không thì hỏi
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      const reload = () => { if (!reloaded) { reloaded = true; location.reload(); } };
      if (current && current.name === 'home' && !document.querySelector('.overlay')) reload();
      else toast('Đã có bản mới của app', { action: 'Tải lại', onAction: reload });
    });
  }
}

async function recoverDrafts() {
  // tài liệu đang chụp dở: còn trang thì giữ, trống thì xóa; trang chưa xử lý xong thì xử lý lại
  const docs = await db.allDocsRaw();
  for (const d of docs) {
    if (d.draft) {
      if (d.pageIds.length) { d.draft = false; await db.putDoc(d); } else { await db.deleteDoc(d.id); continue; }
    }
    const pages = await db.pagesOf(d);
    for (const p of pages) if (!p.out || p.doneV !== p.v) reprocess(p.id);
  }
}

boot();
