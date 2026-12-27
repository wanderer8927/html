'use strict';
const $ = id => document.getElementById(id);
let db, current = null, frame = null, nonce = '';

const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const files = mode => db.transaction('files', mode).objectStore('files');
const save = rec => req(files('readwrite').put(rec));

async function init() {
  const open = indexedDB.open('html-viewer', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
  db = await req(open);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await render();
}

async function render() {
  const all = (await req(files('readonly').getAll())).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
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
      if (name && name.trim()) { rec.name = name.trim(); await save(rec); render(); }
    });
    btn('삭제', 'sub del', async () => {
      if (!confirm(`"${rec.name}"과(와) 저장된 입력 내용을 삭제할까요?`)) return;
      await req(files('readwrite').delete(rec.id)); render();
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

$('add').onclick = () => $('picker').click();
$('picker').onchange = async e => {
  try {
    for (const f of e.target.files) {
      const html = decode(await f.arrayBuffer());
      const all = await req(files('readonly').getAll());
      const old = all.find(r => r.name === f.name);
      if (old && confirm(`"${f.name}"이(가) 이미 있습니다.\n내용만 새로 바꿀까요? (저장된 입력은 유지)\n취소하면 따로 추가합니다.`)) {
        old.html = html; await save(old);
      } else {
        await save({ name: f.name, html, store: {} });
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

function build(rec) {
  const json = v => JSON.stringify(v).replace(/</g, '\\u003c');
  const script = `<script>(${shim})(${json(rec.store)},${json(nonce)})<\/script>`;
  const doctype = rec.html.match(/^\s*(<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i);
  const at = doctype ? doctype[0].length : 0;
  return rec.html.slice(0, at) + script + rec.html.slice(at);
}

function run(rec) {
  current = rec;
  nonce = Math.random().toString(36).slice(2);
  frame = document.createElement('iframe');
  // allow-same-origin을 주지 않아, 연 파일이 뷰어의 목록에 접근할 수 없음
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups allow-downloads');
  frame.srcdoc = build(rec);
  $('title').textContent = rec.name;
  $('stage').replaceChildren(frame);
  $('home').hidden = true;
  $('view').hidden = false;
}

addEventListener('message', e => {
  if (!current || !frame || e.source !== frame.contentWindow) return;
  if (!e.data || e.data.key !== nonce) return;
  current.store = e.data.data;
  save(current).catch(() => alert('입력 내용을 저장하지 못했습니다. 저장 공간을 확인해 주세요.'));
});

$('back').onclick = () => {
  $('stage').replaceChildren();
  current = frame = null;
  $('view').hidden = true;
  $('home').hidden = false;
};
$('reload').onclick = () => run(current);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => { $('status').textContent = '오프라인 사용 준비 완료'; })
    .catch(() => { $('status').textContent = '오프라인 준비 실패: 인터넷 연결 후 다시 열어 주세요.'; });
}
init().catch(err => alert('앱을 시작하지 못했습니다: ' + err.message));
