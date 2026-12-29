'use strict';
// ── 수정 노트와 백업 ──
let groups = []; // { id, name, fileId, items: [{ id, text, done, at }] }
let groupId = null;
const ALL = 'all', SUM = 'sum'; // 공통 수정사항 / 모든 노트를 보는 '전체'(저장되는 노트가 아님)
const COMMON = '공통';
const drafts = {};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const meta = mode => db.transaction('meta', mode).objectStore('meta');
const saveNotes = () => req(meta('readwrite').put(groups, 'notes'))
  .then(() => { drawSync(); queueSync(); })
  .catch(() => say('노트를 저장하지 못했습니다. 저장 공간을 확인해 주세요.'));
async function loadNotes() {
  groups = (await req(meta('readonly').get('notes'))) || [];
  sync = (await req(meta('readonly').get('sync'))) || null;
  // 예전 파일 이름으로 만들어진 노트는 Terminal로 바꿈
  const old = groups.filter(g => /^(terminal[._ ]?dojo(\.html)?|터미널)$/i.test(g.name));
  for (const g of old) g.name = 'Terminal';
  // 앱에 속하지 않는 노트의 예전 이름 '전체'를 '공통'으로 바꿈
  const common = groups.find(g => g.id === ALL && g.name !== COMMON);
  if (common) common.name = COMMON;
  if (old.length || common) await saveNotes();
  drawSync(); queueSync();
  await claudeLoad();
}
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
  // 앱에 속하지 않는 공통 수정사항
  if (!groups.some(g => g.id === ALL)) groups.push({ id: ALL, name: COMMON, fileId: null, items: [] });
  const recs = await load();
  const all = recs.filter(r => !r.terminal || r.id === fileId);
  // 파일은 없지만 뷰어의 Claude·Record 화면과 수정 노트도 노트를 남길 수 있게
  all.push({ id: 'claude', name: 'Claude' }, { id: 'record', name: 'Record' }, { id: 'notes', name: '수정 노트' });
  for (const rec of all) {
    let g = groups.find(x => x.fileId === rec.id);
    if (!g) { // 같은 이름의 연결 안 된 노트가 있으면 이어 붙임
      g = groups.find(x => !x.fileId && x.id !== ALL && x.name === rec.name);
      if (g) g.fileId = rec.id;
      else groups.push({ id: uid(), name: rec.name, fileId: rec.id, items: [] });
    }
  }
  const wanted = fileId && groups.find(g => g.fileId === fileId);
  if (wanted) groupId = wanted.id;
  else if (!fileId || !group()) groupId = ALL;
  $('panel').hidden = false;
  setView(view());
  if (waiting()) fetchReplies(); // 답이 온 항목의 '요청 중' 색을 풂
}

const inOrder = () => [...groups].sort((a, b) => (b.id === ALL) - (a.id === ALL) || a.name.localeCompare(b.name, 'ko'));
const shownItems = g => g.items;
// 화면에 보이는 순서: 지금 있는 앱 → 공통 → 가장 최근에 항목을 추가한 앱
function screenOrder() {
  const here = !$('view').hidden && $('home').hidden ? current : null; // 홈에 있으면 '지금 있는 앱'은 없음
  const added = g => Math.max(g.added || 0, ...g.items.map(i => i.at || 0));
  const rank = g => here && g.fileId === here ? 2 : g.id === ALL ? 1 : 0;
  return inOrder().sort((a, b) => rank(b) - rank(a) || added(b) - added(a));
}

function itemRow(g, it) {
  const li = document.createElement('li');
  li.dataset.id = it.id;
  li.classList.toggle('seen', !!it.seen);
  li.classList.toggle('editing', editing?.id === it.id);
  // 항목을 누르면 '확인함' 표시 (다시 누르면 해제). 스크롤하다 닿은 것은 빼고 셈
  li.onpointerdown = e => { press = { x: e.clientX, y: e.clientY, sliding: Date.now() - scrolledAt < 200 }; };
  // click 대신 pointerup: 빠르게 두 번 누를 때 확대 방지 코드가 두 번째 click 을 막아도 바로 바뀜
  li.onpointerup = e => {
    if (e.button || e.target.closest('button')) return;
    if (!press || press.sliding || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8) return;
    it.seen = !it.seen;
    li.classList.toggle('seen', it.seen);
    saveNotes();
  };
  const body = document.createElement('div');
  body.className = it.done ? 'body done' : 'body';
  body.textContent = it.text;
  const btn = (text, fn) => {
    const b = document.createElement('button');
    b.className = 'sub'; b.textContent = text; b.onclick = fn; return b;
  };
  const finish = btn('완료', () => completeItem(g, it));
  finish.classList.add('finish'); // 누르는 영역을 넓힘 (theme.css)
  const edit = btn('수정', () => editItem(it));
  edit.classList.add('edit');
  li.append(body, edit, finish);
  return li;
}

