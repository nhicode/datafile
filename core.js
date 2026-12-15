// core.js: engine upload/download qua Firebase Realtime Database (REST).
// Không đụng DOM nên chạy được cả trong trình duyệt lẫn Node (xem test/).
//
// Dữ liệu trong RTDB:
//   files/{id}        = { name, size, type, chunks, chunkSize, status, createdAt }
//   chunks/{id}/{i}   = chuỗi base64 của mảnh thứ i
//   keys/{id}         = mã xóa bí mật (Rules không cho ai đọc; trình duyệt đã upload giữ bản sao)
//   deletes/{id}      = lệnh xóa: chỉ ghi được khi trùng keys/{id}, rồi mới xóa được files/chunks/keys
// shortcut: id = SHA-256(tên + dung lượng + chunkSize + 256 KB đầu + 256 KB cuối); đủ cho
// việc tiếp tục upload và chống trùng, nhưng hai file khác nhau chỉ ở phần giữa sẽ bị coi là một.

const KB = 1024;
export const DEFAULTS = {
  chunkSize: 256 * KB,
  concurrency: 12,
  retries: 6,
  retryBase: 400,
};

export class HttpError extends Error {
  constructor(status, body) {
    super(`HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}
/** Lỗi có câu chữ dành thẳng cho người dùng. */
export class UserError extends Error {}

/* ---------- định dạng hiển thị ---------- */
const nf = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
export function fmtBytes(n) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${nf.format(n)} ${u[i]}`;
}
export const fmtSpeed = (n) => `${fmtBytes(n)}/s`;
export function fmtDuration(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} giây`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} phút ${String(s % 60).padStart(2, '0')} giây`;
  return `${Math.floor(m / 60)} giờ ${String(m % 60).padStart(2, '0')} phút`;
}

/* ---------- tiện ích nhỏ ---------- */
const range = (n) => Array.from({ length: n }, (_, i) => i);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// Mất mạng thì đứng chờ sự kiện "online" thay vì đốt hết số lần thử.
function waitOnline(signal) {
  if (globalThis.navigator?.onLine !== false) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const off = () => { window.removeEventListener('online', ok); signal?.removeEventListener('abort', no); };
    const ok = () => { off(); resolve(); };
    const no = () => { off(); reject(signal.reason); };
    window.addEventListener('online', ok);
    signal?.addEventListener('abort', no, { once: true });
  });
}

function link(signal) {
  const c = new AbortController();
  if (signal) {
    if (signal.aborted) c.abort(signal.reason);
    else signal.addEventListener('abort', () => c.abort(signal.reason), { once: true });
  }
  return c;
}

function toB64(u8) {
  if (u8.toBase64) return u8.toBase64(); // trình duyệt mới có sẵn, nhanh hơn vòng lặp
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

// Mảnh nén gzip được đánh dấu bằng "~" ở đầu chuỗi ("~" không nằm trong bảng chữ cái base64,
// nên file cũ chưa nén vẫn đọc đúng).
const PACKED = '~';
const canGzip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
async function pipe(u8, stream) {
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());
}
const gzip = (u8) => pipe(u8, new CompressionStream('gzip'));
async function decode(str) {
  if (str[0] !== PACKED) return fromB64(str);
  if (!canGzip) throw new UserError('Trình duyệt này chưa giải nén được file. Hãy dùng Chrome, Edge, Safari hoặc Firefox bản mới.');
  return pipe(fromB64(str.slice(1)), new DecompressionStream('gzip'));
}
// File đã nén sẵn (ảnh, video, zip...) nén lại không nhỏ đi nên khỏi thử.
const SKIP_PACK = /\.(zip|rar|7z|gz|bz2|xz|zst|apk|aab|jar|docx|xlsx|pptx|jpe?g|png|gif|webp|avif|heic|mp3|aac|m4a|ogg|opus|flac|mp4|mkv|webm|mov|avi|wmv)$/i;

