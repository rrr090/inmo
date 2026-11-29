// Study rooms: studying together with friends. A room is a shared Pomodoro
// schedule; everyone's own timer follows it (timer.rs, RoomPlan), each on
// their own subject, and sessions stay private. The server side is "Study
// rooms" in supabase/schema.sql; this draws the room on the Friends page and a
// banner on the Timer page, and starts and leaves rooms.
//
// friends.js owns the account and the live updates: it calls refreshRooms()
// when it refreshes (a room change signals everyone in it) and draws roomHtml().
import { icon } from './icons.js';
import { showToast, confirmDialog } from './notify.js';
import { escapeHtml, errorText, formatClock } from './format.js';
import { state, activeCourses, getActiveCourse } from './state.js';
import { accountClient } from './account.js';
import { measureOffset, serverNow, toLocalMs } from './servertime.js';

let room = null;        // room_state().room: the room you're in, or null
let invites = [];       // room_state().invites
let seenInvites = null; // room ids already known, so only new invites get a toast
let starting = false;   // between asking the server and the timer starting
let wasInRoom = false;  // the timer followed a room at the last snapshot
let hooks = { render: () => {}, friends: () => [] };
let currentMe = () => null; // the signed-in account's id

const nameOf = (m) => (m.name || m.host_name || '').trim() || 'Unnamed';

// ---------- The schedule ----------

// Same as RoomPlan::at in timer.rs: the phase at `now` (server ms) and the
// seconds left in it.
function phaseAt(r, now) {
  const focusMs = Math.max(1, r.focus_min) * 60_000;
  const cycleMs = focusMs + Math.max(0, r.break_min) * 60_000;
  const into = Math.max(0, now - r.started_at_ms) % cycleMs;
  return into < focusMs
    ? { phase: 'focus', left: Math.ceil((focusMs - into) / 1000) }
    : { phase: 'break', left: Math.ceil((cycleMs - into) / 1000) };
}

const followingRoom = () => Boolean(state.timer?.inRoom);

async function startTimer(sb, r, courseId) {
  await measureOffset(sb);
  // A running session is saved first (a room's too, when switching rooms).
  if (state.timer?.isStudying) await window.api.timerStop();
  await window.api.timerStartRoom(courseId, Math.round(toLocalMs(r.started_at_ms)), r.focus_min * 60, r.break_min * 60);
}

// ---------- Server ----------

export function resetRooms() {
  room = null;
  invites = [];
  seenInvites = null;
}

export async function refreshRooms(sb) {
  try {
    const { data, error } = await sb.rpc('room_state');
    if (error) throw error;
    room = data?.room || null;
    invites = data?.invites || [];
    noticeInvites();
  } catch (err) {
    // A server set up before rooms: the rest of Friends works without them.
    if (!/room_state|schema cache|does not exist/i.test(errorText(err))) console.error('Could not load study rooms:', err);
    room = null;
    invites = [];
  }
  renderBanner();
}

function noticeInvites() {
  if (seenInvites) {
    for (const inv of invites.filter(i => !seenInvites.has(i.room_id))) {
      showToast(`${nameOf(inv)} invited you to study together`, {
        message: `${inv.focus_min}-minute focus blocks, ${inv.break_min}-minute breaks.`,
        type: 'info',
        duration: 15000,
        action: { label: 'Join', onClick: () => joinRoom(inv.room_id) },
      });
    }
  }
  seenInvites = new Set(invites.map(i => i.room_id));
}

async function run(fn, failure) {
  try {
    const sb = await accountClient();
    await fn(sb);
    await refreshRooms(sb);
  } catch (err) {
    showToast(failure, { message: errorText(err), type: 'error', duration: 8000 });
  }
  hooks.render();
}

// ---------- Dialogs ----------

