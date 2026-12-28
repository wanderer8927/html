'use strict';
// ── 숨김 터미널: 검색창에 sudo → 분할 화면, 뷰어의 앱을 폴더·파일처럼 다룸 ──
const loadDirs = async () => (await req(meta('readonly').get('dirs'))) || []; // 터미널에서 다룬 폴더 (비어도 유지)
const saveDirs = list => req(meta('readwrite').put(list, 'dirs'));
const shellName = s => s.normalize('NFC').replace(/\//g, '∕');
// 겹치는 이름은 "이름 2.html"처럼
function freeName(name, taken) {
  const m = name.match(/^(.*?)(\.html?)?$/i);
  let out = name;
  for (let n = 2; taken.has(out); n++) out = `${m[1]} ${n}${m[2] || ''}`;
  return out;
}

async function snapshot() {
  const all = (await load()).filter(r => !r.terminal).sort(byOrder);
  const pinned = await loadDirs();
  const groups = new Map(pinned.map(d => [d.id, { id: d.id, name: d.name, recs: [] }]));
  const counts = new Map();
  for (const r of all) if (r.folder) counts.set(r.folder, (counts.get(r.folder) || 0) + 1);
  const root = [];
  for (const r of all) {
    if (r.folder && !groups.has(r.folder) && counts.get(r.folder) > 1) groups.set(r.folder, { id: r.folder, name: r.folderName || '폴더', recs: [] });
    const g = groups.get(r.folder);
    if (g) { g.recs.push(r); g.name = r.folderName || g.name; } else root.push(r);
  }
  const taken = new Set();
  const app = r => { const name = freeName(shellName(r.name), taken); taken.add(name); return { id: r.id, name, html: r.html }; };
  const rootApps = root.map(app);
  const dirs = [...groups.values()].map(g => {
    const name = freeName(shellName(g.name), taken); taken.add(name);
    return { id: g.id, name, apps: g.recs.map(app) };
  });
  return { root: rootApps, dirs };
}

// 터미널이 보낸 "바뀐 뒤의 모습"을 저장. 빠진 앱은 지우지 않고 휴지통으로
async function applyTree(want) {
  const before = await snapshot();
  const shown = new Map([...before.root, ...before.dirs.flatMap(d => d.apps)].map(a => [a.id, a.name]));
  const all = await load();
  const byId = new Map(all.filter(r => shown.has(r.id)).map(r => [r.id, r]));
  const oldDirs = await loadDirs();
  const dirs = want.dirs.map(d => {
    const known = before.dirs.find(x => x.id === d.id);
    return { id: known ? d.id : uid(), name: String(d.name), apps: d.apps, order: oldDirs.find(x => x.id === d.id)?.order };
  });
  const items = [...want.root.map(a => [a, null]), ...dirs.flatMap(d => d.apps.map(a => [a, d]))];
  const kept = items.filter(([a]) => byId.has(a.id));
  const taken = new Set(kept.filter(([a]) => a.name === shown.get(a.id)).map(([a]) => byId.get(a.id).name));
  const notes = [];
  const rename = name => {
    const out = freeName(name, taken); taken.add(out);
    if (out !== name) notes.push(`이름이 겹쳐서 "${out}"(으)로 저장했어`);
    return out;
  };
  const place = (rec, d) => {
    if (d) { rec.folder = d.id; rec.folderName = d.name; }
    else { delete rec.folder; delete rec.folderName; }
  };
  for (const [a, d] of kept) {
    const rec = byId.get(a.id);
    const was = JSON.stringify([rec.name, rec.folder, rec.folderName]);
    if (a.name !== shown.get(a.id)) { rec.name = rename(a.name); renameNotes(rec); }
    place(rec, d);
    if (JSON.stringify([rec.name, rec.folder, rec.folderName]) !== was) await save(rec);
  }
  for (const [a, d] of items) {
    if (byId.has(a.id) || !byId.has(a.src)) continue;
    const src = byId.get(a.src);
    const rec = { ...src, name: rename(a.name), store: { ...src.store }, fav: false };
    delete rec.id; delete rec.trashed;
    place(rec, d);
    const id = await save(rec);
    const s = appFiles('readonly'), k = s.getAllKeys(filesOf(src.id)), v = s.getAll(filesOf(src.id));
    await new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onabort = () => no(s.transaction.error); });
    for (let i = 0; i < k.result.length; i++) await req(appFiles('readwrite').put(v.result[i], [id, k.result[i][1]]));
  }
  const still = new Set(kept.map(([a]) => a.id));
  for (const [id, rec] of byId) {
    if (still.has(id)) continue;
    rec.trashed = Date.now();
    await save(rec);
    closeTab(id);
  }
  await saveDirs(dirs.map(({ id, name, order }) => ({ id, name, order })));
  await render();
  await drawLive();
  return { notes };
}

