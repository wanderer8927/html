'use strict';
// ── 홈 화면: 폴더, 메뉴, 배경화면, 되돌리기, 열고 닫는 효과 ──

// ── 팝업 ──
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
// 브라우저 기본 창 대신 쓰는 묻는 창. 취소하면 null(입력) / false(확인)
let asking = Promise.resolve();
function ask(text, { input, cancel = true, ok = '확인', warn = false } = {}) {
  const open = () => new Promise(done => {
    const box = $('ask'), field = $('askInput');
    $('askText').textContent = text;
    field.hidden = input === undefined;
    field.value = input ?? '';
    $('askNo').hidden = !cancel;
    $('askYes').textContent = ok;
    $('askYes').className = warn ? 'warn' : '';
    $('askNo').onclick = () => box.close();
    box.returnValue = '';
    box.onclose = () => done(box.returnValue === 'ok' ? (input === undefined ? true : field.value) : input === undefined ? false : null);
    box.showModal();
    if (input !== undefined) field.select();
  });
  return asking = asking.then(open, open);
}
const say = text => ask(text, { cancel: false });
// 팝업 바깥 여백을 누르면 닫힘
for (const box of document.querySelectorAll('dialog')) {
  let outside = false;
  const isOut = e => e.target === box;
  box.addEventListener('pointerdown', e => { outside = isOut(e); });
  box.addEventListener('click', e => { if (outside && isOut(e)) box.close(); outside = false; });
}

// 오른쪽 아래 버튼: 누르면 펼치고, 다른 곳이나 항목을 누르면 접음
document.addEventListener('click', e => {
  const open = !!e.target.closest('#more') && !$('dock').classList.contains('open');
  $('dock').classList.toggle('open', open);
  $('more').setAttribute('aria-expanded', open);
});

$('home').addEventListener('click', e => {
  if (!$('panel').hidden && !e.target.closest('#homeNotes')) $('panel').hidden = true;
});

