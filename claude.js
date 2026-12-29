'use strict';
// ── Claude에게 요청 ── 노트 저장소에 requests/ 파일을 올리고 release를 만들면 Claude 예약 작업이 시작됨
// 답은 같은 저장소의 replies.md에서 읽음. 오프라인이면 적어 두었다가 연결되면 보냄
let box = { msgs: [], replies: '', releasedAt: 0 }; // msgs: { id, kind: 'chat'|'notes', text, at, up, sentAt }
let flushing = false, flushTimer = 0, askError = '', picked = null, drawn = '', pickNote = '';
let dropping = new Set(); // 고르기 화면에서 취소하려고 누른 항목. '저장'·'보내기'를 눌러야 취소됨
const saveBox = () => req(meta('readwrite').put(box, 'claude'));
const stamp = () => new Date().toISOString().replace(/\D/g, '');

async function claudeLoad() {
  box = (await req(meta('readonly').get('claude'))) || box;
  drawClaude(); flush();
}

const lineOf = (g, i) => `- [${g.name}] ${i.text.replace(/\n/g, '\n  ')}`;
const chunks = text => text.split(/\n(?=- \[)/);
const isOff = (m, id) => !!m.off?.includes(id);
// 아직 안 보낸 노트 요청에 담길 항목: 완료하거나 취소한 것은 빼고, 고친 항목은 지금 내용으로
const unsent = m => inOrder().flatMap(g => g.items.filter(i => m.items.includes(i.id) && !i.done && !isOff(m, i.id)).map(i => [i.id, lineOf(g, i)]));
const textOf = m => m.sentAt || !m.items ? m.text : unsent(m).map(p => p[1]).join('\n');
// 보낸 요청에서 취소한 항목의 줄을 뺀 나머지
function restOf(m) {
  const now = new Map(groups.flatMap(g => g.items.map(i => [i.id, lineOf(g, i)])));
  const gone = new Set((m.off || []).map(id => m.lines?.[id] ?? now.get(id)));
  return chunks(m.text).filter(c => !gone.has(c)).join('\n');
}
function cancelled(m) {
  if (!m.off) return false;
  const ids = m.lines ? Object.keys(m.lines) : m.items;
  return ids ? ids.every(id => isOff(m, id)) : !restOf(m);
}
// 보낸 뒤에 고친 항목은 새 항목으로 봄. 앱 이름이 바뀐 것은 무시하고 내용만 비교
const lineText = line => line.replace(/^- \[[^\]]*\] /, '');
function sameAsSent(m, g, i) {
  if (m.items && !m.sentAt) return true; // 아직 안 보낸 요청은 지금 내용으로 보냄
  const now = lineText(lineOf(g, i)), line = m.lines?.[i.id];
  return line ? lineText(line) === now : chunks(m.text).some(c => lineText(c) === now);
}
const holds = (m, g, i) => !isOff(m, i.id) && (!m.items || m.items.includes(i.id)) && sameAsSent(m, g, i); // items 가 없는 것은 v2.06 까지 보낸 요청
// 예약·기다림 취소. 이미 보낸 요청은 저장소의 요청 파일에서 그 항목을 지움
async function cancelAsks(list) {
  let started = false;
  for (const { g, i } of list) {
    const open = box.msgs.filter(m => m.kind === 'notes' && !answerFor(m.id) && holds(m, g, i));
    for (const m of open) { m.off = [...(m.off || []), i.id]; m.dirty = true; }
    started ||= open.some(m => m.sentAt);
  }
  await saveBox();
  drawClaude(); flush();
  return started;
}
// 요청한 노트 항목에 상태 표시: 예약 중(위쪽 화살표)·대기(멈춘 시계)·작업 중(바늘이 도는 시계) / 답 받음(반영된 버전, 버전이 없으면 체크 그림). 목록은 다시 그리지 않고 표시만 바꿈
// 고친 답에 처음 적힌 버전 번호
const started = m => !!m.sentAt && !!box.progress?.includes(m.id);
// 이번에 보낸 묶음의 진행: 답이 아직 없는 요청(12시간 안)부터 지금까지 보낸 항목 가운데 끝난 개수
function progressText() {
  const sent = box.msgs.filter(m => m.kind === 'notes' && m.sentAt && !cancelled(m));
  const open = sent.filter(m => !answerFor(m.id) && Date.now() - m.sentAt < 12 * 3600000);
  if (!open.length) return '';
  const from = Math.min(...open.map(m => m.sentAt));
  const ids = m => (m.lines ? Object.keys(m.lines) : m.items || [m.id]).filter(id => !isOff(m, id));
  const all = new Set(sent.filter(m => m.sentAt >= from).flatMap(ids)), left = new Set(open.flatMap(ids));
  return `${all.size}개 중 ${all.size - left.size}개 완료`;
}
const fixedIn = id => isFix(id) ? answerFor(id).match(/v\d+(\.\d+)*/)?.[0] : undefined;
// 분침은 5초에 한 바퀴, 시침은 실제 시계처럼 그 1/12 속도(60초에 한 바퀴)
function runClock() {
  const t = document.createElement('template');
  t.innerHTML = '<svg class="run-clock" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7"/><path class="hour" d="M8 8l2.6 1.8"/><path class="min" d="M8 8V3.4"/></svg>';
  return t.content.firstChild;
}
function markAsked() {
  const sent = box.msgs.filter(m => m.kind === 'notes').map(m => [m, !!answerFor(m.id)]);
  const vers = new Map();
  const state = new Map(groups.flatMap(g => g.items.flatMap(i => {
    const mine = sent.filter(([m]) => holds(m, g, i));
    if (!mine.length) return [];
    const open = mine.filter(([, answered]) => !answered);
    // 같은 항목을 여러 번 보냈으면 마지막으로 고친 버전
    const ver = !open.length && mine.map(([m]) => fixedIn(m.id)).filter(Boolean).pop();
    if (ver) vers.set(i.id, ver);
    return [[i.id, !open.length ? '답 받음' : open.some(([m]) => started(m)) ? '작업 중' : open.some(([m]) => m.sentAt) ? '대기' : '예약 중']];
  })));
  for (const row of document.querySelectorAll('#noteList li[data-id], #pickBox label[data-id]')) {
    const s = state.get(row.dataset.id), text = row.querySelector('.body, span');
    const off = !!picked && dropping.has(row.dataset.id);
    row.classList.toggle('asked', !!s && s !== '답 받음' && !off);
    const icon = !!s && !off;
    if (icon) text.dataset.state = s; else delete text.dataset.state;
    const ver = icon && vers.get(row.dataset.id);
    if (ver) text.dataset.ver = ver; else delete text.dataset.ver;
    // 그림 앞 간격은 여백이 아니라 띄어쓰기로: 그림이 다음 줄로 넘어가도 들여쓴 것처럼 보이지 않게
    const gap = text.childNodes[1];
    if (icon && !gap) text.append('  '); else if (!icon) gap?.remove();
    // 작업 중 시계는 두 바늘이 따로 돌아야 해서 그림 파일(mask) 대신 SVG 를 넣음
    const run = icon && !ver && s === '작업 중', face = text.querySelector('.run-clock');
    if (run && !face) text.append(runClock()); else if (!run) face?.remove();
  }
}

