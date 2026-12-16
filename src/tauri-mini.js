// window.miniApi for the floating timer (mini-widget.html).
(function () {
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  window.miniApi = {
    onTimerState: (callback) => listen('timer-state', (event) => callback(event.payload)),
    getState: () => invoke('timer_get'),
    restoreMainWindow: () => invoke('restore_main_window'),
    stopTimer: () => invoke('stop_timer_from_widget'),
    pause: () => invoke('timer_pause'),
    resume: () => invoke('timer_resume'),
  };

  const ICONS = {
    pause: '<svg viewBox="0 0 24 24"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
    stop: '<svg viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>',
    skip: '<svg viewBox="0 0 24 24"><path d="M6 18l8.5-6L6 6v12zm10-12v12h2V6h-2z"/></svg>',
  };

  const widget = document.getElementById('widget');
  const timeEl = document.getElementById('time');
  const courseEl = document.getElementById('course');
  const pauseBtn = document.getElementById('pause-btn');
  const stopBtn = document.getElementById('stop-btn');
  let current = null;

  const setIcon = (btn, name) => {
    if (btn.dataset.icon !== name) {
      btn.dataset.icon = name;
      btn.innerHTML = ICONS[name];
    }
  };
  const setTitle = (btn, title) => {
    btn.title = title;
    btn.setAttribute('aria-label', title);
  };
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

  function render(snap) {
    current = snap;
    const running = !!(snap && snap.isStudying);
    const onBreak = running && snap.phase === 'break';
    const paused = running && !!snap.paused;
    const inRoom = running && !!snap.inRoom;

    widget.classList.toggle('break', onBreak);
    widget.classList.toggle('paused', paused);
    setText(timeEl, running ? snap.timeStr || '00:00:00' : '00:00:00');

    // What the clock is doing, then the subject.
    const label = snap && snap.courseLabel ? snap.courseLabel : '';
    let line;
    if (!running) line = 'No session running';
    // On a break the backend's label is the kind of break.
    else if (onBreak) line = inRoom ? 'Room break' : snap.longBreak ? 'Long break' : 'Short break';
    else if (paused) line = `Paused${label ? ` · ${label}` : ''}`;
    else if (inRoom) line = `Study room${label ? ` · ${label}` : ''}`;
    else line = label || 'No subject';
    setText(courseEl, line);
    courseEl.title = line;

    // A study room keeps everyone on one schedule: it can't be paused, and
    // leaving it asks first, in the main window. Click the widget to get there.
    pauseBtn.classList.toggle('is-hidden', !running || inRoom);
    setIcon(pauseBtn, paused ? 'play' : 'pause');
    pauseBtn.classList.toggle('paused', paused);
    setTitle(pauseBtn, paused ? 'Resume' : 'Pause');

    stopBtn.classList.toggle('is-hidden', !running || inRoom);
    setIcon(stopBtn, onBreak ? 'skip' : 'stop');
    setTitle(stopBtn, onBreak ? 'Skip break' : 'Stop and save');
  }

  // The widget can open in the middle of a session, even a paused one, which
  // sends no ticks: ask for the state now rather than wait for the next one.
  let heard = false;
  window.miniApi.onTimerState((snap) => { heard = true; render(snap); });
  render(null);
  window.miniApi.getState().then((snap) => { if (!heard) render(snap); }).catch((err) => console.error(err));

  // One action at a time: a double click shouldn't pause and resume, or stop twice.
  let busy = false;
  async function act(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (err) { console.error(err); } finally { busy = false; }
  }

  pauseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    act(() => (current && current.paused ? window.miniApi.resume() : window.miniApi.pause()));
  });
  stopBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    act(() => window.miniApi.stopTimer());
  });

  // WebView2 ignores -webkit-app-region, so drag the frameless widget by hand.
  // Moving a few pixels with the button held starts a native drag; a plain
  // click opens inmo. A drag never counts as that click.
  let downAt = null;
  let dragged = false;
  window.addEventListener('mousedown', (e) => {
    dragged = false;
    if (e.button === 0 && !e.target.closest('button')) downAt = { x: e.screenX, y: e.screenY };
  });
  window.addEventListener('mousemove', (e) => {
    if (!downAt) return;
    if (!(e.buttons & 1)) { downAt = null; return; } // released outside the window
    if (Math.abs(e.screenX - downAt.x) + Math.abs(e.screenY - downAt.y) > 3) {
      downAt = null;
      dragged = true;
      window.__TAURI__.window.getCurrentWindow().startDragging().catch((err) => console.error(err));
    }
  });
  window.addEventListener('mouseup', () => { downAt = null; });
  widget.addEventListener('click', (e) => {
    if (dragged || e.target.closest('button')) { dragged = false; return; }
    act(() => window.miniApi.restoreMainWindow());
  });
})();
