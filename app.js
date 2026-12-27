'use strict';
const $ = id => document.getElementById(id);
let db, current = null;
const tabs = new Map(); // id → { rec, frame, nonce }

const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const files = mode => db.transaction('files', mode).objectStore('files');
const save = rec => req(files('readwrite').put(rec));
// 탭에 열린 파일은 같은 객체를 써야 입력 내용이 옛것으로 덮이지 않음
const load = async () => (await req(files('readonly').getAll())).map(r => tabs.has(r.id) ? tabs.get(r.id).rec : r);

async function init() {
  const open = indexedDB.open('html-viewer', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
  db = await req(open);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await renameIndexFiles();
  await render();
}

async function render() {
  const all = (await load()).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  $('empty').hidden = all.length > 0;
  $('list').replaceChildren(...all.map(rec => {
    const li = document.createElement('li');
    const btn = (text, cls, fn) => {
      const b = document.createElement('button');
      b.textContent = text; b.className = cls; b.onclick = fn; li.append(b);
    };
    btn(rec.name, 'name', () => run(rec));
    btn('이름 변경', 'sub', async () => {
      const name = prompt('새 이름', rec.name);
      if (name && name.trim()) { rec.name = name.trim(); await save(rec); drawTabs(); render(); }
    });
    btn('삭제', 'sub del', async () => {
      if (!confirm(`"${rec.name}"과(와) 저장된 입력 내용을 삭제할까요?`)) return;
      closeTab(rec.id); await req(files('readwrite').delete(rec.id)); render();
    });
    return li;
  }));
}

// 한글 옛 파일(EUC-KR)도 깨지지 않게 읽기
function decode(buf) {
  const head = new TextDecoder('latin1').decode(buf.slice(0, 2048));
  const m = head.match(/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i);
  try { return new TextDecoder(m ? m[1] : 'utf-8').decode(buf); }
  catch { return new TextDecoder().decode(buf); }
}

// GitHub 등에서 받은 index.html은 파일 이름 대신 <title>로 구분
const isIndex = n => /^index([ _-]*\(?\d+\)?)?\.html?$/i.test(n);
const titleOf = html => new DOMParser().parseFromString(html, 'text/html').title.trim();
function unique(name, all) {
  let out = name;
  for (let n = 2; all.some(r => r.name === out); n++) out = `${name} ${n}`;
  return out;
}

// 이미 index.html로 저장된 항목의 이름 바꾸기 (입력 내용은 그대로)
async function renameIndexFiles() {
  const all = await load();
  for (const rec of all) {
    const title = isIndex(rec.name) && titleOf(rec.html);
    if (!title) continue;
    rec.fileName = rec.name;
    rec.name = unique(title, all);
    await save(rec);
  }
}

$('add').onclick = () => $('picker').click();
$('picker').onchange = async e => {
  try {
    for (const f of e.target.files) {
      const html = decode(await f.arrayBuffer());
      const all = await load();
      const index = isIndex(f.name);
      const title = index ? titleOf(html) : '';
      const old = all.find(index
        ? r => r.html === html || (title && isIndex(r.fileName || 'index.html') && titleOf(r.html) === title)
        : r => (r.fileName || r.name) === f.name);
      if (old && confirm(`"${old.name}"이(가) 이미 있습니다.\n내용만 새로 바꿀까요? (저장된 입력은 유지)\n취소하면 따로 추가합니다.`)) {
        old.html = html; await save(old);
        if (tabs.has(old.id)) mount(tabs.get(old.id));
      } else {
        let name = f.name;
        if (index) name = title || (prompt('제목이 없는 index.html입니다. 목록에 표시할 이름:', '') || '').trim() || f.name;
        await save({ name: unique(name, all), fileName: f.name, html, store: {} });
      }
    }
  } catch (err) {
    alert('파일을 저장하지 못했습니다: ' + err.message);
  }
  e.target.value = '';
  render();
};

// 열린 파일 안에서 실행되는 코드: 파일별 저장 공간을 흉내 냄
function shim(initial, key) {
  const post = data => parent.postMessage({ key, data }, '*');
  const make = (start, persist) => {
    const data = Object.assign(Object.create(null), start);
    const changed = () => { if (persist) post(Object.assign({}, data)); };
    const api = {
      getItem: k => (k in data ? data[k] : null),
      setItem: (k, v) => { data[k] = String(v); changed(); },
      removeItem: k => { delete data[k]; changed(); },
      clear: () => { for (const k in data) delete data[k]; changed(); },
      key: i => { const k = Object.keys(data)[i]; return k === undefined ? null : k; }
    };
    return new Proxy(api, {
      get: (t, p) => p === 'length' ? Object.keys(data).length : p in t ? t[p] : data[p],
      set: (t, p, v) => { t.setItem(p, v); return true; },
      has: (t, p) => p in t || p in data,
      deleteProperty: (t, p) => { t.removeItem(p); return true; },
      ownKeys: () => Object.keys(data),
      getOwnPropertyDescriptor: (t, p) => p in data
        ? { value: data[p], writable: true, enumerable: true, configurable: true } : undefined
    });
  };
  Object.defineProperty(window, 'localStorage', { value: make(initial, true), configurable: true });
  Object.defineProperty(window, 'sessionStorage', { value: make({}, false), configurable: true });
  // 페이지 안 이동(#) 링크
  addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented) return;
    e.preventDefault();
    const id = decodeURIComponent(a.getAttribute('href').slice(1));
    const el = id && (document.getElementById(id) || document.getElementsByName(id)[0]);
    if (el) el.scrollIntoView(); else scrollTo(0, 0);
  });
}

