// Lưu tài liệu ngay trên máy (IndexedDB).
const DB_NAME = 'quet-pdf';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('pages')) {
        const s = db.createObjectStore('pages', { keyPath: 'id' });
        s.createIndex('docId', 'docId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const db = {
  async getDoc(id) { return wrap((await store('docs')).get(id)); },
  async allDocsRaw() { return wrap((await store('docs')).getAll()); },
  async allDocs() {
    const docs = await wrap((await store('docs')).getAll());
    return docs.filter((d) => !d.draft).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async putDoc(doc) { return wrap((await store('docs', 'readwrite')).put(doc)); },
  async deleteDoc(id) {
    const dbi = await open();
    const tx = dbi.transaction(['docs', 'pages'], 'readwrite');
    tx.objectStore('docs').delete(id);
    const idx = tx.objectStore('pages').index('docId');
    const keys = await wrap(idx.getAllKeys(id));
    for (const k of keys) tx.objectStore('pages').delete(k);
    return new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  },
  async getPage(id) { return wrap((await store('pages')).get(id)); },
  async putPage(page) { return wrap((await store('pages', 'readwrite')).put(page)); },
  async deletePage(id) { return wrap((await store('pages', 'readwrite')).delete(id)); },
  async pagesOf(doc) {
    const s = await store('pages');
    const all = await Promise.all(doc.pageIds.map((id) => wrap(s.get(id))));
    return all.filter(Boolean);
  },
  async getKV(key) { return wrap((await store('kv')).get(key)); },
  async setKV(key, val) { return wrap((await store('kv', 'readwrite')).put(val, key)); },
  async cleanupDrafts() {
    const docs = await wrap((await store('docs')).getAll());
    for (const d of docs) if (d.draft) await this.deleteDoc(d.id);
  },
};
