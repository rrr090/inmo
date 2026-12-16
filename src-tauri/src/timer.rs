// The study timer. It lives here rather than in the page so it keeps exact time
// while the window is minimized or closed to the tray, and so the tray, the
// global shortcut and the floating widget can all drive the same timer.
//
// The logic is plain functions over (state, connection, now) so it can be tested
// without a clock; the background thread at the bottom feeds it real time.

use std::sync::Mutex;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use crate::db::{self, now_ms, setting_i64, Db};

// A session has to be longer than this to be logged.
pub const MIN_SESSION_SECS: i64 = 30;
// A running session records it's alive this often. A crash loses at most this much.
pub const HEARTBEAT_MS: i64 = 30_000;
// Input within this long counts as "back at the computer" after an idle stretch.
const BACK_THRESHOLD_MS: u64 = 10_000;

// Settings, in minutes unless noted. Defaults match the classic Pomodoro routine.
pub const FOCUS_MIN: (&str, i64) = ("pomodoro_focus_min", 25);
pub const SHORT_BREAK_MIN: (&str, i64) = ("pomodoro_short_break_min", 5);
pub const LONG_BREAK_MIN: (&str, i64) = ("pomodoro_long_break_min", 15);
pub const LONG_BREAK_EVERY: (&str, i64) = ("pomodoro_long_break_every", 4); // pomodoros
pub const IDLE_MIN: (&str, i64) = ("idle_threshold_min", 10); // 0 turns idle detection off
                                                              // Start the next Pomodoro by itself when a break ends.
pub const AUTO_CONTINUE: (&str, bool) = ("pomodoro_auto_continue", false);

// Desktop notifications (shown while the window isn't in front), by type, and
// the chime at the end of a Pomodoro or a break.
pub const NOTIFY_POMODORO: (&str, bool) = ("notify_pomodoro", true); // Pomodoro done, break over
pub const NOTIFY_AWAY: (&str, bool) = ("notify_away", true); // back after an idle stretch
pub const NOTIFY_SESSION: (&str, bool) = ("notify_session", true); // started or saved from the tray/shortcut
pub const SOUND: (&str, bool) = ("pomodoro_sound", true);

pub fn focus_secs(conn: &Connection) -> i64 {
    setting_i64(conn, FOCUS_MIN.0, FOCUS_MIN.1, 1, 180) * 60
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Phase {
    Idle,
    Focus,
    Break,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    Stopwatch,
    Pomodoro,
}

impl Mode {
    pub fn parse(s: &str) -> Mode {
        if s == "pomodoro" {
            Mode::Pomodoro
        } else {
            Mode::Stopwatch
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Mode::Stopwatch => "stopwatch",
            Mode::Pomodoro => "pomodoro",
        }
    }
}

// An idle stretch during a stopwatch session: no input since `from_ms`, and
// input again at `back_ms` once the person returns.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Away {
    pub from_ms: i64,
    pub back_ms: Option<i64>,
}

// A study room's shared schedule (src/rooms.js): focus blocks and breaks one
// after another from `start_ms`, the same for everyone in the room. `start_ms`
// is on this computer's clock (the page converts the server's time).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoomPlan {
    pub start_ms: i64,
    pub focus_secs: i64,
    pub break_secs: i64,
}

// A focus block that would be shorter than this when joining is skipped: the
// timer waits for the next one as a break instead.
pub const ROOM_MIN_FOCUS_SECS: i64 = 60;

impl RoomPlan {
    // The room's phase at `now` and the seconds left in it. A phase with under
    // two seconds left counts as over, so a timer reaching the end of a block a
    // moment early doesn't start a block of a second or two.
    pub fn at(&self, now: i64) -> (Phase, i64) {
        let focus_ms = self.focus_secs.max(1) * 1000;
        let cycle_ms = focus_ms + self.break_secs.max(0) * 1000;
        let into = (now - self.start_ms).max(0) % cycle_ms;
        let (phase, left_ms) =
            if into < focus_ms { (Phase::Focus, focus_ms - into) } else { (Phase::Break, cycle_ms - into) };
        if left_ms < 2000 {
            return self.at(now + left_ms);
        }
        (phase, (left_ms + 999) / 1000)
    }
}

#[derive(Debug)]
pub struct TimerState {
    pub phase: Phase,
    pub mode: Mode,
    pub course_id: Option<String>,
    pub course_code: String,
    pub course_title: String,
    pub start_ms: i64,
    // Countdown length; 0 means counting up (stopwatch).
    pub target_secs: i64,
    pub long_break: bool,
    // Pomodoros finished since the last long break.
    pub pomodoros_done: i64,
    pub last_heartbeat_ms: i64,
    pub away: Option<Away>,
    // What the session is spent on, typed on the Timer page. Kept through a
    // Pomodoro cycle; a manual stop clears it.
    pub note: Option<String>,
    // The to-do item the session is spent on, if one was picked. Same lifetime
    // as the note, and always a task of the session's subject.
    pub task_id: Option<String>,
    // When the running focus session or break was paused; None while it runs.
    // Resuming moves `start_ms` forward by the paused stretch, so it isn't counted.
    pub paused_at: Option<i64>,
    // Set while in a study room: the Pomodoro follows the room's schedule
    // instead of the Pomodoro settings, can't be paused, and keeps going.
    pub room: Option<RoomPlan>,
}

impl Default for TimerState {
    fn default() -> Self {
        TimerState {
            phase: Phase::Idle,
            mode: Mode::Stopwatch,
            course_id: None,
            course_code: String::new(),
            course_title: String::new(),
            start_ms: 0,
            target_secs: 0,
            long_break: false,
            pomodoros_done: 0,
            last_heartbeat_ms: 0,
            away: None,
            note: None,
            task_id: None,
            paused_at: None,
            room: None,
        }
    }
}

pub struct Timer(pub Mutex<TimerState>);

pub fn format_clock(secs: i64, with_hours: bool) -> String {
    let secs = secs.max(0);
    let (h, m, s) = (secs / 3600, (secs % 3600) / 60, secs % 60);
    if with_hours {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{:02}:{s:02}", secs / 60)
    }
}

impl TimerState {
    pub fn elapsed_secs(&self, now: i64) -> i64 {
        let until = self.paused_at.unwrap_or(now);
        ((until - self.start_ms) / 1000).max(0)
    }

    // What the clock shows: time so far for the stopwatch, time left for a countdown.
    pub fn shown_secs(&self, now: i64) -> i64 {
        if self.phase == Phase::Idle {
            return 0;
        }
        if self.target_secs > 0 {
            (self.target_secs - self.elapsed_secs(now)).max(0)
        } else {
            self.elapsed_secs(now)
        }
    }

    pub fn course_label(&self) -> String {
        match self.phase {
            Phase::Idle => "No active subject".into(),
            Phase::Break if self.long_break => "Long break".into(),
            Phase::Break => "Short break".into(),
            Phase::Focus => format!("{} — {}", self.course_code, self.course_title),
        }
    }

