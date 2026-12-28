'use strict';
// ── 홈 화면: 폴더, 메뉴, 배경화면, 되돌리기, 열고 닫는 효과 ──

// ── 팝업 ──
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
// 팝업 바깥 여백을 누르면 닫힘
for (const box of document.querySelectorAll('dialog')) {
  let outside = false;
  const isOut = e => e.target === box;
  box.addEventListener('pointerdown', e => { outside = isOut(e); });
  box.addEventListener('click', e => { if (outside && isOut(e)) box.close(); outside = false; });
}

$('home').addEventListener('click', e => {
  if (!$('panel').hidden && !e.target.closest('#homeNotes')) $('panel').hidden = true;
});

// ── 길게 눌러 뜨는 메뉴 (단계별) ──
function menu(rec) {
  const box = $('menu');
  const done = async () => { await save(rec); drawTabs(); await render(); };
  const run = fn => async () => { box.close(); await fn(); };
  const page = (title, rows, back) => {
    $('menuTitle').textContent = title;
    $('menuBack').hidden = !back;
    $('menuBack').onclick = back || null;
    $('menuItems').replaceChildren(...rows.map(([text, fn, more, cls]) => {
      const b = el('button', cls || 'row-btn', text);
      if (more) b.append(el('span', 'chev', '›'));
      b.onclick = more ? fn : run(fn);
      return b;
    }));
  };
  const rename = () => {
    const name = (prompt('새 이름', rec.name) || '').trim();
    if (name) { rec.name = name; renameNotes(rec); return done(); }
  };
  const replace = () => pick($('replacePicker'), async f => {
    rec.html = decode(await f.arrayBuffer());
    if (!rec.customIcon) rec.icon = await findIcon(rec.html);
    await done();
    if (tabs.has(rec.id)) mount(tabs.get(rec.id));
    alert('파일을 교체했습니다.');
  });
  const icons = () => page('아이콘', [
    ['GitHub에서 가져오기', async () => {
      const input = prompt('저장소 (아이디/저장소)', rec.repo || '');
      if (!input) return;
      try {
        await githubIcon(rec, input);
        rec.emoji = ''; rec.customIcon = true; await done();
      } catch (err) {
        alert(err instanceof TypeError ? '인터넷 연결을 확인해 주세요.' : err.message);
      }
    }],
    ['사진에서 고르기', () => pick($('iconPicker'), async f => {
      rec.icon = await shrink(f); rec.emoji = ''; rec.customIcon = true; await done();
    })],
    ['이모지 입력', () => {
      const v = prompt('이모지 한 글자 (비우면 원래 아이콘)', rec.emoji || '');
      if (v === null) return;
      rec.emoji = [...new Intl.Segmenter().segment(v.trim())][0]?.segment || '';
      if (!rec.emoji) { rec.customIcon = false; rec.icon = undefined; }
      return done();
    }]
  ], settings);
  const settings = () => page('설정', [
    ['이름 변경', rename],
    ['파일 교체 (입력 내용 유지)', replace],
    ['아이콘', icons, true],
    ['터미널로 숨기기', () => hideAsTerminal(rec)]
  ], main);
  const main = () => page(label(rec), [
    [rec.fav ? '즐겨찾기 해제' : '즐겨찾기', () => { rec.fav = !rec.fav; return done(); }],
    ['설정', settings, true],
    ...(rec.folder ? [['폴더에서 빼기', () => leaveFolder(rec.id)]] : []),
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
  box.append(...members.slice(0, 9).map(iconEl));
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

async function drawFolder() {
  if (!openFolderId) return;
  const members = (await load()).filter(r => r.folder === openFolderId && !r.terminal).sort(byOrder);
  const dir = (await loadDirs()).find(d => d.id === openFolderId);
  if (members.length < 2 && !dir) return closeFolder();
  $('folderName').value = members[0]?.folderName || dir?.name || '폴더';
  $('folderDelete').hidden = members.length > 0;
  $('folderList').replaceChildren(...members.map(r => appTile(r, closeFolder)));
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
  let members = all.filter(r => 'f' + r.folder === targetKey).sort(byOrder);
  const dir = (await loadDirs()).find(d => 'f' + d.id === targetKey);
  if (!members.length && dir) {
    rec.folder = dir.id; rec.folderName = dir.name;
    return save(rec);
  }
  if (!members.length) {
    const first = all.find(r => 'a' + r.id === targetKey);
    if (!first) return;
    const name = (prompt('폴더 이름', '폴더') || '').trim() || '폴더';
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
  if (!rec?.folder) return;
  rec.order = Math.floor(all.filter(r => r.folder === rec.folder).sort(byOrder).at(-1).order ?? all.length) + .5;
  delete rec.folder; delete rec.folderName;
  await save(rec);
  await render();
  await drawFolder();
}

$('folderName').onchange = async () => {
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
    const ids = els.map(li => Number(li.dataset.id));
    const members = all.filter(r => ids.includes(r.id));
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
  ['검정', 'linear-gradient(#000,#000)', '#2c2c2e', '#77777d', '#3a3a3f']
];
let wall = { preset: 0 };

// 시간에 따라 바뀌는 배경: [파일, 팝업 색, 아이콘 밝은 색, 어두운 색]
const SKY = {
  dawn: ['wall-dawn.jpg', '#3d3c66', '#d8a0c0', '#8a6a9c'],
  morning: ['wall-morning.jpg', '#28485a', '#6cc0e0', '#2f7a9c'],
  day: ['wall-day.jpg', '#1f4a58', '#5cc8d0', '#1f7f8c'],
  sunset: ['wall-sunset.jpg', '#4a2f55', '#ffa274', '#c8605a'],
  evening: ['wall-evening.jpg', '#33244e', '#c890e0', '#80509c'],
  night: ['wall-night.jpg', '#252a58', '#a0a8ff', '#5a5cc8']
};
const PLACE = { lat: 37.14, lon: 127.15 }; // 경기 남부

// 그날의 일출·일몰 시각을 기기 시각의 분 단위로 어림 계산 (오차 몇 분)
function sunTimes(date) {
  const n = Math.round((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 1)) / 864e5);
  const g = 2 * Math.PI * n / 365, c = Math.cos, s = Math.sin, rad = Math.PI / 180;
  const eq = 229.18 * (.000075 + .001868 * c(g) - .032077 * s(g) - .014615 * c(2 * g) - .040849 * s(2 * g));
  const dec = .006918 - .399912 * c(g) + .070257 * s(g) - .006758 * c(2 * g) + .000907 * s(2 * g) - .002697 * c(3 * g) + .00148 * s(3 * g);
  const half = Math.acos(c(90.833 * rad) / (c(PLACE.lat * rad) * c(dec)) - Math.tan(PLACE.lat * rad) * Math.tan(dec)) / rad;
  const noon = 720 - 4 * PLACE.lon - eq - date.getTimezoneOffset();
  return { rise: noon - 4 * half, set: noon + 4 * half };
}
function timeSlot(now = new Date()) {
  const m = now.getHours() * 60 + now.getMinutes(), { rise, set } = sunTimes(now);
  if (m < rise - 60 || m >= set + 100) return 'night';
  if (m < rise + 30) return 'dawn';
  if (m < 660) return 'morning';
  if (m < set - 90) return 'day';
  return m < set + 20 ? 'sunset' : 'evening';
}

// 달의 위상: 0 삭, 0.5 보름 (평균 삭망월 기준, 하루 안팎의 오차)
const moonPhase = (t = Date.now()) => ((t - Date.UTC(2000, 0, 6, 18, 14)) / 864e5 / 29.530588853) % 1;

// 저녁·밤 그림 위에 오늘 모양의 달을 그림
async function moonSky(file, phase) {
  const img = new Image();
  img.src = file;
  await img.decode();
  const cv = document.createElement('canvas');
  const S = cv.width = cv.height = img.naturalWidth;
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0);
  const x = .72 * S, y = .3 * S, r = .036 * S, k = Math.cos(2 * Math.PI * phase), lit = (1 - k) / 2;
  const halo = g.createRadialGradient(x, y, r, x, y, r * 5);
  halo.addColorStop(0, `rgba(190,200,255,${.35 * lit})`);
  halo.addColorStop(1, 'rgba(190,200,255,0)');
  g.fillStyle = halo;
  g.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
  g.translate(x, y);
  g.fillStyle = 'rgba(44,50,100,.94)' /* 그늘진 면: 뒤의 별을 가림 */;
  g.beginPath(); g.arc(0, 0, r, 0, 2 * Math.PI); g.fill();
  if (phase > .5) g.scale(-1, 1); // 보름 뒤에는 왼쪽이 밝음
  g.fillStyle = '#f4f2e6';
  g.beginPath();
  g.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
  g.ellipse(0, 0, Math.abs(k) * r, r, 0, Math.PI / 2, -Math.PI / 2, k > 0);
  g.fill();
  return URL.createObjectURL(await new Promise(ok => cv.toBlob(ok, 'image/jpeg', .9)));
}
const skyCss = url => `linear-gradient(#0002,#0002), url("${url}") center / cover`;
let moon = { key: '', url: '' };
function showMoon(file) {
  const key = file + new Date().toDateString();
  if (moon.key === key) return moon.url && ($('home').style.background = skyCss(moon.url));
  if (moon.url) URL.revokeObjectURL(moon.url);
  const next = moon = { key, url: '' };
  moonSky(file, moonPhase()).then(url => {
    if (moon !== next) return URL.revokeObjectURL(url);
    next.url = url;
    if (wall.auto && !wall.photo) applyWall();
  }).catch(() => { moon.key = ''; });
}

// 사진의 평균 색에서 색상은 살리고 밝기를 맞춤 (무채색 사진은 회색 유지)
function photoIcons(tint) {
  const [r, g, b] = tint.match(/\d+/g).map(v => v / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const h = !d ? 0 : 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  const s = d && d / max > .12 ? 60 : 5;
  return [`hsl(${h} ${s}% 68%)`, `hsl(${h} ${s}% 45%)`];
}
function applyWall() {
  let [, css, tint, light, dark] = WALLS[wall.preset] || WALLS[0];
  let slot, file;
  if (wall.auto) {
    slot = timeSlot();
    [file, tint, light, dark] = SKY[slot];
    css = skyCss(file);
  }
  $('home').style.background = wall.photo
    ? `linear-gradient(#0001,#0001), url("${wall.photo}") center / cover` : css;
  document.documentElement.style.setProperty('--tint', wall.photo ? wall.tint : tint);
  const [a, b] = wall.photo ? photoIcons(wall.tint) : [light, dark];
  document.documentElement.style.setProperty('--icon-a', a);
  document.documentElement.style.setProperty('--icon-b', b);
  if (slot === 'night' || slot === 'evening') showMoon(file);
}
async function setWall(next) {
  wall = next;
  applyWall();
  try { await req(meta('readwrite').put(wall, 'wallpaper')); }
  catch { alert('배경화면을 저장하지 못했습니다. 저장 공간을 확인해 주세요.'); }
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