// A dialog with a form; resolves to its FormData, or null if cancelled.
function formDialog({ title, body, confirmLabel }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay open';
    overlay.innerHTML = `
      <form class="modal room-dialog" role="dialog" aria-modal="true" aria-labelledby="room-dialog-title">
        <h2 id="room-dialog-title">${escapeHtml(title)}</h2>
        ${body}
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-action="cancel">Cancel</button>
          <button type="submit" class="btn-primary">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>`;
    const form = overlay.querySelector('form');
    const finish = (result) => {
      document.removeEventListener('keydown', onKeydown, true);
      overlay.remove();
      resolve(result);
    };
    const onKeydown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        finish(null);
      }
    };
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay || event.target.dataset.action === 'cancel') finish(null);
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (form.querySelector('[name="friend"]') && !form.querySelector('[name="friend"]:checked')) {
        showToast('Pick at least one friend', { type: 'error' });
        return;
      }
      finish(new FormData(form));
    });
    document.addEventListener('keydown', onKeydown, true);
    document.body.appendChild(overlay);
    (form.querySelector('input, select') || form.querySelector('button')).focus();
  });
}

function subjectField() {
  const current = getActiveCourse()?.id;
  const options = activeCourses().map(c =>
    `<option value="${escapeHtml(c.id)}"${c.id === current ? ' selected' : ''}>${escapeHtml(c.code ? `${c.code} — ${c.title}` : c.title)}</option>`).join('');
  return `
    <div class="form-group">
      <label for="room-subject">Your subject</label>
      <select id="room-subject" name="subject" required>${options}</select>
    </div>`;
}

const NAMES_NOTE = '<p class="form-hint">Everyone in the room sees each other\'s name and who\'s studying, even people who aren\'t your friends. Your subject, notes and sessions stay private.</p>';

function ensureSubject() {
  if (activeCourses().length) return true;
  showToast('Add a subject first', { message: 'Your sessions in the room are logged to one of your subjects.', type: 'info' });
  return false;
}

async function okToReplaceSession() {
  if (state.timer?.phase !== 'focus' || state.timer.inRoom) return true;
  return confirmDialog({
    title: 'Stop the running session?',
    message: 'It\'s saved first. Then your timer follows the room.',
    confirmLabel: 'Save and join',
    danger: false,
  });
}

async function createRoom() {
  if (!ensureSubject()) return;
  const friends = hooks.friends();
  if (!friends.length) {
    showToast('Add a friend first', { message: 'Rooms are for studying with friends.', type: 'info' });
    return;
  }
  const breakMin = Number.parseInt(await window.api.getSetting('pomodoro_short_break_min'), 10);
  const list = friends.map(p => `
    <label class="room-pick">
      <input type="checkbox" name="friend" value="${escapeHtml(p.user_id)}"${friends.length === 1 ? ' checked' : ''}>
      <span>${escapeHtml((p.display_name || '').trim() || 'Unnamed')}</span>
      ${p.studying ? '<span class="friend-live" title="Studying now"></span>' : ''}
    </label>`).join('');
  const data = await formDialog({
    title: 'Study together',
    confirmLabel: 'Start room',
    body: `
      <p class="modal-text">Everyone follows the same focus blocks and breaks, each on their own subject.</p>
      <div class="form-group">
        <span class="form-label">Invite</span>
        <div class="room-picks">${list}</div>
      </div>
      <div class="room-lengths">
        <div class="form-group">
          <label for="room-focus">Focus (minutes)</label>
          <input id="room-focus" name="focus" type="number" min="5" max="120" required value="${Math.min(120, Math.max(5, state.focusMin || 25))}">
        </div>
        <div class="form-group">
          <label for="room-break">Break (minutes)</label>
          <input id="room-break" name="break" type="number" min="0" max="60" required value="${Number.isFinite(breakMin) ? Math.min(60, Math.max(0, breakMin)) : 5}">
        </div>
      </div>
      ${subjectField()}
      ${NAMES_NOTE}`,
  });
  if (!data || !(await okToReplaceSession())) return;
  starting = true;
  await run(async (sb) => {
    const { error } = await sb.rpc('room_create', {
      invitees: data.getAll('friend'),
      focus_min: Number(data.get('focus')),
      break_min: Number(data.get('break')),
    });
    if (error) throw error;
    await refreshRooms(sb);
    if (room) await startTimer(sb, room, data.get('subject'));
    showToast('Room started', { message: 'Your friends get an invite. Your timer follows the room.' });
  }, 'Could not start the room');
  starting = false;
}