// 완료: 바로 지우고, 그 자리에 5초 동안 '되돌리기' 줄을 남김
let undone = []; // { groupId, at: 되돌릴 위치, item, g }
function completeItem(g, it) {
  const at = g.items.indexOf(it);
  if (at < 0) return;
  g.items.splice(at, 1);
  for (const q of undone) if (q.groupId === g.id && q.at > at) q.at--;
  const entry = { groupId: g.id, at, item: it, g };
  undone.push(entry);
  setTimeout(() => dropUndo(entry), 5000);
  saveNotes(); drawNotes();
}
// 시간이 지나면 그 줄만 없앰 (목록을 다시 그리면 입력 중인 한글이 끊길 수 있음)
function dropUndo(entry) {
  if (!undone.includes(entry)) return;
  undone = undone.filter(q => q !== entry);
  const row = [...$('noteList').children].find(li => li.dataset.undo === entry.item.id);
  if (!row) return;
  const head = row.previousElementSibling, next = row.nextElementSibling;
  if (head?.classList.contains('head') && (!next || next.classList.contains('head'))) head.remove();
  row.remove();
}
function undoDone(entry) {
  const k = undone.indexOf(entry);
  if (k < 0) return;
  // 뒤에 있던 다른 '되돌리기' 줄의 위치를 한 칸 밀어 순서를 지킴
  undone.forEach((q, i) => {
    if (i !== k && q.groupId === entry.groupId && (q.at > entry.at || (q.at === entry.at && i > k))) q.at++;
  });
  undone.splice(k, 1);
  // 그 사이에 노트 묶음이 지워졌거나 백업을 불러왔을 수 있어 id로 다시 찾음
  let now = groups.find(x => x.id === entry.groupId);
  if (!now) groups.push(now = { ...entry.g, items: [] });
  if (!now.items.some(x => x.id === entry.item.id)) now.items.splice(entry.at, 0, entry.item);
  saveNotes(); drawNotes();
}
function undoRow(entry) {
  const li = document.createElement('li');
  li.className = 'undo';
  li.dataset.undo = entry.item.id;
  const body = document.createElement('div');
  body.className = 'body';
  body.textContent = '완료했어요';
  const b = document.createElement('button');
  b.className = 'sub'; b.textContent = '되돌리기';
  b.setAttribute('aria-label', '되돌리기: ' + entry.item.text);
  b.onclick = () => undoDone(entry);
  li.append(body, b);
  return li;
}
function rowsFor(g) {
  const rows = shownItems(g).map(it => itemRow(g, it));
  // 나중에 지운 것부터 끼워 넣어야 원래 순서가 됨
  for (const q of [...undone].reverse()) if (q.groupId === g.id) rows.splice(q.at, 0, undoRow(q));
  return rows;
}

function drawNotes() {
  const count = list => list.filter(i => !i.done).length;
  const option = (name, id, n) => new Option(name + (n ? ` (${n})` : ''), id, false, id === groupId);
  // 드롭다운: 지금 있는 앱 → 전체(모아보기) → 공통 → 최근에 항목을 추가한 앱
  const ordered = screenOrder();
  const options = ordered.map(g => option(g.name, g.id, count(g.items)));
  const here = !$('view').hidden && $('home').hidden && ordered[0]?.fileId === current;
  options.splice(here ? 1 : 0, 0, option('전체', SUM, count(groups.flatMap(g => g.items))));
  $('noteApp').replaceChildren(...options);
  if (editing && (editing.groupId !== groupId || !findItem(editing.id))) editing = null;
  const g = group(), sum = groupId === SUM, plain = sum && !editing; // 모아보기에서는 고칠 때만 입력칸이 보임
  for (const id of ['noteText', 'noteSave']) { $(id).hidden = plain; $(id).disabled = !g && !editing; }
  $('noteSave').textContent = editing ? '수정 저장' : '저장';
<<<<<<< Updated upstream
  $('noteNow').hidden = !sync || plain; // GitHub 에 연결해야 요청할 수 있음
  $('noteNow').disabled = $('noteSave').disabled;
=======
  $('noteSaveRow').hidden = plain;
  $('noteSaveAsk').disabled = !g && !editing;
>>>>>>> Stashed changes
  $('noteDelApp').hidden = !g || !!g.fileId || g.id === ALL;
  $('noteOpen').hidden = !g?.fileId || g.fileId === 'notes'; // 앱에 연결된 노트에서만
  $('noteText').value = editing ? editing.text : drafts[groupId] || '';
  const every = sum || view() === 'list'; // 목록 화면은 고르는 칸 없이 모든 노트를 보여 줌
  const rows = !every ? (g ? rowsFor(g) : [])
    : screenOrder().flatMap(x => {
      const list = rowsFor(x);
      if (!list.length) return [];
      const head = document.createElement('li');
      head.className = 'head'; head.textContent = x.name;
      return [head, ...list];
    });
  $('noteList').replaceChildren(...rows);
  drawSync();
}

