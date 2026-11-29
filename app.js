import { Store, HttpError, UserError, fmtBytes, fmtSpeed, fmtDuration } from './core.js';
import { CONFIG } from './config.js';

const $ = (s, r = document) => r.querySelector(s);
const store = new Store(CONFIG);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motion = () => (!reduceMotion.matches && window.gsap) || null;

/* ---------- DOM nhỏ gọn (luôn dùng textContent cho dữ liệu người dùng) ---------- */
function h(tag, props = {}, ...kids) {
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
const icon = (name) => Object.assign(document.createElement('span'), { innerHTML: ICON[name] });

function toast(msg, kind = '') {
  const t = h('p', { class: `toast ${kind}` }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), kind === 'err' ? 7000 : 3500);
}
const announce = (msg) => { $('#live').textContent = msg; };

function explain(e) {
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
function meter() {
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

/* ---------- trạng thái kết nối + banner hướng dẫn ---------- */
function setConn(state, text) {
  const c = $('#conn');
  c.dataset.s = state;
  c.lastElementChild.textContent = text;
}

function consoleRulesURL() {
  const m = /^https:\/\/([^.]+)\./.exec(CONFIG.databaseURL);
  if (!m) return 'https://console.firebase.google.com/';
  const project = m[1].replace(/-default-rtdb$/, '');
  return `https://console.firebase.google.com/project/${project}/database/${m[1]}/rules`;
}
async function copyRules(file) {
  try {
    const text = await (await fetch(file, { cache: 'no-store' })).text();
    await navigator.clipboard.writeText(text);
    toast('Đã sao chép Rules. Dán vào Firebase rồi bấm Publish.');
  } catch {
    toast(`Không sao chép được. Hãy mở file ${file} và sao chép tay.`, 'err');
  }
}
function showBanner(kind) {
  const b = $('#banner');
  const auth = !!CONFIG.apiKey;
  const file = auth ? 'firebase-rules.auth.json' : 'firebase-rules.json';
  b.replaceChildren(
    h('strong', {}, kind === 'auth' ? 'Chưa đăng nhập ẩn danh được với Firebase.' : 'Firebase đang chặn đọc/ghi, cần mở Rules một lần.'),
    kind === 'auth'
      ? h('ol', {},
        h('li', {}, 'Vào Authentication → Sign-in method → bật Anonymous.'),
        h('li', {}, 'Kiểm tra apiKey trong config.js là Web API Key của đúng project.'))
      : h('ol', {},
        h('li', {}, 'Mở trang Rules của Realtime Database (nút bên dưới).'),
        h('li', {}, `Xóa nội dung cũ, dán nội dung file ${file}.`),
        h('li', {}, 'Bấm Publish rồi quay lại bấm Làm mới.')),
    h('div', { class: 'row' },
      kind === 'rules' && h('button', { class: 'btn primary sm', type: 'button', onclick: () => copyRules(file) }, `Sao chép ${file}`),
      h('a', { class: 'btn ghost sm', href: kind === 'auth' ? consoleRulesURL().replace(/\/database.*/, '/authentication/providers') : consoleRulesURL(), target: '_blank', rel: 'noopener' }, 'Mở Firebase Console')),
  );
  b.hidden = false;
}
function fatal(e, where) {
  console.error(e);
  const denied = e instanceof HttpError && (e.status === 401 || e.status === 403);
  if (where === 'auth') { setConn('err', 'Chưa đăng nhập'); showBanner('auth'); }
  else if (denied) { setConn('err', 'Rules đang chặn'); showBanner('rules'); }
  else setConn('err', navigator.onLine === false ? 'Mất mạng' : 'Lỗi kết nối');
  $('#count').textContent = explain(e);
}

/* ---------- bản đồ mảnh (hình ảnh đặc trưng của trang) ---------- */
const mapEl = $('#map');
let cells = [];  // ô đang hiển thị
let st = [];     // trạng thái từng mảnh
let tally = [];  // mỗi ô: số mảnh và số mảnh ok/act/err
let group = 1;   // file rất lớn: nhiều mảnh gộp vào một ô (tối đa 512 ô)
let active = 0;
function drawMap(n) {
  const real = n > 0;
  group = Math.max(1, Math.ceil(n / 512));
  const shown = real ? Math.ceil(n / group) : 0;
  const cols = real ? Math.max(8, Math.ceil(Math.sqrt((shown * 16) / 9))) : 16;
  const rows = real ? Math.max(Math.ceil(shown / cols), 5) : 9;
  mapEl.style.setProperty('--cols', cols);
  const all = Array.from({ length: cols * rows }, (_, i) => {
    const c = document.createElement('i');
    if (real && i >= shown) c.dataset.s = 'ghost';
    return c;
  });
  mapEl.replaceChildren(...all);
  cells = all.slice(0, shown);
  tally = cells.map((_, k) => ({ n: Math.min(group, n - k * group), ok: 0, act: 0, err: 0 }));
  st = new Array(n).fill('');
  active = 0;
}
function setCell(i, s) {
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

let frame = 0;
let latest = null;
function paint(v) {
  latest = v;
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    $('#s-pct').textContent = latest.pct;
    $('#s-speed').textContent = latest.speed;
    $('#s-eta').textContent = latest.eta;
    $('#s-thr').textContent = String(latest.threads);
  });
}
const idle = () => paint({ pct: '0%', speed: '—', eta: '—', threads: 0 });

/* ---------- hàng chờ upload ---------- */
const queue = [];
let busy = false;

function renderActions(it) {
  const acts = it.row.querySelector('.q-actions');
  acts.replaceChildren(
    it.state === 'err' && h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Thử lại ${it.file.name}`, onclick: () => retryItem(it) }, icon('retry')),
    it.state === 'done' && it.meta && h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Chia sẻ ${it.file.name}`, onclick: () => openShare(it.meta) }, icon('share')),
    it.state !== 'done' && h('button', { class: 'icon-btn', type: 'button', 'aria-label': `${it.state === 'err' ? 'Bỏ' : 'Hủy'} ${it.file.name}`, onclick: () => cancelItem(it) }, icon('x')),
  );
}
function setState(it, state, text) {
  it.state = state;
  it.row.dataset.state = state;
  it.status.textContent = text;
  renderActions(it);
}
function makeItem(file) {
  const it = { file, ctl: new AbortController(), state: 'wait' };
  it.bar = h('i');
  it.status = h('span', { class: 'q-status' }, 'Đang chờ');
  it.row = h('li', { class: 'q-item', 'data-state': 'wait' },
    h('div', { class: 'q-top' }, h('span', { class: 'q-name', title: file.name }, file.name), h('span', { class: 'q-size' }, fmtBytes(file.size))),
    h('span', { class: 'bar' }, it.bar),
    h('div', { class: 'q-bottom' }, it.status, h('div', { class: 'q-actions' })));
  renderActions(it);
  return it;
}
function enqueue(fileList) {
  const files = Array.from(fileList).filter((f) => f.name);
  if (!files.length) return;
  for (const f of files) {
    const it = makeItem(f);
    queue.push(it);
    $('#queue').append(it.row);
  }
  pump();
}
function dropItem(it) {
  queue.splice(queue.indexOf(it), 1);
  it.row.remove();
}
function cancelItem(it) {
  if (it.state === 'run') it.ctl.abort();
  else dropItem(it);
}
function retryItem(it) {
  it.ctl = new AbortController();
  it.bar.style.transform = 'scaleX(0)';
  setState(it, 'wait', 'Đang chờ');
  pump();
}
async function pump() {
  if (busy) return;
  busy = true;
  for (let it; (it = queue.find((q) => q.state === 'wait'));) await runUpload(it);
  busy = false;
}

