// Entry point: loads data, wires each page to data changes, and exposes the
// handlers the HTML's onclick attributes call.
import { renderIcons } from './icons.js';
import { showToast } from './notify.js';
import { state, onDataChanged, reloadData, getActiveCourse } from './state.js';
import { formatDuration } from './format.js';
import { initTimer, toggleTimer, togglePause, setMode, renderModeTabs, updateInPageWidget, handleNoteInput, saveNote, renderTimerRing } from './timer.js';
import * as exams from './exams.js';
import * as subjects from './subjects.js';
import * as tasks from './tasks.js';
import * as analytics from './analytics.js';
import * as history from './history.js';
import * as settings from './settings.js';
import { maybeShowWeeklyReview, openWeeklyReview } from './review.js';
import { initShortcuts, openShortcutHelp } from './shortcuts.js';
import * as today from './today.js';
import { initAccount, wireAccount } from './account.js';
import { initSync, scheduleSync, syncNow } from './sync.js';
import { initFriends, showFriendsPage, friendsDataChanged } from './friends.js';
import { loadTheme, setTheme } from './theme.js';

async function init() {
  renderIcons();
  try {
    await loadTheme();
    await settings.loadTimerSettings();
    const remembered = await window.api.getSetting('active_course_id');
    if (remembered) state.activeCourseId = remembered;

    onDataChanged(subjects.renderSubjects);
    onDataChanged(tasks.loadTasks);
    onDataChanged(renderTimerRing);
    onDataChanged(today.loadToday);
    onDataChanged(() => scheduleSync());
    onDataChanged(friendsDataChanged);
    onDataChanged(() => analytics.isAnalyticsPageActive() && analytics.renderAnalyticsPage());
    onDataChanged(() => history.isHistoryPageActive() && history.renderHistory());

    await initTimer();
    renderModeTabs();
    await reloadData();
    await showRecoveredSession();
    settings.listenForUpdates();
    initShortcuts();
    wireAccount();
    initSync();
    // Goals or Pomodoro lengths changed on another computer.
    window.addEventListener('settings-synced', async () => {
      await loadTheme();
      await settings.loadTimerSettings();
      renderModeTabs();
      if (document.getElementById('settings-page')?.classList.contains('active')) await settings.renderSettingsPage();
    });
    initFriends();
    initAccount().then(syncNow).catch(err => console.error('Account error:', err));
    await maybeShowWeeklyReview();
  } catch (err) {
    console.error('Initialization error:', err);
    showToast('Something went wrong loading inmo', { message: String(err.message || err), type: 'error', duration: 0 });
  }
}

// A session left open by a crash is written to history by the backend at launch.
async function showRecoveredSession() {
  const result = await window.api.takeRecoveryResult();
  if (result && result.recovered) {
    showToast('Recovered an unfinished session', {
      message: `${formatDuration(result.duration)} restored to ${result.courseCode} — ${result.courseTitle}`,
      type: 'info',
      duration: 10000,
    });
    await reloadData();
  }
}

async function switchPage(pageId, element) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-link').forEach(n => n.classList.remove('active'));
  document.getElementById(pageId)?.classList.add('active');
  (element || document.querySelector(`.nav-link[data-page="${pageId}"]`))?.classList.add('active');

  if (pageId === 'analytics-page') await analytics.renderAnalyticsPage();
  if (pageId === 'history-page') await history.renderHistory();
  if (pageId === 'friends-page') showFriendsPage();
  if (pageId === 'settings-page') await settings.renderSettingsPage();
  updateInPageWidget();
}

function withActiveCourse(fn) {
  return () => {
    const course = getActiveCourse();
    if (course) fn(course.id);
  };
}

document.addEventListener('click', subjects.closeSubjectMenu);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') subjects.closeSubjectMenu();
});

Object.assign(window, {
  switchPage,
  setTheme,
  switchToTimerPage: () => switchPage('timer-page'),
  toggleTimer,
  togglePause,
  setMode,
  handleNoteInput,
  saveNote,
  // Exams
  openExamDialog: exams.openExamDialog,
  handleExamForActiveCourse: withActiveCourse(exams.openExamDialog),
  useExamPaceAsGoal: exams.useExamPaceAsGoal,
  // Timer page: today and the current subject
  editTodayGoal: today.editTodayGoal,
  saveTodayGoal: today.saveTodayGoal,
  // Subjects
  selectCourse: subjects.selectCourse,
  enableCourseEdit: (courseId) => subjects.openSubjectDialog(courseId),
  toggleTermGroup: subjects.toggleTermGroup,
  handleArchiveCourse: subjects.handleArchiveCourse,
  handleRestoreCourse: subjects.handleRestoreCourse,
  handleDeleteCourse: subjects.handleDeleteCourse,
  handleArchiveActiveCourse: withActiveCourse(subjects.handleArchiveCourse),
  handleDeleteActiveCourse: withActiveCourse(subjects.handleDeleteCourse),
  handleResetActiveCourse: subjects.handleResetActiveCourse,
  toggleArchivedList: subjects.toggleArchivedList,
  toggleSubjectMenu: subjects.toggleSubjectMenu,
  openModal: () => subjects.openSubjectDialog(),
  // Tasks
  handleAddTask: tasks.handleAddTask,
  handleToggleTask: tasks.handleToggleTask,
  handleDeleteTask: tasks.handleDeleteTask,
  handleWorkOnTask: tasks.handleWorkOnTask,
  clearWorkingOn: tasks.clearWorkingOn,
  openTaskDialog: tasks.openTaskDialog,
  // Analytics
  setAnalyticsTerm: analytics.setAnalyticsTerm,
  openWeeklyReview: () => openWeeklyReview(),
  setTrendRange: analytics.setTrendRange,
  setTrendMode: analytics.setTrendMode,
  editCourseGoal: analytics.editCourseGoal,
  cancelGoalEdit: analytics.cancelGoalEdit,
  saveCourseGoal: analytics.saveCourseGoal,
  // History
  openSessionDialog: history.openSessionDialog,
  handleDeleteSession: history.handleDeleteSession,
  showMoreHistory: history.showMoreHistory,
  handleHistorySearch: history.handleHistorySearch,
  handleExportCsv: history.handleExportCsv,
  handleImportCsv: history.handleImportCsv,
  // Settings
  saveNumberSetting: settings.saveNumberSetting,
  toggleMiniWidgetSetting: settings.toggleMiniWidgetSetting,
  toggleShortcut: settings.toggleShortcut,
  toggleAutostart: settings.toggleAutostart,
  handleBackupNow: settings.handleBackupNow,
  handleOpenBackups: settings.handleOpenBackups,
  handleRestoreBackup: settings.handleRestoreBackup,
  handleInstallUpdate: settings.handleInstallUpdate,
  handleCheckUpdates: settings.handleCheckUpdates,
  saveToggleSetting: settings.saveToggleSetting,
  openLink: settings.openLink,
  openShortcutHelp,
});

init();
