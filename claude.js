'use strict';
// ── Claude에게 요청 ── 노트 저장소에 requests/ 파일을 올리고 release를 만들면 Claude 예약 작업이 시작됨
// 답은 같은 저장소의 replies.md에서 읽음. 오프라인이면 적어 두었다가 연결되면 보냄
let box = { msgs: [], replies: '', releasedAt: 0 }; // msgs: { id, kind: 'chat'|'notes', text, at, up, sentAt }
let flushing = false, flushTimer = 0, askError = '', picked = null, drawn = '';
const saveBox = () => req(meta('readwrite').put(box, 'claude'));
const stamp = () => new Date().toISOString().replace(/\D/g, '');

async function claudeLoad() {
  box = (await req(meta('readonly').get('claude'))) || box;
  drawClaude(); flush();
}

const lineOf = (g, i) => `- [${g.name}] ${i.text.replace(/\n/g, '\n  ')}`;
// 아직 안 보낸 노트 요청은 완료한 항목을 빼고, 고친 항목은 지금 내용으로
function textOf(m) {
  if (m.sentAt || !m.items) return m.text;
  return inOrder().flatMap(g => g.items.filter(i => m.items.includes(i.id) && !i.done).map(i => lineOf(g, i))).join('\n');
}
// 예약했거나 요청 중(답이 아직 없음)인 노트 항목을 색으로 표시. 목록은 다시 그리지 않고 색만 바꿈
function markAsked() {
  const open = box.msgs.filter(m => m.kind === 'notes' && !answerFor(m.id));
  const ids = new Set(open.flatMap(m => m.items || []));
  const lines = new Set(open.filter(m => !m.items).flatMap(m => m.text.split(/\n(?=- \[)/))); // v2.06 까지 보낸 요청
  const asked = new Set(groups.flatMap(g => g.items.filter(i => ids.has(i.id) || lines.has(lineOf(g, i))).map(i => i.id)));
  for (const row of document.querySelectorAll('#noteList li[data-id], #pickBox label[data-id]')) row.classList.toggle('asked', asked.has(row.dataset.id));
}

// replies.md 에서 그 요청 번호가 제목에 있는 구역만 골라냄
function answerFor(id) {
  return box.replies.split(/^(?=## )/m)
    .filter(s => s.startsWith('## ') && s.split('\n')[0].includes(id))
    .map(s => s.slice(s.indexOf('\n') + 1).trim()).filter(Boolean).join('\n\n');
}
// 답 제목의 "2026-12-29 18:03" (서울 시각)
function answeredAt(id) {
  const head = box.replies.split('\n').find(l => l.startsWith('## ') && l.includes(id));
  const t = head?.match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d)/);
  return t ? new Date(`${t[1]}T${t[2]}:00+09:00`).getTime() : 0;
}
const stateOf = m => answerFor(m.id) ? '답 도착'
  : m.sentAt ? '보냄 · 답을 기다리는 중 (몇 분 걸릴 수 있음)'
  : !navigator.onLine ? '대기 중: 인터넷에 연결되면 보냅니다'
  : askError ? '보내지 못했습니다. ' + askError
  : '보내는 중…';

async function addRequest(kind, text, items) {
  box.msgs.push({ id: 'ask-' + stamp(), kind, text, items, at: Date.now() });
  box.msgs = box.msgs.slice(-100);
  askError = '';
  await saveBox();
  drawClaude(); flush();
}
const requestFile = m => `# 요청\n\n종류: ${m.kind === 'notes' ? '체크한 노트' : '직접 쓴 글'}\n보낸 때: ${new Date(m.at).toLocaleString('sv')}\n\n${m.text}\n`;

async function flush() {
  clearTimeout(flushTimer);
  const todo = box.msgs.filter(m => !m.sentAt);
  if (!sync || flushing || !todo.length || !navigator.onLine) return drawClaude();
  // 연달아 보내면 작업이 겹치므로 1분 간격으로 모아서 신호를 보냄
  const wait = 60000 - (Date.now() - box.releasedAt);
  if (wait > 0) { flushTimer = setTimeout(flush, wait); return drawClaude(); }
  // 방금 완료한 항목은 '되돌리기'가 사라진 뒤에 빼고 보냄
  if (todo.some(m => m.items && undone.some(q => m.items.includes(q.item.id)))) { flushTimer = setTimeout(flush, 1000); return drawClaude(); }
  const c = sync;
  flushing = true; askError = ''; drawClaude();
  try {
    await requirePrivate(c);
    const sent = [], dropped = [];
    for (const m of todo) {
      const path = `/contents/requests/${m.id}.md`;
      const old = await github(c, path, { may404: true });
      const sha = old.ok ? (await old.json()).sha : undefined;
      const text = textOf(m);
      if (!text) { // 모두 완료한 요청은 보내지 않음 (올리다 만 파일이 있으면 지움)
        if (sha) await github(c, path, { method: 'DELETE', body: JSON.stringify({ message: '요청 취소', sha }) });
        dropped.push(m);
        continue;
      }
      if (!sha || m.items) await github(c, path, { method: 'PUT', body: JSON.stringify({ message: '요청 올림', content: base64(requestFile({ ...m, text })), sha }) });
      sent.push([m, text]);
    }
    if (sent.length) {
      await github(c, '/releases', { method: 'POST', body: JSON.stringify({ tag_name: 'run-' + stamp(), name: '뷰어 요청' }) });
      box.releasedAt = Date.now();
      for (const [m, text] of sent) { m.text = text; m.sentAt = box.releasedAt; }
    }
    box.msgs = box.msgs.filter(m => !dropped.includes(m));
    await saveBox();
  } catch (err) { askError = err.message; }
  flushing = false; drawClaude();
  if (!askError && box.msgs.some(m => !m.sentAt)) flush();
}

async function fetchReplies() {
  if (!sync || !navigator.onLine) return;
  try {
    const res = await github(sync, '/contents/replies.md', { may404: true });
    if (!res.ok) return;
    const data = await res.json();
    const text = new TextDecoder().decode(Uint8Array.from(atob(data.content.replace(/\s/g, '')), c => c.charCodeAt(0)));
    if (text !== box.replies) { box.replies = text; await saveBox(); drawClaude(); }
  } catch {} // 다음에 다시 확인
}

// ── 대화 화면 ──
function bubble(cls, text) {
  const d = document.createElement('div');
  d.className = cls; d.textContent = text; return d;
}
const clock = t => new Date(t).toLocaleTimeString('ko', { hour: 'numeric', minute: '2-digit' });
const dayOf = t => new Date(t).toLocaleDateString('ko', { month: 'long', day: 'numeric', weekday: 'short' });
// 체크해서 보낸 노트는 "[앱] 내용" 줄을 카드 모양으로
function mine(m) {
  if (m.kind !== 'notes') return bubble('me', m.text);
  const d = bubble('me notes', '');
  for (const item of textOf(m).split(/\n(?=- \[)/)) {
    const [, app, text] = item.match(/^- \[([^\]]*)\] ([\s\S]*)$/) || [0, '', item];
    const row = bubble('item', '');
    row.append(bubble('tag', app), bubble('what', text.replace(/\n {2}/g, '\n')));
    d.append(row);
  }
  return d;
}
function welcome(text) {
  const d = bubble('welcome', '');
  d.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 4c2 12 8 18 20 20-12 2-18 8-20 20-2-12-8-18-20-20 12-2 18-8 20-20z"/></svg><strong></strong><span></span>';
  d.querySelector('strong').textContent = '무엇을 고쳐 드릴까요?';
  d.querySelector('span').textContent = text;
  return d;
}
function drawClaude() {
  drawAsk();
  if (!tabs.has('claude')) return;
  let day = '';
  const rows = box.msgs.filter(m => textOf(m)).flatMap(m => {
    const answer = answerFor(m.id), out = [];
    if (dayOf(m.at) !== day) out.push(bubble('day', day = dayOf(m.at)));
    out.push(mine(m), bubble('state', answer ? clock(m.at) : clock(m.at) + ' · ' + stateOf(m)));
    if (answer) {
      out.push(bubble('reply', answer));
      const t = answeredAt(m.id);
      if (t) out.push(bubble('when', `${dayOf(t)} ${clock(t)}`));
    }
    else if (m.sentAt) {
      const dots = bubble('reply typing', '');
      dots.innerHTML = '<i></i><i></i><i></i>';
      dots.setAttribute('aria-label', '답을 기다리는 중');
      out.push(dots);
    }
    return out;
  });
  if (!sync) rows.push(welcome('먼저 노트의 "GitHub 연결"을 해 주세요.'));
  else if (!rows.length) rows.push(welcome('고칠 점이나 궁금한 것을 적어 주세요. 답은 몇 분 걸릴 수 있어요.'));
  const now = rows.map(r => r.className + r.textContent).join('\n');
  $('claudeSend').disabled = !sync || !$('claudeText').value.trim();
  if (now === drawn) return;
  drawn = now;
  $('claudeLog').replaceChildren(...rows);
  $('claudeLog').scrollTop = $('claudeLog').scrollHeight;
}
// 입력칸은 글 길이만큼 늘어남
function grow() {
  const t = $('claudeText');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 160) + 'px';
  $('claudeSend').disabled = !sync || !t.value.trim();
}
$('claudeText').addEventListener('input', grow);
// 화면 키보드가 올라오면 입력칸이 가리지 않게 높이를 맞춤.
// 손가락으로 화면을 당길 때도 visualViewport 값이 바뀌므로, 입력 중이고 키보드만큼 줄었을 때만 적용
function fit() {
  const v = visualViewport;
  const keys = v && talking() && document.activeElement === $('claudeText') ? innerHeight - v.height : 0;
  $('claude').style.bottom = keys > 120 ? Math.max(0, keys - Math.max(0, v.offsetTop)) + 'px' : '';
}
$('claudeText').addEventListener('focus', fit);
$('claudeText').addEventListener('blur', fit);
visualViewport?.addEventListener('resize', fit);
visualViewport?.addEventListener('scroll', fit);
// 다른 앱처럼 탭으로 열림. 파일이 아니라 뷰어의 화면이라 앱 목록에는 저장하지 않음
const CLAUDE_ICON = 'data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%20512%20512%27%3E%3Cdefs%3E%3ClinearGradient%20id%3D%27g%27%20x1%3D%270%27%20y1%3D%270%27%20x2%3D%271%27%20y2%3D%271%27%3E%3Cstop%20offset%3D%270%27%20stop-color%3D%27%23a48bff%27/%3E%3Cstop%20offset%3D%271%27%20stop-color%3D%27%235b45c4%27/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect%20width%3D%27512%27%20height%3D%27512%27%20rx%3D%27115%27%20fill%3D%27url%28%23g%29%27/%3E%3Cpath%20d%3D%27M256%2076c19%20108%2072%20161%20180%20180-108%2019-161%2072-180%20180-19-108-72-161-180-180%20108-19%20161-72%20180-180z%27%20fill%3D%27%23fff%27/%3E%3C/svg%3E';
const talking = () => current === 'claude' && !$('view').hidden && $('home').hidden;
function openClaude() {
  zoom?.cancel();
  home(false);
  current = 'claude';
  if (!tabs.has(current)) tabs.set(current, { rec: { id: current, name: 'Claude', icon: CLAUDE_ICON }, frame: $('claude'), screen: true });
  drawn = '';
  show();
  drawClaude(); grow(); fit(); flush(); fetchReplies();
}
$('claudeSend').onclick = () => {
  const text = $('claudeText').value.trim();
  if (!sync || !text) return;
  $('claudeText').value = '';
  grow();
  $('claudeText').focus();
  addRequest('chat', text);
};
$('claudeText').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !(e.altKey || e.metaKey || e.ctrlKey) || e.repeat) return;
  e.preventDefault();
  setTimeout(() => $('claudeSend').click()); // 한글 조합이 끝난 뒤에
});
$('search').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || searched() !== 'claude') return;
  e.preventDefault();
  $('search').value = '';
  $('search').blur();
  render();
  openClaude();
});