// replies.md 에서 그 요청 번호가 제목에 있는 구역만 골라냄.
// 요청마다 파일 전체를 다시 나누면 누를 때 늦어지므로, 내용이 바뀔 때까지 나눈 것과 찾은 답을 기억함
const read = { from: null, parts: [], found: new Map() };
function answerFor(id) {
  if (read.from !== box.replies) {
    read.from = box.replies;
    read.parts = box.replies.split(/^(?=## )/m).filter(s => s.startsWith('## '))
      .map(s => [s.split('\n')[0], s.slice(s.indexOf('\n') + 1).trim()]);
    read.found.clear();
  }
  if (!read.found.has(id)) read.found.set(id, read.parts.filter(([head, body]) => head.includes(id) && body).map(p => p[1]).join('\n\n'));
  return read.found.get(id);
}
// 답 제목의 "2026-12-29 18:03" (서울 시각)
function answeredAt(id) {
  const head = box.replies.split('\n').find(l => l.startsWith('## ') && l.includes(id));
  const t = head?.match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d)/);
  return t ? new Date(`${t[1]}T${t[2]}:00+09:00`).getTime() : 0;
}
// 파일을 고친 답은 제목 끝에 '· 수정'. 그 표시가 없던 예전 답은 '버전 반영' 문구로 가림
function isFix(id) {
  const answer = answerFor(id);
  if (!answer) return false;
  const head = box.replies.split('\n').find(l => l.startsWith('## ') && l.includes(id));
  return /·\s*수정\s*$/.test(head) || /(^|\n)v\d+\.\d+\s*[:에]|v\d+(\.\d+)*[^\n]{0,20}(반영|올렸|고쳤)/.test(answer);
}
// 수정 노트에 보이는 것: 노트에서 보낸 요청과, 직접 쓴 글 가운데 파일을 고친 것
const inNotes = m => m.kind === 'notes' || isFix(m.id);
const stateOf = m => answerFor(m.id) ? '답 도착'
  : m.sentAt && cancelled(m) ? '취소함' + (m.dirty ? ' · 연결되면 반영' : '')
  : m.sentAt ? '보냄 · 답을 기다리는 중'
  : !navigator.onLine ? '대기 중: 인터넷에 연결되면 보냅니다'
  : askError ? '보내지 못했습니다. ' + askError
  : '보내는 중…';