// ── 길게 눌러 뜨는 메뉴 (단계별) ──
const LINE = {
  '즐겨찾기': 'M12 4l2.4 5 5.4.7-4 3.800 1 5.4-4.800-2.700-4.800 2.700 1-5.400-4-3.800 5.400-.7z',
  '즐겨찾기 해제': 'M12 4l2.4 5 5.4.7-4 3.800 1 5.4-4.800-2.700-4.800 2.700 1-5.400-4-3.800 5.400-.7zM4 4l16 16',
  '설정': 'M4 8h9M19 8h1M4 16h1M11 16h9M16 5v6M8 13v6',
  '폴더에서 빼기': 'M3 7h6l2 2h10v10H3zM12 17v-5M9.5 14.5L12 12l2.5 2.5',
  '삭제': 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  '이름 변경': 'M5 19h4L19 9l-4-4L5 15zM13 7l4 4',
  '파일 교체 (입력 내용 유지)': 'M5 9a7 7 0 0112-3l2 2M19 4v4h-4M19 15a7 7 0 01-12 3l-2-2M5 20v-4h4',
  '아이콘': 'M4 5h16v14H4zM4 17l5-5 4 4 3-3 4 4',
  'GitHub에서 가져오기': 'M12 4v11M8 11l4 4 4-4M5 20h14',
  '사진에서 고르기': 'M4 5h16v14H4zM4 17l5-5 4 4 3-3 4 4',
  '이모지 입력': 'M12 3a9 9 0 100 18 9 9 0 000-18zM8.5 14q3.500 3 7 0M9 9.500v.5M15 9.500v.5'
};
const lineIcon = d => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
};
function menu(rec) {
  const box = $('menu');
  const done = async () => { await save(rec); drawTabs(); await render(); };
  const run = fn => async () => { box.close(); await fn(); };
  const page = (title, rows, back) => {
    $('menuTitle').textContent = title;
    $('menuApp').replaceChildren(...(back ? [] : [iconEl(rec)]));
    $('menuBack').hidden = !back;
    $('menuBack').onclick = back || null;
    $('menuItems').replaceChildren(...rows.map(([text, fn, more, cls]) => {
      const b = el('button', cls || 'row-btn', text);
      if (LINE[text]) b.prepend(lineIcon(LINE[text]));
      if (more) b.append(el('span', 'chev', '›'));
      b.onclick = more ? fn : run(fn);
      return b;
    }));
  };
  const rename = async () => {
    const name = (await ask('새 이름', { input: rec.name }) || '').trim();
    if (name) { rec.name = name; renameNotes(rec); return done(); }
  };
  const replace = () => pick($('replacePicker'), async f => {
    rec.html = decode(await f.arrayBuffer());
    if (!rec.customIcon) rec.icon = await findIcon(rec.html);
    await done();
    if (tabs.has(rec.id)) mount(tabs.get(rec.id));
    await say('파일을 교체했습니다.');
  });
  const icons = () => page('아이콘', [
    ['GitHub에서 가져오기', async () => {
      const input = await ask('저장소 (아이디/저장소)', { input: rec.repo || '' });
      if (!input) return;
      try {
        await githubIcon(rec, input);
        rec.emoji = ''; rec.customIcon = true; await done();
      } catch (err) {
        await say(err instanceof TypeError ? '인터넷 연결을 확인해 주세요.' : err.message);
      }
    }],
    ['사진에서 고르기', () => pick($('iconPicker'), async f => {
      rec.icon = await shrink(f); rec.emoji = ''; rec.customIcon = true; await done();
    })],
    ['이모지 입력', async () => {
      const v = await ask('이모지 한 글자 (비우면 원래 아이콘)', { input: rec.emoji || '' });
      if (v === null) return;
      rec.emoji = [...new Intl.Segmenter().segment(v.trim())][0]?.segment || '';
      if (!rec.emoji) { rec.customIcon = false; rec.icon = undefined; }
      return done();
    }]
  ], settings);
  const settings = () => page('설정', [
    ['이름 변경', rename],
    ['파일 교체 (입력 내용 유지)', replace],
    ['아이콘', icons, true]
  ], main);
  const main = () => page(label(rec), [
    [rec.fav ? '즐겨찾기 해제' : '즐겨찾기', () => { rec.fav = !rec.fav; return done(); }],
    ['설정', settings, true],
    ...(rec.folder || rec.term ? [['폴더에서 빼기', () => leaveFolder(rec.id)]] : []),
    ['삭제', () => removeApp(rec), false, 'row-btn del']
  ]);
  main();
  box.showModal();
}

// ── 삭제와 되돌리기 ──
async function removeApp(rec) {
  const noteIds = groups.filter(g => g.fileId === rec.id).map(g => g.id);
  closeTab(rec.id);
  await req(files('readwrite').delete(rec.id));
  await detachNotes(rec.id);
  await render();
  await drawFolder();
  const toast = el('div', 'toast', `"${label(rec)}" 삭제`);
  const undo = el('button', '', '되돌리기');
  toast.append(undo);
  $('toasts').append(toast);
  const timer = setTimeout(() => { toast.remove(); dropFiles(rec.id).catch(() => {}); }, 8000);
  undo.onclick = async () => {
    clearTimeout(timer); toast.remove();
    await save(rec);
    for (const g of groups) if (noteIds.includes(g.id)) g.fileId = rec.id;
    await saveNotes();
    await render();
    await drawFolder();
  };
}

// ── 폴더: 같은 folder 값을 가진 앱 묶음 (2개 이상일 때 폴더로 보임) ──
const byOrder = (a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name, 'ko');
let openFolderId = null;

function folderIcon(members) {
  const box = el('span', 'ico folder');
  box.append(...members.slice(0, 6).map(iconEl));
  return box;
}

function appTile(rec, extra) {
  const li = el('li');
  li.dataset.id = rec.id;
  li.dataset.key = 'a' + rec.id;
  const open = el('button', 'open');
  open.append(iconEl(rec), el('span', 'name', (rec.fav ? '★ ' : '') + label(rec)));
  open.onclick = () => { const from = open.firstChild.getBoundingClientRect(); extra?.(); run(rec, from); };
  li.append(open);
  return li;
}

