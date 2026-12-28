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
  const open = indexedDB.open('html-viewer', 2);
  open.onupgradeneeded = () => {
    const d = open.result;
    if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id', autoIncrement: true });
    if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
  };
  open.onblocked = () => alert('다른 탭에 열린 뷰어를 닫고 다시 열어 주세요.');
  db = await req(open);
  db.onversionchange = () => db.close();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  await renameIndexFiles();
  await loadNotes();
  await render();
}

// ── 아이콘 ──
// html 안의 파비콘(data: 또는 https 주소)을 찾아 저장. 상대 경로는 파일 하나로는 읽을 수 없음
async function findIcon(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const links = [...doc.querySelectorAll('link[rel~="icon" i], link[rel="apple-touch-icon" i]')];
  const href = links.map(l => (l.getAttribute('href') || '').trim()).find(h => /^(data:image\/|https:\/\/)/i.test(h));
  if (!href) return '';
  if (href.startsWith('data:')) return href;
  try { // 온라인이면 받아서 오프라인에서도 보이게 함
    const res = await fetch(href, { signal: AbortSignal.timeout(4000) });
    const blob = await res.blob();
    if (!res.ok || !blob.type.startsWith('image/')) return href;
    return await new Promise(ok => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  } catch { return href; }
}

function iconEl(rec) {
  const el = document.createElement('span');
  el.className = 'ico';
  const letter = () => {
    el.textContent = rec.emoji || [...rec.name.trim()][0] || '?';
    let h = 0; for (const c of rec.name) h = (h * 31 + c.codePointAt(0)) % 360;
    el.style.background = rec.emoji ? 'var(--bg)' : `hsl(${h} 55% 48%)`;
  };
  if (rec.icon && !rec.emoji) {
    const img = document.createElement('img');
    img.alt = ''; img.src = rec.icon;
    img.onerror = () => { img.remove(); letter(); };
    el.append(img);
  } else letter();
  return el;
}

// 파비콘이 별도 파일인 경우: html에 적힌 경로들
function iconPaths(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.querySelectorAll('link[rel~="icon" i], link[rel="apple-touch-icon" i]')]
    .map(l => (l.getAttribute('href') || '').trim().split(/[?#]/)[0])
    .filter(h => h && !/^([a-z]+:|\/\/)/i.test(h));
}

async function imageData(blob) {
  try { return await shrink(blob); }
  catch { // svg처럼 줄일 수 없는 그림은 그대로 저장
    return await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  }
}

// GitHub 저장소에 있는 파비콘 가져오기 (인터넷 필요)
async function githubIcon(rec, input) {
  const m = input.trim().match(/^(?:https?:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i)
    || input.trim().match(/^https?:\/\/([\w-]+)\.github\.io\/([\w.-]+)/i);
  if (!m) throw new Error('"아이디/저장소" 형식으로 입력해 주세요.');
  const base = `https://raw.githubusercontent.com/${m[1]}/${m[2]}/HEAD/`;
  for (const path of [...iconPaths(rec.html), 'apple-touch-icon.png', 'icon.png', 'favicon.png', 'favicon.ico']) {
    const url = new URL(path.replace(/^\//, ''), base);
    if (!url.href.startsWith(base)) continue;
    const res = await fetch(url);
    if (!res.ok) continue;
    let blob = await res.blob();
    if (/\.svg$/i.test(url.pathname)) blob = new Blob([blob], { type: 'image/svg+xml' });
    rec.icon = await imageData(blob);
    rec.repo = `${m[1]}/${m[2]}`;
    return;
  }
  throw new Error('저장소에서 파비콘을 찾지 못했습니다.');
}

// ── 홈 화면 ──
// 화면에는 확장자 없이 표시
const label = rec => rec.name.replace(/\.html?$/i, '') || rec.name;
async function render() {
  const all = await load();
  for (const r of all) if (r.icon === undefined) { r.icon = await findIcon(r.html); await save(r); }
  const q = $('search').value.trim().toLowerCase();
  const byName = (a, b) => a.name.localeCompare(b.name, 'ko');
  const recent = $('sort').value === 'recent';
  const manual = $('sort').value === 'manual';
  const shown = all.filter(r => r.name.toLowerCase().includes(q))
    .sort(manual
      ? (a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || byName(a, b)
      : (a, b) => !!b.fav - !!a.fav || (recent && (b.opened || 0) - (a.opened || 0)) || byName(a, b));
  $('empty').hidden = shown.length > 0;
  $('empty').textContent = all.length ? '검색 결과가 없습니다.' : '"파일 열기"를 눌러 .html 파일을 추가하세요.';
  $('list').replaceChildren(...shown.map(rec => {
    const li = document.createElement('li');
    li.dataset.id = rec.id;
    const open = document.createElement('button');
    open.className = 'open';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = (rec.fav ? '★ ' : '') + label(rec);
    open.append(iconEl(rec), name);
    open.onclick = () => run(rec);
    li.append(open);
    return li;
  }));
}

function menu(rec) {
  const box = $('menu');
  $('menuTitle').textContent = rec.name;
  const item = (text, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = text; b.className = cls || 'sub';
    b.onclick = async () => { box.close(); await fn(); };
    return b;
  };
  const done = async () => { await save(rec); drawTabs(); await render(); };
  $('menuItems').replaceChildren(
    item(rec.fav ? '즐겨찾기 해제' : '즐겨찾기', () => { rec.fav = !rec.fav; return done(); }),
    item('이름 변경', () => {
      const name = (prompt('새 이름', rec.name) || '').trim();
      if (name) { rec.name = name; renameNotes(rec); return done(); }
    }),
    item('아이콘: GitHub에서 가져오기', async () => {
      const input = prompt('저장소 (아이디/저장소)', rec.repo || '');
      if (!input) return;
      try {
        await githubIcon(rec, input);
        rec.emoji = ''; rec.customIcon = true; await done();
      } catch (err) {
        alert(err instanceof TypeError ? '인터넷 연결을 확인해 주세요.' : err.message);
      }
    }),
    item('아이콘: 그림 고르기', () => pick($('iconPicker'), async f => {
      rec.icon = await shrink(f); rec.emoji = ''; rec.customIcon = true; await done();
    })),
    item('아이콘: 이모지 입력', () => {
      const v = prompt('이모지 한 글자 (비우면 원래 아이콘)', rec.emoji || '');
      if (v === null) return;
      rec.emoji = [...new Intl.Segmenter().segment(v.trim())][0]?.segment || '';
      if (!rec.emoji) { rec.customIcon = false; rec.icon = undefined; }
      return done();
    }),
    item('파일 교체 (입력 내용 유지)', () => pick($('replacePicker'), async f => {
      rec.html = decode(await f.arrayBuffer());
      if (!rec.customIcon) rec.icon = await findIcon(rec.html);
      await done();
      if (tabs.has(rec.id)) mount(tabs.get(rec.id));
      alert('파일을 교체했습니다.');
    })),
    item('삭제', async () => {
      if (!confirm(`"${rec.name}"과(와) 저장된 입력 내용을 삭제할까요?\n수정 노트는 남습니다.`)) return;
      closeTab(rec.id); await req(files('readwrite').delete(rec.id)); await detachNotes(rec.id); await render();
    }, 'sub del'),
    item('닫기', () => {})
  );
  box.showModal();
}

function pick(input, fn) {
  input.value = '';
  input.onchange = async () => {
    const f = input.files[0];
    if (!f) return;
    try { await fn(f); } catch (err) { alert('처리하지 못했습니다: ' + err.message); }
  };
  input.click();
}

async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const side = Math.min(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 128, 128);
  return c.toDataURL('image/png');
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
    const picked = [...e.target.files];
    const images = picked.filter(f => /^image\//.test(f.type) || /\.(png|jpe?g|svg|ico|webp|gif)$/i.test(f.name));
    const pages = picked.filter(f => !images.includes(f));
    const iconFor = async html => {
      const wanted = iconPaths(html).map(p => p.split('/').pop().toLowerCase());
      const match = images.find(i => wanted.includes(i.name.toLowerCase()))
        || (pages.length === 1 && images.length === 1 ? images[0] : null);
      return match ? imageData(match) : '';
    };
    if (images.length && !pages.length) alert('아이콘 그림은 html 파일과 함께 골라 주세요.');
    for (const f of pages) {
      const html = decode(await f.arrayBuffer());
      const all = await load();
      const index = isIndex(f.name);
      const title = index ? titleOf(html) : '';
      const old = all.find(index
        ? r => r.html === html || (title && isIndex(r.fileName || 'index.html') && titleOf(r.html) === title)
        : r => (r.fileName || r.name) === f.name);
      if (old && confirm(`"${old.name}"이(가) 이미 있습니다.\n내용만 새로 바꿀까요? (저장된 입력은 유지)\n취소하면 따로 추가합니다.`)) {
        old.html = html;
        const own = await iconFor(html);
        if (own) { old.icon = own; old.emoji = ''; old.customIcon = true; }
        else if (!old.customIcon) old.icon = await findIcon(html);
        await save(old);
        if (tabs.has(old.id)) mount(tabs.get(old.id));
      } else {
        let name = f.name;
        if (index) name = title || (prompt('제목이 없는 index.html입니다. 목록에 표시할 이름:', '') || '').trim() || f.name;
        const rec = { name: unique(name, all), fileName: f.name, html, store: {} };
        const own = await iconFor(html);
        rec.icon = own || await findIcon(html);
        if (own) rec.customIcon = true;
        await save(rec);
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
  frame.setAttribute('allow', 'clipboard-write'); // 앱 안의 복사 버튼
  frame.srcdoc = build(tab.rec, tab.nonce);
  if (tab.frame) tab.frame.replaceWith(frame); else $('stage').append(frame);
  tab.frame = frame;
  show();
}

function show() {
  for (const [id, t] of tabs) t.frame.classList.toggle('on', id === current);
  drawTabs();
  if (!$('panel').hidden) openNotes(current);
}

function drawTabs() {
  $('tabs').replaceChildren(...[...tabs].map(([id, t]) => {
    const el = document.createElement('div');
    el.className = id === current ? 'tab on' : 'tab';
    el.dataset.id = id;
    const name = document.createElement('button');
    name.append(iconEl(t.rec), label(t.rec));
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
  $('panel').hidden = true;
  if (yes) render();
  $('view').hidden = yes;
  $('home').hidden = !yes;
}

function run(rec) {
  home(false);
  rec.opened = Date.now();
  save(rec);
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
// ── 길게 눌러 끌어서 순서 바꾸기 ──
function sortable(box, selector, canDrag, onDone, onHold) {
  let item = null, timer = 0, dragging = false, moved = false, x = 0, y = 0;
  const end = async () => {
    clearTimeout(timer);
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', end);
    removeEventListener('pointercancel', end);
    if (!dragging) { item = null; return; }
    dragging = false;
    const held = item;
    item.classList.remove('drag');
    item = null;
    // 끌기 직후의 클릭은 무시
    const stop = e => { e.stopPropagation(); e.preventDefault(); };
    addEventListener('click', stop, true);
    setTimeout(() => removeEventListener('click', stop, true), 50);
    if (!moved) onHold?.(Number(held.dataset.id));
    else await onDone([...box.querySelectorAll(selector)].map(el => Number(el.dataset.id)));
  };
  const move = e => {
    if (!dragging) {
      if (Math.hypot(e.clientX - x, e.clientY - y) > 8) end(); // 스크롤하려는 손짓
      return;
    }
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(selector);
    if (!over || over === item || !box.contains(over)) return;
    const after = item.compareDocumentPosition(over) & Node.DOCUMENT_POSITION_FOLLOWING;
    box.insertBefore(item, after ? over.nextSibling : over);
    moved = true;
  };
  box.addEventListener('pointerdown', e => {
    const hit = e.target.closest(selector);
    if (!hit || e.button !== 0 || item || !canDrag()) return;
    item = hit; x = e.clientX; y = e.clientY; moved = false;
    timer = setTimeout(() => { dragging = true; item.classList.add('drag'); }, 350);
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });
  box.addEventListener('touchmove', e => { if (dragging) e.preventDefault(); }, { passive: false });
  box.addEventListener('contextmenu', e => {
    e.preventDefault();
    const hit = e.target.closest(selector);
    if (hit && !item && e.button === 2) onHold?.(Number(hit.dataset.id)); // 마우스 오른쪽 클릭
  });
}

sortable($('list'), 'li', () => !$('search').value.trim(), async ids => {
  const all = await load();
  for (const rec of all) { rec.order = ids.indexOf(rec.id); await save(rec); }
  $('sort').value = 'manual';
  $('sort').onchange();
}, async id => {
  const rec = (await load()).find(r => r.id === id);
  if (rec) menu(rec);
});
sortable($('tabs'), '.tab', () => tabs.size > 1, ids => {
  const next = ids.map(id => [id, tabs.get(id)]);
  tabs.clear(); // 화면(iframe)은 옮기지 않으므로 보던 상태가 유지됨
  for (const [id, t] of next) tabs.set(id, t);
  drawTabs();
});

$('search').oninput = () => render();
$('sort').onchange = () => { try { localStorage.setItem('hv-sort', $('sort').value); } catch {} render(); };
try { $('sort').value = localStorage.getItem('hv-sort') || 'manual'; } catch {}
init().catch(err => alert('앱을 시작하지 못했습니다: ' + err.message));
