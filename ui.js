import { HttpError, UserError, fmtBytes, fmtSpeed } from './core.js';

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
export const when = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
/** Nút tải xuống + thanh tiến độ, dùng cho cả kho file lẫn thẻ chia sẻ. */
export function downloadControls(store, m, large = false) {
  const bar = h('i');
  const text = h('span', { class: 't' });
  const box = h('div', { class: 'f-dl', hidden: true }, h('span', { class: 'bar' }, bar), text);
  const btn = h('button', { class: `btn primary ${large ? 'lg' : 'sm'}`, type: 'button' });
  const label = (t) => btn.replaceChildren(icon(t === 'Hủy' ? 'x' : 'dl'), t);
  label('Tải xuống');
  let cancel = null;
  btn.addEventListener('click', async () => {
    if (cancel) return cancel();
    const ctl = new AbortController();
    cancel = () => ctl.abort();
    label('Hủy');
    box.hidden = false;
    bar.style.transform = 'scaleX(0)';
    text.textContent = 'Đang chuẩn bị…';
    try {
      await downloadFile(store, m, ctl.signal, (done, all, rate) => {
        bar.style.transform = `scaleX(${done / all})`;
        text.textContent = `${Math.floor((done / all) * 100)}%${rate ? ` · ${fmtSpeed(rate)}` : ''}`;
      });
    } finally {
      cancel = null;
      box.hidden = true;
      label('Tải xuống');
    }
  });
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

/** Chrome/Edge: ghi thẳng ra đĩa theo luồng (không giữ cả file trong RAM). Trình duyệt khác: gom thành Blob. */
async function downloadFile(store, m, signal, onProgress) {
  let sink;
  let finish;
  let discard = async () => {};
  if ('showSaveFilePicker' in window) {
    try {
      const handle = await showSaveFilePicker({ suggestedName: m.name });
      const w = await handle.createWritable();
      sink = (u8) => w.write(u8);
      finish = () => w.close();
      discard = () => w.abort().catch(() => {});
    } catch (e) {
      if (e.name === 'AbortError') return; // người dùng đóng hộp thoại lưu
    }
  }
  if (!sink) {
    if (m.size > 500 * 1024 * 1024 && !confirm(`Trình duyệt này phải giữ cả file ${fmtBytes(m.size)} trong bộ nhớ khi tải. Chrome hoặc Edge trên máy tính sẽ ghi thẳng ra đĩa. Vẫn tải tiếp?`)) return;
    const parts = [];
    sink = (u8) => { parts.push(u8); };
    finish = () => saveBlob(new Blob(parts, { type: m.type || 'application/octet-stream' }), m.name);
  }
  const mt = meter();
  try {
    await store.download(m, {
      sink,
      signal,
      onBytes: (done, all) => { mt.push(done); onProgress(done, all, mt.rate()); },
    });
    await finish();
    toast(`Đã tải xong “${m.name}”.`);
  } catch (e) {
    await discard();
    if (e.name === 'AbortError') toast('Đã hủy tải xuống.');
    else {
      console.error(e);
      toast(`Không tải được “${m.name}”. ${explain(e)}`, 'err');
    }
  }
}