    pub fn snapshot(&self, conn: &Connection, now: i64) -> Value {
        let shown = self.shown_secs(now);
        let time_str =
            if self.phase == Phase::Idle { String::new() } else { format_clock(shown, self.target_secs == 0) };
        let every = setting_i64(conn, LONG_BREAK_EVERY.0, LONG_BREAK_EVERY.1, 1, 12);
        json!({
            "phase": match self.phase { Phase::Idle => "idle", Phase::Focus => "focus", Phase::Break => "break" },
            "mode": self.mode.as_str(),
            "isStudying": self.phase != Phase::Idle,
            "paused": self.paused_at.is_some(),
            "courseId": self.course_id,
            "courseLabel": self.course_label(),
            "shownSecs": shown,
            "elapsedSecs": if self.phase == Phase::Idle { 0 } else { self.elapsed_secs(now) },
            "timeStr": time_str,
            "longBreak": self.long_break,
            "pomodorosDone": self.pomodoros_done,
            "longBreakEvery": every,
            "awaySecs": self.away.and_then(|a| a.back_ms.map(|b| (b - a.from_ms) / 1000)),
            "note": self.note,
            "taskId": self.task_id,
            "inRoom": self.room.is_some(),
        })
    }
}

fn course_info(conn: &Connection, course_id: &str) -> rusqlite::Result<Option<(String, String, bool)>> {
    conn.query_row("SELECT code, title, COALESCE(archived, 0) FROM courses WHERE id = ?", [course_id], |r| {
        Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0))
    })
    .optional()
}

// Whether a task exists and belongs to this subject.
fn task_of_course(conn: &Connection, task_id: &str, course_id: &str) -> bool {
    conn.query_row("SELECT 1 FROM tasks WHERE id = ? AND course_id = ?", [task_id, course_id], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

pub fn save_session(
    conn: &mut Connection,
    course_id: &str,
    duration: i64,
    note: Option<&str>,
    task_id: Option<&str>,
) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO study_sessions (course_id, duration, note, task_id) VALUES (?, ?, ?, ?)",
        params![course_id, duration, note, task_id],
    )?;
    tx.execute("UPDATE courses SET total_seconds = total_seconds + ? WHERE id = ?", params![duration, course_id])?;
    tx.commit()
}

fn clear_active(conn: &Connection) {
    if let Err(e) = conn.execute("DELETE FROM active_session WHERE id = 1", []) {
        eprintln!("Failed to clear active session: {e}");
    }
}

// Starts a focus session. Starting while on a break ends the break.
pub fn start(state: &mut TimerState, conn: &Connection, course_id: &str, mode: Mode, now: i64) -> Result<(), String> {
    if state.phase == Phase::Focus {
        return Err("The timer is already running".into());
    }
    let Some((code, title, archived)) = course_info(conn, course_id).map_err(db::err)? else {
        return Err("That subject no longer exists".into());
    };
    if archived {
        return Err("That subject is archived. Restore it to time it again.".into());
    }
    // A task picked for another subject doesn't carry over.
    if state.task_id.as_deref().is_some_and(|t| !task_of_course(conn, t, course_id)) {
        state.task_id = None;
    }
    // Record the session right away so a crash or power cut can't lose it.
    conn.execute(
        "INSERT INTO active_session (id, course_id, start_timestamp, mode, last_heartbeat, note, task_id) VALUES (1, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET course_id = excluded.course_id,
                                       start_timestamp = excluded.start_timestamp,
                                       mode = excluded.mode,
                                       last_heartbeat = excluded.last_heartbeat,
                                       note = excluded.note,
                                       task_id = excluded.task_id",
        params![course_id, now, mode.as_str(), now, state.note, state.task_id],
    )
    .map_err(db::err)?;

    if mode != state.mode {
        state.pomodoros_done = 0;
    }
    state.phase = Phase::Focus;
    state.mode = mode;
    state.course_id = Some(course_id.to_string());
    state.course_code = code;
    state.course_title = title;
    state.start_ms = now;
    state.target_secs = if mode == Mode::Pomodoro { focus_secs(conn) } else { 0 };
    state.long_break = false;
    state.last_heartbeat_ms = now;
    state.away = None;
    state.paused_at = None;
    Ok(())
}

// Joins a study room's schedule on `course_id`: runs the rest of the room's
// current focus block, or of its break (also when the focus block is nearly
// over), then follows the room from there.
pub fn start_room(
    state: &mut TimerState,
    conn: &Connection,
    course_id: &str,
    plan: RoomPlan,
    now: i64,
) -> Result<(), String> {
    if state.phase == Phase::Focus && state.room.is_none() {
        return Err("Stop the running session first".into());
    }
    if plan.focus_secs < 60 || plan.break_secs < 0 {
        return Err("That room's schedule isn't valid".into());
    }
    // Checks the subject and records the session for crash recovery.
    start(state, conn, course_id, Mode::Pomodoro, now)?;
    state.room = Some(plan);
    state.pomodoros_done = 0;
    room_block(state, conn, now);
    Ok(())
}

// Sets the running block to end where the room's current phase ends.
fn room_block(state: &mut TimerState, conn: &Connection, now: i64) {
    let Some(plan) = state.room else { return };
    let (phase, left) = plan.at(now);
    state.start_ms = now;
    state.long_break = false;
    if phase == Phase::Focus && left >= ROOM_MIN_FOCUS_SECS {
        state.target_secs = left;
        return;
    }
    // A break, or a focus block too short to be worth starting: wait it out.
    let wait = if phase == Phase::Focus { left + plan.break_secs.max(0) } else { left };
    if state.phase == Phase::Focus {
        clear_active(conn);
    }
    state.phase = Phase::Break;
    state.target_secs = wait;
}

// Pauses the running focus session or break. While paused the clock stands
// still, nothing is logged, and idle detection is off. For crash recovery the
// heartbeat is set to the moment of pausing, so a crash while paused credits
// only the time before it.
pub fn pause(state: &mut TimerState, conn: &Connection, now: i64) -> Result<(), String> {
    if state.phase == Phase::Idle {
        return Err("The timer isn't running".into());
    }
    if state.room.is_some() {
        return Err("A study room's timer can't be paused. Leave the room to stop.".into());
    }
    if state.paused_at.is_some() {
        return Ok(());
    }
    state.paused_at = Some(now);
    // An idle stretch still in progress ends here; one already answered for stays.
    if matches!(state.away, Some(Away { back_ms: None, .. })) {
        state.away = None;
    }
    if state.phase == Phase::Focus {
        state.last_heartbeat_ms = now;
        conn.execute("UPDATE active_session SET last_heartbeat = ? WHERE id = 1", [now]).map_err(db::err)?;
    }
    Ok(())
}

// Picks up where `pause` left off.
pub fn resume(state: &mut TimerState, conn: &Connection, now: i64) -> Result<(), String> {
    let Some(paused_at) = state.paused_at else { return Ok(()) };
    state.start_ms += (now - paused_at).max(0);
    state.paused_at = None;
    if state.phase == Phase::Focus {
        state.last_heartbeat_ms = now;
        conn.execute(
            "UPDATE active_session SET start_timestamp = ?, last_heartbeat = ? WHERE id = 1",
            [state.start_ms, now],
        )
        .map_err(db::err)?;
    }
    Ok(())
}

