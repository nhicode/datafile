// mine.js: mục "File của bạn" + xóa file đã tải lên (dùng Store.remove và mã xóa lưu trong trình duyệt này).
import { Store, fmtBytes } from './core.js';
import { CONFIG } from './config.js';
import { h, icon, toast, explain, ext, kind, when, exactBytes } from './ui.js';

const $ = (s) => document.querySelector(s);
const sec = $('#mine'), list = $('#mine-list'), count = $('#mine-count');
const dlg = $('#del'), delName = $('#del-name'), delOk = $('#del-ok'), delMsg = $('#del-msg');
const store = new Store(CONFIG);
const metas = new Map();
let target = null, busy = false, sig = '';

const stored = () => { try { return JSON.parse(localStorage.getItem('manh.keys') || '{}'); } catch { return {}; } };

async function refresh(force = false) {
  if (busy) return;
  store.keys = stored(); // app.js có thể vừa thêm mã xóa của file mới tải lên
  const ids = Object.keys(store.keys);
  const s = ids.join();
  const pending = [...metas].some(([, m]) => m.status !== 'ready');
  if (!force && s === sig && !pending) return;
  sig = s;
  for (const id of metas.keys()) if (!ids.includes(id)) metas.delete(id);
  let gone = false;
  await Promise.all(ids.filter((id) => force || !metas.has(id) || metas.get(id).status !== 'ready').map(async (id) => {
    try {
      const m = await store.get(id);
      if (m) metas.set(id, m);
      else { delete store.keys[id]; metas.delete(id); gone = true; } // file đã bị xóa nơi khác
    } catch { /* lỗi mạng: giữ nguyên, thử lại lần sau */ }
  }));
  if (gone) store._saveKeys();
  render();
}

function render() {
  const rows = [...metas].sort((a, b) => b[1].createdAt - a[1].createdAt);
  sec.hidden = !rows.length;
  count.textContent = `${rows.length} file tải lên từ trình duyệt này`;
  list.replaceChildren(...rows.map(([id, m]) => h('li', { class: 'file' },
    h('div', { class: 'ext', 'data-k': kind(m.name), 'aria-hidden': 'true' }, ext(m.name).slice(0, 4)),
    h('div', { class: 'f-info' },
      h('p', { class: 'f-name', title: m.name }, m.name),
      h('p', { class: 'f-meta' },
        h('span', { title: exactBytes(m.size) }, fmtBytes(m.size)),
        h('span', {}, when.format(m.createdAt)),
        m.status !== 'ready' && h('span', {}, 'Đang tải lên'))),
    h('div', { class: 'f-act' },
      h('button', { class: 'icon-btn danger', type: 'button', title: 'Xóa', 'aria-label': `Xóa ${m.name}`, onclick: () => ask(id, m) }, icon('trash'))))));
}

function ask(id, m) {
  target = { id, m };
  delName.textContent = m.name;
  delMsg.textContent = m.status === 'ready' ? '' : 'File này chưa tải lên xong; xóa sẽ dừng việc tải lên.';
  dlg.showModal();
}

delOk.addEventListener('click', async () => {
  if (!target || busy) return;
  const { id, m } = target;
  busy = true;
  delOk.disabled = true;
  delOk.textContent = 'Đang xóa…';
  try {
    store.keys = stored();
    await store.remove(id);
    metas.delete(id);
    sig = Object.keys(store.keys).join();
    dlg.close();
    toast(`Đã xóa “${m.name}”.`);
    $('#refresh')?.click(); // làm mới Kho file ở trên
  } catch (e) {
    console.error(e);
    delMsg.textContent = explain(e);
  } finally {
    busy = false;
    delOk.disabled = false;
    delOk.textContent = 'Xóa vĩnh viễn';
    render();
  }
});

(async () => {
  try { await store.init(); } catch (e) { console.error(e); }
  await refresh(true);
  setInterval(() => { if (!document.hidden) refresh(); }, 3000);
  addEventListener('focus', () => refresh(true));
})();