// 항목 수정: 위의 입력칸에 내용을 불러와 고친 뒤 저장
let editing = null; // { id, groupId: 입력칸을 띄운 노트 }
let press = null, scrolledAt = 0;
$('panel').addEventListener('scroll', () => { scrolledAt = Date.now(); }, true);
function endEdit() {
  const to = backTo;
  backTo = '';
  if (to) setView(to); else drawNotes();
}
const findItem = id => groups.flatMap(g => g.items).find(i => i.id === id);
function editItem(it) {
  if (editing?.id === it.id) { editing = null; return endEdit(); } // 다시 누르면 취소
  // 목록에서 고치면 쓰기 화면의 노트를 그 항목의 노트로 맞춤
  if (view() === 'list') groupId = groups.find(g => g.items.includes(it)).id;
  editing = { id: it.id, text: it.text, groupId };
  if (view() !== 'write') { backTo = view(); setView('write'); } else drawNotes();
  const field = $('noteText');
  field.focus();
  field.setSelectionRange(field.value.length, field.value.length);
}
// 입력 중에 항목을 눌러도 입력칸의 초점을 그대로 두어 테두리가 깜빡이지 않게.
// 마지막 항목 아래의 빈 여백을 누르면 입력을 그만둠
for (const list of ['noteList', 'pickBox']) {
  $(list).addEventListener('mousedown', e => {
    if (document.activeElement !== $('noteText')) return;
    const last = $(list).lastElementChild;
    if (last && e.clientY <= last.getBoundingClientRect().bottom) e.preventDefault();
    else $('noteText').blur();
  });
}
// Alt(Option)·Command·Ctrl + Enter 로 저장. (겸용 키보드의 alt 키는 아이패드에서 Command) 한글 조합이 끝난 뒤에 저장하도록 한 박자 늦춤
for (const [field, button] of [['noteText', 'noteSave']]) {
  $(field).addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !(e.altKey || e.metaKey || e.ctrlKey) || e.repeat) return;
    e.preventDefault();
    setTimeout(() => $(button).click());
  });
}