async function addRequest(kind, text, items) {
  box.msgs.push({ id: 'ask-' + stamp(), kind, text, items, at: Date.now() });
  box.msgs = box.msgs.slice(-2000); // 지난 기록은 record 화면에서 봄
  askError = '';
  await saveBox();
  drawClaude(); flush();
}
const requestFile = m => `# 요청\n\n종류: ${m.kind === 'notes' ? '체크한 노트' : '직접 쓴 글'}\n보낸 때: ${new Date(m.at).toLocaleString('sv')}\n\n${m.text}\n`;

async function flush() {
  clearTimeout(flushTimer);
  let todo = box.msgs.filter(m => !m.sentAt);
  const edits = box.msgs.filter(m => m.sentAt && m.dirty); // 보낸 뒤에 항목을 취소한 요청
  if (!sync || flushing || !(todo.length + edits.length) || !navigator.onLine) return drawClaude();
  if (todo.length) {
    // 연달아 보내면 작업이 겹치므로 1분 간격으로 모아서 신호를 보냄
    let wait = 60000 - (Date.now() - box.releasedAt);
    // 방금 완료한 항목은 '되돌리기'가 사라진 뒤에 빼고 보냄
    if (wait <= 0 && todo.some(m => m.items && undone.some(q => m.items.includes(q.item.id)))) wait = 1000;
    if (wait > 0) {
      flushTimer = setTimeout(flush, wait); todo = [];
      if (!edits.length) return drawClaude();
    }
  }
  const c = sync;
  flushing = true; askError = ''; drawClaude();
  try {
    await requirePrivate(c);
    // 요청 파일을 올리거나 고치고, 남은 항목이 없으면 지움
    const put = async (m, text, write) => {
      const path = `/contents/requests/${m.id}.md`;
      const old = await github(c, path, { may404: true });
      const sha = old.ok ? (await old.json()).sha : undefined;
      if (!text) {
        if (sha) await github(c, path, { method: 'DELETE', body: JSON.stringify({ message: '요청 취소', sha }) });
      } else if (write(sha)) await github(c, path, { method: 'PUT', body: JSON.stringify({ message: '요청 올림', content: base64(requestFile({ ...m, text })), sha }) });
    };
    for (const m of edits) {
      m.dirty = false;
      try { await put(m, cancelled(m) ? '' : restOf(m), sha => sha); } catch (err) { m.dirty = true; throw err; }
    }
    const sent = [], dropped = [];
    for (const m of todo) {
      m.dirty = false;
      const lines = m.items && unsent(m), text = textOf(m);
      await put(m, text, sha => !sha || m.items);
      if (text) sent.push([m, text, lines]); else dropped.push(m); // 모두 완료·취소한 요청은 보내지 않음
    }
    if (sent.length) {
      await github(c, '/releases', { method: 'POST', body: JSON.stringify({ tag_name: 'run-' + stamp(), name: '뷰어 요청' }) });
      box.releasedAt = Date.now();
      for (const [m, text, lines] of sent) {
        m.text = text; m.sentAt = box.releasedAt;
        if (lines) m.lines = Object.fromEntries(lines);
      }
    }
    box.msgs = box.msgs.filter(m => !dropped.includes(m));
    await saveBox();
  } catch (err) { askError = err.message; await saveBox(); }
  flushing = false; drawClaude();
  if (!askError && box.msgs.some(m => !m.sentAt || m.dirty)) flush();
}

