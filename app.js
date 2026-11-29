import { Store, HttpError, fmtBytes, fmtSpeed, fmtDuration } from './core.js';
import { CONFIG } from './config.js';
import { h, icon, toast, explain, meter, ext, when, downloadControls } from './ui.js';

const $ = (s, r = document) => r.querySelector(s);
const store = new Store(CONFIG);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motion = () => (!reduceMotion.matches && window.gsap) || null;

const announce = (msg) => { $('#live').textContent = msg; };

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
/** Link chia sẻ trỏ tới trang d.html: trang riêng chỉ có nút tải. */
const deepLink = (id) => new URL(`d.html#${id}`, location.href).href;

async function loadLib(first = false, highlightId = '') {
  try {
    files = await store.list();
  } catch (e) {
    return fatal(e);
  }
  setConn('ok', 'Đã kết nối');
  $('#banner').hidden = true;
  renderLib(first, highlightId);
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

function fileRow(m) {
  const { btn, box } = downloadControls(store, m);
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
    await loadLib();
  } catch (e) {
    toast(`Không xóa được. ${explain(e)}`, 'err');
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
// Link cũ dạng index.html#id: chuyển sang trang tải xuống.
if (/^#[0-9a-f]{12,40}$/.test(location.hash)) location.replace(`d.html${location.hash}`);
store.init().then(() => loadLib(true)).catch((e) => fatal(e, 'auth'));