async function joinRoom(roomId) {
  const inv = invites.find(i => i.room_id === roomId);
  if (!ensureSubject()) return;
  if (room && room.id !== roomId) {
    const ok = await confirmDialog({
      title: 'Leave your current room?',
      message: 'You can only be in one room at a time.',
      confirmLabel: 'Leave and join',
      danger: false,
    });
    if (!ok) return;
  }
  const data = await formDialog({
    title: inv ? `Join ${nameOf(inv)}'s room` : 'Join the room',
    confirmLabel: 'Join',
    body: `
      ${inv ? `<p class="modal-text">${inv.focus_min}-minute focus blocks and ${inv.break_min}-minute breaks. You start partway through the current one.</p>` : ''}
      ${subjectField()}
      ${NAMES_NOTE}`,
  });
  if (!data || !(await okToReplaceSession())) return;
  starting = true;
  await run(async (sb) => {
    const { error } = await sb.rpc('room_join', { room: roomId });
    if (error) throw error;
    await refreshRooms(sb);
    if (room) await startTimer(sb, room, data.get('subject'));
  }, 'Could not join the room');
  starting = false;
}

async function rejoin() {
  if (!room || !ensureSubject()) return;
  const data = await formDialog({ title: 'Follow the room again', confirmLabel: 'Start timer', body: subjectField() });
  if (!data || !(await okToReplaceSession())) return;
  starting = true;
  await run(sb => startTimer(sb, room, data.get('subject')), 'Could not start the timer');
  starting = false;
}

async function leaveRoom() {
  const ok = await confirmDialog({
    title: 'Leave the study room?',
    message: followingRoom() ? 'Your timer stops and the current focus block is saved.' : 'The others keep going without you.',
    confirmLabel: 'Leave',
    danger: false,
  });
  if (!ok) return;
  await leave();
}

async function leave() {
  // Stopping the timer leaves the room too (see initRooms).
  if (followingRoom()) {
    await window.api.timerStop().catch(err => console.error(err));
    return;
  }
  await run(async (sb) => {
    const { error } = await sb.rpc('room_leave');
    if (error) throw error;
  }, 'Could not leave the room');
}

async function inviteMore() {
  const inRoom = new Set((room?.members || []).map(m => m.user_id));
  const friends = hooks.friends().filter(p => !inRoom.has(p.user_id));
  if (!friends.length) {
    showToast('All your friends are invited', { type: 'info' });
    return;
  }
  const list = friends.map(p => `
    <label class="room-pick">
      <input type="checkbox" name="friend" value="${escapeHtml(p.user_id)}">
      <span>${escapeHtml((p.display_name || '').trim() || 'Unnamed')}</span>
    </label>`).join('');
  const data = await formDialog({
    title: 'Invite to the room',
    confirmLabel: 'Invite',
    body: `<div class="room-picks">${list}</div>`,
  });
  if (!data) return;
  await run(async (sb) => {
    for (const id of data.getAll('friend')) {
      const { error } = await sb.rpc('room_invite', { room: room.id, friend: id });
      if (error) throw error;
    }
  }, 'Could not invite');
}

export const ROOM_ACTIONS = {
  'room-create': createRoom,
  'room-join': (id) => joinRoom(id),
  'room-decline': (id) => run(async (sb) => {
    const { error } = await sb.rpc('room_decline', { room: id });
    if (error) throw error;
  }, 'Could not decline'),
  'room-leave': leaveRoom,
  'room-rejoin': rejoin,
  'room-invite': inviteMore,
};

// ---------- Drawing ----------

function phaseText(r) {
  const { phase, left } = phaseAt(r, serverNow());
  return `${phase === 'focus' ? 'Focus' : 'Break'} · ${formatClock(left, false)} left`;
}

function membersHtml(r) {
  return (r.members || []).map(m => `
    <span class="room-member${m.joined ? '' : ' invited'}" title="${escapeHtml(m.joined ? (m.live ? 'In a session now' : 'Not studying right now') : 'Invited')}">
      <span class="friend-avatar small" aria-hidden="true">${escapeHtml(nameOf(m).charAt(0).toUpperCase())}</span>
      ${escapeHtml(nameOf(m))}${m.host ? ' <span class="room-host">host</span>' : ''}
      ${m.joined ? (m.live ? '<span class="friend-live"></span>' : '') : '<span class="room-invited">invited</span>'}
    </span>`).join('');
}

