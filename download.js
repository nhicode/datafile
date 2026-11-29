// Trang tải xuống: chỉ tên file, dung lượng và nút Tải xuống.
import { Store, fmtBytes } from './core.js';
import { CONFIG } from './config.js';
import { h, ext, kind, exactBytes, explain, downloadControls, registerSW } from './ui.js';

const store = new Store(CONFIG);
const card = document.getElementById('card');
const say = (text) => card.replaceChildren(h('p', {}, text));

async function show() {
  const id = location.hash.slice(1);
  if (!/^[0-9a-f]{12,40}$/.test(id)) return say('Link tải file không hợp lệ.');
  try {
    await store.init();
    const m = await store.get(id);
    if (!m) return say('Không tìm thấy file. Có thể file đã bị xóa.');
    document.title = `${m.name} – Tải về`;
    const { btn, box } = downloadControls(store, m, true);
    card.replaceChildren(
      h('div', { class: 'get-head' },
        h('div', { class: 'ext', 'data-k': kind(m.name), 'aria-hidden': 'true' }, ext(m.name).slice(0, 4)),
        h('h1', { class: 'get-name' }, m.name)),
      h('p', { class: 'get-meta' }, h('span', {}, fmtBytes(m.size)), h('span', {}, exactBytes(m.size))),
      h('div', { class: 'plate' }, box, btn));
  } catch (e) {
    console.error(e);
    say(explain(e));
  }
}
addEventListener('hashchange', show);
show();
registerSW();