async function runUpload(it) {
  setState(it, 'run', 'Đang chuẩn bị…');
  const m = meter();
  let lastQuarter = 0;
  const show = (done, all) => {
    m.push(done);
    const rate = m.rate();
    const pct = Math.floor((done / all) * 100);
    it.bar.style.transform = `scaleX(${done / all})`;
    it.status.textContent = `${pct}%${rate ? ` · ${fmtSpeed(rate)}` : ''}`;
    paint({ pct: `${pct}%`, speed: rate ? fmtSpeed(rate) : '—', eta: rate ? fmtDuration((all - done) / rate) : '—', threads: active });
    const q = Math.floor(pct / 25);
    if (q > lastQuarter) { lastQuarter = q; announce(`${it.file.name}: ${pct}%`); }
  };
  try {
    const meta = await store.upload(it.file, {
      signal: it.ctl.signal,
      onMeta: ({ total, have }) => { drawMap(total); have.forEach((i) => setCell(i, 'ok')); },
      onChunk: setCell,
      onBytes: show,
    });
    it.bar.style.transform = 'scaleX(1)';
    it.meta = meta;
    setState(it, 'done', meta.deduped ? 'Đã có sẵn trong kho' : 'Đã tải lên');
    paint({ pct: '100%', speed: '—', eta: '—', threads: 0 });
    toast(meta.deduped ? `“${meta.name}” đã có sẵn trong kho.` : `Đã tải lên “${meta.name}”.`);
    await loadLib(false, meta.id);
    setTimeout(() => queue.includes(it) && dropItem(it), 6000);
  } catch (e) {
    if (e.name === 'AbortError') {
      dropItem(it);
      drawMap(0);
      idle();
      return;
    }
    console.error(e);
    setState(it, 'err', explain(e));
    if (e instanceof HttpError && (e.status === 401 || e.status === 403)) showBanner(CONFIG.apiKey ? 'auth' : 'rules');
    toast(`Không tải lên được “${it.file.name}”. ${explain(e)}`, 'err');
    idle();
  }
}