// The top of the Friends page: your room, invites, or the button to start one.
export function roomHtml(hasFriends) {
  const inviteCards = invites.map(inv => `
    <div class="friend-row request room-invite">
      <div class="friend-avatar" aria-hidden="true">${escapeHtml(nameOf(inv).charAt(0).toUpperCase())}</div>
      <div class="friend-main">
        <div class="friend-name">${escapeHtml(nameOf(inv))} invited you to study together</div>
        <div class="friend-status">${inv.members} in the room · ${inv.focus_min} min focus, ${inv.break_min} min breaks</div>
      </div>
      <div class="friend-request-actions">
        <button class="btn-primary" data-action="room-join" data-id="${escapeHtml(inv.room_id)}">Join</button>
        <button class="btn-secondary" data-action="room-decline" data-id="${escapeHtml(inv.room_id)}">Decline</button>
      </div>
    </div>`).join('');

  let main = '';
  if (room) {
    const isHost = (room.members || []).some(m => m.host && m.user_id === currentMe());
    const notFollowing = !followingRoom() && !starting;
    main = `
      <div class="room-card">
        <div class="room-head">
          <div>
            <div class="room-title">${icon('users', 16)}Study room</div>
            <div class="room-phase" data-room-phase>${phaseText(room)}</div>
          </div>
          <div class="room-actions">
            ${isHost ? `<button type="button" class="btn-outline" data-action="room-invite">${icon('user-plus', 14)}Invite</button>` : ''}
            <button type="button" class="btn-secondary" data-action="room-leave">Leave</button>
          </div>
        </div>
        <div class="room-members">${membersHtml(room)}</div>
        ${notFollowing ? `
          <div class="room-warning">${icon('info', 14)}<span>Your timer isn't following this room.</span>
            <button type="button" class="link-btn" data-action="room-rejoin">Start it</button></div>` : ''}
      </div>`;
  } else if (hasFriends) {
    main = `
      <div class="room-cta">
        <div>
          <div class="room-title">${icon('users', 16)}Study together</div>
          <div class="section-sub">Invite friends to follow the same focus blocks and breaks, each on your own subject.</div>
        </div>
        <button type="button" class="btn-primary" data-action="room-create">Start a room</button>
      </div>`;
  }
  if (!main && !inviteCards) return '';
  return `<div class="section-box room-box">${inviteCards ? `<div class="friend-list">${inviteCards}</div>` : ''}${main}</div>`;
}

// The Timer page: who you're studying with, while your timer follows a room.
export function renderBanner() {
  const el = document.getElementById('room-banner');
  if (!el) return;
  const show = room && followingRoom();
  el.classList.toggle('is-hidden', !show);
  if (!show) return;
  const others = (room.members || []).filter(m => m.joined && m.user_id !== currentMe()).map(nameOf);
  const with_ = others.length ? `with ${others.slice(0, 3).map(escapeHtml).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}` : 'waiting for friends to join';
  el.innerHTML = `
    ${icon('users', 14)}<span>Studying together ${with_}</span>
    <button type="button" class="link-btn" data-room-banner="friends">Room</button>
    <button type="button" class="link-btn" data-room-banner="leave">Leave</button>`;
}

// ---------- Setup ----------

export function initRooms(options) {
  hooks = { ...hooks, ...options };
  currentMe = options.me || currentMe;
  document.getElementById('room-banner')?.addEventListener('click', (event) => {
    const which = event.target.closest('[data-room-banner]')?.dataset.roomBanner;
    if (which === 'friends') window.switchPage('friends-page');
    if (which === 'leave') leaveRoom();
  });
  // Stopping a room's timer anywhere (here, the tray, the shortcut, the
  // floating timer) leaves the room.
  window.api.onTimerState((snap) => {
    const inRoom = Boolean(snap?.inRoom);
    if (wasInRoom && !inRoom && room && !starting) {
      run(async (sb) => {
        const { error } = await sb.rpc('room_leave');
        if (error) throw error;
        showToast('You left the study room', { type: 'info' });
      }, 'Could not leave the room');
    }
    if (wasInRoom !== inRoom) {
      wasInRoom = inRoom;
      renderBanner();
      hooks.render();
    }
  });
  // The room's clock on the Friends page.
  setInterval(() => {
    if (!room) return;
    document.querySelectorAll('[data-room-phase]').forEach(el => { el.textContent = phaseText(room); });
  }, 1000);
}

export const inStudyRoom = () => Boolean(room);
