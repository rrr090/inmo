// window.api for the page: each call invokes a command in src-tauri/src/.
(function () {
  if (window.api || !window.__TAURI__) return;
  const { invoke } = window.__TAURI__.core;
  const { listen } = window.__TAURI__.event;

  window.api = {
    // Subjects
    getCourses: () => invoke('get_courses'),
    // term: "Fall 2026" or null; color: "#rrggbb" or null for the automatic one.
    addCourse: (title, code, term, color) => invoke('add_course', { title, code, term, color }),
    updateCourse: ({ courseId, title, code, term, color }) => invoke('update_course', { courseId, title, code, term, color }),
    deleteCourse: (courseId) => invoke('delete_course', { courseId }),
    setCourseArchived: (courseId, archived) => invoke('set_course_archived', { courseId, archived }),
    resetCourseTime: (courseId) => invoke('reset_course_time', { courseId }),
    setCourseGoal: (courseId, seconds) => invoke('set_course_goal', { courseId, seconds }),
    setCourseExam: (courseId, date, targetHours) => invoke('set_course_exam', { courseId, date, targetHours }),
    // Deletes return { undoId }; this puts the latest one back.
    undoDelete: (undoId) => invoke('undo_delete', { undoId }),

    // Sessions
    getHistory: (limit, search) => invoke('get_history', { limit, search }),
    addSession: (courseId, endedAt, duration, note) => invoke('add_session', { courseId, endedAt, duration, note }),
    updateSession: (sessionId, courseId, endedAt, duration, note) => invoke('update_session', { sessionId, courseId, endedAt, duration, note }),
    deleteSession: (sessionId) => invoke('delete_session', { sessionId }),
    getDailyStats: () => invoke('get_daily_stats'),
    // since: Unix seconds, or omitted for every session.
    getSessions: (since) => invoke('get_sessions', { since: since ?? null }),

    // Tasks
    getTasks: (courseId) => invoke('get_tasks', { courseId }),
    // dueDate: YYYY-MM-DD or null.
    addTask: (courseId, text, dueDate) => invoke('add_task', { courseId, text, dueDate }),
    updateTask: (taskId, text, dueDate) => invoke('update_task', { taskId, text, dueDate }),
    toggleTask: (taskId) => invoke('toggle_task', { taskId }),
    reorderTasks: (courseId, ids) => invoke('reorder_tasks', { courseId, ids }),
    getDueTasks: (until) => invoke('get_due_tasks', { until }),
    getCompletedTasks: (from, to) => invoke('get_completed_tasks', { from, to }),
    deleteTask: (taskId) => invoke('delete_task', { taskId }),
    getTaskStats: () => invoke('get_task_stats'),

    // Settings
    getSetting: (key) => invoke('get_setting', { key }),
    setSetting: (key, value) => invoke('set_setting', { key, value }),
    getShortcut: () => invoke('get_shortcut'),
    setShortcutEnabled: (enabled) => invoke('set_shortcut_enabled', { enabled }),
    getAutostart: () => invoke('get_autostart'),
    setAutostart: (enabled) => invoke('set_autostart', { enabled }),

    // Timer (runs in the backend; see timer.rs)
    timerGet: () => invoke('timer_get'),
    timerStart: (courseId, mode) => invoke('timer_start', { courseId, mode }),
    timerStartRoom: (courseId, startMs, focusSecs, breakSecs) => invoke('timer_start_room', { courseId, startMs, focusSecs, breakSecs }),
    timerStop: () => invoke('timer_stop'),
    timerPause: () => invoke('timer_pause'),
    timerResume: () => invoke('timer_resume'),
    timerResolveIdle: (keep) => invoke('timer_resolve_idle', { keep }),
    timerSetNote: (note) => invoke('timer_set_note', { note }),
    timerSetTask: (taskId, courseId) => invoke('timer_set_task', { taskId, courseId }),
    onTimerState: (callback) => listen('timer-state', (event) => callback(event.payload)),
    onTimerEvent: (callback) => listen('timer-event', (event) => callback(event.payload)),
    takeRecoveryResult: () => invoke('take_recovery_result'),

    // Data
    exportSessionsCsv: () => invoke('export_sessions_csv'),
    importSessionsCsv: () => invoke('import_sessions_csv'),
    getBackupInfo: () => invoke('get_backup_info'),
    backupNow: () => invoke('backup_now'),
    openBackupsFolder: () => invoke('open_backups_folder'),
    restoreBackup: () => invoke('restore_backup'),

    // Sync with an account (src/sync.js, src-tauri/src/sync.rs)
    // Returns { otherAccount: true }, changing nothing, if the data here was synced
    // with a different account and `combine` isn't set.
    syncLink: (userId, combine = false) => invoke('sync_link', { userId, combine }),
    syncPending: () => invoke('sync_pending'),
    syncMarkPushed: (table, rows) => invoke('sync_mark_pushed', { table, rows }),
    syncApply: (table, rows, cursor) => invoke('sync_apply', { table, rows, cursor }),
    syncCursors: () => invoke('sync_cursors'),
    syncSetClockOffset: (offsetMs) => invoke('sync_set_clock_offset', { offsetMs }),

    // Updates
    getUpdateStatus: () => invoke('get_update_status'),
    checkForUpdates: () => invoke('check_for_updates'),
    installUpdateNow: () => invoke('install_update_now'),
    onUpdateReady: (callback) => listen('update-ready', (event) => callback(event.payload)),

    // About: 'repo', 'releases', 'issues' or 'author'
    openLink: (which) => invoke('open_link', { which }),
  };
})();