/* ---------- kho file ---------- */
let files = [];
const norm = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();
const ext = (n) => (/\.([a-z0-9]{1,5})$/i.exec(n)?.[1] || 'file').toLowerCase();
const when = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'medium', timeStyle: 'short' });
const deepLink = (id) => `${location.href.split('#')[0]}#${id}`;

async function loadLib(first = false, highlightId = '') {
  try {
    files = await store.list();
  } catch (e) {
    return fatal(e);
  }
  setConn('ok', 'Đã kết nối');
  $('#banner').hidden = true;
  renderLib(first, highlightId);
  await showShared();
}

function renderLib(first = false, highlightId = '') {
  const q = norm($('#q').value.trim());
  const shown = q ? files.filter((f) => norm(f.name).includes(q)) : files;
  const total = files.reduce((n, f) => n + f.size, 0);
  $('#count').textContent = files.length ? `${files.length} file · ${fmtBytes(total)}` : 'Chưa có file nào.';
  const empty = $('#empty');
  empty.hidden = shown.length > 0;
  empty.textContent = files.length ? 'Không có file nào khớp với từ khóa.' : 'Kho đang trống. Chọn file ở phía trên để bắt đầu.';
  const rows = shown.map(fileRow);
  $('#list').replaceChildren(...rows);
  const g = motion();
  if (g && first && rows.length) g.from(rows, { autoAlpha: 0, y: 10, duration: 0.4, ease: 'power2.out', stagger: { amount: 0.4 } });
  if (highlightId) markRow(highlightId);
}

