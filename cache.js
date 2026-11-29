// cache.js: lưu tạm các mảnh đã tải xuống trong trình duyệt (IndexedDB).
// Tải lại trang hoặc rớt mạng giữa chừng thì lần sau chỉ kéo các mảnh còn thiếu.
// Không đụng DOM; MemoryCache dùng cho test và khi trình duyệt chặn IndexedDB.

const DB_NAME = 'manh-cache';
const MAX_AGE = 3 * 24 * 3600 * 1000; // bản tải dở quá 3 ngày thì tự dọn
const part = (id, i) => `${id}/${i}`;
const own = (u8) => (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8 : u8.slice());

export class MemoryCache {
  persistent = false;
  parts = new Map();
  async have(id, total) {
    const s = new Set();
    for (let i = 0; i < total; i++) if (this.parts.has(part(id, i))) s.add(i);
    return s;
  }
  async get(id, i) { return this.parts.get(part(id, i)); }
  async put(id, i, u8) { this.parts.set(part(id, i), u8); }
  async touch() {}
  async clear(id) {
    for (const k of [...this.parts.keys()]) if (k.startsWith(`${id}/`)) this.parts.delete(k);
  }
}

export class IdbCache {
  persistent = true;
  constructor(db) { this.db = db; }

  static open() {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('parts'); r.result.createObjectStore('jobs'); };
      r.onsuccess = () => resolve(new IdbCache(r.result));
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('IndexedDB bị chặn'));
    });
  }

  /** Chạy fn(store1, store2) trong một transaction, trả kết quả khi transaction xong. */
  _tx(mode, fn) {
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(['parts', 'jobs'], mode);
      const req = fn(t.objectStore('parts'), t.objectStore('jobs'));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new DOMException('Hết dung lượng lưu tạm', 'QuotaExceededError'));
    });
  }

  async have(id, total) {
    const keys = await this._tx('readonly', (p) => p.getAllKeys(IDBKeyRange.bound(`${id}/`, `${id}/\uffff`)));
    const s = new Set();
    for (const k of keys) {
      const i = Number(k.slice(id.length + 1));
      if (i < total) s.add(i);
    }
    return s;
  }
  get(id, i) { return this._tx('readonly', (p) => p.get(part(id, i))); }
  put(id, i, u8) { return this._tx('readwrite', (p) => p.put(own(u8), part(id, i))); }
  touch(id, name) { return this._tx('readwrite', (_, j) => j.put({ name, at: Date.now() }, id)); }
  clear(id) {
    return this._tx('readwrite', (p, j) => { p.delete(IDBKeyRange.bound(`${id}/`, `${id}/\uffff`)); j.delete(id); });
  }

  /** Dọn các bản tải dở đã bỏ quên lâu ngày để không chiếm chỗ mãi. */
  async prune() {
    const [keys, vals] = await Promise.all([
      this._tx('readonly', (_, j) => j.getAllKeys()),
      this._tx('readonly', (_, j) => j.getAll()),
    ]);
    const now = Date.now();
    await Promise.all(keys.filter((_, n) => now - (vals[n]?.at || 0) > MAX_AGE).map((id) => this.clear(id)));
  }
}

let shared;
/** Mở cache một lần cho cả trang; không có IndexedDB thì dùng bộ nhớ tạm (chỉ sống trong phiên). */
export function openCache() {
  shared ||= (async () => {
    try {
      if (typeof indexedDB !== 'undefined') {
        const c = await IdbCache.open();
        c.prune().catch(() => {});
        return c;
      }
    } catch { /* chế độ riêng tư hoặc bị chặn */ }
    return new MemoryCache();
  })();
  return shared;
}