fn session_event(kind: &str, state: &TimerState, conn: &Connection, saved: bool, duration: i64) -> Value {
    let task_text: Option<String> = state.task_id.as_ref().and_then(|t| {
        conn.query_row("SELECT text FROM tasks WHERE id = ?", [t], |r| r.get(0)).optional().ok().flatten()
    });
    json!({
        "kind": kind,
        "saved": saved,
        "duration": duration,
        "courseId": state.course_id,
        "courseCode": state.course_code,
        "courseTitle": state.course_title,
        "taskText": task_text,
    })
}

// Stops whatever is running. A focus session longer than MIN_SESSION_SECS is
// logged; a break just ends. Returns the event describing what happened.
pub fn stop(state: &mut TimerState, conn: &mut Connection, now: i64) -> Result<Value, String> {
    let event = match state.phase {
        Phase::Idle => json!({ "kind": "none" }),
        Phase::Break => {
            state.phase = Phase::Idle;
            json!({ "kind": "break-skipped" })
        }
        Phase::Focus => {
            let mut duration = state.elapsed_secs(now);
            if state.target_secs > 0 {
                duration = duration.min(state.target_secs);
            }
            clear_active(conn);
            let saved = duration > MIN_SESSION_SECS;
            if saved {
                let course_id = state.course_id.clone().unwrap_or_default();
                save_session(conn, &course_id, duration, state.note.as_deref(), state.task_id.as_deref())
                    .map_err(db::err)?;
            }
            let event = session_event("stopped", state, conn, saved, duration);
            state.phase = Phase::Idle;
            state.away = None;
            state.note = None;
            state.task_id = None;
            event
        }
    };
    state.target_secs = 0;
    state.paused_at = None;
    state.room = None;
    Ok(event)
}

// Drops the running session without logging it (its subject was deleted).
pub fn cancel(state: &mut TimerState, conn: &Connection) {
    if state.phase == Phase::Focus {
        clear_active(conn);
    }
    state.phase = Phase::Idle;
    state.target_secs = 0;
    state.away = None;
    state.note = None;
    state.task_id = None;
    state.paused_at = None;
    state.room = None;
}

// Sets what the session is spent on, and records it for crash recovery.
pub fn set_note(state: &mut TimerState, conn: &Connection, note: Option<String>) {
    if state.phase == Phase::Focus {
        if let Err(e) = conn.execute("UPDATE active_session SET note = ? WHERE id = 1", [&note]) {
            eprintln!("Failed to record the note: {e}");
        }
    }
    state.note = note;
}

// Sets the task the session is spent on (None to clear it). `course_id` is the
// subject it's picked for: the running one, or the one about to be started.
pub fn set_task(
    state: &mut TimerState,
    conn: &Connection,
    task_id: Option<String>,
    course_id: &str,
) -> Result<(), String> {
    if state.phase == Phase::Focus && state.course_id.as_deref() != Some(course_id) {
        return Err("The timer is running on another subject".into());
    }
    if let Some(t) = &task_id {
        if !task_of_course(conn, t, course_id) {
            return Err("That task no longer exists".into());
        }
    }
    if state.phase == Phase::Focus {
        if let Err(e) = conn.execute("UPDATE active_session SET task_id = ? WHERE id = 1", [&task_id]) {
            eprintln!("Failed to record the task: {e}");
        }
    }
    state.task_id = task_id;
    Ok(())
}

// Advances the timer to `now`. `idle_ms` is how long since the last keyboard or
// mouse input, when known. Returns events for the page and notifications.
pub fn tick(state: &mut TimerState, conn: &mut Connection, now: i64, idle_ms: Option<u64>) -> Vec<Value> {
    let mut events = Vec::new();
    if state.paused_at.is_some() {
        return events;
    }
    match state.phase {
        Phase::Idle => {}
        Phase::Focus => {
            if now - state.last_heartbeat_ms >= HEARTBEAT_MS {
                state.last_heartbeat_ms = now;
                if let Err(e) = conn.execute("UPDATE active_session SET last_heartbeat = ? WHERE id = 1", [now]) {
                    eprintln!("Failed to record heartbeat: {e}");
                }
            }

            if state.target_secs > 0 && state.elapsed_secs(now) >= state.target_secs {
                let duration = state.target_secs;
                clear_active(conn);
                let course_id = state.course_id.clone().unwrap_or_default();
                let saved =
                    save_session(conn, &course_id, duration, state.note.as_deref(), state.task_id.as_deref()).is_ok();
                state.pomodoros_done += 1;
                let every = setting_i64(conn, LONG_BREAK_EVERY.0, LONG_BREAK_EVERY.1, 1, 12);
                // A room has no long breaks; its break lasts until its next block.
                let long = state.room.is_none() && state.pomodoros_done % every == 0;
                let (key, default) = if long { LONG_BREAK_MIN } else { SHORT_BREAK_MIN };
                let break_secs = match state.room {
                    Some(plan) => match plan.at(now) {
                        (Phase::Break, left) => left,
                        _ => 0,
                    },
                    None => setting_i64(conn, key, default, 0, 120) * 60,
                };

                let mut ev = session_event("pomodoro-complete", state, conn, saved, duration);
                ev["breakSecs"] = json!(break_secs);
                ev["longBreak"] = json!(long);

                if long {
                    state.pomodoros_done = 0;
                }
                if break_secs > 0 {
                    state.phase = Phase::Break;
                    state.start_ms = now;
                    state.target_secs = break_secs;
                    state.long_break = long;
                } else {
                    state.phase = Phase::Idle;
                    state.target_secs = 0;
                    ev["autoStarted"] = json!(continue_cycle(state, conn, now));
                }
                events.push(ev);
                return events;
            }

            // Idle detection, for the stopwatch only: a Pomodoro is a fixed block.
            let threshold_ms = setting_i64(conn, IDLE_MIN.0, IDLE_MIN.1, 0, 240) as u64 * 60_000;
            if let (Mode::Stopwatch, Some(idle)) = (state.mode, idle_ms) {
                match state.away {
                    None if threshold_ms > 0 && idle >= threshold_ms => {
                        // Never count away time from before the session started.
                        let from = (now - idle as i64).max(state.start_ms);
                        state.away = Some(Away { from_ms: from, back_ms: None });
                    }
                    Some(Away { from_ms, back_ms: None }) if idle < BACK_THRESHOLD_MS => {
                        let back = now - idle as i64;
                        state.away = Some(Away { from_ms, back_ms: Some(back) });
                        events.push(json!({
                            "kind": "idle-return",
                            "awaySecs": (back - from_ms) / 1000,
                            "courseCode": state.course_code,
                        }));
                    }
                    _ => {}
                }
            }
        }
        Phase::Break => {
            if state.elapsed_secs(now) >= state.target_secs {
                let long_break = state.long_break;
                state.phase = Phase::Idle;
                state.target_secs = 0;
                let auto = continue_cycle(state, conn, now);
                events.push(json!({
                    "kind": "break-over",
                    "longBreak": long_break,
                    "autoStarted": auto,
                    "courseCode": state.course_code,
                }));
            }
        }
    }
    events
}