function markRow(id) {
  const row = $(`.file[data-id="${CSS.escape(id)}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' });
  const g = motion();
  if (g) g.fromTo(row, { backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--cobalt-soft') }, { backgroundColor: 'rgba(0,0,0,0)', duration: 1.6, ease: 'power1.out', clearProps: 'backgroundColor' });
}

/** Người nhận link (#id) thấy ngay một thẻ tải file, không phải tìm trong kho. */
async function showShared() {
  const box = $('#shared');
  const id = location.hash.slice(1);
  if (!/^[0-9a-f]{12,40}$/.test(id)) { box.hidden = true; return; }
  const m = files.find((f) => f.id === id) || (await store.get(id).catch(() => null));
  if (!m) {
    box.replaceChildren(h('p', {}, 'Không tìm thấy file trong link này. Có thể file đã bị xóa.'));
    box.hidden = false;
    return;
  }
  const { btn, box: progress } = downloadControls(m, true);
  box.replaceChildren(
    h('div', { class: 'ext', 'aria-hidden': 'true' }, ext(m.name).slice(0, 4)),
    h('div', { class: 'f-info' },
      h('h2', { id: 'shared-t' }, 'File được chia sẻ với bạn'),
      h('p', { class: 'f-name', title: m.name }, m.name),
      h('p', { class: 'f-meta' }, `${fmtBytes(m.size)} · ${when.format(m.createdAt)}`)),
    h('div', { class: 'f-act' }, btn),
    progress);
  box.hidden = false;
}

/** Nút tải xuống + thanh tiến độ, dùng cho cả kho file lẫn thẻ chia sẻ. */
function downloadControls(m, large = false) {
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
      await downloadFile(m, ctl.signal, (done, all, rate) => {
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

function fileRow(m) {
  const { btn, box } = downloadControls(m);
  return h('li', { class: 'file', 'data-id': m.id },
    h('div', { class: 'ext', 'aria-hidden': 'true' }, ext(m.name).slice(0, 4)),
    h('div', { class: 'f-info' },
      h('p', { class: 'f-name', title: m.name }, m.name),
      h('p', { class: 'f-meta' }, `${fmtBytes(m.size)} · ${when.format(m.createdAt)}`)),
    h('div', { class: 'f-act' },
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => openShare(m) }, icon('share'), 'Chia sẻ'),
      btn,
      store.canDelete(m) && h('button', { class: 'icon-btn danger', type: 'button', 'aria-label': `Xóa ${m.name}`, title: 'Xóa file này', onclick: () => removeFile(m) }, icon('trash'))),
    box);
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    prompt('Sao chép nội dung:', text);
  }
}

const dlg = $('#share');
function openShare(m) {
  const url = deepLink(m.id);
  const e = encodeURIComponent;
  $('#share-name').textContent = `${m.name} · ${fmtBytes(m.size)}`;
  $('#share-link').value = url;
  $('#share-copy').onclick = () => copyText(url, 'Đã sao chép link tải file.');
  $('#sh-fb').href = `https://www.facebook.com/sharer/sharer.php?u=${e(url)}`;
  $('#sh-tg').href = `https://t.me/share/url?url=${e(url)}&text=${e(m.name)}`;
  $('#sh-mail').href = `mailto:?subject=${e(m.name)}&body=${e(`Tải file tại: ${url}`)}`;
  const native = $('#share-native');
  native.hidden = !navigator.share;
  native.onclick = () => navigator.share({ title: m.name, url }).catch(() => {});
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  $('#share-link').select();
}
dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close(); });

async function removeFile(m) {
  if (!confirm(`Xóa “${m.name}” khỏi kho? Link đã chia sẻ sẽ không dùng được nữa và không thể hoàn tác.`)) return;
  try {
    await store.remove(m.id);
    toast(`Đã xóa “${m.name}”.`);
    if (location.hash.slice(1) === m.id) history.replaceState(null, '', location.pathname + location.search);
    await loadLib();
  } catch (e) {
    toast(`Không xóa được. ${explain(e)}`, 'err');
  }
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
async function downloadFile(m, signal, onProgress) {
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

/* ---------- kéo thả ---------- */
let depth = 0;
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; document.body.dataset.drag = ''; } });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; delete document.body.dataset.drag; } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0;
  delete document.body.dataset.drag;
  enqueue(e.dataTransfer.files);
});

/* ---------- mở đầu: ráp các mảnh lại (một cú chuyển động duy nhất) ---------- */
function intro() {
  const g = window.gsap;
  if (!g) return;
  g.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
    g.timeline({ defaults: { ease: 'power3.out' } })
      .from('.map i', { autoAlpha: 0, scale: 0.4, duration: 0.5, stagger: { amount: 0.9, from: 'random' } })
      .from('.stage-copy > *', { autoAlpha: 0, y: 14, duration: 0.5, stagger: 0.08 }, 0.1);
  });
}

/* ---------- khởi động ---------- */
$('#pick').addEventListener('change', (e) => { enqueue(e.target.files); e.target.value = ''; });
$('#q').addEventListener('input', () => renderLib());
addEventListener('hashchange', () => showShared());
$('#refresh').addEventListener('click', () => { setConn('load', 'Đang tải…'); loadLib(); });
addEventListener('online', () => { setConn('load', 'Đang kết nối lại…'); loadLib(); });
addEventListener('offline', () => setConn('err', 'Mất mạng, sẽ tiếp tục khi có lại'));

document.querySelectorAll('[data-cfg]').forEach((el) => {
  const v = { chunk: fmtBytes(CONFIG.chunkSize), threads: String(CONFIG.concurrency) }[el.dataset.cfg];
  if (v) el.textContent = v;
});
drawMap(0);
idle();
intro();
store.init().then(() => loadLib(true)).catch((e) => fatal(e, 'auth'));
