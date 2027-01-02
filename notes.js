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
  // 터미널에서 만든 txt 파일은 노트 대상이 아님. 전에 생긴 빈 칸은 치움 (적어 둔 노트가 있으면 남김)
  const txt = new Set((await loadAll()).filter(r => r.txt).map(r => r.id));
  const extra = g => txt.has(g.fileId) && !g.items.length;
  if (groups.some(extra)) { groups = groups.filter(g => !extra(g)); saveNotes(); }
  const all = recs.filter(r => !r.txt && (!r.terminal || r.id === fileId));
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
  if ($('panel').hidden) { noteTrail = []; noteFrom = null; }
  $('panel').hidden = false;
  setView(view());
  if (waiting()) fetchReplies(); // 답이 온 항목의 '요청 중' 색을 풂
  queueSync(0); // 다른 기기에서 바뀐 노트를 받음
}

const inOrder = () => [...groups].sort((a, b) => (b.id === ALL) - (a.id === ALL) || a.name.localeCompare(b.name, 'ko'));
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
  // 한 번 누르면 '확인함' 표시(다시 누르면 해제), 0.5초 안에 두 번 누르면 완료(빛 테두리 항목은 보내기 취소), 꾹 누르면 바로 수정.
  // 스크롤하다 닿은 것은 빼고 셈
  let eat = false; // 완료로 화면이 바뀐 터치는 뒤따르는 click 이 새 버튼에 닿지 않게 막음
  const far = e => Math.hypot(e.clientX - press.x, e.clientY - press.y) > 8;
  const drop = () => { clearTimeout(press?.timer); press = null; };
  li.onpointerdown = e => {
    drop(); eat = false;
    if (e.button) return;
    const p = press = { li, x: e.clientX, y: e.clientY, at: Date.now(), sliding: Date.now() - scrolledAt < 200 };
    const touched = e.target;
    if (!p.sliding) p.timer = setTimeout(() => {
      press = tap = null;
      shield(touched);
      editItem(it);
      // 아이패드는 손을 뗄 때라야 키보드를 띄울 수 있어, 뗄 때 입력칸에 초점을 다시 줌.
      // 그 터치가 새로 나온 버튼에 닿지 않게 click 도 막음
      touched.addEventListener('touchend', up => {
        up.preventDefault();
        if (editing?.id !== it.id) return;
        const field = $('noteText');
        field.blur(); field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
      }, { once: true, passive: false });
    }, HOLD);
  };
  li.onpointermove = e => { if (press?.li === li && far(e)) drop(); };
  li.onpointercancel = drop;
  // click 대신 pointerup: 빠르게 두 번 누를 때 확대 방지 코드가 두 번째 click 을 막아도 바로 바뀜
  li.onpointerup = e => {
    const p = press;
    if (e.button || p?.li !== li) return;
    const moved = far(e);
    drop();
    if (p.sliding || moved) return;
    if (tap?.id === it.id && p.at - tap.at <= TWICE) {
      it.seen = tap.seen; // 첫 터치가 바꾼 표시는 되돌려 놓고 완료 (되돌리기 때 그대로)
      tap = null;
      // 예약·보낸 항목(빛 테두리)은 완료 대신 보내기만 취소
      if (li.classList.contains('asked')) {
        li.classList.toggle('seen', !!it.seen);
        li.classList.remove('asked');
        saveNotes();
        return cancelAsks([{ g, i: it }]);
      }
      eat = true;
      return completeItem(g, it);
    }
    tap = { id: it.id, at: p.at, seen: !!it.seen };
    it.seen = !it.seen;
    li.classList.toggle('seen', it.seen);
    saveNotes();
  };
  li.ontouchend = e => { if (eat) e.preventDefault(); };
  li.oncontextmenu = e => e.preventDefault();
  const body = document.createElement('div');
  body.className = it.done ? 'body done' : 'body';
  body.textContent = it.text;
  li.append(body);
  return li;
}