// With auto-continue on, starts the next Pomodoro on the same subject. Returns
// false (and leaves the timer idle) if it's off or the subject is gone or archived.
// In a study room, the next block always starts, on the room's schedule.
fn continue_cycle(state: &mut TimerState, conn: &Connection, now: i64) -> bool {
    let room = state.room;
    if state.mode != Mode::Pomodoro || (room.is_none() && !db::setting_bool(conn, AUTO_CONTINUE.0, AUTO_CONTINUE.1)) {
        return false;
    }
    let Some(course_id) = state.course_id.clone() else { return false };
    if start(state, conn, &course_id, Mode::Pomodoro, now).is_err() {
        state.room = None;
        return false;
    }
    state.room = room;
    room_block(state, conn, now);
    true
}

// The answer to "you were away for N minutes, keep that time?". Removing it moves
// the session's start forward by the time away, here and in the crash-recovery row.
pub fn resolve_idle(state: &mut TimerState, conn: &Connection, keep: bool) -> Result<(), String> {
    let Some(Away { from_ms, back_ms: Some(back_ms) }) = state.away else {
        state.away = None;
        return Ok(());
    };
    state.away = None;
    if keep || state.phase != Phase::Focus {
        return Ok(());
    }
    state.start_ms += (back_ms - from_ms).max(0);
    conn.execute("UPDATE active_session SET start_timestamp = ? WHERE id = 1", [state.start_ms]).map_err(db::err)?;
    Ok(())
}

// Called once at launch: a session left open by a crash is closed at its last
// heartbeat, so time with the app closed isn't credited, and written to history.
pub fn recover(conn: &mut Connection, now: i64) -> rusqlite::Result<Value> {
    type Row = (Option<String>, Option<i64>, Option<String>, Option<i64>, Option<String>, Option<String>);
    let row: Option<Row> = conn
        .query_row(
            "SELECT course_id, start_timestamp, mode, last_heartbeat, note, task_id FROM active_session WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()?;

    let (course_id, start, mode, heartbeat, note, task_id) = match row {
        Some((Some(c), Some(s), m, h, n, t)) if s != 0 => (c, s, m, h, n, t),
        _ => return Ok(json!({ "recovered": false })),
    };

    // Sessions started before heartbeats existed have none to go on.
    let end = heartbeat.unwrap_or(now);
    let mut duration = (end - start) / 1000;
    // A Pomodoro never credits more than its focus length.
    if mode.as_deref() == Some("pomodoro") {
        duration = duration.min(focus_secs(conn));
    }

    // Guard against nonsense values (clock changes, absurdly long gaps).
    const MAX_REASONABLE: i64 = 12 * 60 * 60;
    if !(MIN_SESSION_SECS..=MAX_REASONABLE).contains(&duration) {
        clear_active(conn);
        return Ok(json!({ "recovered": false, "discarded": true, "duration": duration }));
    }

    let Some((code, title, _)) = course_info(conn, &course_id)? else {
        // The subject was deleted while the session was open - drop the orphan.
        clear_active(conn);
        return Ok(json!({ "recovered": false, "discarded": true }));
    };

    let tx = conn.transaction()?;
    // Logged at the time it ended, not at the time inmo was next opened.
    tx.execute(
        "INSERT INTO study_sessions (course_id, duration, note, task_id, created_at) VALUES (?, ?, ?, ?, datetime(?, 'unixepoch'))",
        params![course_id, duration, note, task_id, start / 1000 + duration],
    )?;
    tx.execute("UPDATE courses SET total_seconds = total_seconds + ? WHERE id = ?", params![duration, course_id])?;
    tx.execute("DELETE FROM active_session WHERE id = 1", [])?;
    tx.commit()?;

    Ok(json!({ "recovered": true, "duration": duration, "courseTitle": title, "courseCode": code }))
}

// ---------- Runtime: the ticking thread and the bridge to windows ----------

pub const MAIN_LABEL: &str = "main";
pub const MINI_LABEL: &str = "mini";

// While nothing is running the ticker has nothing to do, so it sleeps on this
// until a command changes the timer (every change goes through broadcast).
// The flag makes a wake that arrives before the wait begins stick.
static TICKER_WAKE: (std::sync::Mutex<bool>, std::sync::Condvar) =
    (std::sync::Mutex::new(false), std::sync::Condvar::new());

// Slow safety net in case a state change ever skips broadcast.
const PARKED_MAX: Duration = Duration::from_secs(5);

fn wake_ticker() {
    if let Ok(mut flag) = TICKER_WAKE.0.lock() {
        *flag = true;
        TICKER_WAKE.1.notify_one();
    }
}

fn park_ticker() {
    if let Ok(flag) = TICKER_WAKE.0.lock() {
        if let Ok((mut flag, _)) = TICKER_WAKE.1.wait_timeout_while(flag, PARKED_MAX, |woken| !*woken) {
            *flag = false;
        }
    }
}

// Sends the current state to every window, the tray and the floating widget.
pub fn broadcast(app: &AppHandle, snap: &Value) {
    static WAS_STUDYING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    wake_ticker();
    let _ = app.emit("timer-state", snap.clone());
    crate::tray::update(app, snap);
    let studying = snap["isStudying"] == Value::Bool(true);
    let was = WAS_STUDYING.swap(studying, std::sync::atomic::Ordering::SeqCst);
    if !studying {
        crate::destroy_mini_widget(app);
    } else if !was {
        // Started from the tray or the shortcut with the window away: the
        // widget would otherwise wait for the next minimize.
        crate::widget_if_studying(app);
    }
}

fn main_focused(app: &AppHandle) -> bool {
    app.get_webview_window(MAIN_LABEL).and_then(|w| w.is_focused().ok()).unwrap_or(false)
}

fn notify(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}

// Plays the Windows "Reminder" sound, which people can change or mute in
// Sound settings like any other system sound.
#[cfg(windows)]
fn play_chime() {
    use std::sync::OnceLock;
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_NODEFAULT};
    static NAME: OnceLock<Vec<u16>> = OnceLock::new();
    let name = NAME.get_or_init(|| "Notification.Reminder\0".encode_utf16().collect());
    unsafe {
        PlaySoundW(name.as_ptr(), std::ptr::null_mut(), SND_ALIAS | SND_ASYNC | SND_NODEFAULT);
    }
}

#[cfg(not(windows))]
fn play_chime() {}

struct NotifyPrefs {
    pomodoro: bool,
    away: bool,
    session: bool,
    sound: bool,
}

impl NotifyPrefs {
    fn read(app: &AppHandle) -> NotifyPrefs {
        let get = |(key, default): (&str, bool)| {
            app.try_state::<Db>()
                .and_then(|db| db.0.lock().ok().map(|c| db::setting_bool(&c, key, default)))
                .unwrap_or(default)
        };
        NotifyPrefs {
            pomodoro: get(NOTIFY_POMODORO),
            away: get(NOTIFY_AWAY),
            session: get(NOTIFY_SESSION),
            sound: get(SOUND),
        }
    }
}