$('note').onclick = () => { if ($('panel').hidden) openNotes(current); else $('panel').hidden = true; };
$('homeNotes').onclick = () => openNotes(null);
$('noteClose').onclick = () => { $('panel').hidden = true; };
$('noteApp').onchange = () => { groupId = $('noteApp').value; editing = null; drawNotes(); };
$('noteText').oninput = () => {
  if (editing) editing.text = $('noteText').value;
  else drafts[groupId] = $('noteText').value;
};
<<<<<<< Updated upstream
// 저장하고 그 항목을 { g, it } 로 돌려줌 (쓴 내용이 없으면 아무것도 안 함)
=======
// 입력칸의 내용을 저장하고 [노트, 항목]을 돌려줌. 비어 있으면 아무것도 하지 않음
>>>>>>> Stashed changes
function saveNote() {
  $('noteText').focus(); // 저장한 뒤 바로 다음 노트를 쓸 수 있게
  const text = $('noteText').value.trim();
  if (!text) return;
  if (editing) {
    const it = findItem(editing.id);
    if (it) { it.text = text; it.seen = false; } // 내용이 바뀌면 확인 표시도 풂
    editing = null;
    saveNotes(); endEdit();
<<<<<<< Updated upstream
    return it && { g: groups.find(x => x.items.includes(it)), it };
=======
    return it && [groups.find(g => g.items.includes(it)), it];
>>>>>>> Stashed changes
  }
  const g = group();
  g.added = Date.now(); // 완료해 지워도 순서가 남게
  const it = { id: uid(), text, done: false, at: g.added };
  g.items.unshift(it);
  delete drafts[groupId];
  saveNotes(); drawNotes();
<<<<<<< Updated upstream
  return { g, it };
}
$('noteSave').onclick = () => { saveNote(); };
// 저장하고 그 항목 하나를 바로 Claude에게 요청
$('noteNow').onclick = async () => {
  const saved = saveNote();
  if (!saved) return;
  await addRequest('notes', lineOf(saved.g, saved.it), [saved.it.id]);
=======
  return [g, it];
}
$('noteSave').onclick = () => { saveNote(); };
// 저장한 뒤 그 항목 하나를 바로 Claude에게 요청
$('noteSaveAsk').onclick = async () => {
  const saved = saveNote();
  if (!saved) return;
  const [g, it] = saved;
  if (box.msgs.some(m => m.kind === 'notes' && !answerFor(m.id) && holds(m, g, it))) return notice('이미 요청한 항목입니다.');
  await addRequest('notes', lineOf(g, it), [it.id]);
  notice(navigator.onLine ? '저장하고 요청했습니다.' : '저장했습니다. 인터넷에 연결되면 요청을 보냅니다.');
>>>>>>> Stashed changes
};
// 고른 노트의 앱을 뷰어의 탭으로 열기 (이미 열려 있으면 그 탭으로 이동)
$('noteOpen').onclick = async () => {
  if (group()?.fileId === 'claude') { closeFolder(); openClaude(); return openNotes('claude'); }
  if (group()?.fileId === 'record') { closeFolder(); openRecord(); return openNotes('record'); }
  const rec = (await load()).find(r => r.id === group()?.fileId);
  if (!rec) return say('앱을 찾지 못했습니다. 휴지통에 있는지 확인해 주세요.');
  closeFolder();
  if (rec.terminal) { $('proxy').value = ''; $('proxy').focus(); await openTerminal(); } // 누른 직후에 옮겨야 바로 입력됨
  else run(rec);
  await openNotes(rec.id); // 앱으로 옮겨가도 노트는 열린 채로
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
  groups = groups.filter(x => x !== g); groupId = ALL; saveNotes(); drawNotes();
};
// ── GitHub로 올리기 ──
// 노트는 이 기기가 원본. 인터넷이 될 때 비공개 저장소의 notes.md 로 한 방향으로만 올림
let sync = null; // { owner, repo, token, sent: { 항목 id: 내용 }, at } — 백업에는 넣지 않음
let syncing = false, syncTimer = 0, syncError = '';
const saveSync = () => req(meta('readwrite').put(sync, 'sync'));
const signatures = () => Object.fromEntries(groups.flatMap(g => g.items.map(i => [i.id, JSON.stringify([g.name, i.text, i.done])])));
function pending() {
  const now = signatures(), sent = sync?.sent || {};
  return Object.keys({ ...sent, ...now }).filter(k => now[k] !== sent[k]).length;
}
// ── 화면 전환: 쓰기 · 목록 · 답변 ──
let backTo = ''; // 목록에서 '수정'을 눌러 쓰기로 왔으면 끝난 뒤 돌아감
const view = () => $('panel').dataset.view;
function setView(name) {
  if (name !== 'list' && picked) showPick(false);
  if (name !== 'write') editing = null;
  else if (groupId === SUM && !editing) groupId = ALL; // 모아보기에는 입력칸이 없음
  $('panel').dataset.view = name;
  for (const b of $('noteTabs').children) { b.classList.toggle('on', b.dataset.view === name); b.setAttribute('aria-selected', b.dataset.view === name); }
  drawNotes();
  if (name === 'answers') { drawClaude(); fetchReplies(); }
}
for (const b of $('noteTabs').children) b.onclick = () => { backTo = ''; setView(b.dataset.view); };
function drawSync() {
  drawClaude();
  $('noteSaveAsk').hidden = !sync; // 요청은 GitHub에 연결했을 때만
  const n = pending();
  $('noteSync').textContent = !sync ? 'GitHub 연결'
    : syncing ? '올리는 중…'
    : n ? `안 올라간 항목 ${n}개` + (!navigator.onLine ? ' · 오프라인' : syncError ? ' · 실패' : '')
    : 'GitHub에 모두 올림';
  $('syncState').textContent = syncError
    || (sync?.at ? '마지막으로 올린 때: ' + new Date(sync.at).toLocaleString('ko') : '');
}
function queueSync(delay = 3000) {
  clearTimeout(syncTimer);
  if (sync) syncTimer = setTimeout(upload, delay);
}
async function github(c, path, opt = {}) {
  let res;
  try {
    res = await fetch(`https://api.github.com/repos/${encodeURIComponent(c.owner)}/${encodeURIComponent(c.repo)}${path}`, {
      ...opt, cache: 'no-store', headers: { Authorization: 'Bearer ' + c.token, Accept: 'application/vnd.github+json' },
    });
  } catch { throw new Error('GitHub에 연결하지 못했습니다. 인터넷을 확인해 주세요.'); }
  if (res.ok || (res.status === 404 && opt.may404)) return res;
  const why = { 401: '접근 키가 틀렸거나 만료되었습니다.', 403: '권한이 없습니다. 접근 키의 Contents 쓰기 권한을 확인해 주세요.', 404: '저장소를 찾지 못했습니다. 이름과 접근 키의 저장소 선택을 확인해 주세요.' };
  throw new Error(why[res.status] || `올리지 못했습니다. (GitHub ${res.status})`);
}
async function requirePrivate(c) {
  if (!(await (await github(c, '')).json()).private) throw new Error('공개 저장소에는 올리지 않습니다. 저장소를 Private으로 바꿔 주세요.');
}
function markdown() {
  const body = inOrder().filter(g => g.items.length).map(g => `## ${g.name}\n\n` +
    g.items.map(i => `- [${i.done ? 'x' : ' '}] ${i.text.replace(/\n/g, '\n      ')}`).join('\n'));
  return `# 수정 노트\n\n올린 때: ${new Date().toLocaleString('sv')}\n\n${body.join('\n\n')}\n`;
}
const base64 = text => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));
async function upload() {
  if (!sync || syncing || !navigator.onLine || !pending()) return drawSync();
  const c = sync, snapshot = signatures(), text = markdown();
  syncing = true; syncError = ''; drawSync();
  try {
    await requirePrivate(c);
    const old = await github(c, '/contents/notes.md', { may404: true });
    const sha = old.ok ? (await old.json()).sha : undefined;
    await github(c, '/contents/notes.md', { method: 'PUT', body: JSON.stringify({ message: '수정 노트 올림', content: base64(text), sha }) });
    if (sync === c) { c.sent = snapshot; c.at = Date.now(); await saveSync(); }
  } catch (err) { syncError = err.message; }
  syncing = false; drawSync();
  if (!syncError && pending()) queueSync(); // 올리는 동안 바뀐 것
}
addEventListener('online', () => queueSync(500));
addEventListener('offline', drawSync);
document.addEventListener('visibilitychange', () => { if (!document.hidden) queueSync(500); });
$('noteSync').onclick = () => {
  $('syncOwner').value = sync?.owner || 'wanderer8927';
  $('syncRepo').value = sync?.repo || 'viewer-notes';
  $('syncToken').value = '';
  $('syncToken').placeholder = sync ? '저장되어 있음 (바꿀 때만 입력)' : '접근 키';
  $('syncOff').hidden = !sync;
  drawSync();
  $('syncBox').showModal();
};
$('syncSave').onclick = async () => {
  const owner = $('syncOwner').value.trim(), repo = $('syncRepo').value.trim();
  const same = sync && sync.owner === owner && sync.repo === repo;
  const c = { owner, repo, token: $('syncToken').value.trim() || sync?.token, sent: same ? sync.sent : {}, at: same ? sync.at : 0 };
  if (!c.owner || !c.repo || !c.token) return $('syncState').textContent = '세 칸을 모두 입력해 주세요.';
  $('syncState').textContent = '확인 중…';
  try { await requirePrivate(c); }
  catch (err) { return $('syncState').textContent = err.message; }
  sync = c; syncError = ''; await saveSync();
  $('syncBox').close(); drawSync();
  say('연결했습니다.');
  upload();
};
$('syncOff').onclick = async () => {
  sync = null; syncError = ''; clearTimeout(syncTimer);
  await req(meta('readwrite').delete('sync'));
  $('syncBox').close(); drawSync();
};
$('syncClose').onclick = () => $('syncBox').close();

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
    const name = src.name === '전체' ? COMMON : src.name; // 예전 백업
    let g = groups.find(x => x.name === name);
    if (!g) groups.push(g = { id: uid(), name, fileId: null, items: [] });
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
    if (old) rec.id = old.id; else if (src.id !== 'gallery') delete rec.id;
    // 터미널은 열 때마다 내장 파일로 덮어쓰므로, 백업의 내용이 터미널 권한으로 실행되지 않음
    if (old?.terminal || src.terminal) rec.terminal = true; else delete rec.terminal;
    if (old?.hidden || src.hidden) rec.hidden = true; else delete rec.hidden;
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
