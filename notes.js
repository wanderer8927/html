'use strict';
// ── 수정 노트와 백업 ──
let groups = []; // { id, name, fileId, items: [{ id, text, done, at }] }
let groupId = null, hideDone = false;
const drafts = {};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const meta = mode => db.transaction('meta', mode).objectStore('meta');
const saveNotes = () => req(meta('readwrite').put(groups, 'notes'))
  .catch(() => say('노트를 저장하지 못했습니다. 저장 공간을 확인해 주세요.'));
async function loadNotes() { groups = (await req(meta('readonly').get('notes'))) || []; }
function renameNotes(rec) {
  const g = groups.find(x => x.fileId === rec.id);
  if (g) { g.name = rec.name; saveNotes(); }
}
async function detachNotes(fileId) {
  for (const g of groups) if (g.fileId === fileId) g.fileId = null;
  groups = groups.filter(g => g.fileId || g.items.length);
  await saveNotes();
}
const group = () => groups.find(g => g.id === groupId);

// fileId를 주면 그 앱의 노트를 엶 (없으면 만듦)
async function openNotes(fileId) {
  const all = (await load()).filter(r => !r.terminal || r.id === fileId);
  for (const rec of all) {
    let g = groups.find(x => x.fileId === rec.id);
    if (!g) { // 같은 이름의 연결 안 된 노트가 있으면 이어 붙임
      g = groups.find(x => !x.fileId && x.name === rec.name);
      if (g) g.fileId = rec.id;
      else groups.push({ id: uid(), name: rec.name, fileId: rec.id, items: [] });
    }
  }
  const wanted = fileId && groups.find(g => g.fileId === fileId);
  if (wanted) groupId = wanted.id;
  else if (!group()) groupId = groups[0]?.id ?? null;
  $('panel').hidden = false;
  drawNotes();
}

function drawNotes() {
  $('noteApp').replaceChildren(...[...groups].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(g => {
    const n = g.items.filter(i => !i.done).length;
    return new Option(g.name + (n ? ` (${n})` : ''), g.id, false, g.id === groupId);
  }));
  const g = group();
  for (const id of ['noteText', 'noteSave', 'noteCopy']) $(id).disabled = !g;
  $('noteDelApp').hidden = !g || !!g.fileId;
  $('noteText').value = drafts[groupId] || '';
  $('noteHide').textContent = hideDone ? '완료 보기' : '완료 숨기기';
  $('noteList').replaceChildren(...(g ? g.items.filter(i => !(hideDone && i.done)) : []).map(it => {
    const li = document.createElement('li');
    const box = document.createElement('input');
    box.type = 'checkbox'; box.checked = it.done;
    box.onchange = () => { it.done = box.checked; saveNotes(); drawNotes(); };
    const body = document.createElement('div');
    body.className = it.done ? 'body done' : 'body';
    body.textContent = it.text;
    const btn = (text, fn) => {
      const b = document.createElement('button');
      b.className = 'sub'; b.textContent = text; b.onclick = fn; return b;
    };
    li.append(box, body,
      btn('수정', async () => { const t = (await ask('내용 수정', { input: it.text }) || '').trim(); if (t) { it.text = t; saveNotes(); drawNotes(); } }),
      btn('삭제', async () => { if (await ask('이 항목을 삭제할까요?', { ok: '삭제', warn: true })) { g.items = g.items.filter(x => x !== it); saveNotes(); drawNotes(); } }));
    return li;
  }));
}