fn short_duration(secs: i64) -> String {
    if secs < 60 {
        format!("{secs} sec")
    } else if secs < 3600 {
        format!("{} min", secs / 60)
    } else {
        format!("{}h {}m", secs / 3600, (secs % 3600) / 60)
    }
}

// The page shows a toast for each event. A desktop notification covers the case
// where the window can't be seen. Called with no locks held: it reads settings.
pub fn publish_events(app: &AppHandle, events: &[Value]) {
    if events.is_empty() {
        return;
    }
    let prefs = NotifyPrefs::read(app);
    let focused = main_focused(app);
    for ev in events {
        let _ = app.emit("timer-event", ev.clone());
        let kind = ev["kind"].as_str().unwrap_or("");
        if prefs.sound && matches!(kind, "pomodoro-complete" | "break-over") {
            play_chime();
        }
        let wanted = match kind {
            "pomodoro-complete" | "break-over" => prefs.pomodoro,
            "idle-return" => prefs.away,
            "started" | "stopped" => prefs.session,
            _ => false,
        };
        if focused || !wanted {
            continue;
        }
        let code = ev["courseCode"].as_str().unwrap_or("");
        match ev["kind"].as_str() {
            Some("pomodoro-complete") if ev["autoStarted"] == Value::Bool(true) => notify(
                app,
                "Pomodoro complete",
                &format!(
                    "{} added to {code}. The next one has started.",
                    short_duration(ev["duration"].as_i64().unwrap_or(0))
                ),
            ),
            Some("pomodoro-complete") => {
                let brk = ev["breakSecs"].as_i64().unwrap_or(0);
                let body = if brk > 0 {
                    format!(
                        "{} added to {code}. Take a {}-minute break.",
                        short_duration(ev["duration"].as_i64().unwrap_or(0)),
                        brk / 60
                    )
                } else {
                    format!("{} added to {code}.", short_duration(ev["duration"].as_i64().unwrap_or(0)))
                };
                notify(app, "Pomodoro complete", &body);
            }
            Some("started") => notify(app, "Timer started", &format!("Timing {code}")),
            Some("break-over") if ev["autoStarted"] == Value::Bool(true) => {
                notify(app, "Break's over", &format!("The next Pomodoro for {code} has started."))
            }
            Some("break-over") => notify(app, "Break's over", "Ready for the next Pomodoro?"),
            Some("idle-return") => notify(
                app,
                "Welcome back",
                &format!(
                    "You were away for {} while timing {code}. Open inmo to keep or remove that time.",
                    short_duration(ev["awaySecs"].as_i64().unwrap_or(0))
                ),
            ),
            Some("stopped") if ev["saved"] == Value::Bool(true) => notify(
                app,
                "Session saved",
                &format!("{} added to {code}", short_duration(ev["duration"].as_i64().unwrap_or(0))),
            ),
            _ => {}
        }
    }
}

// Locks the timer then the database, in that order everywhere, runs `f`, then
// publishes the resulting state and events.
pub fn with_timer<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut TimerState, &mut Connection, i64) -> Result<(T, Vec<Value>), String>,
) -> Result<T, String> {
    let timer = app.state::<Timer>();
    let db = app.state::<Db>();
    let (out, events, snap) = {
        let mut state = timer.0.lock().map_err(db::err)?;
        let mut conn = db.0.lock().map_err(db::err)?;
        let now = now_ms();
        let (out, events) = f(&mut state, &mut conn, now)?;
        let snap = state.snapshot(&conn, now);
        (out, events, snap)
    };
    broadcast(app, &snap);
    publish_events(app, &events);
    Ok(out)
}

pub fn snapshot_now(app: &AppHandle) -> Value {
    with_timer(app, |s, c, now| Ok((s.snapshot(c, now), vec![]))).unwrap_or(Value::Null)
}