// progress.md: 예약 작업이 시작한 요청 번호를 한 줄씩 적음. replies.md: 답
async function fetchNote(name, key) {
  try {
    const res = await github(sync, '/contents/' + name, { may404: true });
    if (!res.ok) return false;
    const data = await res.json();
    const text = new TextDecoder().decode(Uint8Array.from(atob(data.content.replace(/\s/g, '')), c => c.charCodeAt(0)));
    if (text === box[key]) return false;
    box[key] = text; return true;
  } catch { return false; } // 다음에 다시 확인
}
async function fetchReplies() {
  if (!sync || !navigator.onLine) return;
  const changed = await Promise.all([fetchNote('replies.md', 'replies'), fetchNote('progress.md', 'progress')]);
  if (changed.some(Boolean)) { await saveBox(); drawClaude(); }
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
// ── 수정 노트의 답변 화면: 요청 하나에 카드 하나 ──
const whenText = t => `${dayOf(t)} ${clock(t)}`;
// 요청 번호는 보낸 시각(UTC): ask-YYYYMMDDhhmmssmmm
const sentTime = id => Date.parse(id.replace(/^ask-(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d).*$/, '$1-$2-$3T$4:$5:$6Z')) || 0;
let answersDrawn = '';
const RECENT = 10; // 수정 노트의 답변 화면에 띄우는 수. 나머지는 record 화면에서 봄
// 요청 기록(최신순). 이 기기에 요청 내용이 남아 있지 않은 답(다른 기기에서 보낸 것 등)도 넣음
function history(keep) {
  const mineIds = new Set(box.msgs.map(m => m.id));
  // 이 기기에 요청 내용이 남아 있지 않은 답(다른 기기에서 보낸 것 등)
  const others = [...new Set(box.replies.match(/^## .*$/gm)?.map(h => h.match(/ask-\d+/)?.[0]).filter(Boolean))]
    .filter(id => !mineIds.has(id) && keep({ id })).map(id => ({ id, at: sentTime(id) }));
  return [...box.msgs.filter(m => textOf(m) && keep(m)), ...others].sort((a, b) => b.at - a.at);
}
function drawAnswers() {
  const all = history(inNotes), list = all.slice(0, RECENT);
  const now = JSON.stringify([all.length, list.map(m => [m.id, m.text ? textOf(m) : '', answerFor(m.id) || stateOf(m)])]);
  if (now === answersDrawn) return;
  answersDrawn = now;
  const label = (name, time) => { const d = bubble('label', ''); d.append(Object.assign(document.createElement('b'), { textContent: name }), bubble('', time)); return d; };
  $('replyBox').replaceChildren(...list.map(m => {
    const card = bubble('card', ''), answer = answerFor(m.id);
    card.append(label('요청', m.at ? whenText(m.at) : '시각 모름'));
    if (!m.text) card.append(bubble('request', '이 기기에 요청 내용이 남아 있지 않아요.'));
    else for (const item of chunks(textOf(m))) {
      const [, app, text] = (m.kind === 'notes' && item.match(/^- \[([^\]]*)\] ([\s\S]*)$/)) || [0, '', m.kind === 'notes' ? item : textOf(m)];
      const row = bubble('request', '');
      if (app) row.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: app }));
      row.append(text.replace(/\n {2}/g, '\n'));
      card.append(row);
      if (m.kind !== 'notes') break;
    }
    const reply = bubble('answer', ''), t = answer && answeredAt(m.id);
    reply.append(label('답변', answer ? (t ? whenText(t) : '시각 모름') : '아직 없음'), bubble('', answer ? answer.replace(/\*\*|`/g, '') : stateOf(m)));
    card.append(reply);
    return card;
  }));
  if (all.length > list.length) {
    const more = Object.assign(document.createElement('button'), { className: 'sub more', textContent: '전체 기록 보기' });
    more.onclick = () => { $('panel').hidden = true; closeFolder(); openRecord(); };
    $('replyBox').append(more);
  }
  if (!list.length) $('replyBox').append(bubble('empty', sync ? '아직 보낸 요청이 없어요.' : '"쓰기" 화면에서 GitHub를 연결해 주세요.'));
}
// ── record 화면: 지금까지의 요청과 답을 모두 보여 줌 (검색창에 record + Enter) ──
let recordDrawn = '';
function drawRecord() {
  if (!tabs.has('record')) return;
  let day = '';
  // 요청 내용이나 답에 검색어의 낱말이 모두 들어 있는 것만 (대소문자 구분 없음)
  const words = $('recordFind').value.toLowerCase().split(/\s+/).filter(Boolean);
  const found = m => { const text = `${m.text ? textOf(m) : ''}\n${(answerFor(m.id) || '').replace(/\*\*|`/g, '')}`.toLowerCase(); return words.every(w => text.includes(w)); };
  const rows = history(() => true).filter(found).reverse().flatMap(m => {
    const answer = answerFor(m.id), t = answer && answeredAt(m.id), out = [];
    if (m.at && dayOf(m.at) !== day) out.push(bubble('day', day = dayOf(m.at)));
    out.push(m.text ? mine(m) : bubble('me', '이 기기에 요청 내용이 남아 있지 않아요.'));
    out.push(bubble('state', `요청 ${m.at ? whenText(m.at) : '시각 모름'}${answer ? '' : ' · ' + stateOf(m)}`));
    if (answer) out.push(bubble('reply', answer.replace(/\*\*|`/g, '')), bubble('when', `답변 ${t ? whenText(t) : '시각 모름'}`));
    return out;
  });
  if (!rows.length) rows.push(bubble('day', words.length ? '찾는 내용이 없어요.' : '아직 기록이 없어요.'));
  const now = rows.map(r => r.className + r.textContent).join('\n');
  if (now === recordDrawn) return;
  recordDrawn = now;
  const first = !$('recordLog').childElementCount || $('recordLog').scrollHeight <= $('recordLog').clientHeight;
  $('recordLog').replaceChildren(...rows);
  $('recordLog').scrollTop = $('recordLog').scrollHeight;
  if (first && current === 'record') readyRecord(); // 처음엔 짧다가 답을 받아 길어진 경우
}
// 들어오자마자 누르지 않고도 스크롤되게: 키보드로 넘길 수 있게 초점을 주고,
// 아이패드가 스크롤 영역을 놓치는 경우에 대비해 화면이 그려진 뒤 한 번 다시 잡게 함
function readyRecord() {
  const log = $('recordLog');
  const grab = () => {
    if (current !== 'record') return;
    const at = log.scrollTop;
    log.style.overflow = 'hidden';
    log.offsetHeight;
    log.style.overflow = '';
    log.scrollTop = at;
    if (!document.activeElement?.matches('input,textarea,select')) log.focus({ preventScroll: true });
  };
  requestAnimationFrame(grab);
  // 열리는 움직임(화면 확대) 중에 잡은 스크롤 영역은 아이패드가 놓칠 수 있어, 움직임이 끝난 뒤 한 번 더
  zoom?.finished.then(() => requestAnimationFrame(grab), () => {});
}
function openRecord() {
  zoom?.cancel();
  home(false);
  current = 'record';
  if (!tabs.has(current)) tabs.set(current, { rec: { id: current, name: 'Record', icon: CLAUDE_ICON }, frame: $('record'), screen: true });
  recordDrawn = '';
  $('recordFind').value = '';
  show();
  drawRecord(); fetchReplies();
}
$('recordFind').oninput = drawRecord;
$('search').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.isComposing || searched() !== 'record') return;
  e.preventDefault();
  $('search').value = '';
  $('search').blur();
  render();
  openRecord();
});
function drawClaude() {
  drawAsk();
  drawAnswers();
  drawRecord();
  if (!tabs.has('claude')) return;
  let day = '';
  const rows = box.msgs.filter(m => m.kind !== 'notes' && textOf(m)).flatMap(m => {
    const answer = answerFor(m.id), out = [];
    if (dayOf(m.at) !== day) out.push(bubble('day', day = dayOf(m.at)));
    out.push(mine(m), bubble('state', answer ? clock(m.at) : clock(m.at) + ' · ' + stateOf(m)));
    if (answer && isFix(m.id)) {
      // 수정 결과는 수정 노트에만 보여 줌
      const go = document.createElement('button');
      go.className = 'moved'; go.textContent = '수정 노트의 답변에서 보기';
      go.onclick = async () => { await openNotes(current); setView('answers'); };
      out.push(go);
    } else if (answer) {
      out.push(bubble('reply', answer));
      const t = answeredAt(m.id);
      if (t) out.push(bubble('when', `${dayOf(t)} ${clock(t)}`));
    }
    else if (m.sentAt && !cancelled(m)) {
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
  localStorage.setItem('claudeOpened', Date.now());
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
const openItems = () => screenOrder().flatMap(g => g.items.filter(i => !i.done).map(i => ({ g, i })));
// 목록 ↔ 고르기 화면을 오갈 때 보던 항목이 같은 자리에 있게 함
function topRow(list) {
  if (!list.getClientRects().length) return null;
  const top = list.getBoundingClientRect().top;
  const row = [...list.querySelectorAll('[data-id]')].find(r => r.getBoundingClientRect().bottom > top + 1);
  return { id: row?.dataset.id, y: row ? row.getBoundingClientRect().top - top : 0, scroll: list.scrollTop };
}
function keepRow(list, at) {
  if (!at) return;
  const row = [...list.querySelectorAll('[data-id]')].find(r => r.dataset.id === at.id);
  if (row && at.scroll) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - at.y;
  else list.scrollTop = at.scroll;
}
// 두 화면은 줄 높이와 간격이 조금 달라, 바뀔 때 항목이 새 자리로 미끄러지게 함
const spots = list => new Map([...list.children].map(r => [r.dataset.id || r.textContent, r]));
function glide(list, from) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ease = { duration: 260, easing: 'cubic-bezier(.22,.9,.3,1)' };
  for (const [key, row] of spots(list)) {
    const now = row.getBoundingClientRect(), dy = from.has(key) ? from.get(key) - now.top : 0;
    if (dy) row.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], ease);
  }
}
function showPick(on, move = true) {
  if (!on && !picked) return;
  const old = $(on ? 'noteList' : 'pickBox'), next = $(on ? 'pickBox' : 'noteList');
  const shown = move && old.getClientRects().length; // 다른 화면으로 나가면서 닫을 때는 움직이지 않음
  const from = new Map([...spots(old)].map(([key, r]) => [key, r.getBoundingClientRect().top]));
  const at = topRow($(on ? 'noteList' : 'pickBox'));
  picked = on ? new Set() : null;
  pickNote = '';
  dropping = new Set();
  $('pickBox').hidden = !on;
  $('noteList').hidden = on;
  if (on) {
    let last = null;
    $('pickBox').replaceChildren(...openItems().flatMap(({ g, i }) => {
      const row = document.createElement('label'), check = document.createElement('input'), text = document.createElement('span');
      row.dataset.id = i.id;
      row.classList.toggle('seen', !!i.seen); // 눌러 칠한 색은 고를 때도 그대로
      check.type = 'checkbox';
      check.onchange = () => {
        if (check.checked) picked.add(i.id); else picked.delete(i.id);
        pickNote = '';
        row.classList.toggle('picked', check.checked);
        drawAsk();
      };
      row.onclick = e => {
        // 예약·기다리는 중(빛 테두리)인 항목을 누르면 취소할 것으로 표시, 다시 누르면 되돌림
        if (dropping.has(i.id) || (row.classList.contains('asked') && !check.checked)) {
          e.preventDefault();
          if (!dropping.delete(i.id)) dropping.add(i.id);
          pickNote = dropping.size ? '취소는 아래 버튼을 눌러야 반영됩니다.' : '';
          return drawAsk();
        }
        // 입력 중이면 초점을 옮기지 않고 고르기만 함 (label 은 누르면 체크 상자로 초점이 감)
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
  keepRow(next, at);
  if (shown) glide(next, from);
}
function drawAsk() {
  markAsked();
  if (!sync && picked) return showPick(false);
  $('noteAsk').hidden = !sync || (!!picked && !picked.size && !dropping.size); // 바뀐 것이 없으면 '취소'만
  $('pickCancel').hidden = !picked;
  $('noteAsk').textContent = !picked ? 'Claude에게 요청' : picked.size ? '보내기' : '저장';
  const last = [...box.msgs].reverse().find(m => m.kind === 'notes' && textOf(m));
  $('askState').hidden = !sync || (!picked && !last);
  $('askState').textContent = picked ? pickNote || '고칠 항목을 눌러 주세요.' : last ? (last.sentAt && !askError && progressText()) || '마지막 요청: ' + stateOf(last) : '';
}
$('noteAsk').onclick = async () => {
  if (!picked) {
    if (!openItems().length) return say('남은 항목이 없습니다.');
    return showPick(true);
  }
  const list = openItems().filter(({ i }) => picked.has(i.id));
  const drop = openItems().filter(({ i }) => dropping.has(i.id));
  if (!list.length && !drop.length) return showPick(false);
  const text = list.map(({ g, i }) => lineOf(g, i)).join('\n');
  showPick(false);
  const started = drop.length && await cancelAsks(drop);
  if (list.length) await addRequest('notes', text, list.map(({ i }) => i.id));
  if (started) say('기다림을 취소했습니다. 이미 시작된 작업은 멈추지 않을 수 있어요.');
};
$('pickCancel').onclick = () => showPick(false);

// 연결되면 보내고, 답을 기다리는 동안에는 1분마다 확인 (Claude 사용량은 들지 않음)
const waiting = () => box.msgs.some(m => m.sentAt && !answerFor(m.id) && !cancelled(m));
const wake = () => { if (!document.hidden) { flush(); if (waiting()) fetchReplies(); } };
addEventListener('online', () => setTimeout(wake, 1000));
addEventListener('offline', () => drawClaude());
document.addEventListener('visibilitychange', () => setTimeout(wake, 1000));
setInterval(() => { if (!document.hidden && (talking() || current === 'record' || !$('panel').hidden) && waiting()) fetchReplies(); }, 60000);