$('note').onclick = () => { if ($('panel').hidden) openNotes(current); else $('panel').hidden = true; };
$('homeNotes').onclick = () => openNotes(null);
$('noteClose').onclick = () => { $('panel').hidden = true; };
$('noteApp').onchange = () => { groupId = $('noteApp').value; drawNotes(); };
$('noteText').oninput = () => { drafts[groupId] = $('noteText').value; };
$('noteSave').onclick = () => {
  const text = $('noteText').value.trim();
  if (!text) return;
  group().items.unshift({ id: uid(), text, done: false, at: Date.now() });
  delete drafts[groupId];
  saveNotes(); drawNotes();
};
$('noteAddApp').onclick = async () => {
  const name = (await ask('노트를 만들 앱 이름', { input: '' }) || '').trim();
  if (!name) return;
  const g = { id: uid(), name, fileId: null, items: [] };
  groups.push(g); groupId = g.id; saveNotes(); drawNotes();
};
$('noteDelApp').onclick = async () => {
  const g = group();
  if (!await ask(`"${g.name}" 노트 ${g.items.length}개를 삭제할까요?`, { ok: '삭제', warn: true })) return;
  groups = groups.filter(x => x !== g); groupId = groups[0]?.id ?? null; saveNotes(); drawNotes();
};
$('noteHide').onclick = () => { hideDone = !hideDone; drawNotes(); };
$('noteCopy').onclick = async () => {
  const g = group(), open = g.items.filter(i => !i.done);
  if (!open.length) return say('남은 항목이 없습니다.');
  const text = `[${g.name}] 고칠 점\n` + open.map((i, n) => `${n + 1}. ${i.text}`).join('\n');
  try { await navigator.clipboard.writeText(text); say('복사했습니다.'); }
  catch { prompt('아래 내용을 복사해 주세요', text); }
};

// ── 백업 ──
$('backup').onclick = () => $('backupBox').showModal();
$('export').onclick = async () => {
  $('backupBox').close();
  const data = { app: 'html-viewer', version: 1, files: await loadAll(), notes: groups, wallpaper: wall, dirs: await loadDirs(), termDirs: await loadTermDirs() };
  const name = `html-viewer-backup-${new Date().toLocaleDateString('sv')}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  // 아이패드에서는 공유 창의 "파일에 저장"을 사용
  if (/iPad|iPhone|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('import').onclick = () => { $('backupBox').close(); pick($('importPicker'), restore); };

// 수정노트(fix_note) 백업과 뷰어 백업을 모두 읽음. 지금 있는 내용은 지우지 않고 합침
function mergeNotes(list) {
  for (const src of list) {
    let g = groups.find(x => x.name === src.name);
    if (!g) groups.push(g = { id: uid(), name: src.name, fileId: null, items: [] });
    for (const it of src.items) {
      if (!g.items.some(x => x.id === it.id)) g.items.push({ id: String(it.id), text: String(it.text), done: !!it.done, at: Number(it.at) || Date.now() });
    }
  }
}
async function restore(f) {
  let data;
  try { data = JSON.parse(await f.text()); } catch { data = null; }
  const isNotes = list => Array.isArray(list) && list.every(g => g && typeof g.name === 'string' && Array.isArray(g.items));
  if (data && isNotes(data.apps)) { // 수정노트 백업
    mergeNotes(data.apps);
    await saveNotes();
    return say('수정노트의 메모를 가져왔습니다.');
  }
  const okFile = r => r && typeof r.name === 'string' && typeof r.html === 'string';
  if (!data || data.app !== 'html-viewer' || !Array.isArray(data.files) || !data.files.every(okFile) || !isNotes(data.notes)) {
    return say('백업 파일이 아닙니다.');
  }
  if (!await ask(`앱 ${data.files.length}개를 불러올까요?\n이름이 같은 앱은 백업 내용으로 바뀝니다.`)) return;
  for (const id of [...tabs.keys()]) closeTab(id);
  const have = await loadAll();
  for (const src of data.files) {
    const old = have.find(r => r.name === src.name);
    const rec = { ...src, store: src.store || {} };
    if (old) rec.id = old.id; else delete rec.id;
    // 터미널은 열 때마다 내장 파일로 덮어쓰므로, 백업의 내용이 터미널 권한으로 실행되지 않음
    if (old?.terminal || src.terminal) rec.terminal = true; else delete rec.terminal;
    await save(rec);
  }
  mergeNotes(data.notes);
  await saveNotes();
  if (Array.isArray(data.dirs)) {
    const dirs = await loadDirs();
    await saveDirs([...dirs, ...data.dirs.filter(d => d && d.id && d.name && !dirs.some(x => x.id === d.id))]);
  }
  if (Array.isArray(data.termDirs)) {
    const dirs = await loadTermDirs();
    await saveTermDirs([...dirs, ...data.termDirs.filter(d => d && d.id && d.name && !dirs.some(x => x.id === d.id))]);
  }
  if (data.wallpaper) await setWall(data.wallpaper);
  await render();
  say('불러왔습니다.');
}