// 열린 폴더: 보통 폴더 id, 'TERM', 또는 'TERM/하위폴더 id'
const inTerm = () => !!openFolderId && openFolderId.startsWith(TERM);
async function drawFolder() {
  if (!openFolderId) return;
  const all = (await load()).filter(r => !r.terminal).sort(byOrder);
  const sub = inTerm() ? openFolderId.split('/')[1] : null;
  let members, name, tiles = [];
  if (inTerm()) {
    const dirs = new Map((await loadTermDirs()).map(d => [d.id, d.name]));
    for (const r of all) if (r.term && r.folder) dirs.set(r.folder, r.folderName || dirs.get(r.folder) || '폴더');
    if (sub && !dirs.has(sub)) return openFolder(TERM);
    members = all.filter(r => r.term && (sub ? r.folder === sub : !r.folder));
    name = sub ? 'Terminal / ' + dirs.get(sub) : 'Terminal';
    if (sub) tiles.push(dirTile('‹ Terminal', [], TERM));
    else for (const [id, dirName] of dirs) tiles.push(dirTile(dirName, all.filter(r => r.term && r.folder === id), TERM + '/' + id));
  } else {
    members = all.filter(r => r.folder === openFolderId && !r.term);
    const dir = (await loadDirs()).find(d => d.id === openFolderId);
    if (members.length < 2 && !dir) return closeFolder();
    name = members[0]?.folderName || dir?.name || '폴더';
  }
  $('folderName').value = name;
  $('folderName').readOnly = inTerm(); // 터미널 폴더 이름은 터미널에서 바꿈
  $('folderDelete').hidden = inTerm() || members.length > 0;
  $('folderList').replaceChildren(...tiles, ...members.map(r => appTile(r, closeFolder)));
}
function dirTile(name, members, target) {
  const li = el('li');
  const open = el('button', 'open');
  open.append(folderIcon(members), el('span', 'name', name));
  open.onclick = () => { openFolderId = target; drawFolder(); };
  li.append(open);
  return li;
}
async function openFolder(id) {
  openFolderId = id;
  await drawFolder();
  if (!openFolderId) return;
  $('folder').hidden = false;
  $('folderPanel').animate([{ transform: 'scale(.6)', opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
function closeFolder() { openFolderId = null; $('folder').hidden = true; }

// 홈에 놓인 순서대로 번호를 다시 매김 (폴더 안 순서는 소수점으로 유지)
async function saveHomeOrder(keys) {
  const all = await load();
  const dirs = await loadDirs();
  for (const d of dirs) { const i = keys.indexOf('f' + d.id); if (i >= 0) d.order = i; }
  if (keys.includes('f' + TERM)) await req(meta('readwrite').put(keys.indexOf('f' + TERM), 'termorder'));
  await saveDirs(dirs);
  for (const rec of all) {
    let i = keys.indexOf('a' + rec.id), part = 0;
    if (i < 0 && rec.folder) {
      i = keys.indexOf('f' + rec.folder);
      part = all.filter(r => r.folder === rec.folder).sort(byOrder).indexOf(rec) / 1000;
    }
    if (i >= 0) { rec.order = i + part; await save(rec); }
  }
}

async function addToFolder(dragKey, targetKey) {
  const all = await load();
  const rec = all.find(r => 'a' + r.id === dragKey);
  if (!rec) return;
  if (targetKey === 'f' + TERM) { // Terminal 폴더로 넣기
    if (rec.terminal) return; // 터미널 자신은 홈에 둠
    rec.term = true; delete rec.folder; delete rec.folderName;
    return save(rec);
  }
  let members = all.filter(r => 'f' + r.folder === targetKey).sort(byOrder);
  const dir = (await loadDirs()).find(d => 'f' + d.id === targetKey);
  if (!members.length && dir) {
    rec.folder = dir.id; rec.folderName = dir.name;
    return save(rec);
  }
  if (!members.length) {
    const first = all.find(r => 'a' + r.id === targetKey);
    if (!first) return;
    const name = (await ask('폴더 이름', { input: '폴더' }) || '').trim() || '폴더';
    first.folder = uid(); first.folderName = name;
    await save(first);
    members = [first];
  }
  rec.folder = members[0].folder;
  rec.folderName = members[0].folderName;
  rec.order = (members.at(-1).order ?? 0) + .001;
  await save(rec);
}

async function leaveFolder(id) {
  const all = await load();
  const rec = all.find(r => r.id === id);
  if (rec?.term) { // 하위 폴더 → Terminal → 홈 순으로 한 단계씩 나옴
    if (rec.folder) { delete rec.folder; delete rec.folderName; }
    else delete rec.term;
    await save(rec);
    await render();
    return drawFolder();
  }
  if (!rec?.folder) return;
  rec.order = Math.floor(all.filter(r => r.folder === rec.folder).sort(byOrder).at(-1).order ?? all.length) + .5;
  delete rec.folder; delete rec.folderName;
  await save(rec);
  await render();
  await drawFolder();
}

$('folderName').onchange = async () => {
  if (inTerm()) return;
  const name = $('folderName').value.trim() || '폴더';
  for (const rec of await load()) if (rec.folder === openFolderId) { rec.folderName = name; await save(rec); }
  await saveDirs((await loadDirs()).map(d => d.id === openFolderId ? { ...d, name } : d));
  await render();
};
$('folderDelete').onclick = async () => {
  await saveDirs((await loadDirs()).filter(d => d.id !== openFolderId));
  closeFolder();
  await render();
};
$('folder').onclick = e => { if (e.target === $('folder')) closeFolder(); };

const appMenu = async li => {
  const rec = (await load()).find(r => r.id === Number(li.dataset.id));
  if (rec) menu(rec);
};
sortable($('list'), 'li', {
  canDrag: () => !$('search').value.trim(),
  scroller: $('home'),
  canMerge: drag => drag.dataset.key[0] === 'a',
  onHold: li => li.dataset.id ? appMenu(li) : openFolder(li.dataset.key.slice(1)),
  onDrop: async (els, { el: held, merge, cancelled }) => {
    if (cancelled) return render();
    if (merge) await addToFolder(held.dataset.key, merge.dataset.key);
    else {
      await saveHomeOrder(els.map(li => li.dataset.key));
      $('sort').value = 'manual';
      try { localStorage.setItem('hv-sort', 'manual'); } catch {}
    }
    await render();
  }
});
sortable($('folderList'), 'li', {
  canDrag: () => true,
  bounds: () => $('folderPanel').getBoundingClientRect(),
  onHold: appMenu,
  onDrop: async (els, { el: held, outside, cancelled }) => {
    if (cancelled) return drawFolder();
    if (outside) return leaveFolder(Number(held.dataset.id));
    const all = await load();
    const ids = els.filter(li => li.dataset.id).map(li => Number(li.dataset.id));
    const members = all.filter(r => ids.includes(r.id));
    if (!members.length) return drawFolder();
    const base = Math.floor(Math.min(...members.map(r => r.order ?? all.length)));
    for (const rec of members) { rec.order = base + ids.indexOf(rec.id) / 1000; await save(rec); }
    await drawFolder();
    await render();
  }
});

// ── 배경화면 ──
const WALLS = [ // [이름, 배경, 팝업 색, 아이콘 밝은 색, 어두운 색]
  ['보랏빛', 'linear-gradient(160deg,#202e78,#51309e 55%,#14121f)', '#2e2558', '#a58bff', '#6a48d8'],
  ['바다', 'linear-gradient(160deg,#084a7d,#048a9e 55%,#05233a)', '#0e4152', '#45d0da', '#12889c'],
  ['숲', 'linear-gradient(160deg,#11482a,#248a4c 55%,#0b1f13)', '#1f4630', '#74d494', '#2e8a54'],
  ['노을', 'linear-gradient(160deg,#76205a,#de5836 55%,#2e1028)', '#5c2b3d', '#ffa274', '#d85f45'],
  ['분홍', 'linear-gradient(160deg,#a8307a,#ee6595 55%,#4d1945)', '#713555', '#ff9fc2', '#d35c8b'],
  ['검정', 'linear-gradient(#000,#000)', '#2c2c2e', '#77777d', '#3a3a3f'],
  // 마지막 값 true: 밝은 배경(낮 디자인)
  ['구름', 'linear-gradient(170deg,#bcd6ff,#e3d8fb 52%,#ffe2ec)', '#8f86d8', '#b7a6f5', '#8a78dc', true],
  ['새벽 안개', 'linear-gradient(170deg,#ffe5d4,#f1dbf3 50%,#cbe2ff)', '#b886c4', '#f4b0c6', '#c585bd', true]
];
let wall = { preset: 0 };

// 사진의 평균 색에서 색상은 살리고 밝기를 맞춤 (무채색 사진은 회색 유지)
function photoIcons(tint) {
  const [r, g, b] = tint.match(/\d+/g).map(v => v / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  const s = d && d / max > .12 ? 60 : 5;
  return [`hsl(${h} ${s}% 68%)`, `hsl(${h} ${s}% 45%)`];
}
// 폴더 색: 배경의 아이콘 색에 흰색을 섞어 은은하게
function folderArt(light, dark, pale) {
  const soft = (c, n) => `color-mix(in srgb, ${c} ${n}%, white)`;
  const [top, bottom, back] = pale ? [soft(light, 45), soft(light, 80), light] : [soft(light, 62), light, soft(dark, 85)];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 72 72'><defs><linearGradient id='f' x1='0' y1='0' x2='0' y2='1'><stop offset='0' style='stop-color:${top}'/><stop offset='1' style='stop-color:${bottom}'/></linearGradient></defs><path style='fill:${back}' d='M3 15q0-6 6-6h17q3 0 5 2l3 3q2 2 5 2h24q6 0 6 6v30H3z'/><rect x='3' y='20' width='66' height='44' rx='9' fill='url(#f)'/><path stroke='white' stroke-opacity='.6' d='M11 20.500h50'/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, '%27')}")`;
}
function applyWall() {
  let [, css, tint, light, dark, pale = false] = WALLS[wall.preset] || WALLS[0];
  const live = wall.auto && !wall.photo;
  if (live) [tint, light, dark] = SKY_TINT[timeSlot()];
  if (live) Sky.start();
  else Sky.stop();
  $('home').classList.toggle('live', live);
  if (live) pale = false; // 움직이는 하늘 위의 글자는 늘 흰색
  else if (wall.photo) { // 저장된 색은 평균의 45%
    const [r, g, b] = wall.tint.match(/\d+/g).map(v => v / .45 / 255);
    pale = .299 * r + .587 * g + .114 * b > .65;
  }
  $('home').classList.toggle('pale', pale);
  document.documentElement.dataset.sky = (live ? ['morning', 'day'].includes(timeSlot()) : pale) ? 'day' : 'night';
  // 밝은 배경은 바탕을 뒤에 깔고 그 위에 구름을 흘려보냄
  const cloudy = pale && !wall.photo && !live;
  $('clouds').hidden = !cloudy;
  $('clouds').style.background = cloudy ? css : '';
  $('home').style.background = wall.photo
    ? `linear-gradient(#0001,#0001), url("${wall.photo}") center / cover` : live || cloudy ? 'transparent' : css;
  document.documentElement.style.setProperty('--tint', wall.photo ? wall.tint : tint);
  const [a, b] = wall.photo ? photoIcons(wall.tint) : [light, dark];
  document.documentElement.style.setProperty('--icon-a', a);
  document.documentElement.style.setProperty('--icon-b', b);
  document.documentElement.style.setProperty('--folder', folderArt(a, b, pale));
}
async function setWall(next) {
  wall = next;
  applyWall();
  try { await req(meta('readwrite').put(wall, 'wallpaper')); }
  catch { say('배경화면을 저장하지 못했습니다. 저장 공간을 확인해 주세요.'); }
}
// 사진은 화면에 필요한 크기로 줄이고, 평균 색을 어둡게 해서 팝업 색으로 씀
async function photoWall(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 2732 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const photo = c.toDataURL('image/jpeg', .92);
  const one = document.createElement('canvas');
  one.width = one.height = 1;
  const g = one.getContext('2d');
  g.drawImage(c, 0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return { preset: wall.preset, photo, tint: `rgb(${[r, gr, b].map(v => Math.round(v * .45)).join(',')})` };
}
async function loadWall() {
  wall = (await req(meta('readonly').get('wallpaper'))) || wall;
  applyWall();
}

$('wall').onclick = () => {
  $('wallGrid').replaceChildren(...WALLS.map(([name, css], i) => {
    const b = el('button', !wall.photo && wall.preset === i ? 'swatch on' : 'swatch');
    if (wall.auto) b.className = 'swatch';
    b.style.background = css;
    b.setAttribute('aria-label', name);
    b.onclick = async () => { $('wallBox').close(); await setWall({ preset: i }); };
    return b;
  }));
  $('wallAuto').textContent = wall.auto ? '시간에 따라 바뀌기 ✓' : '시간에 따라 바뀌기';
  $('wallBox').showModal();
};
$('wallAuto').onclick = async () => { $('wallBox').close(); await setWall({ preset: wall.preset, auto: true }); };
// 켜 둔 채로 시간이 지나거나 앱으로 돌아오면 다시 확인
const refreshWall = () => { if (wall.auto) applyWall(); };
setInterval(refreshWall, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshWall(); });
$('wallPhoto').onclick = () => {
  $('wallBox').close();
  pick($('wallPicker'), async f => setWall(await photoWall(f)));
};

// ── 앱 열고 닫는 효과 ──
let zoom = null;
function zoomView(rect, opening) {
  zoom?.cancel();
  if (!rect?.width || matchMedia('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  const small = {
    transform: `translate(${rect.left}px,${rect.top}px) scale(${rect.width / innerWidth},${rect.height / innerHeight})`,
    opacity: 0, borderRadius: '80px'
  };
  const full = { transform: 'none', opacity: 1, borderRadius: '0px' };
  zoom = $('view').animate(opening ? [small, full] : [full, small],
    { duration: opening ? 320 : 260, easing: 'cubic-bezier(.2,.8,.2,1)' });
  return zoom.finished.then(() => true, () => false);
}
const homeIcon = rec => rec && $('list')
  .querySelector(rec.folder && !$('list').querySelector(`[data-key="a${rec.id}"]`)
    ? `[data-key="f${rec.folder}"] .ico` : `[data-key="a${rec.id}"] .ico`)?.getBoundingClientRect();

init().catch(err => alert('앱을 시작하지 못했습니다: ' + err.message));

// ── 잠금 화면 ── 화면을 가리는 용도 (저장된 데이터를 암호화하지는 않음)
const LOCK = '1211b78610929c31e748981c4df7adba9b068e63fd887ec1a3b1af46c2dba1c1';
$('lock').onsubmit = async e => {
  e.preventDefault();
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode($('code').value));
  $('code').value = '';
  if ([...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('') !== LOCK) return;
  $('code').blur();
  $('lock').hidden = true;
  $('home').inert = false;
};
// 입력란을 누르지 않아도 하드웨어 키보드로 바로 입력
// 아이패드는 커서가 없으면 키 입력을 안 줄 수 있어, 열릴 때와 돌아올 때 숨은 입력란에 커서를 둠
const focusCode = () => { if (!$('lock').hidden) $('code').focus({ preventScroll: true }); };
focusCode();
for (const t of [100, 500, 1500]) setTimeout(focusCode, t);
for (const n of ['load', 'pageshow', 'focus']) addEventListener(n, focusCode);
document.addEventListener('visibilitychange', () => { if (!document.hidden) focusCode(); });
addEventListener('keydown', e => {
  if ($('lock').hidden || e.target === $('code') || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Enter') $('lock').requestSubmit();
  else if (e.key === 'Backspace') $('code').value = $('code').value.slice(0, -1);
  else if (e.key.length === 1) $('code').value += e.key;
  else return;
  e.preventDefault();
});
