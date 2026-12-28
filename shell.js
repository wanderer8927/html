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
        if (!confirm(`앱 ${gone.length}개를 완전히 지울까요? 되돌릴 수 없습니다.`)) return;
        for (const rec of gone) { await req(files('readwrite').delete(rec.id)); await dropFiles(rec.id); await detachNotes(rec.id); }
        await drawLive(); await draw();
      };
      rows.push(empty);
    } else rows.push(el('p', 'hint', '비어 있습니다.'));
    $('menuItems').replaceChildren(...rows);
  };
  draw();
  box.showModal();
}

// ── 지정, 해제, 열기 ──
async function hideAsTerminal(rec) {
  if (!confirm(`"${label(rec)}"을(를) 숨김 터미널로 지정할까요?\n홈에서 사라지고, 검색창에 sudo 를 치면 열립니다.\n열려 있는 동안 뷰어의 앱을 옮기고 지울 수 있으니 터미널 파일만 지정하세요.`)) return;
  for (const other of await load()) {
    if (other.terminal && other.id !== rec.id) { delete other.terminal; closeTab(other.id); await save(other); }
  }
  rec.terminal = true; delete rec.folder; delete rec.folderName;
  closeTab(rec.id);
  await save(rec);
  await render();
  await drawFolder();
}
$('liveTrash').onclick = trashBox;
$('split').onclick = () => {
  full = !full;
  try { localStorage.setItem('hv-full', full ? '1' : '0'); } catch {}
  drawLive();
};
const replaceTerminal = () => {
  const tab = tabs.get(current);
  if (!tab?.rec.terminal) return;
  pick($('replacePicker'), async f => {
    tab.rec.html = decode(await f.arrayBuffer());
    await save(tab.rec);
    mount(tab);
  });
};
const unhideTerminal = async () => {
  const tab = tabs.get(current);
  if (!tab?.rec.terminal || !confirm('숨김을 풀고 홈 화면에 다시 보이게 할까요?')) return;
  delete tab.rec.terminal;
  await save(tab.rec);
  closeTab(tab.rec.id);
  await home(true);
};
$('liveMore').onclick = () => {
  const box = $('menu');
  $('menuTitle').textContent = '터미널 관리';
  $('menuBack').hidden = true;
  $('menuItems').replaceChildren(...[['터미널 파일 교체', replaceTerminal], ['숨김 해제', unhideTerminal]].map(([text, fn]) => {
    const b = el('button', 'row-btn', text);
    b.onclick = () => { box.close(); fn(); };
    return b;
  }));
  box.showModal();
};
$('search').addEventListener('input', async () => {
  if ($('search').value.trim().toLowerCase() !== 'sudo') return;
  const rec = (await load()).find(r => r.terminal);
  if (!rec) return;
  $('search').value = '';
  $('search').blur();
  await render();
  run(rec);
});