// ── 수정 노트에서 골라 보내기 ──
const openItems = () => inOrder().flatMap(g => g.items.filter(i => !i.done).map(i => ({ g, i })));
function showPick(on) {
  if (on) showReply(false);
  picked = on ? new Set() : null;
  $('pickBox').hidden = !on;
  $('noteList').hidden = on;
  if (on) {
    let last = null;
    $('pickBox').replaceChildren(...openItems().flatMap(({ g, i }) => {
      const row = document.createElement('label'), check = document.createElement('input'), text = document.createElement('span');
      row.dataset.id = i.id;
      check.type = 'checkbox';
      check.onchange = () => {
        if (check.checked) picked.add(i.id); else picked.delete(i.id);
        row.classList.toggle('picked', check.checked);
        drawAsk();
      };
      // 입력 중이면 초점을 옮기지 않고 고르기만 함 (label 은 누르면 체크 상자로 초점이 감)
      row.onclick = e => {
        if (document.activeElement !== $('noteText')) return;
        e.preventDefault(); check.checked = !check.checked; check.onchange();
      };
      text.textContent = i.text;
      row.append(check, text);
      if (last === g) return [row];
      last = g;
      return [bubble('head', g.name), row];
    }));
  }
  drawAsk();
}
function drawAsk() {
  markAsked();
  if (!sync && picked) return showPick(false);
  $('noteAsk').hidden = !sync;
  $('pickCancel').hidden = !picked;
  $('noteAsk').textContent = picked ? `보내기 (${picked.size})` : 'Claude에게 요청';
  const last = [...box.msgs].reverse().find(m => m.kind === 'notes' && textOf(m));
  $('askState').hidden = !sync || (!picked && !last);
  $('askState').textContent = picked ? '고칠 항목을 눌러 주세요.' : last ? '마지막 요청: ' + stateOf(last) : '';
}
$('noteAsk').onclick = async () => {
  if (!picked) {
    if (!openItems().length) return say('남은 항목이 없습니다.');
    return showPick(true);
  }
  const list = openItems().filter(({ i }) => picked.has(i.id));
  if (!list.length) return say('보낼 항목을 골라 주세요.');
  const text = list.map(({ g, i }) => lineOf(g, i)).join('\n');
  showPick(false);
  await addRequest('notes', text, list.map(({ i }) => i.id));
};
$('pickCancel').onclick = () => showPick(false);

// 연결되면 보내고, 답을 기다리는 동안에는 1분마다 확인 (Claude 사용량은 들지 않음)
const waiting = () => box.msgs.some(m => m.sentAt && !answerFor(m.id));
const wake = () => { if (!document.hidden) { flush(); if (waiting()) fetchReplies(); } };
addEventListener('online', () => setTimeout(wake, 1000));
addEventListener('offline', () => drawClaude());
document.addEventListener('visibilitychange', () => setTimeout(wake, 1000));
setInterval(() => { if (!document.hidden && (talking() || !$('panel').hidden) && waiting()) fetchReplies(); }, 60000);