async function fingerprint(file, chunkSize) {
  const edge = 256 * KB;
  const head = new Uint8Array(await file.slice(0, edge).arrayBuffer());
  const tail = file.size > edge ? new Uint8Array(await file.slice(-edge).arrayBuffer()) : new Uint8Array();
  const label = new TextEncoder().encode(`${file.name}|${file.size}|${chunkSize}|`);
  const all = new Uint8Array(label.length + head.length + tail.length);
  all.set(label);
  all.set(head, label.length);
  all.set(tail, label.length + head.length);
  if (!globalThis.crypto?.subtle) return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`; // không có HTTPS: mất khả năng tiếp tục
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return Array.from(hash.slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ---------- Store ---------- */
export class Store {
  constructor(cfg, deps = {}) {
    const c = { ...DEFAULTS, ...cfg };
    this.db = c.databaseURL.replace(/\/+$/, '');
    this.apiKey = c.apiKey || '';
    this.chunkSize = c.chunkSize;
    this.concurrency = c.concurrency;
    this.retries = c.retries;
    this.retryBase = c.retryBase;
    this.identityURL = c.identityURL || 'https://identitytoolkit.googleapis.com';
    this.tokenURL = c.tokenURL || 'https://securetoken.googleapis.com';
    this.fetch = deps.fetch || ((...a) => globalThis.fetch(...a));
    this.storage = deps.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
    this.idToken = '';
    this.refreshToken = '';
    this.uid = '';
    this.expiresAt = 0;
    try { this.keys = JSON.parse(this.storage?.getItem('manh.keys') || '{}'); } catch { this.keys = {}; }
    try { this.admin = this.storage?.getItem('manh.admin') || ''; } catch { this.admin = ''; }
  }
  /** Mã quản trị (nút `admin` trong Firebase): xóa được cả file tải lên từ trình duyệt khác. Rỗng = bỏ mã. */
  setAdmin(code) {
    this.admin = code || '';
    try { this.storage?.[code ? 'setItem' : 'removeItem']('manh.admin', code); } catch { /* bỏ qua */ }
  }
  _saveKeys() {
    try { this.storage?.setItem('manh.keys', JSON.stringify(this.keys)); } catch { /* chế độ riêng tư: chỉ giữ trong phiên */ }
  }

  /* --- đăng nhập ẩn danh (chỉ khi có apiKey) --- */
  async init() {
    if (!this.apiKey) return;
    let saved = '';
    try { saved = this.storage?.getItem('manh.refresh') || ''; } catch { /* trình duyệt chặn storage */ }
    if (saved) {
      try { await this._refresh(saved); return; } catch { /* token hỏng: đăng nhập ẩn danh mới */ }
    }
    const r = await this._auth(`${this.identityURL}/v1/accounts:signUp?key=${this.apiKey}`,
      JSON.stringify({ returnSecureToken: true }), 'application/json');
    this._setAuth(r.idToken, r.refreshToken, r.localId, r.expiresIn);
  }
  async _refresh(token) {
    const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token }).toString();
    const r = await this._auth(`${this.tokenURL}/v1/token?key=${this.apiKey}`, body, 'application/x-www-form-urlencoded');
    this._setAuth(r.id_token, r.refresh_token, r.user_id, r.expires_in);
  }
  async _auth(url, body, type) {
    const res = await this.fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body });
    if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ''));
    return res.json();
  }
  _setAuth(idToken, refreshToken, uid, expiresIn) {
    Object.assign(this, { idToken, refreshToken, uid, expiresAt: Date.now() + Number(expiresIn) * 1000 });
    try { this.storage?.setItem('manh.refresh', refreshToken); } catch { /* bỏ qua */ }
  }
  async _ensureAuth() {
    if (!this.apiKey || !this.refreshToken || Date.now() < this.expiresAt - 60000) return;
    this._refreshing ||= this._refresh(this.refreshToken).finally(() => { this._refreshing = null; });
    await this._refreshing;
  }

  /* --- gọi REST, tự thử lại khi lỗi mạng / 5xx / 429 --- */
  async _req(method, path, { body, query, signal, onRetry } = {}) {
    for (let n = 0; ; n++) {
      signal?.throwIfAborted();
      try {
        await this._ensureAuth();
        const p = new URLSearchParams(query);
        if (this.idToken) p.set('auth', this.idToken);
        const qs = p.toString();
        const res = await this.fetch(`${this.db}/${path}.json${qs ? `?${qs}` : ''}`, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        });
        if (res.ok) return await res.json();
        throw new HttpError(res.status, await res.text().catch(() => ''));
      } catch (e) {
        const clientError = e instanceof HttpError && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 408;
        if (signal?.aborted || clientError || n >= this.retries) throw e;
        onRetry?.(n + 1, e);
        await sleep(Math.min(8000, this.retryBase * 2 ** n) * (0.7 + Math.random() * 0.6), signal);
        await waitOnline(signal);
      }
    }
  }

  /* --- danh sách --- */
  async list(signal) {
    let data;
    try {
      data = await this._req('GET', 'files', { query: { orderBy: '"createdAt"', limitToLast: 200 }, signal });
    } catch (e) {
      // Rules chưa có .indexOn: vẫn đọc được, chỉ không lọc ở server.
      if (e.status === 400 && /index/i.test(e.body || '')) data = await this._req('GET', 'files', { signal });
      else throw e;
    }
    return Object.entries(data || {})
      .map(([id, m]) => ({ id, ...m }))
      .filter((m) => m.status === 'ready')
      .sort((a, b) => b.createdAt - a.createdAt);
  }
  async get(id, signal) {
    const m = await this._req('GET', `files/${encodeURIComponent(id)}`, { signal });
    return m && m.status === 'ready' ? { id, ...m } : null;
  }
  /** Chỉ trình duyệt đã upload file (giữ mã xóa) mới xóa được. */
  canDelete(meta) {
    return !!this.keys[meta.id];
  }

  /* --- upload: chia mảnh, đẩy song song, tiếp tục được --- */
  async upload(file, o = {}) {
    const { signal } = o;
    if (!file.size) throw new UserError('File rỗng, không có gì để tải lên.');
    const cs = this.chunkSize;
    const total = Math.ceil(file.size / cs);
    const chunkLen = (i) => Math.min(cs, file.size - i * cs);
    const id = await fingerprint(file, cs);

    const old = await this._req('GET', `files/${id}`, { signal });
    if (old?.status === 'ready') {
      o.onMeta?.({ id, total, have: new Set(range(total)) });
      o.onBytes?.(file.size, file.size);
      return { id, ...old, deduped: true };
    }

    const meta = {
      name: file.name.slice(0, 255),
      size: file.size,
      type: (file.type || 'application/octet-stream').slice(0, 100),
      chunks: total,
      chunkSize: cs,
      status: 'uploading',
      createdAt: { '.sv': 'timestamp' },
    };
    if (!this.keys[id]) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      try {
        await this._req('PUT', `keys/${id}`, { body: key, signal });
        this.keys[id] = key;
        this._saveKeys();
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) throw e; // đã có mã xóa từ trình duyệt khác: vẫn upload được, chỉ là không xóa được
      }
    }
    await this._req('PUT', `files/${id}`, { body: meta, signal });

    // Mảnh nào đã có từ lần trước thì bỏ qua.
    const existing = await this._req('GET', `chunks/${id}`, { query: { shallow: 'true' }, signal });
    const have = new Set(Object.keys(existing || {}).map(Number).filter((i) => i < total));
    o.onMeta?.({ id, total, have });
    let done = 0;
    for (const i of have) done += chunkLen(i);
    o.onBytes?.(done, file.size);

    const todo = range(total).filter((i) => !have.has(i));
    const ctl = link(signal);
    let cursor = 0;
    // Chỉ giữ bản nén khi nhỏ đi rõ rệt; 3 mảnh liền không nhỏ đi thì ngừng thử cho cả file.
    let pack = canGzip && !SKIP_PACK.test(file.name) && !/^(video|audio)\//.test(file.type);
    let misses = 0;
    const encode = async (bytes) => {
      if (pack) {
        const z = await gzip(bytes);
        if (z.length < bytes.length * 0.92) { misses = 0; return PACKED + toB64(z); }
        if (++misses >= 3) pack = false;
      }
      return toB64(bytes);
    };
    const worker = async () => {
      for (;;) {
        if (ctl.signal.aborted) return;
        const i = todo[cursor++];
        if (i === undefined) return;
        o.onChunk?.(i, 'act');
        const start = i * cs;
        const bytes = new Uint8Array(await file.slice(start, start + chunkLen(i)).arrayBuffer());
        await this._req('PUT', `chunks/${id}/${i}`, {
          body: await encode(bytes),
          signal: ctl.signal,
          onRetry: () => o.onChunk?.(i, 'err'),
        });
        done += bytes.length;
        o.onChunk?.(i, 'ok');
        o.onBytes?.(done, file.size);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(this.concurrency, todo.length) }, worker));
    } catch (e) {
      ctl.abort();
      throw e;
    }

    // Chốt hạ: chỉ đánh dấu "ready" khi đủ mảnh.
    const after = await this._req('GET', `chunks/${id}`, { query: { shallow: 'true' }, signal });
    if (Object.keys(after || {}).length < total) throw new UserError('Server chưa nhận đủ các mảnh. Hãy thử lại, phần đã gửi sẽ không phải gửi lại.');
    await this._req('PATCH', `files/${id}`, { body: { status: 'ready' }, signal });
    return { id, ...meta, createdAt: Date.now(), status: 'ready' };
  }

  /* --- download: kéo song song, lưu tạm từng mảnh để tải tiếp được, ghi ra đúng thứ tự qua sink --- */
  async download(meta, { sink, cache, onMeta, onChunk, onBytes, onNoCache, signal } = {}) {
    const total = meta.chunks;
    const cs = meta.chunkSize;
    const len = (i) => Math.min(cs, meta.size - i * cs);
    const have = cache ? await cache.have(meta.id, total) : new Set(); // mảnh đã có từ lần tải trước
    await cache?.touch(meta.id, meta.name);
    onMeta?.({ total, have: new Set(have) });
    let got = 0;
    for (const i of have) got += len(i);
    onBytes?.(got, meta.size);

    const windowSize = this.concurrency * 2; // giới hạn số mảnh nằm chờ trong RAM
    const ctl = link(signal);
    const ready = new Map();
    const waiters = [];
    const wake = () => waiters.splice(0).forEach((f) => f());
    ctl.signal.addEventListener('abort', wake);
    const todo = range(total).filter((i) => !have.has(i));
    let cursor = 0;
    let flushed = 0;
    let written = 0;
    let draining = false;

    const fetchChunk = async (i) => {
      const str = await this._req('GET', `chunks/${meta.id}/${i}`, {
        signal: ctl.signal,
        onRetry: () => onChunk?.(i, 'err'),
      });
      if (typeof str !== 'string') throw new UserError(`Thiếu mảnh ${i + 1}/${total}. File có thể chưa tải lên xong.`);
      const u8 = await decode(str);
      if (u8.length !== len(i)) throw new UserError(`Mảnh ${i + 1}/${total} bị hỏng. Hãy thử tải lại.`);
      return u8;
    };
    let canSave = !!cache;
    const keep = async (i, u8) => {
      if (!canSave) return false;
      try { await cache.put(meta.id, i, u8); return true; } catch { canSave = false; onNoCache?.(); return false; } // hết chỗ lưu tạm: vẫn tải được, chỉ không tiếp tục được
    };

    const drain = async () => {
      if (draining) return;
      draining = true;
      try {
        while (flushed < total) {
          let u8 = ready.get(flushed);
          if (u8) ready.delete(flushed);
          else if (have.has(flushed)) {
            u8 = await cache.get(meta.id, flushed);
            if (u8?.length !== len(flushed)) { // bản lưu tạm hỏng: kéo lại mảnh này
              u8 = await fetchChunk(flushed);
              await keep(flushed, u8);
            }
          } else break;
          await sink(u8, flushed);
          written += u8.length;
          flushed++;
          wake();
        }
      } finally {
        draining = false;
      }
    };

    const worker = async () => {
      for (;;) {
        while (todo[cursor] !== undefined && todo[cursor] - flushed >= windowSize && !ctl.signal.aborted) {
          await new Promise((r) => waiters.push(r));
        }
        const i = todo[cursor++];
        if (i === undefined || ctl.signal.aborted) return;
        onChunk?.(i, 'act');
        const u8 = await fetchChunk(i);
        if (await keep(i, u8)) {
          have.add(i);
          if (i === flushed) ready.set(i, u8); // mảnh đang chờ ghi: khỏi đọc lại từ cache
        } else {
          ready.set(i, u8); // không lưu tạm được thì giữ trong RAM
        }
        onChunk?.(i, 'ok');
        got += u8.length;
        onBytes?.(got, meta.size);
        await drain();
      }
    };

    try {
      await drain(); // ghi trước các mảnh đã có từ lần tải trước, để cửa sổ chờ không bị kẹt
      await Promise.all(Array.from({ length: Math.min(this.concurrency, todo.length) }, worker));
      await drain();
    } catch (e) {
      ctl.abort();
      throw e;
    }
    if (written !== meta.size) throw new UserError('File tải về bị thiếu dữ liệu.');
  }

  /* --- xóa: xuất trình mã xóa, rồi dọn mảnh, thông tin file và mã --- */
  async remove(id) {
    const key = this.keys[id] || this.admin;
    if (!key) throw new UserError('Chỉ trình duyệt đã tải file này lên (hoặc có mã quản trị) mới xóa được.');
    await this._req('PUT', `deletes/${id}`, { body: key });
    await this._req('DELETE', `chunks/${id}`);
    await this._req('DELETE', `files/${id}`);
    await this._req('DELETE', `keys/${id}`);
    await this._req('DELETE', `deletes/${id}`);
    delete this.keys[id];
    this._saveKeys();
  }
}