function build(rec, nonce) {
  const json = v => JSON.stringify(v).replace(/</g, '\\u003c');
  const script = `<script>(${shim})(${json(rec.store)},${json(nonce)})<\/script>`;
  const doctype = rec.html.match(/^\s*(<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i);
  const at = doctype ? doctype[0].length : 0;
  return rec.html.slice(0, at) + script + rec.html.slice(at);
}

// 탭의 화면을 (다시) 만들기
function mount(tab) {
  tab.nonce = Math.random().toString(36).slice(2);
  const frame = document.createElement('iframe');
  // allow-same-origin을 주지 않아, 연 파일이 뷰어의 목록에 접근할 수 없음
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups allow-downloads');
  frame.srcdoc = build(tab.rec, tab.nonce);
  if (tab.frame) tab.frame.replaceWith(frame); else $('stage').append(frame);
  tab.frame = frame;
  show();
}

function show() {
  for (const [id, t] of tabs) t.frame.classList.toggle('on', id === current);
  drawTabs();
}

function drawTabs() {
  $('tabs').replaceChildren(...[...tabs].map(([id, t]) => {
    const el = document.createElement('div');
    el.className = id === current ? 'tab on' : 'tab';
    const name = document.createElement('button');
    name.textContent = t.rec.name;
    name.onclick = () => { current = id; show(); };
    const x = document.createElement('button');
    x.textContent = '×';
    x.setAttribute('aria-label', t.rec.name + ' 탭 닫기');
    x.onclick = () => { closeTab(id); if (!tabs.size) home(true); };
    el.append(name, x);
    return el;
  }));
  const on = $('tabs').querySelector('.on');
  if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function closeTab(id) {
  const tab = tabs.get(id);
  if (!tab) return;
  const ids = [...tabs.keys()];
  const at = ids.indexOf(id);
  tab.frame.remove();
  tabs.delete(id);
  if (current === id) current = ids[at + 1] ?? ids[at - 1] ?? null;
  show();
}

function home(yes) {
  $('view').hidden = yes;
  $('home').hidden = !yes;
}

function run(rec) {
  home(false);
  current = rec.id;
  if (tabs.has(rec.id)) return show();
  const tab = { rec };
  tabs.set(rec.id, tab);
  mount(tab);
}

addEventListener('message', e => {
  const tab = [...tabs.values()].find(t => e.source === t.frame.contentWindow);
  if (!tab || !e.data || e.data.key !== tab.nonce) return;
  tab.rec.store = e.data.data;
  save(tab.rec).catch(() => alert('입력 내용을 저장하지 못했습니다. 저장 공간을 확인해 주세요.'));
});

$('back').onclick = () => home(true);
$('reload').onclick = () => { if (tabs.has(current)) mount(tabs.get(current)); };

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => { $('status').textContent = '오프라인 사용 준비 완료'; })
    .catch(() => { $('status').textContent = '오프라인 준비 실패: 인터넷 연결 후 다시 열어 주세요.'; });
}
init().catch(err => alert('앱을 시작하지 못했습니다: ' + err.message));