addEventListener('message', async e => {
  const m = e.data;
  const tab = [...tabs.values()].find(t => e.source === t.frame.contentWindow);
  if (!tab || !tab.rec.terminal || !m || m.viewerShell !== 1) return; // 숨김 터미널로 지정한 앱만
  const win = e.source;
  const reply = data => win.postMessage({ viewerShell: 1, req: m.req, ...data }, '*');
  try {
    if (m.op === 'tree') reply({ ok: true, result: await snapshot() });
    else if (m.op === 'apply') reply({ ok: true, result: await applyTree(m.tree) });
    else reply({ ok: false, error: 'unknown op' });
  } catch (err) { reply({ ok: false, error: String(err && err.message || err) }); }
});

// ── 분할 화면의 미리보기 ──
let seen = null;
let full = false; // 터미널 전체화면 여부 (마지막 선택 기억)
try { full = localStorage.getItem('hv-full') === '1'; } catch {}
async function drawLive() {
  const on = !!tabs.get(current)?.rec.terminal;
  $('split').hidden = !on;
  $('split').textContent = full ? '분할 화면' : '전체 화면';
  $('live').hidden = !on || full;
  if (!on || full) { seen = null; return; }
  const snap = await snapshot();
  const trash = (await loadAll()).filter(r => r.trashed);
  const recs = new Map((await load()).map(r => [r.id, r]));
  const now = new Map();
  const mark = (node, key, value) => {
    now.set(key, value);
    if (seen && seen.get(key) !== value) node.classList.add('changed');
    return node;
  };
  const tile = (a, where) => {
    const li = el('li');
    li.append(iconEl(recs.get(a.id)), el('span', 'name', a.name));
    return mark(li, 'a' + a.id, where + '/' + a.name);
  };
  const boxes = snap.dirs.map(d => {
    const box = el('div', 'livedir');
    const ul = el('ul');
    ul.append(...d.apps.map(a => tile(a, d.id)));
    const title = el('b', '', d.name + (d.apps.length ? '' : ' (비어 있음)'));
    title.prepend(el('i', 'fico'));
    box.append(title, ul);
    return mark(box, 'f' + d.id, d.name);
  });
  const rootList = el('ul');
  rootList.append(...snap.root.map(a => tile(a, '')));
  $('liveList').replaceChildren(...boxes, rootList);
  $('liveTrash').textContent = `휴지통 ${trash.length}`;
  seen = now;
}

function trashBox() {
  const box = $('menu');
  const draw = async () => {
    const gone = (await loadAll()).filter(r => r.trashed);
    $('menuTitle').textContent = '휴지통';
    $('menuApp').replaceChildren();
    $('menuBack').hidden = true;
    const rows = gone.map(rec => {
      const b = el('button', 'row-btn', '복구: ' + label(rec));
      b.onclick = async () => {
        const live = await load();
        rec.name = freeName(rec.name, new Set(live.map(r => r.name)));
        delete rec.trashed;
        const dir = (await loadDirs()).find(d => d.id === rec.folder);
        if (dir) rec.folderName = dir.name;
        else if (!live.some(r => r.folder === rec.folder)) { delete rec.folder; delete rec.folderName; }
        await save(rec); await render(); await drawLive(); await draw();
      };
      return b;
    });
    if (gone.length) {
      const empty = el('button', 'row-btn del', '휴지통 비우기');
      empty.onclick = async () => {
        if (!await ask(`앱 ${gone.length}개를 완전히 지울까요?\n되돌릴 수 없습니다.`, { ok: '비우기', warn: true })) return;
        for (const rec of gone) { await req(files('readwrite').delete(rec.id)); await dropFiles(rec.id); await detachNotes(rec.id); }
        await drawLive(); await draw();
      };
      rows.push(empty);
    } else rows.push(el('p', 'hint', '☾  휴지통이 비어 있어요'));
    $('menuItems').replaceChildren(...rows);
  };
  draw();
  box.showModal();
}

// ── 열기: 터미널은 뷰어에 내장. 저장소의 terminal_dojo.html을 그대로 씀 ──
async function openTerminal() {
  let html = '';
  try {
    const res = await fetch('terminal_dojo.html');
    if (res.ok) html = await res.text();
  } catch {}
  // 예전에 직접 올려 숨긴 터미널이 있으면 그 자리를 써서 진행 기록을 이어감
  let rec = (await load()).find(r => r.terminal);
  if (!rec) {
    if (!html) return say('터미널을 불러오지 못했습니다. 인터넷에 연결한 뒤 다시 해 주세요.');
    rec = { name: '터미널', html, store: {}, terminal: true };
    rec.id = await save(rec);
  } else if (html && rec.html !== html) {
    closeTab(rec.id);
    rec.html = html;
    await save(rec);
  }
  await render();
  run(rec);
}
$('liveTrash').onclick = trashBox;
$('split').onclick = () => {
  full = !full;
  try { localStorage.setItem('hv-full', full ? '1' : '0'); } catch {}
  drawLive();
};
$('search').addEventListener('input', async () => {
  if ($('search').value.trim().toLowerCase() !== 'sudo') return;
  $('search').value = '';
  $('search').blur();
  await openTerminal();
});