// 완료: 바로 지우고, 그 자리에 5초 동안 '되돌리기' 줄을 남김
let undone = []; // { groupId, before: 완료할 때 그 앞에 있던 줄의 id 들, item, g }
// 완료할 때마다 번호가 밀리므로 위치는 번호가 아니라 '앞에 있던 줄'로 기억함
const place = (ids, q) => ids.reduce((at, id, i) => q.before.has(id) ? i + 1 : at, 0);
// 화면에 보이는 순서: 남은 항목 사이에 '되돌리기' 줄을 끼운 것
function lineUp(g) {
  const lines = g.items.map(it => ({ id: it.id, it }));
  for (const q of undone) if (q.groupId === g.id) lines.splice(place(lines.map(l => l.id), q), 0, { id: q.item.id, q });
  return lines;
}
function completeItem(g, it) {
  const at = g.items.indexOf(it);
  if (at < 0) return;
  const ids = lineUp(g).map(l => l.id);
  g.items.splice(at, 1);
  const entry = { groupId: g.id, before: new Set(ids.slice(0, ids.indexOf(it.id))), item: it, g };
  undone.push(entry);
  setTimeout(() => dropUndo(entry), 5000);
  saveNotes(); drawNotes();
}
// 시간이 지나면 그 줄만 없앰 (목록을 다시 그리면 입력 중인 한글이 끊길 수 있음)
// 만지거나 스크롤하는 중에 줄이 사라지면 아이패드에서 스크롤이 멈춰 버려, 손을 떼고 멈출 때까지 미룸
function dropUndo(entry) {
  if (!undone.includes(entry)) return;
  if (touching || Date.now() - scrolledAt < 400) return void setTimeout(() => dropUndo(entry), 200);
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
  undone.splice(k, 1);
  // 그 사이에 노트 묶음이 지워졌거나 백업을 불러왔을 수 있어 id로 다시 찾음
  let now = groups.find(x => x.id === entry.groupId);
  if (!now) groups.push(now = { ...entry.g, items: [] });
  if (!now.items.some(x => x.id === entry.item.id)) now.items.splice(place(now.items.map(x => x.id), entry), 0, entry.item);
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
  li.append(body, b);
  // 줄 어디를 눌러도 되돌림. 잡고 스크롤하거나 흐르는 목록을 멈추는 터치는 제외
  let p = null;
  li.onpointerdown = e => { p = e.button ? null : { x: e.clientX, y: e.clientY, at: Date.now(), sliding: Date.now() - scrolledAt < 200 }; };
  li.onpointercancel = () => { p = null; };
  li.onpointerup = e => {
    const q = p; p = null;
    if (q && !q.sliding && scrolledAt < q.at && Math.hypot(e.clientX - q.x, e.clientY - q.y) <= 10) undoDone(entry);
  };
  b.onclick = e => { if (!e.detail) undoDone(entry); }; // 키보드로 누른 경우 (터치·마우스는 위에서)
  return li;
}
const rowsFor = g => lineUp(g).map(l => l.q ? undoRow(l.q) : itemRow(g, l.it));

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
  $('noteNow').hidden = !sync || plain; // GitHub 에 연결해야 요청할 수 있음
  $('noteNow').disabled = $('noteSave').disabled;
  $('noteDelApp').hidden = !g || !!g.fileId || g.id === ALL;
  $('noteOpen').hidden = !g?.fileId || g.fileId === 'notes'; // 앱에 연결된 노트에서만
  const value = editing ? editing.text : drafts[groupId] || '';
  if ($('noteText').value !== value) $('noteText').value = value; // 같은 값을 다시 넣으면 한글 조합이 끊김
  const every = sum || view() === 'list'; // 목록 화면은 고르는 칸 없이 모든 노트를 보여 줌
  const rows = !every ? (g ? rowsFor(g) : [])
    : screenOrder().flatMap(x => {
      const list = rowsFor(x);
      if (!list.length) return [];
      const head = document.createElement('li');
      head.className = 'head'; head.textContent = x.name;
      if (x.fileId && x.fileId !== 'notes') { // 앱 이름을 누르면 그 앱을 탭으로 열기
        head.setAttribute('role', 'button');
        head.onclick = () => openNoteApp(x);
      }
      return [head, ...list];
    });
  $('noteList').replaceChildren(...rows);
  drawSync();
}

