import { HttpError, UserError, fmtBytes, fmtSpeed, fmtDuration } from './core.js';
import { openCache } from './cache.js';

// Phần dùng chung của trang chính (app.js) và trang tải xuống (download.js).
const $ = (s, r = document) => r.querySelector(s);

/* ---------- DOM nhỏ gọn (luôn dùng textContent cho dữ liệu người dùng) ---------- */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
const SVG = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  dl: SVG('<path d="M12 4v12m-5-5 5 5 5-5M5 20h14"/>'),
  pause: SVG('<path d="M9 5v14M15 5v14"/>'),
  link: SVG('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  x: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
  trash: SVG('<path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  share: SVG('<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4"/>'),
  retry: SVG('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>'),
};
export const icon = (name) => Object.assign(document.createElement('span'), { innerHTML: ICON[name] });

export function toast(msg, kind = '') {
  const t = h('p', { class: `toast ${kind}` }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 7000 : 3500);
}
export function explain(e) {
  if (e instanceof UserError) return e.message;
  if (e instanceof HttpError) {
    if (e.status === 401 || e.status === 403) return 'Firebase từ chối quyền truy cập. Hãy kiểm tra lại Rules.';
    if (e.status === 413) return 'Mảnh dữ liệu quá lớn so với giới hạn của Firebase.';
    return `Firebase trả lỗi ${e.status}.`;
  }
  if (e instanceof TypeError) return 'Mất kết nối mạng.';
  return e?.message || 'Có lỗi không xác định.';
}

/** Tính tốc độ trung bình trong 3 giây gần nhất. */
export function meter() {
  const s = [];
  return {
    push(done) {
      const now = performance.now();
      s.push([now, done]);
      while (s.length > 2 && now - s[0][0] > 3000) s.shift();
    },
    rate() {
      if (s.length < 2) return 0;
      const [t0, d0] = s[0];
      const [t1, d1] = s[s.length - 1];
      return t1 > t0 ? (d1 - d0) / ((t1 - t0) / 1000) : 0;
    },
  };
}

export const ext = (n) => (/\.([a-z0-9]{1,5})$/i.exec(n)?.[1] || 'file').toLowerCase();
/** Nhóm màu cho ô loại file: 1 âm thanh/video, 2 ảnh, 3 nén/cài đặt, 4 còn lại. */
export function kind(name) {
  const e = ext(name);
  if (/^(mp4|mkv|mov|avi|webm|wmv|mp3|m4a|aac|ogg|opus|flac|wav)$/.test(e)) return 1;
  if (/^(jpe?g|png|gif|webp|avif|heic|svg|bmp)$/.test(e)) return 2;
  if (/^(zip|rar|7z|gz|bz2|xz|zst|tar|apk|aab|iso|dmg|exe|msi)$/.test(e)) return 3;
  return 4;
}
export const when = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
export const exactBytes = (n) => `${n.toLocaleString('vi-VN')} byte`;
/** Dòng trạng thái: phần đầu in đậm, các phần sau tách bằng khoảng trắng (không dùng dấu chấm giữa). */
export const say = (el, ...parts) => el.replaceChildren(...parts.filter(Boolean).map((p, i) => h('span', i ? {} : { class: 'em' }, p)));

/* ---------- bản đồ mảnh: mỗi ô là một mảnh (hoặc một nhóm mảnh nếu file rất lớn) ---------- */
export function mosaic(el, { max = 512, ratio = 16 / 9, minRows = 5, minCols = 8, idle = [16, 9] } = {}) {
  let cells = [];
  let st = [];
  let tally = [];
  let group = 1;
  let active = 0;
  function set(i, s) {
    const prev = st[i];
    const k = Math.floor(i / group);
    if (prev === s || !tally[k]) return;
    st[i] = s;
    if (prev === 'act') active--;
    if (s === 'act') active++;
    const t = tally[k];
    if (prev) t[prev]--;
    t[s]++;
    cells[k].dataset.s = t.err ? 'err' : t.ok === t.n ? 'ok' : t.act ? 'act' : t.ok ? 'part' : '';
  }
  function draw(n, have) {
    const real = n > 0;
    group = Math.max(1, Math.ceil(n / max));
    const shown = real ? Math.ceil(n / group) : 0;
    const cols = real ? Math.max(minCols, Math.ceil(Math.sqrt(shown * ratio))) : idle[0];
    const rows = real ? Math.max(Math.ceil(shown / cols), minRows) : idle[1];
    el.style.setProperty('--cols', cols);
    const all = Array.from({ length: cols * rows }, (_, k) => {
      const c = document.createElement('i');
      c.dataset.t = (Math.imul(k, 2654435761) >>> 28) & 3; // vài sắc độ men xen kẽ khi chưa có dữ liệu
      if (real && k >= shown) c.dataset.s = 'ghost';
      return c;
    });
    el.replaceChildren(...all);
    cells = all.slice(0, shown);
    tally = cells.map((_, k) => ({ n: Math.min(group, n - k * group), ok: 0, act: 0, err: 0 }));
    st = new Array(n).fill('');
    active = 0;
    have?.forEach((i) => set(i, 'ok'));
  }
  /** Xong việc: các ô nhún lần lượt như lát gạch được ấn xuống. */
  function celebrate() {
    const g = window.gsap;
    if (!g || matchMedia('(prefers-reduced-motion: reduce)').matches || !cells.length) return;
    g.fromTo(cells, { scale: 1 }, { scale: 1.2, duration: 0.16, yoyo: true, repeat: 1, ease: 'power2.out', stagger: { amount: 0.7 } });
  }
  return { draw, set, celebrate, get active() { return active; } };
}

/* ---------- nút tải xuống: tiếp tục được sau khi tải lại trang ---------- */
/** Nút tải xuống + tiến độ, dùng cho cả kho file lẫn trang chia sẻ (large). */
export function downloadControls(store, m, large = false) {
  const bar = h('i');
  const text = h('p', { class: 't', role: 'status' });
  const drop = h('button', { class: 'linkbtn', type: 'button', hidden: true }, 'Bỏ phần đã tải');
  const grid = large ? h('div', { class: 'map strip', 'aria-hidden': 'true' }) : null;
  const mos = grid && mosaic(grid, { max: 160, ratio: 8, minRows: 2, minCols: 16, idle: [32, 3] });
  const box = h('div', { class: 'f-dl', hidden: !large }, grid, h('span', { class: 'bar' }, bar), h('div', { class: 'f-dl-row' }, text, drop));
  const btn = h('button', { class: `btn primary ${large ? 'lg' : 'sm'}`, type: 'button' });
  const label = (state, pct = 0) => {
    const [ic, t] = {
      idle: ['dl', 'Tải xuống'],
      resume: ['dl', pct >= 100 ? 'Lưu file' : `Tiếp tục tải (${pct}%)`],
      run: ['pause', 'Tạm dừng'],
    }[state];
    btn.replaceChildren(icon(ic), t);
  };
  let cancel = null;

  /** Hiện đúng trạng thái theo những gì đã lưu tạm trong trình duyệt. */
  async function refresh() {
    const cache = await openCache();
    const have = cache.persistent ? await cache.have(m.id, m.chunks).catch(() => new Set()) : new Set();
    if (!have.size) {
      label('idle');
      drop.hidden = true;
      if (large) {
        bar.style.transform = 'scaleX(0)';
        mos.draw(m.chunks);
        say(text, `${m.chunks} mảnh`, `kéo song song qua ${store.concurrency} luồng`);
      } else box.hidden = true;
      return;
    }
    const pct = Math.floor((have.size / m.chunks) * 100);
    label('resume', pct);
    drop.hidden = false;
    box.hidden = false;
    bar.style.transform = `scaleX(${have.size / m.chunks})`;
    mos?.draw(m.chunks, have);
    say(text, `Đã giữ lại ${pct}%`, 'Bấm Tiếp tục để tải phần còn lại, không phải tải lại từ đầu');
  }

  btn.addEventListener('click', async () => {
    if (cancel) return cancel();
    const ctl = new AbortController();
    cancel = () => ctl.abort();
    label('run');
    box.hidden = false;
    drop.hidden = true;
    say(text, 'Đang chuẩn bị');
    bar.style.transform = 'scaleX(0)';
    let result;
    try {
      result = await downloadFile(store, m, ctl.signal, {
        onMeta: ({ total, have }) => mos?.draw(total, have),
        onChunk: (i, s) => mos?.set(i, s),
        onProgress: (done, all, rate) => {
          bar.style.transform = `scaleX(${done / all})`;
          say(text, `${Math.floor((done / all) * 100)}%`, rate ? fmtSpeed(rate) : '', rate ? `còn ${fmtDuration((all - done) / rate)}` : '');
        },
      });
    } finally {
      cancel = null;
    }
    if (result === 'done') {
      label('idle');
      drop.hidden = true;
      if (large) {
        bar.style.transform = 'scaleX(1)';
        say(text, 'Đã tải xong', `${fmtBytes(m.size)} đã ghi vào nơi bạn chọn`);
        mos.celebrate();
      } else box.hidden = true;
    } else await refresh();
  });
  drop.addEventListener('click', async () => {
    await (await openCache()).clear(m.id).catch(() => {});
    toast('Đã bỏ phần tải dở.');
    refresh();
  });
  refresh();
  return { btn, box };
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Trả về 'done' | 'paused' | 'cancel' (đóng hộp thoại lưu) | 'error'. */
async function downloadFile(store, m, signal, hooks) {
  let sink;
  let finish;
  let discard = async () => {};
  // Hộp thoại lưu phải gọi ngay trong lượt bấm nút, trước mọi await khác.
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await showSaveFilePicker({ suggestedName: m.name });
      const w = await handle.createWritable();
      sink = (u8) => w.write(u8);
      finish = () => w.close();
      discard = () => w.abort().catch(() => {});
    } catch (e) {
      if (e.name === 'AbortError') return 'cancel';
    }
  }
  if (!sink) {
    if (m.size > 500 * 1024 * 1024 && !confirm(`Trình duyệt này phải giữ cả file ${fmtBytes(m.size)} trong bộ nhớ khi tải. Chrome hoặc Edge trên máy tính sẽ ghi thẳng ra đĩa. Vẫn tải tiếp?`)) return 'cancel';
    const parts = [];
    sink = (u8) => { parts.push(u8); };
    finish = () => saveBlob(new Blob(parts, { type: m.type || 'application/octet-stream' }), m.name);
  }
  const cache = await openCache();
  navigator.storage?.persist?.().catch(() => {}); // xin giữ dữ liệu lưu tạm, tránh bị trình duyệt dọn
  let lock = null;
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* không bắt buộc */ }
  const mt = meter();
  try {
    await store.download(m, {
      sink,
      signal,
      cache,
      onMeta: hooks.onMeta,
      onChunk: hooks.onChunk,
      onNoCache: () => toast('Bộ nhớ trình duyệt đã đầy. Vẫn tải được, nhưng nếu tải lại trang sẽ phải tải từ đầu.', 'err'),
      onBytes: (done, all) => { mt.push(done); hooks.onProgress(done, all, mt.rate()); },
    });
    await finish();
    await cache.clear(m.id).catch(() => {});
    toast(`Đã tải xong “${m.name}”.`);
    return 'done';
  } catch (e) {
    await discard();
    if (e.name === 'AbortError') {
      toast(cache.persistent ? 'Đã tạm dừng. Phần đã tải được giữ lại để tải tiếp.' : 'Đã dừng tải xuống.');
      return 'paused';
    }
    console.error(e);
    toast(`Không tải được “${m.name}”. ${explain(e)}${cache.persistent ? ' Phần đã tải vẫn được giữ lại.' : ''}`, 'err');
    return 'error';
  } finally {
    lock?.release?.().catch(() => {});
  }
}

/** Service worker: mở trang lại được cả khi mất mạng, để bấm Tiếp tục ngay khi có mạng. */
export function registerSW() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