// Starts the timer if it's idle, using the subject and mode last picked in the
// window; stops it otherwise. Used by the tray and the global shortcut.
pub fn toggle(app: &AppHandle) -> Result<(), String> {
    with_timer(app, |state, conn, now| {
        if state.phase == Phase::Focus {
            let ev = stop(state, conn, now)?;
            return Ok(((), vec![ev]));
        }
        let mode = Mode::parse(&db::get_setting_value(conn, "timer_mode").ok().flatten().unwrap_or_default());
        let picked = db::get_setting_value(conn, "active_course_id").ok().flatten();
        let course_id: Option<String> =
            picked.filter(|id| matches!(course_info(conn, id), Ok(Some((_, _, false))))).or_else(|| {
                conn.query_row(
                    "SELECT id FROM courses WHERE COALESCE(archived, 0) = 0 ORDER BY rowid LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten()
            });
        let Some(course_id) = course_id else {
            return Err("Add a subject first".into());
        };
        start(state, conn, &course_id, mode, now)?;
        Ok(((), vec![json!({ "kind": "started", "courseCode": state.course_code })]))
    })
}

pub fn spawn_ticker(app: AppHandle) {
    std::thread::spawn(move || {
        let mut last_shown: Option<(i64, Phase)> = None;
        let mut last_idle_check = 0;
        let mut parked = false;
        loop {
            if parked {
                park_ticker();
                parked = false;
            } else {
                std::thread::sleep(Duration::from_millis(250));
            }
            let now = now_ms();
            // Asking Windows for the idle time is cheap, but once every 2s is plenty.
            let idle_ms = if now - last_idle_check >= 2000 {
                last_idle_check = now;
                crate::idle::idle_ms()
            } else {
                None
            };
            let timer = app.state::<Timer>();
            let db = app.state::<Db>();
            let (events, snap, changed) = {
                let (Ok(mut state), Ok(mut conn)) = (timer.0.lock(), db.0.lock()) else { continue };
                if state.phase == Phase::Idle && last_shown.is_some_and(|(_, p)| p == Phase::Idle) {
                    parked = true;
                    continue;
                }
                let events = tick(&mut state, &mut conn, now, idle_ms);
                let key = (state.shown_secs(now), state.phase);
                let changed = last_shown != Some(key) || !events.is_empty();
                last_shown = Some(key);
                let snap = if changed { state.snapshot(&conn, now) } else { Value::Null };
                (events, snap, changed)
            };
            if changed {
                broadcast(&app, &snap);
            }
            publish_events(&app, &events);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{set_setting_value, test_conn};

    fn conn_with_course() -> Connection {
        let conn = test_conn();
        conn.execute(
            "INSERT INTO courses (id, title, code, total_seconds) VALUES ('c1', 'Algorithms', 'CS101', 0)",
            [],
        )
        .unwrap();
        conn
    }

    fn total(conn: &Connection) -> i64 {
        conn.query_row("SELECT total_seconds FROM courses WHERE id = 'c1'", [], |r| r.get(0)).unwrap()
    }

    fn session_count(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM study_sessions", [], |r| r.get(0)).unwrap()
    }

    fn active_rows(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM active_session", [], |r| r.get(0)).unwrap()
    }

    const T0: i64 = 1_800_000_000_000;

    #[test]
    fn stopwatch_logs_its_time_on_stop() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        assert_eq!(active_rows(&conn), 1);
        let ev = stop(&mut s, &mut conn, T0 + 125_000).unwrap();
        assert_eq!(ev["saved"], true);
        assert_eq!(ev["duration"], 125);
        assert_eq!(total(&conn), 125);
        assert_eq!(active_rows(&conn), 0);
        assert_eq!(s.phase, Phase::Idle);
    }

    #[test]
    fn paused_time_is_not_counted() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        pause(&mut s, &conn, T0 + 60_000).unwrap();
        // The clock stands still while paused, and ticking does nothing.
        assert!(tick(&mut s, &mut conn, T0 + 600_000, Some(600_000)).is_empty());
        assert_eq!(s.elapsed_secs(T0 + 600_000), 60);
        assert!(s.away.is_none());
        resume(&mut s, &conn, T0 + 600_000).unwrap();
        let ev = stop(&mut s, &mut conn, T0 + 660_000).unwrap();
        assert_eq!(ev["duration"], 120);
        assert_eq!(total(&conn), 120);
        assert!(s.paused_at.is_none());
    }

    #[test]
    fn stopping_while_paused_logs_the_time_before_the_pause() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        pause(&mut s, &conn, T0 + 90_000).unwrap();
        let ev = stop(&mut s, &mut conn, T0 + 3_600_000).unwrap();
        assert_eq!(ev["duration"], 90);
    }

    #[test]
    fn a_paused_pomodoro_does_not_finish() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0).unwrap();
        pause(&mut s, &conn, T0 + 60_000).unwrap();
        assert!(tick(&mut s, &mut conn, T0 + 3_600_000, None).is_empty());
        assert_eq!(s.phase, Phase::Focus);
        resume(&mut s, &conn, T0 + 3_600_000).unwrap();
        assert_eq!(s.shown_secs(T0 + 3_600_000), 24 * 60);
    }

    #[test]
    fn a_crash_while_paused_recovers_only_the_time_before_the_pause() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        pause(&mut s, &conn, T0 + 100_000).unwrap();
        let rec = recover(&mut conn, T0 + 3_600_000).unwrap();
        assert_eq!(rec["duration"], 100);
    }

    #[test]
    fn a_crash_after_resuming_skips_the_paused_stretch() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        pause(&mut s, &conn, T0 + 100_000).unwrap();
        resume(&mut s, &conn, T0 + 1_000_000).unwrap();
        tick(&mut s, &mut conn, T0 + 1_050_000, None); // heartbeat
        let rec = recover(&mut conn, T0 + 2_000_000).unwrap();
        assert_eq!(rec["duration"], 150);
    }

    #[test]
    fn pausing_needs_a_running_timer() {
        let conn = conn_with_course();
        let mut s = TimerState::default();
        assert!(pause(&mut s, &conn, T0).is_err());
    }

    #[test]
    fn short_sessions_are_not_logged() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        let ev = stop(&mut s, &mut conn, T0 + 30_000).unwrap();
        assert_eq!(ev["saved"], false);
        assert_eq!(session_count(&conn), 0);
        assert_eq!(active_rows(&conn), 0);
    }

    #[test]
    fn archived_subjects_cannot_be_timed() {
        let conn = conn_with_course();
        conn.execute("UPDATE courses SET archived = 1", []).unwrap();
        let mut s = TimerState::default();
        assert!(start(&mut s, &conn, "c1", Mode::Stopwatch, T0).is_err());
        assert!(start(&mut s, &conn, "missing", Mode::Stopwatch, T0).is_err());
    }

    #[test]
    fn heartbeat_is_written_every_30_seconds() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        tick(&mut s, &mut conn, T0 + 29_000, None);
        let hb: i64 = conn.query_row("SELECT last_heartbeat FROM active_session", [], |r| r.get(0)).unwrap();
        assert_eq!(hb, T0);
        tick(&mut s, &mut conn, T0 + 31_000, None);
        let hb: i64 = conn.query_row("SELECT last_heartbeat FROM active_session", [], |r| r.get(0)).unwrap();
        assert_eq!(hb, T0 + 31_000);
    }

    #[test]
    fn pomodoro_cycle_uses_configured_lengths_and_long_breaks() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "2").unwrap();
        set_setting_value(&conn, SHORT_BREAK_MIN.0, "1").unwrap();
        set_setting_value(&conn, LONG_BREAK_MIN.0, "3").unwrap();
        set_setting_value(&conn, LONG_BREAK_EVERY.0, "2").unwrap();
        let mut s = TimerState::default();
        let mut now = T0;

        // First pomodoro -> short break.
        start(&mut s, &conn, "c1", Mode::Pomodoro, now).unwrap();
        assert_eq!(s.target_secs, 120);
        now += 120_000;
        let ev = tick(&mut s, &mut conn, now, None);
        assert_eq!(ev[0]["kind"], "pomodoro-complete");
        assert_eq!(ev[0]["breakSecs"], 60);
        assert_eq!(s.phase, Phase::Break);
        assert!(!s.long_break);
        assert_eq!(total(&conn), 120);
        assert_eq!(active_rows(&conn), 0);
        now += 60_000;
        let ev = tick(&mut s, &mut conn, now, None);
        assert_eq!(ev[0]["kind"], "break-over");
        assert_eq!(s.phase, Phase::Idle);

        // Second pomodoro -> long break, and the count starts over.
        start(&mut s, &conn, "c1", Mode::Pomodoro, now).unwrap();
        now += 120_000;
        let ev = tick(&mut s, &mut conn, now, None);
        assert_eq!(ev[0]["longBreak"], true);
        assert_eq!(ev[0]["breakSecs"], 180);
        assert_eq!(s.pomodoros_done, 0);
        assert_eq!(total(&conn), 240);
    }

    fn last_note(conn: &Connection) -> Option<String> {
        conn.query_row("SELECT note FROM study_sessions ORDER BY id DESC LIMIT 1", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn notes_are_saved_with_sessions() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "2").unwrap();
        set_setting_value(&conn, SHORT_BREAK_MIN.0, "1").unwrap();
        let mut s = TimerState::default();
        set_note(&mut s, &conn, Some("Chapter 4".into()));
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0).unwrap();
        tick(&mut s, &mut conn, T0 + 120_000, None);
        assert_eq!(last_note(&conn).as_deref(), Some("Chapter 4"));
        assert_eq!(s.note.as_deref(), Some("Chapter 4"), "kept for the next Pomodoro");

        // Changed mid-session, then a manual stop saves the new one and clears it.
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0 + 200_000).unwrap();
        set_note(&mut s, &conn, Some("Exercises".into()));
        stop(&mut s, &mut conn, T0 + 290_000).unwrap();
        assert_eq!(last_note(&conn).as_deref(), Some("Exercises"));
        assert_eq!(s.note, None);
    }

    fn last_task(conn: &Connection) -> Option<String> {
        conn.query_row("SELECT task_id FROM study_sessions ORDER BY id DESC LIMIT 1", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn sessions_remember_their_task() {
        let mut conn = conn_with_course();
        conn.execute_batch(
            "INSERT INTO courses (id, title, code) VALUES ('c2', 'Biology', 'BI1');
             INSERT INTO tasks (id, course_id, text) VALUES ('t1', 'c1', 'Problem set 3');
             INSERT INTO tasks (id, course_id, text) VALUES ('t2', 'c2', 'Lab report');",
        )
        .unwrap();
        let mut s = TimerState::default();
        assert!(set_task(&mut s, &conn, Some("t2".into()), "c1").is_err(), "another subject's task");
        set_task(&mut s, &conn, Some("t1".into()), "c1").unwrap();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        stop(&mut s, &mut conn, T0 + 120_000).unwrap();
        assert_eq!(last_task(&conn).as_deref(), Some("t1"));
        assert_eq!(s.task_id, None, "a manual stop clears it");

        // Picked while idle, then the timer starts on a different subject: dropped.
        set_task(&mut s, &conn, Some("t1".into()), "c1").unwrap();
        start(&mut s, &conn, "c2", Mode::Stopwatch, T0 + 200_000).unwrap();
        assert_eq!(s.task_id, None);
        assert!(set_task(&mut s, &conn, Some("t1".into()), "c1").is_err(), "running on c2");
        set_task(&mut s, &conn, Some("t2".into()), "c2").unwrap();
        // Crash: recovery keeps the task.
        tick(&mut s, &mut conn, T0 + 260_000, None);
        recover(&mut conn, T0 + 900_000).unwrap();
        assert_eq!(last_task(&conn).as_deref(), Some("t2"));
    }

    #[test]
    fn recovery_keeps_the_note_and_the_real_end_time() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        set_note(&mut s, &conn, Some("Revision".into()));
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        tick(&mut s, &mut conn, T0 + 600_000, None); // heartbeat at +10 min, then a crash
        recover(&mut conn, T0 + 86_400_000).unwrap();
        assert_eq!(last_note(&conn).as_deref(), Some("Revision"));
        let (ended, duration): (i64, i64) = conn
            .query_row("SELECT CAST(strftime('%s', created_at) AS INTEGER), duration FROM study_sessions", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(duration, 600);
        assert_eq!(ended, T0 / 1000 + 600, "ended when the heartbeats stopped, not a day later");
    }

    #[test]
    fn auto_continue_starts_the_next_pomodoro_after_a_break() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "2").unwrap();
        set_setting_value(&conn, SHORT_BREAK_MIN.0, "1").unwrap();
        set_setting_value(&conn, AUTO_CONTINUE.0, "true").unwrap();
        let mut s = TimerState::default();
        let mut now = T0;
        start(&mut s, &conn, "c1", Mode::Pomodoro, now).unwrap();
        now += 120_000;
        tick(&mut s, &mut conn, now, None);
        assert_eq!(s.phase, Phase::Break);
        now += 60_000;
        let ev = tick(&mut s, &mut conn, now, None);
        assert_eq!(ev[0]["kind"], "break-over");
        assert_eq!(ev[0]["autoStarted"], true);
        assert_eq!(s.phase, Phase::Focus);
        assert_eq!(s.start_ms, now);
        assert_eq!(s.pomodoros_done, 1, "the cycle count carries on");
        assert_eq!(active_rows(&conn), 1, "crash recovery covers the new Pomodoro");

        // Archived during the break: the cycle stops instead.
        now += 120_000;
        tick(&mut s, &mut conn, now, None);
        conn.execute("UPDATE courses SET archived = 1", []).unwrap();
        now += 60_000;
        let ev = tick(&mut s, &mut conn, now, None);
        assert_eq!(ev[0]["autoStarted"], false);
        assert_eq!(s.phase, Phase::Idle);
    }

    #[test]
    fn auto_continue_with_no_break_goes_straight_on() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "2").unwrap();
        set_setting_value(&conn, SHORT_BREAK_MIN.0, "0").unwrap();
        set_setting_value(&conn, AUTO_CONTINUE.0, "true").unwrap();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0).unwrap();
        let ev = tick(&mut s, &mut conn, T0 + 120_000, None);
        assert_eq!(ev[0]["kind"], "pomodoro-complete");
        assert_eq!(ev[0]["autoStarted"], true);
        assert_eq!(s.phase, Phase::Focus);
        assert_eq!(total(&conn), 120);
    }

    #[test]
    fn without_auto_continue_the_timer_waits() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "2").unwrap();
        set_setting_value(&conn, SHORT_BREAK_MIN.0, "0").unwrap();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0).unwrap();
        let ev = tick(&mut s, &mut conn, T0 + 120_000, None);
        assert_eq!(ev[0]["autoStarted"], false);
        assert_eq!(s.phase, Phase::Idle);
    }

    #[test]
    fn stopping_a_pomodoro_early_logs_the_part_done() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0).unwrap();
        let ev = stop(&mut s, &mut conn, T0 + 600_000).unwrap();
        assert_eq!(ev["duration"], 600);
        assert_eq!(total(&conn), 600);
    }

    #[test]
    fn idle_time_can_be_removed() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, IDLE_MIN.0, "10").unwrap();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();

        // Last input 5 minutes in, noticed once 10 minutes pass with none.
        let last_input = T0 + 5 * 60_000;
        let now = last_input + 10 * 60_000;
        assert!(tick(&mut s, &mut conn, now, Some((now - last_input) as u64)).is_empty());
        assert_eq!(s.away, Some(Away { from_ms: last_input, back_ms: None }));

        // Back 30 minutes after the last input.
        let back = last_input + 30 * 60_000;
        let ev = tick(&mut s, &mut conn, back + 1000, Some(1000));
        assert_eq!(ev[0]["kind"], "idle-return");
        assert_eq!(ev[0]["awaySecs"], 30 * 60);

        resolve_idle(&mut s, &conn, false).unwrap();
        let ev = stop(&mut s, &mut conn, back + 60_000).unwrap();
        // 5 min before leaving + 1 min after coming back.
        assert_eq!(ev["duration"], 6 * 60);
    }

    #[test]
    fn idle_time_can_be_kept_and_detection_can_be_off() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        let now = T0 + 20 * 60_000;
        tick(&mut s, &mut conn, now, Some(15 * 60_000));
        tick(&mut s, &mut conn, now + 1000, Some(500));
        resolve_idle(&mut s, &conn, true).unwrap();
        assert_eq!(stop(&mut s, &mut conn, now + 1000).unwrap()["duration"], 20 * 60 + 1);

        set_setting_value(&conn, IDLE_MIN.0, "0").unwrap();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        tick(&mut s, &mut conn, now, Some(15 * 60_000));
        assert_eq!(s.away, None);
    }

    fn put_active(conn: &Connection, start: i64, mode: &str, heartbeat: Option<i64>) {
        conn.execute(
            "INSERT INTO active_session (id, course_id, start_timestamp, mode, last_heartbeat) VALUES (1, 'c1', ?, ?, ?)",
            params![start, mode, heartbeat],
        )
        .unwrap();
    }

    #[test]
    fn recovery_credits_time_up_to_the_last_heartbeat() {
        let mut conn = conn_with_course();
        put_active(&conn, T0, "stopwatch", Some(T0 + 600_000));
        let r = recover(&mut conn, T0 + 5 * 3_600_000).unwrap();
        assert_eq!(r["recovered"], true);
        assert_eq!(r["duration"], 600);
        assert_eq!(r["courseCode"], "CS101");
        assert_eq!(total(&conn), 600);
        assert_eq!(active_rows(&conn), 0);
        assert_eq!(recover(&mut conn, T0).unwrap()["recovered"], false);
    }

    #[test]
    fn recovery_caps_pomodoros_at_the_focus_length() {
        let mut conn = conn_with_course();
        set_setting_value(&conn, FOCUS_MIN.0, "50").unwrap();
        put_active(&conn, T0, "pomodoro", Some(T0 + 2 * 3_600_000));
        assert_eq!(recover(&mut conn, T0).unwrap()["duration"], 50 * 60);
    }

    #[test]
    fn recovery_discards_unreliable_sessions() {
        for (hb, why) in [(T0 + 20_000, "too short"), (T0 + 13 * 3_600_000, "too long")] {
            let mut conn = conn_with_course();
            put_active(&conn, T0, "stopwatch", Some(hb));
            let r = recover(&mut conn, T0).unwrap();
            assert_eq!(r["discarded"], true, "{why}");
            assert_eq!(session_count(&conn), 0, "{why}");
            assert_eq!(active_rows(&conn), 0, "{why}");
        }
    }

    #[test]
    fn recovery_drops_sessions_of_deleted_subjects() {
        let mut conn = conn_with_course();
        put_active(&conn, T0, "stopwatch", Some(T0 + 600_000));
        conn.execute("DELETE FROM courses", []).unwrap();
        let r = recover(&mut conn, T0).unwrap();
        assert_eq!(r["discarded"], true);
        assert_eq!(session_count(&conn), 0);
    }

    #[test]
    fn clock_formats() {
        assert_eq!(format_clock(3725, true), "01:02:05");
        assert_eq!(format_clock(1500, false), "25:00");
        assert_eq!(format_clock(5400, false), "90:00");
    }

    const ROOM: RoomPlan = RoomPlan { start_ms: T0, focus_secs: 1500, break_secs: 300 };

    #[test]
    fn a_rooms_schedule_repeats_focus_and_break() {
        assert_eq!(ROOM.at(T0), (Phase::Focus, 1500));
        assert_eq!(ROOM.at(T0 + 600_000), (Phase::Focus, 900));
        assert_eq!(ROOM.at(T0 + 1_500_000), (Phase::Break, 300));
        // Under two seconds left: already the next phase.
        assert_eq!(ROOM.at(T0 + 1_499_000), (Phase::Break, 300));
        assert_eq!(ROOM.at(T0 + 1_800_000 * 3 + 60_000), (Phase::Focus, 1440));
        // Before the start (clocks a little apart): the first block.
        assert_eq!(ROOM.at(T0 - 5_000), (Phase::Focus, 1500));
        let no_breaks = RoomPlan { break_secs: 0, ..ROOM };
        assert_eq!(no_breaks.at(T0 + 1_500_000 + 60_000), (Phase::Focus, 1440));
    }

    #[test]
    fn joining_a_room_follows_its_schedule() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        // Ten minutes into the room's first block: the remaining 15 minutes.
        start_room(&mut s, &conn, "c1", ROOM, T0 + 600_000).unwrap();
        assert_eq!((s.phase, s.target_secs), (Phase::Focus, 900));
        assert_eq!(s.snapshot(&conn, T0 + 600_000)["inRoom"], true);
        assert!(pause(&mut s, &conn, T0 + 700_000).is_err(), "a room's timer can't be paused");

        let ev = tick(&mut s, &mut conn, T0 + 1_500_000, None);
        assert_eq!(ev[0]["kind"], "pomodoro-complete");
        assert_eq!(ev[0]["duration"], 900);
        assert_eq!((s.phase, s.target_secs, s.long_break), (Phase::Break, 300, false));

        // The next block starts by itself, auto-continue or not, on time.
        let ev = tick(&mut s, &mut conn, T0 + 1_800_000, None);
        assert_eq!(ev[0]["autoStarted"], true);
        assert_eq!((s.phase, s.target_secs), (Phase::Focus, 1500));
        assert_eq!(active_rows(&conn), 1);

        // Many blocks later, still no long break and still on schedule.
        for cycle in 1..=4 {
            let end = T0 + cycle * 1_800_000 + 1_500_000;
            tick(&mut s, &mut conn, end, None);
            assert_eq!((s.phase, s.target_secs), (Phase::Break, 300), "cycle {cycle}");
            tick(&mut s, &mut conn, end + 300_000, None);
            assert_eq!((s.phase, s.target_secs), (Phase::Focus, 1500));
        }
        assert_eq!(total(&conn), 900 + 4 * 1500);

        // Stopping leaves the room: the next Pomodoro follows the settings.
        stop(&mut s, &mut conn, T0 + 5 * 1_800_000 + 60_000).unwrap();
        assert!(s.room.is_none());
        start(&mut s, &conn, "c1", Mode::Pomodoro, T0 + 10_000_000).unwrap();
        assert_eq!(s.target_secs, focus_secs(&conn));
    }

    #[test]
    fn joining_at_the_end_of_a_block_waits_for_the_next() {
        let mut conn = conn_with_course();
        let mut s = TimerState::default();
        // 30 seconds of focus left: not worth starting; wait out it and the break.
        start_room(&mut s, &conn, "c1", ROOM, T0 + 1_470_000).unwrap();
        assert_eq!((s.phase, s.target_secs), (Phase::Break, 330));
        assert_eq!(active_rows(&conn), 0, "nothing to recover from a break");
        tick(&mut s, &mut conn, T0 + 1_800_000, None);
        assert_eq!((s.phase, s.target_secs), (Phase::Focus, 1500));

        // Joining during a break runs the rest of it.
        let mut s = TimerState::default();
        start_room(&mut s, &conn, "c1", ROOM, T0 + 1_600_000).unwrap();
        assert_eq!((s.phase, s.target_secs), (Phase::Break, 200));
        assert_eq!(session_count(&conn), 0);
    }

    #[test]
    fn a_room_needs_the_timer_free() {
        let conn = conn_with_course();
        let mut s = TimerState::default();
        start(&mut s, &conn, "c1", Mode::Stopwatch, T0).unwrap();
        assert!(start_room(&mut s, &conn, "c1", ROOM, T0 + 1000).is_err());
        let mut s = TimerState::default();
        assert!(start_room(&mut s, &conn, "c1", RoomPlan { focus_secs: 10, ..ROOM }, T0).is_err());
        assert!(start_room(&mut s, &conn, "nope", ROOM, T0).is_err());
        assert!(s.room.is_none());
    }
}