// 꾹 눌러 화면이 바뀌면 손가락 밑에 새 버튼이 올 수 있어, 손을 뗄 때까지 버튼이 눌린 모양을 내지 않게 함
function shield(touched) {
  const panel = $('panel'), types = ['touchend', 'touchcancel', 'pointerup', 'pointercancel'];
  const lift = () => {
    for (const type of types) { touched.removeEventListener(type, lift); removeEventListener(type, lift, true); }
    setTimeout(() => panel.classList.remove('held'), 100);
  };
  panel.classList.add('held');
  // 누른 줄은 다시 그려지며 화면에서 빠지므로 누른 곳에도 직접 검
  for (const type of types) { touched.addEventListener(type, lift); addEventListener(type, lift, true); }
}
// 항목 수정: 위의 입력칸에 내용을 불러와 고친 뒤 저장
let editing = null; // { id, groupId: 입력칸을 띄운 노트 }
let press = null, tap = null, scrolledAt = 0;
const HOLD = 500, TWICE = 500; // 꾹 누르기, 두 번 터치 간격(ms)
$('panel').addEventListener('scroll', () => { scrolledAt = Date.now(); }, true);
let touching = false;
$('panel').addEventListener('touchstart', e => {
  touching = true;
  // 누른 줄이 그 사이 다시 그려져도 알림이 오도록 누른 곳에 직접 검
  const up = ev => { touching = ev.touches.length > 0; };
  for (const type of ['touchend', 'touchcancel']) e.target.addEventListener(type, up, { once: true, passive: true });
}, { capture: true, passive: true });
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
// Alt(Option)·Command·Ctrl + Enter 로 저장, Shift + Enter 로 요청. (겸용 키보드의 alt 키는 아이패드에서 Command)
// 한글 조합이 끝난 뒤에 누르도록 한 박자 늦춤
$('noteText').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const save = e.altKey || e.metaKey || e.ctrlKey;
  if (!save && (!e.shiftKey || $('noteNow').hidden)) return; // 요청 버튼이 없으면 Shift + Enter 는 줄바꿈
  e.preventDefault();
  if (!e.repeat) setTimeout(() => $(save ? 'noteSave' : 'noteNow').click());
});

$('note').onclick = () => { if ($('panel').hidden) openNotes(current); else $('panel').hidden = true; };
$('homeNotes').onclick = () => openNotes(null);
$('noteClose').onclick = () => { $('panel').hidden = true; };
$('noteApp').onchange = () => { groupId = $('noteApp').value; editing = null; drawNotes(); };
$('noteText').oninput = () => {
  if (editing) editing.text = $('noteText').value;
  else drafts[groupId] = $('noteText').value;
};
// 저장하고 그 항목을 { g, it } 로 돌려줌 (쓴 내용이 없으면 아무것도 안 함)
function saveNote() {
  $('noteText').focus(); // 저장한 뒤 바로 다음 노트를 쓸 수 있게
  const text = $('noteText').value.trim();
  if (!text) return;
  if (editing) {
    const it = findItem(editing.id);
    if (it) { it.text = text; it.seen = false; } // 내용이 바뀌면 확인 표시도 풂
    editing = null;
    saveNotes(); endEdit();
    return it && { g: groups.find(x => x.items.includes(it)), it };
  }
  const g = group();
  g.added = Date.now(); // 완료해 지워도 순서가 남게
  const it = { id: uid(), text, done: false, at: g.added };
  g.items.unshift(it);
  delete drafts[groupId];
  saveNotes(); drawNotes();
  return { g, it };
}
$('noteSave').onclick = () => { saveNote(); };
// 저장하고 그 항목 하나를 바로 Claude에게 요청
$('noteNow').onclick = async () => {
  const saved = saveNote();
  if (!saved) return;
  await addRequest('notes', lineOf(saved.g, saved.it), [saved.it.id]);
};
// 고른 노트의 앱을 뷰어의 탭으로 열기 (이미 열려 있으면 그 탭으로 이동)
async function openNoteApp(g) {
  const was = { open: !$('panel').hidden, home: !$('home').hidden, tab: current, group: groupId };
  const screen = g?.fileId === 'claude' ? openClaude : g?.fileId === 'record' ? openRecord : null;
  const rec = screen ? null : (await load()).find(r => r.id === g?.fileId);
  if (!screen && !rec) return say('앱을 찾지 못했습니다. 휴지통에 있는지 확인해 주세요.');
  closeFolder();
  keepNotes = true;
  try {
    if (screen) screen();
    else if (rec.terminal) { $('proxy').value = ''; $('proxy').focus(); await openTerminal(); } // 누른 직후에 옮겨야 바로 입력됨
    else run(rec);
  } finally { keepNotes = false; }
  await openNotes(screen ? g.fileId : rec.id); // 앱으로 옮겨가도 노트는 열린 채로
  if (was.open && (was.home || was.tab !== current)) noteFrom = { ...was, app: current, steps: noteTrail.length };
}
let noteFrom = null; // 노트에서 앱을 열기 전의 화면
async function noteBack() {
  const from = noteFrom;
  noteFrom = null;
  if (!from.home && tabs.has(from.tab)) { current = from.tab; return show(); }
  groupId = from.group;
  keepNotes = true;
  try { await home(true); } finally { keepNotes = false; }
  drawNotes();
}
$('noteOpen').onclick = () => openNoteApp(group());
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
// 연결한 기기끼리 비공개 저장소의 notes.json 으로 노트를 맞춤. notes.md 는 읽기용으로 함께 올림
let sync = null; // { owner, repo, token, sent: { 항목 id: 내용 }, base: 마지막으로 본 저장소 내용, at } — 백업에는 넣지 않음
let syncing = false, syncTimer = 0, syncError = '';
const saveSync = () => req(meta('readwrite').put(sync, 'sync'));
const signatures = () => Object.fromEntries(groups.flatMap(g => g.items.map(i => [i.id, JSON.stringify([g.name, i.text, i.done])])));
function pending() {
  const now = signatures(), sent = sync?.sent || {};
  return Object.keys({ ...sent, ...now }).filter(k => now[k] !== sent[k]).length;
}
// ── 화면 전환: 쓰기 · 목록 · 답변 ──
let backTo = ''; // 목록에서 항목을 꾹 눌러 쓰기로 왔으면 끝난 뒤 돌아감
const view = () => $('panel').dataset.view;
function setView(name) {
  if (name !== 'list' && picked) showPick(false, false);
  if (name !== 'write') editing = null;
  else if (groupId === SUM && !editing) groupId = ALL; // 모아보기에는 입력칸이 없음
  $('panel').dataset.view = name;
  for (const b of $('noteTabs').children) { b.classList.toggle('on', b.dataset.view === name); b.setAttribute('aria-selected', b.dataset.view === name); }
  drawNotes();
  if (name === 'answers') { drawClaude(); fetchReplies(); }
}
let noteTrail = []; // 뒤로가기로 돌아갈 노트 화면
for (const b of $('noteTabs').children) b.onclick = () => {
  backTo = '';
  if (b.dataset.view !== view()) noteTrail.push(view());
  setView(b.dataset.view);
};
function drawSync() {
  drawClaude();
  const n = pending();
  $('noteSync').textContent = !sync ? 'GitHub 연결'
    : syncing && n ? '맞추는 중…'
    : n ? `안 올라간 항목 ${n}개` + (!navigator.onLine ? ' · 오프라인' : syncError ? ' · 실패' : '')
    : 'GitHub와 맞춤';
  $('syncState').textContent = syncError
    || (sync?.at ? '마지막으로 맞춘 때: ' + new Date(sync.at).toLocaleString('ko') : '');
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
// 항목 하나 = [노트 이름, 내용, 완료, 만든 때]
const noteItems = () => Object.fromEntries(groups.flatMap(g => g.items.map(i => [i.id, [g.name, i.text, !!i.done, i.at || 0]])));
const key = v => JSON.stringify(v ?? null);
const sameItems = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => key(a[k]) === key(b[k]));
// 지난번에 본 것(base)에서 바뀐 쪽을 따름. 양쪽 다 바뀌었으면 이 기기 것, 한쪽이 지웠으면 고친 쪽을 남김
function mergeItems(base, local, remote) {
  const out = {};
  for (const id of new Set([base, local, remote].flatMap(Object.keys))) {
    const b = key(base[id]), l = local[id], r = remote[id];
    const v = key(l) === b ? r : key(r) === b ? l : l || r;
    if (v) out[id] = v;
  }
  return out;
}
function groupNamed(name) {
  let g = name === COMMON ? groups.find(x => x.id === ALL) : groups.find(x => x.id !== ALL && x.name === name);
  if (!g) groups.push(g = { id: name === COMMON ? ALL : uid(), name, fileId: null, items: [] });
  return g;
}
// 합친 결과를 이 기기의 노트에 반영. 바뀐 것이 있으면 true
function applyItems(items) {
  const have = new Set(), emptied = new Set();
  let changed = false;
  for (const g of [...groups]) for (const it of [...g.items]) {
    const v = items[it.id];
    if (v && v[0] === g.name) {
      have.add(it.id);
      if (it.text !== v[1] || !!it.done !== v[2]) {
        if (it.text !== v[1]) it.seen = false;
        it.text = v[1]; it.done = v[2]; changed = true;
      }
    } else { // 지워졌거나 다른 노트로 옮겨감
      g.items.splice(g.items.indexOf(it), 1);
      emptied.add(g); changed = true;
    }
  }
  for (const [id, [name, text, done, at]] of Object.entries(items)) {
    if (have.has(id)) continue;
    const list = groupNamed(name).items, where = list.findIndex(x => (x.at || 0) < at); // 최근 것이 위
    list.splice(where < 0 ? list.length : where, 0, { id, text, done, at });
    changed = true;
  }
  groups = groups.filter(g => !emptied.has(g) || g.items.length || g.fileId || g.id === ALL);
  return changed;
}
const unbase64 = text => new TextDecoder().decode(Uint8Array.from(atob(text.replace(/\s/g, '')), c => c.charCodeAt(0)));
async function readFile(c, name) {
  const res = await github(c, '/contents/' + name, { may404: true });
  return res.ok ? res.json() : null;
}
const writeFile = (c, name, text, sha) => github(c, '/contents/' + name, { method: 'PUT', body: JSON.stringify({ message: '수정 노트 올림', content: base64(text), sha }) });
// 저장소의 노트를 받아 합치고, 이 기기에서 바뀐 것을 올림
async function upload() {
  if (!sync || syncing || !navigator.onLine) return drawSync();
  const c = sync;
  syncing = true; syncError = ''; drawSync();
  try {
    await requirePrivate(c);
    const old = await readFile(c, 'notes.json');
    // 항목을 누르거나 고치는 중에는 목록을 바꾸지 않고 조금 뒤에 다시
    if (touching || press || picked || editing) { syncing = false; drawSync(); return queueSync(); }
    if (sync !== c) { syncing = false; return; }
    const remote = old ? JSON.parse(unbase64(old.content)).items : {};
    const merged = mergeItems(old ? c.base || {} : {}, noteItems(), remote);
    const changed = applyItems(merged);
    c.base = remote; // 올리기에 실패해도 이 기기에서 바뀐 것이 그대로 남게
    await saveSync();
    if (changed) {
      await req(meta('readwrite').put(groups, 'notes'));
      if (!$('panel').hidden) drawNotes();
    }
    const dirty = !old || !sameItems(merged, remote), sent = signatures();
    if (dirty) {
      await writeFile(c, 'notes.json', JSON.stringify({ v: 1, items: merged }), old?.sha);
      c.base = merged; c.md = false;
    }
    if (!c.md) {
      await writeFile(c, 'notes.md', markdown(), (await readFile(c, 'notes.md'))?.sha);
      c.md = true;
    }
    if (sync === c) { c.sent = sent; c.at = Date.now(); await saveSync(); }
  } catch (err) {
    if (/GitHub (409|422)/.test(err.message)) { syncing = false; return queueSync(2000); } // 다른 기기가 먼저 올림
    syncError = err.message;
  }
  syncing = false; drawSync();
  if (!syncError && pending()) queueSync(); // 맞추는 동안 바뀐 것
}
// 노트를 열어 둔 동안에는 다른 기기에서 바뀐 것을 주기적으로 받음
setInterval(() => { if (sync && !document.hidden && !$('panel').hidden) upload(); }, 30000);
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
  const c = { owner, repo, token: $('syncToken').value.trim() || sync?.token, sent: same ? sync.sent : {}, base: same ? sync.base : {}, at: same ? sync.at : 0 };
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
// 버전 글자를 누르면 뷰어와 앱의 업데이트 기록 (history.json 은 history.py 가 만듦)
$('viewerVer').onclick = async () => {
  $('backupBox').close();
  const list = $('historyList');
  list.replaceChildren(el('p', 'hint', '불러오는 중'));
  $('historyBox').showModal();
  try {
    const text = await fresh('history.json').catch(() => fetch('history.json').then(r => r.ok ? r.text() : Promise.reject()));
    list.replaceChildren(...JSON.parse(text).map(([when, name, v]) => {
      const row = el('div', 'history-row');
      row.append(el('span', 'history-when', when), el('span', '', `${name} ${v}`));
      return row;
    }));
  } catch { list.replaceChildren(el('p', 'hint', '기록을 불러오지 못했어요')); }
};
// ── 백업 파일 ── 'HVBK2\n' + 목록(JSON) 바이트 수 + '\n' + 목록 + 앱이 맡긴 파일(사진·음악 등)의 내용
// 파일 내용은 글자로 바꾸거나 한꺼번에 읽지 않고 그대로 이어 붙임
const MAGIC = 'HVBK2\n';
// Blob 이 섞인 값을 JSON 에 담을 수 있게 바꿈. 내용은 parts 에 따로 모음
function pack(v, parts) {
  const go = x => pack(x, parts);
  if (v === undefined) return { $hv: 'none' };
  if (v === null || typeof v !== 'object') return v;
  if (v instanceof Blob) return { $hv: 'blob', i: parts.push(v) - 1, type: v.type, name: v.name, at: v.lastModified };
  if (v instanceof ArrayBuffer) return { $hv: 'buffer', i: parts.push(new Blob([v])) - 1 };
  if (ArrayBuffer.isView(v)) return { $hv: 'view', i: parts.push(new Blob([v])) - 1, kind: v.constructor.name };
  if (v instanceof Date) return { $hv: 'date', at: v.getTime() };
  if (v instanceof Map) return { $hv: 'map', list: [...v].map(([k, x]) => [go(k), go(x)]) };
  if (v instanceof Set) return { $hv: 'set', list: [...v].map(go) };
  if (Array.isArray(v)) return v.map(go);
  const list = Object.entries(v).map(([k, x]) => [k, go(x)]);
  return '$hv' in v ? { $hv: 'object', list } : Object.fromEntries(list);
}
async function unpack(v, parts) {
  const go = x => unpack(x, parts);
  const each = async list => { const out = []; for (const x of list) out.push(await go(x)); return out; };
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return each(v);
  const entries = async list => { const out = []; for (const [k, x] of list) out.push([k, await go(x)]); return out; };
  switch (v.$hv) {
    case undefined: return Object.fromEntries(await entries(Object.entries(v)));
    case 'object': return Object.fromEntries(await entries(v.list));
    case 'none': return undefined;
    case 'blob': {
      const b = parts[v.i];
      const type = String(v.type || '');
      return typeof v.name === 'string' ? new File([b], v.name, { type, lastModified: v.at }) : b.slice(0, b.size, type);
    }
    case 'buffer': return parts[v.i].arrayBuffer();
    case 'view': {
      const buf = await parts[v.i].arrayBuffer();
      return new (v.kind === 'DataView' ? DataView : globalThis[v.kind])(buf);
    }
    case 'date': return new Date(v.at);
    case 'map': return new Map(await each(v.list));
    case 'set': return new Set(await each(v.list));
    default: throw new Error('알 수 없는 백업 내용');
  }
}
async function makeBackup() {
  const apps = await loadAll();
  const s = appFiles('readonly'), k = s.getAllKeys(), v = s.getAll();
  await new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onabort = () => no(s.transaction.error); });
  const ids = new Set(apps.map(r => r.id)), parts = [], appfiles = [];
  k.result.forEach(([id, name], i) => {
    const value = v.result[i];
    // 앱에 저장해 둔 GitHub 토큰(파일함의 연결 설정)은 백업에 넣지 않음
    if (!ids.has(id) || typeof value?.token === 'string') return;
    appfiles.push([id, name, pack(value, parts)]);
  });
  const head = new Blob([JSON.stringify({ app: 'html-viewer', version: 2, files: apps, notes: groups, wallpaper: wall, theme,
    dirs: await loadDirs(), termDirs: await loadTermDirs(), appfiles, sizes: parts.map(p => p.size) })]);
  const name = `html-viewer-backup-${new Date().toLocaleDateString('sv')}.json`;
  return new File([MAGIC, `${head.size}\n`, head, ...parts], name, { type: 'application/json' });
}
// 새 형식과 예전 형식(JSON 하나)을 모두 읽음. 읽을 수 없으면 null
async function readBackup(f) {
  try {
    const start = await f.slice(0, 32).text();
    if (!start.startsWith(MAGIC)) return { data: JSON.parse(await f.text()), parts: [] };
    const length = start.slice(MAGIC.length).split('\n')[0];
    let at = MAGIC.length + length.length + 1;
    const data = JSON.parse(await f.slice(at, at += Number(length)).text());
    const parts = data.sizes.map(n => f.slice(at, at += n));
    return at === f.size ? { data, parts } : null; // 덜 저장된 파일
  } catch { return null; }
}
$('export').onclick = async () => {
  $('backupBox').close();
  let file;
  try { file = await makeBackup(); }
  catch (err) { return say('백업 파일을 만들지 못했습니다: ' + err.message); }
  // 아이패드에서는 공유 창의 "파일에 저장"을 사용
  if (/iPad|iPhone|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (err) {
      if (err.name === 'AbortError') return;
      // 파일이 커서 만드는 데 오래 걸리면 공유 창이 거절되므로 한 번 더 눌러 달라고 함
      if (err.name === 'NotAllowedError' && await ask('백업 파일을 만들었습니다.', { ok: '저장' })) {
        try { await navigator.share({ files: [file] }); return; }
        catch (again) { if (again.name === 'AbortError') return; }
      }
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};
// ── 정보 ── 검색창에 info 나 information 을 치고 Enter: 저장 공간과 앱별 크기
const sizeText = n => {
  let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)}${['B', 'KB', 'MB', 'GB'][i]}`;
};
async function appSizes() {
  const s = appFiles('readonly'), k = s.getAllKeys(), v = s.getAll();
  await new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onabort = () => no(s.transaction.error); });
  const kept = new Map();
  k.result.forEach(([id], i) => {
    const parts = [], text = new Blob([JSON.stringify(pack(v.result[i], parts))]);
    kept.set(id, (kept.get(id) || 0) + parts.reduce((sum, p) => sum + p.size, text.size));
  });
  const sizes = new Map();
  for (const r of await loadAll()) {
    // 숨긴 앱(터미널, 사진 보관함)은 이름을 드러내지 않고 합쳐서 보여 줌
    const name = r.hidden || r.terminal ? '기타' : r.trashed ? `${r.name} (휴지통)` : r.name;
    const size = new Blob([r.html, JSON.stringify(r.store || {})]).size + (kept.get(r.id) || 0);
    sizes.set(name, (sizes.get(name) || 0) + size);
  }
  return [...sizes].sort((a, b) => b[1] - a[1]);
}
async function openInfo() {
  const list = $('infoList');
  const row = (label, value) => {
    const line = el('div', 'history-row');
    line.append(el('span', '', label), el('span', 'history-when', value));
    return line;
  };
  list.replaceChildren(el('p', 'hint', '계산하는 중'));
  $('infoBox').showModal();
  const space = await navigator.storage?.estimate?.().catch(() => null);
  const sizes = await appSizes();
  list.replaceChildren(
    row('뷰어 버전', $('viewerVer').textContent),
    row('사용 중', space ? sizeText(space.usage) : '알 수 없음'),
    row('한도 (약)', space ? sizeText(space.quota) : '알 수 없음'),
    el('p', 'hint', '앱별 크기'),
    ...sizes.map(([name, size]) => row(name, sizeText(size))));
}
$('search').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || !['info', 'information'].includes(searched())) return;
  e.preventDefault();
  $('search').value = '';
  $('search').blur();
  render();
  openInfo().catch(() => say('정보를 불러오지 못했습니다.'));
});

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
  const { data, parts } = await readBackup(f) || {};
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
  const kept = Array.isArray(data.appfiles) ? data.appfiles : [];
  const count = kept.length ? `\n앱에 저장한 파일 ${kept.length}개도 함께 불러옵니다.` : '';
  if (!await ask(`앱 ${data.files.length}개를 불러올까요?\n이름이 같은 앱은 백업 내용으로 바뀝니다.${count}`)) return;
  for (const id of [...tabs.keys()]) closeTab(id);
  const have = await loadAll();
  const newIds = new Map(); // 백업 속 앱 id → 지금 앱 id
  for (const src of data.files) {
    // txt 파일은 폴더가 다르면 이름이 같아도 다른 파일
    const old = have.find(r => r.name === src.name && !!r.txt === !!src.txt && (!src.txt || r.folder === src.folder));
    const rec = { ...src, store: src.store || {} };
    if (old) rec.id = old.id; else if (src.id !== 'gallery') delete rec.id;
    // 터미널은 열 때마다 내장 파일로 덮어쓰므로, 백업의 내용이 터미널 권한으로 실행되지 않음
    if (old?.terminal || src.terminal) rec.terminal = true; else delete rec.terminal;
    if (old?.hidden || src.hidden) rec.hidden = true; else delete rec.hidden;
    newIds.set(src.id, await save(rec));
  }
  // 앱이 맡긴 파일. 지금 있는 것은 지우지 않고, 이름이 같은 것만 백업 내용으로 바꿈
  let failed = 0;
  for (const [from, name, packed] of kept) {
    if (!newIds.has(from)) continue;
    try {
      const value = await unpack(packed, parts);
      const s = appFiles('readwrite');
      const end = new Promise((ok, no) => { s.transaction.oncomplete = ok; s.transaction.onabort = () => no(s.transaction.error); });
      s.put(value, [newIds.get(from), name]);
      await end;
    } catch { failed++; }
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
  if (data.theme === 'light' || data.theme === 'dark' || data.theme === 'auto') {
    theme = data.theme;
    try { localStorage.setItem('hv-theme', theme); } catch {}
    applyWall();
  }
  if (data.wallpaper) await setWall(data.wallpaper);
  await render();
  say(failed ? `불러왔습니다. 저장한 파일 ${failed}개는 저장 공간이 부족하거나 읽을 수 없어 빠졌습니다.` : '불러왔습니다.');
}
