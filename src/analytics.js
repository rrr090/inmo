// The Analytics page: summary tiles, trend and weekday charts, heatmap, the
// weekday × hour grid, subject share and per-subject cards with weekly goals.
// Everything can be narrowed to one term.
import { showToast } from './notify.js';
import { state, activeCourses, reloadData } from './state.js';
import { escapeHtml, formatHM, formatCompact, localDateKey, parseDateKey, addDays, daysBack, fmtDay, weekdayIndex, emptyState, errorText } from './format.js';
import { SUBJECT_COLORS, OTHER_COLOR, courseColor, allTerms } from './colors.js';
import { cssVar } from './theme.js';

// #rgb or #rrggbb at an opacity, for canvas drawing.
function withAlpha(hex, a) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const digits = m[1].length === 3 ? m[1].replace(/./g, c => c + c) : m[1];
  const n = Number.parseInt(digits, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// The charts' colors in the current theme (index.css variables), read each
// time they're drawn; a theme change redraws them.
function chartColors() {
  const accent = cssVar('--accent');
  return {
    surface: cssVar('--bg-card'),
    grid: withAlpha(cssVar('--overlay'), 0.05),
    text: cssVar('--text-sub'),
    accent,
    accentFill: withAlpha(accent, 0.1),
    accentHover: cssVar('--accent-hover'),
    previous: withAlpha(cssVar('--text-sub'), 0.45),
    goal: withAlpha(cssVar('--text-main'), 0.4),
    average: cssVar('--accent-deep'),
  };
}
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKDAYS_FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

let analyticsRange = 7;
let trendMode = 'total';
let analyticsSessions = [];
let analyticsDays = new Map();
let taskStatsByCourse = new Map();
let trendChartInstance = null;
let weekdayChartInstance = null;
let editingGoalCourseId = null;

// '' for every subject, NO_TERM for subjects without one, or a term's name.
// Terms are trimmed when saved, so none can start with a space.
const NO_TERM = ' none';
const TERM_KEY = 'inmo.analyticsTerm';
let analyticsTerm = readSavedTerm();

function readSavedTerm() {
  try {
    return localStorage.getItem(TERM_KEY) || '';
  } catch {
    return '';
  }
}

// The subjects the page is about: all of them, or one term's.
function scopeCourses() {
  if (!analyticsTerm) return state.courses;
  return state.courses.filter(c => (analyticsTerm === NO_TERM ? !c.term : c.term === analyticsTerm));
}

function inScope(courseId) {
  return !analyticsTerm || scopeCourses().some(c => c.id === courseId);
}

export function setAnalyticsTerm(term) {
  analyticsTerm = term;
  try {
    localStorage.setItem(TERM_KEY, term);
  } catch {
    // Not remembered next time; harmless.
  }
  renderAnalyticsPage();
}

function renderTermFilter() {
  const wrap = document.getElementById('term-filter-wrap');
  const select = document.getElementById('term-filter');
  if (!wrap || !select) return;
  // Archived subjects count too, so past terms stay viewable.
  const terms = allTerms(state.courses);
  const hasLoose = state.courses.some(c => !c.term);
  if (analyticsTerm && analyticsTerm !== NO_TERM && !terms.includes(analyticsTerm)) analyticsTerm = '';
  if (analyticsTerm === NO_TERM && (!hasLoose || !terms.length)) analyticsTerm = '';
  wrap.classList.toggle('is-hidden', terms.length === 0);
  const options = [['', 'All terms'], ...terms.map(t => [t, t])];
  if (hasLoose && terms.length) options.push([NO_TERM, 'No term']);
  select.innerHTML = options
    .map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === analyticsTerm ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');
}

// Chart.js is only needed on this page, so it loads on first visit instead of
// delaying startup. build-ui.js copies it to vendor/.
let chartLoading = null;
function loadChartJs() {
  if (window.Chart) return Promise.resolve();
  chartLoading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '../vendor/chart.js/dist/chart.umd.min.js';
    script.onload = () => {
      Chart.defaults.font.family = "'Plus Jakarta Sans', sans-serif";
      resolve();
    };
    script.onerror = () => {
      chartLoading = null; // allow a retry on the next visit
      reject(new Error('Could not load the charts library'));
    };
    document.head.appendChild(script);
  });
  return chartLoading;
}

function courseCode(courseId) {
  const course = state.courses.find(c => c.id === courseId);
  return course ? course.code : 'Deleted subject';
}

// One series per subject; past 8 subjects, the 8th becomes "Other".
function subjectSeries() {
  const courses = scopeCourses();
  const named = courses.length > SUBJECT_COLORS.length ? SUBJECT_COLORS.length - 1 : courses.length;
  const series = courses.slice(0, named).map(c => ({
    key: c.id, label: c.code, title: c.title, color: courseColor(c), courseIds: [c.id]
  }));
  if (courses.length > named) {
    const rest = courses.slice(named);
    series.push({ key: 'other', label: 'Other', title: `${rest.length} more subjects`, color: OTHER_COLOR, courseIds: rest.map(c => c.id) });
  }
  return series;
}


// Day key -> { total, byCourse }. A session counts on the day it ended, matching
// DATE(created_at, 'localtime') used by the dashboard and history.
function buildDayMap(sessions) {
  const days = new Map();
  sessions.forEach(s => {
    const key = localDateKey(new Date(s.ended_at * 1000));
    if (!days.has(key)) days.set(key, { total: 0, byCourse: new Map() });
    const day = days.get(key);
    day.total += s.duration;
    day.byCourse.set(s.course_id, (day.byCourse.get(s.course_id) || 0) + s.duration);
  });
  return days;
}

function dayTotal(key) {
  const day = analyticsDays.get(key);
  return day ? day.total : 0;
}

function sumDays(dates) {
  return dates.reduce((sum, d) => sum + dayTotal(localDateKey(d)), 0);
}

export async function renderAnalyticsPage() {
  try {
    const [sessions, taskStats] = await Promise.all([
      window.api.getSessions(),
      window.api.getTaskStats(),
      loadChartJs(),
    ]);
    renderTermFilter();
    analyticsSessions = analyticsTerm ? sessions.filter(s => inScope(s.course_id)) : sessions;
    analyticsDays = buildDayMap(analyticsSessions);
    taskStatsByCourse = new Map(taskStats.map(t => [t.course_id, t]));
  } catch (err) {
    console.error('Failed to load analytics:', err);
    showToast('Could not load analytics', { message: errorText(err), type: 'error' });
    return;
  }

  renderWeekComparison();
  renderSummaryTiles();
  renderTrendChart();
  renderHeatmap();
  renderSubjectShare();
  renderWeekdayChart();
  renderHourGrid();
  renderSubjectCards();
}

export function isAnalyticsPageActive() {
  const page = document.getElementById('analytics-page');
  return Boolean(page && page.classList.contains('active'));
}

function renderWeekComparison() {
  // Whole local calendar days: the last 7 days vs the 7 before.
  const currWeek = sumDays(daysBack(7));
  const prevWeek = sumDays(daysBack(7, 7));

  let pctChange = 0;
  let pctDisplay = '0%';
  if (prevWeek > 0) {
    pctChange = Math.round(((currWeek - prevWeek) / prevWeek) * 100);
    pctDisplay = `${pctChange > 0 ? '+' : ''}${pctChange}%`;
  } else if (currWeek > 0) {
    // No previous-week data to compare against, so show it as new activity.
    pctChange = 100;
    pctDisplay = 'New';
  }

  const badgeColor = pctChange >= 0 ? 'var(--accent)' : 'var(--danger)';
  const compBadge = document.getElementById('weekly-comparison-badge');
  if (compBadge) {
    compBadge.innerHTML = `<span style="color: ${badgeColor};">${pctDisplay}</span> vs the 7 days before`;
    compBadge.title = "Study time in the last 7 days compared with the 7 days before";
  }
}

function computeLongestStreak() {
  const keys = [...analyticsDays.keys()].filter(k => analyticsDays.get(k).total > 0).sort();
  let longest = 0;
  let longestEnd = null;
  let run = 0;
  let prev = null;
  keys.forEach(key => {
    run = prev && localDateKey(addDays(parseDateKey(prev), 1)) === key ? run + 1 : 1;
    if (run > longest) {
      longest = run;
      longestEnd = key;
    }
    prev = key;
  });
  return { longest, longestEnd };
}

function renderSummaryTiles() {
  const el = document.getElementById('summary-tiles');
  if (!el) return;

  const sessions = analyticsSessions;
  const weekSecs = sumDays(daysBack(7));

  let bestDay = null;
  analyticsDays.forEach((day, key) => {
    if (!bestDay || day.total > bestDay.total) bestDay = { key, total: day.total };
  });

  let longestSession = null;
  sessions.forEach(s => {
    if (!longestSession || s.duration > longestSession.duration) longestSession = s;
  });

  const totalSecs = sessions.reduce((sum, s) => sum + s.duration, 0);
  const streak = computeLongestStreak();
  let streakRange = '';
  if (streak.longest) {
    const end = parseDateKey(streak.longestEnd);
    const start = addDays(end, -(streak.longest - 1));
    streakRange = streak.longest === 1 ? fmtDay(end) : `${fmtDay(start)} – ${fmtDay(end)}`;
  }

  const none = 'No sessions yet';
  const tiles = [
    {
      label: 'Last 7 days',
      value: formatCompact(weekSecs),
      sub: `${formatCompact(weekSecs / 7)} a day on average`
    },
    {
      label: 'Best day',
      value: bestDay ? formatCompact(bestDay.total) : '—',
      sub: bestDay ? fmtDay(parseDateKey(bestDay.key), true) : none
    },
    {
      label: 'Longest session',
      value: longestSession ? formatCompact(longestSession.duration) : '—',
      sub: longestSession ? `${courseCode(longestSession.course_id)} · ${fmtDay(new Date(longestSession.ended_at * 1000))}` : none
    },
    {
      label: 'Average session',
      value: sessions.length ? formatCompact(totalSecs / sessions.length) : '—',
      sub: sessions.length ? `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'} total` : none
    },
    {
      label: 'Longest streak',
      value: streak.longest ? `${streak.longest} ${streak.longest === 1 ? 'day' : 'days'}` : '—',
      sub: streak.longest ? streakRange : none
    }
  ];

  el.innerHTML = tiles.map(t => `
    <div class="summary-tile">
      <div class="summary-tile-label">${t.label}</div>
      <div class="summary-tile-value">${t.value}</div>
      <div class="summary-tile-sub" title="${escapeHtml(t.sub)}">${escapeHtml(t.sub)}</div>
    </div>
  `).join('');
}

export function setTrendRange(days) {
  analyticsRange = days;
  document.querySelectorAll('[data-range]').forEach(btn => {
    const active = Number(btn.dataset.range) === days;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  renderTrendChart();
}

export function setTrendMode(mode) {
  trendMode = mode;
  document.querySelectorAll('[data-trend-mode]').forEach(btn => {
    const active = btn.dataset.trendMode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  renderTrendChart();
}

// A flat line across the chart (average, goal). Never covers the data: drawn
// behind it, with no points.
function referenceLine(label, secs, count, style) {
  return {
    label,
    data: Array(count).fill(secs / 3600),
    secs: Array(count).fill(secs),
    fill: false,
    pointRadius: 0,
    pointHoverRadius: 0,
    pointHitRadius: 6,
    pointStyle: 'line',
    ...style
  };
}

function renderTrendChart() {
  const canvas = document.getElementById('focusTrendChart');
  if (!canvas) return;
  const colors = chartColors();
  Chart.defaults.color = colors.text;

  const range = analyticsRange;
  const days = daysBack(range);
  const prevDays = daysBack(range, range);
  const totalSecs = days.map(d => dayTotal(localDateKey(d)));
  const prevSecs = prevDays.map(d => dayTotal(localDateKey(d)));
  const noStudy = totalSecs.every(s => s === 0);
  const bySubject = trendMode === 'subjects';

  document.getElementById('trend-empty').classList.toggle('is-hidden', !noStudy);
  const title = document.getElementById('trend-title');
  if (title) title.innerText = `Study time, last ${range} days`;

  const labels = days.map(d => fmtDay(d, range === 7));
  const datasets = [];

  if (bySubject) {
    subjectSeries().forEach(series => {
      const secs = days.map(d => {
        const day = analyticsDays.get(localDateKey(d));
        return day ? series.courseIds.reduce((sum, id) => sum + (day.byCourse.get(id) || 0), 0) : 0;
      });
      if (secs.every(s => s === 0)) return;
      datasets.push({
        type: 'bar',
        label: series.label,
        data: secs.map(s => s / 3600),
        secs,
        backgroundColor: series.color,
        // A 2px surface-colored top edge separates stacked segments.
        borderColor: colors.surface,
        borderWidth: { top: 2 },
        borderSkipped: 'bottom',
        maxBarThickness: 32,
        pointStyle: 'rectRounded',
        stack: 'subjects',
        order: 0
      });
    });
  } else {
    datasets.push({
      label: 'Hours studied',
      data: totalSecs.map(s => s / 3600),
      secs: totalSecs,
      borderColor: colors.accent,
      backgroundColor: colors.accentFill,
      borderWidth: 3,
      fill: true,
      // Monotone never overshoots, so the curve can't imply more hours than any
      // day actually had (or dip under zero) around a big spike.
      cubicInterpolationMode: 'monotone',
      pointBackgroundColor: colors.accent,
      pointRadius: range === 7 ? 4 : range === 30 ? 2 : 0,
      pointHoverRadius: 5,
      stack: 'main',
      order: 0
    });
  }

  // Higher order is drawn first, so every reference line sits behind the data.
  if (prevSecs.some(s => s > 0)) {
    datasets.push({
      label: `Previous ${range} days`,
      data: prevSecs.map(s => s / 3600),
      secs: prevSecs,
      dates: prevDays,
      borderColor: colors.previous,
      borderWidth: 1.5,
      fill: false,
      cubicInterpolationMode: 'monotone',
      pointRadius: 0,
      pointHoverRadius: 0,
      pointHitRadius: 6,
      pointStyle: 'line',
      stack: 'prev',
      order: 3
    });
  }

  datasets.push(referenceLine(`Daily goal (${formatCompact(state.dailyGoalSecs)})`, state.dailyGoalSecs, range, {
    borderColor: colors.goal,
    borderWidth: 1.5,
    borderDash: [2, 4],
    stack: 'goal',
    order: 2
  }));

  if (!noStudy) {
    // Average over every day in the range; days without study count as 0h.
    const avgSecs = totalSecs.reduce((sum, s) => sum + s, 0) / range;
    datasets.push(referenceLine('Daily average', avgSecs, range, {
      borderColor: colors.average,
      borderWidth: 2,
      borderDash: [6, 6],
      stack: 'avg',
      order: 1
    }));
  }

  if (trendChartInstance) trendChartInstance.destroy();
  trendChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 150, // redraw once the window stops moving, not on every pixel of a drag
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          display: true,
          position: 'top',
          align: 'end',
          labels: { usePointStyle: true, boxWidth: 8, boxHeight: 8, padding: 14, font: { size: 11 } }
        },
        tooltip: {
          // Leave out subjects with no time that day.
          filter: item => !(item.dataset.stack === 'subjects' && item.dataset.secs[item.dataIndex] === 0),
          callbacks: {
            label: ctx => {
              const ds = ctx.dataset;
              const value = formatCompact(ds.secs[ctx.dataIndex]);
              if (ds.dates) return ` ${ds.label} (${fmtDay(ds.dates[ctx.dataIndex])}): ${value}`;
              return ` ${ds.label}: ${value}`;
            },
            footer: items => (bySubject && items.length ? `Total: ${formatCompact(totalSecs[items[0].dataIndex])}` : '')
          }
        }
      },
      scales: {
        x: {
          stacked: bySubject,
          offset: bySubject,
          grid: { color: colors.grid },
          ticks: { font: { size: 11 }, maxRotation: 0, autoSkip: true, maxTicksLimit: range === 7 ? 7 : 10 }
        },
        y: {
          stacked: bySubject,
          beginAtZero: true,
          grid: { color: colors.grid },
          ticks: { font: { size: 11 }, callback: v => `${v}h` }
        }
      }
    }
  });
}

// Under 1h / 1-3h / 3-6h / 6h+, so long days stand out from a typical 2-5h day.
function heatLevel(secs) {
  if (secs <= 0) return '';
  if (secs < 3600) return 'l1';
  if (secs < 10800) return 'l2';
  if (secs < 21600) return 'l3';
  return 'l4';
}

// A calendar: a column per week (Monday on top), a row per weekday, months
// labeled above the week they start in. Beside it, what the 90 days add up to.
function renderHeatmap() {
  const grid = document.getElementById('heatmap-grid');
  if (!grid) return;
  grid.innerHTML = '';

  const days = daysBack(90);
  const firstMonday = addDays(days[0], -weekdayIndex(days[0]));
  const weekOf = date => Math.round((date - firstMonday) / (7 * 86400000));
  const weeks = weekOf(days[days.length - 1]) + 1;
  grid.style.setProperty('--weeks', weeks);

  const place = (el, col, row) => { el.style.gridColumn = String(col); el.style.gridRow = String(row); };
  ['Mon', '', 'Wed', '', 'Fri', '', 'Sun'].forEach((label, i) => {
    if (!label) return;
    const el = document.createElement('div');
    el.className = 'calendar-weekday';
    el.textContent = label;
    place(el, 1, i + 2);
    grid.appendChild(el);
  });

  const todayKey = localDateKey(new Date());
  const weekTotals = new Array(weeks).fill(0);
  let lastMonth = -1;
  days.forEach(date => {
    const key = localDateKey(date);
    const day = analyticsDays.get(key);
    const secs = day ? day.total : 0;
    const week = weekOf(date);
    weekTotals[week] += secs;

    // Each month is labeled above the week its 1st falls in; the first column
    // carries the month the calendar opens in, unless a new one starts soon after.
    const opens = lastMonth === -1;
    if (opens || date.getDate() === 1) {
      lastMonth = date.getMonth();
      const nextFirst = new Date(date.getFullYear(), date.getMonth() + 1, 1);
      if (!opens || date.getDate() === 1 || weekOf(nextFirst) - week >= 3) {
        const label = document.createElement('div');
        label.className = 'calendar-month';
        label.textContent = date.toLocaleDateString('en-US', { month: 'short' });
        place(label, week + 2, 1);
        grid.appendChild(label);
      }
    }

    const cell = document.createElement('div');
    cell.className = `heatmap-day ${heatLevel(secs)}`.trim();
    if (key === todayKey) cell.classList.add('today');
    const lines = [`${fmtDay(date, true)}: ${secs ? formatCompact(secs) : 'no study'}`];
    if (day) {
      [...day.byCourse.entries()]
        .sort((a, b) => b[1] - a[1])
        .forEach(([courseId, courseSecs]) => lines.push(`${courseCode(courseId)} · ${formatCompact(courseSecs)}`));
    }
    cell.title = lines.join('\n');
    place(cell, week + 2, weekdayIndex(date) + 2);
    grid.appendChild(cell);
  });

  renderActivityStats(days, weekTotals, firstMonday);
}

function renderActivityStats(days, weekTotals, firstMonday) {
  const el = document.getElementById('activity-stats');
  if (!el) return;
  const totals = days.map(d => dayTotal(localDateKey(d)));
  const active = totals.filter(t => t > 0).length;
  const total = totals.reduce((a, b) => a + b, 0);
  const bestWeek = weekTotals.reduce((best, secs, i) => (secs > weekTotals[best] ? i : best), 0);
  const weekStart = addDays(firstMonday, bestWeek * 7);
  const none = '—';
  const tiles = [
    { label: 'Active days', value: `${active} <small>of ${days.length}</small>`, sub: `${Math.round((active / days.length) * 100)}% of days`, pct: active / days.length },
    { label: 'Total', value: total ? escapeHtml(formatCompact(total)) : none, sub: total ? `${formatCompact(total / days.length)} a day on average` : 'No study yet' },
    { label: 'Per active day', value: active ? escapeHtml(formatCompact(total / active)) : none, sub: 'on days you studied' },
    { label: 'Best week', value: weekTotals[bestWeek] ? escapeHtml(formatCompact(weekTotals[bestWeek])) : none, sub: weekTotals[bestWeek] ? `Week of ${fmtDay(weekStart)}` : 'No study yet' },
  ];
  el.innerHTML = tiles.map(t => `
    <div class="activity-stat">
      <span>${t.label}</span>
      <b>${t.value}</b>
      <em>${escapeHtml(t.sub)}</em>
      ${t.pct !== undefined ? `<div class="goal-bar"><div style="width:${(t.pct * 100).toFixed(1)}%"></div></div>` : ''}
    </div>`).join('');
}

function renderSubjectShare() {
  const el = document.getElementById('subject-share');
  if (!el) return;

  const totalAll = scopeCourses().reduce((sum, c) => sum + (c.total_seconds || 0), 0);
  if (!totalAll) {
    el.innerHTML = emptyState('chart-column', 'Nothing to show yet', 'Each subject\'s share appears after your first session.');
    return;
  }

  const rows = subjectSeries()
    .map(series => ({
      ...series,
      secs: series.courseIds.reduce((sum, id) => sum + ((state.courses.find(c => c.id === id) || {}).total_seconds || 0), 0)
    }))
    .filter(row => row.secs > 0)
    .sort((a, b) => b.secs - a.secs);

  const pctText = secs => {
    const pct = (secs / totalAll) * 100;
    return pct > 0 && pct < 1 ? '<1%' : `${Math.round(pct)}%`;
  };

  el.innerHTML = `
    <div class="share-bar">
      ${rows.map(r => `<div style="flex: ${r.secs} 1 0; background: ${r.color};" title="${escapeHtml(r.label)}: ${pctText(r.secs)}"></div>`).join('')}
    </div>
    <div class="share-list">
      ${rows.map(r => `
        <div class="share-row">
          <span class="swatch" style="background: ${r.color};"></span>
          <div class="share-row-name" title="${escapeHtml(r.title)}"><b>${escapeHtml(r.label)}</b> <span>${escapeHtml(r.title)}</span></div>
          <span class="share-row-time">${formatCompact(r.secs)}</span>
          <span class="share-row-pct">${pctText(r.secs)}</span>
        </div>
      `).join('')}
    </div>
  `;
}

function renderWeekdayChart() {
  const canvas = document.getElementById('weekdayChart');
  if (!canvas) return;
  const colors = chartColors();
  Chart.defaults.color = colors.text;

  // Average over every occurrence of each weekday since the first session,
  // so a weekday you skipped still pulls its average down.
  const sums = Array(7).fill(0);
  const counts = Array(7).fill(0);
  const keys = [...analyticsDays.keys()].sort();
  if (keys.length) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let d = parseDateKey(keys[0]); d <= today; d = addDays(d, 1)) {
      const wd = weekdayIndex(d);
      counts[wd]++;
      sums[wd] += dayTotal(localDateKey(d));
    }
  }
  const avgSecs = sums.map((sum, i) => (counts[i] ? sum / counts[i] : 0));

  document.getElementById('weekday-empty').classList.toggle('is-hidden', keys.length > 0);

  if (weekdayChartInstance) weekdayChartInstance.destroy();
  weekdayChartInstance = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: WEEKDAYS,
      datasets: [{
        label: 'Average hours',
        data: avgSecs.map(s => s / 3600),
        backgroundColor: colors.accent,
        hoverBackgroundColor: colors.accentHover,
        borderRadius: { topLeft: 4, topRight: 4 },
        borderSkipped: 'bottom',
        maxBarThickness: 32
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      resizeDelay: 150, // redraw once the window stops moving, not on every pixel of a drag
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            title: items => WEEKDAYS_FULL[items[0].dataIndex],
            label: ctx => ` ${formatCompact(avgSecs[ctx.dataIndex])} on average`,
            afterLabel: ctx => {
              const n = counts[ctx.dataIndex];
              return ` across ${n} ${n === 1 ? WEEKDAYS_FULL[ctx.dataIndex] : WEEKDAYS_FULL[ctx.dataIndex] + 's'}`;
            }
          }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { font: { size: 11 } } },
        y: { beginAtZero: true, grid: { color: colors.grid }, ticks: { font: { size: 11 }, callback: v => `${v}h` } }
      }
    }
  });
}

function renderHourGrid() {
  const grid = document.getElementById('hour-grid');
  const caption = document.getElementById('hour-grid-caption');
  const legend = document.getElementById('hour-grid-legend');
  if (!grid) return;

  // Spread each session over the clock hours it actually covered
  // (it ran from ended_at - duration to ended_at).
  const cells = Array.from({ length: 7 }, () => Array(24).fill(0));
  analyticsSessions.forEach(s => {
    const end = s.ended_at * 1000;
    let t = end - s.duration * 1000;
    while (t < end) {
      const d = new Date(t);
      const nextHour = new Date(d);
      nextHour.setMinutes(60, 0, 0);
      const chunkEnd = Math.min(end, nextHour.getTime());
      cells[weekdayIndex(d)][d.getHours()] += (chunkEnd - t) / 1000;
      t = chunkEnd;
    }
  });

  let max = 0;
  let peak = null;
  cells.forEach((row, wd) => row.forEach((v, h) => {
    if (v > max) {
      max = v;
      peak = { wd, h };
    }
  }));

  if (!max) {
    grid.className = '';
    grid.innerHTML = emptyState('timer', 'Nothing to show yet', 'Your study hours show up here after your first session.');
    if (caption) caption.innerText = 'Total time by weekday and hour';
    if (legend) legend.classList.add('is-hidden');
    return;
  }

  const hourLabel = h => `${String(h % 24).padStart(2, '0')}:00`;
  const level = v => {
    if (v <= 0) return '';
    const ratio = v / max;
    if (ratio <= 0.25) return 'l1';
    if (ratio <= 0.5) return 'l2';
    if (ratio <= 0.75) return 'l3';
    return 'l4';
  };

  let html = '<div></div>';
  for (let h = 0; h < 24; h++) {
    html += `<div class="hour-grid-hour">${h % 3 === 0 ? String(h).padStart(2, '0') : ''}</div>`;
  }
  cells.forEach((row, wd) => {
    html += `<div class="hour-grid-label">${WEEKDAYS[wd]}</div>`;
    row.forEach((v, h) => {
      const tip = `${WEEKDAYS_FULL[wd]} ${hourLabel(h)}–${hourLabel(h + 1)}: ${v ? formatCompact(v) + ' total' : 'no study'}`;
      html += `<div class="hour-cell ${level(v)}" title="${tip}"></div>`;
    });
  });

  grid.className = 'hour-grid';
  grid.innerHTML = html;
  if (legend) legend.classList.remove('is-hidden');

  if (caption) {
    caption.innerText = `Total time by weekday and hour. You study most on ${WEEKDAYS_FULL[peak.wd]}s, ${hourLabel(peak.h)}–${hourLabel(peak.h + 1)}.`;
  }
}

function startOfWeekKey() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - weekdayIndex(d));
  return localDateKey(d);
}

function renderSubjectCards() {
  const container = document.getElementById('analytics-list');
  if (!container) return;
  container.innerHTML = '';

  const courses = activeCourses().filter(c => inScope(c.id));
  if (courses.length === 0) {
    container.innerHTML = analyticsTerm
      ? emptyState('chart-column', 'No subjects in this term', 'Its subjects may all be archived. Pick "All terms" to see everything.')
      : emptyState('chart-column', 'Nothing to show yet', 'Time per subject appears here once you add one.');
    return;
  }

  // Weekly goals run on the calendar week, Monday to Sunday.
  const weekStart = startOfWeekKey();
  const weekByCourse = new Map();
  analyticsDays.forEach((day, key) => {
    if (key < weekStart) return;
    day.byCourse.forEach((secs, id) => weekByCourse.set(id, (weekByCourse.get(id) || 0) + secs));
  });

  courses.forEach(c => {
    const goal = c.weekly_goal_seconds || 0;
    const week = weekByCourse.get(c.id) || 0;
    const tasks = taskStatsByCourse.get(c.id) || {};
    const done = Number(tasks.done) || 0;
    const total = Number(tasks.total) || 0;

    let goalHtml;
    if (editingGoalCourseId === c.id) {
      goalHtml = `
        <div class="goal-edit">
          <input type="number" id="goal-input-${c.id}" min="0" max="168" step="0.5" value="${goal ? +(goal / 3600).toFixed(2) : ''}" placeholder="0"
            aria-label="Weekly goal in hours"
            onkeydown="if (event.key === 'Enter') window.saveCourseGoal('${c.id}'); if (event.key === 'Escape') window.cancelGoalEdit();">
          <span>h / week</span>
          <button class="btn-primary" onclick="window.saveCourseGoal('${c.id}')">Save</button>
          <button class="btn-secondary" onclick="window.cancelGoalEdit()">Cancel</button>
        </div>`;
    } else if (goal) {
      const pct = Math.min(100, Math.round((week / goal) * 100));
      goalHtml = `
        <div>
          <div class="meta-row">
            <span>This week <b>${formatCompact(week)}</b> / ${formatCompact(goal)}${week >= goal ? ' · goal met' : ''}</span>
            <button class="link-btn" onclick="window.editCourseGoal('${c.id}')">Edit goal</button>
          </div>
          <div class="goal-bar" role="progressbar" aria-label="Weekly goal progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
            <div style="width: ${pct}%;"></div>
          </div>
        </div>`;
    } else {
      goalHtml = `
        <div class="meta-row">
          <span>This week <b>${formatCompact(week)}</b></span>
          <button class="link-btn" onclick="window.editCourseGoal('${c.id}')">Set weekly goal</button>
        </div>`;
    }

    // Tasks have no completion date, so this compares all-time totals.
    let tasksHtml = '<div class="meta-row"><span>No tasks yet</span></div>';
    if (total) {
      const perTask = done ? `${formatCompact(c.total_seconds / done)} per done task` : 'None done yet';
      tasksHtml = `<div class="meta-row"><span>Tasks <b>${done}/${total}</b> done</span><span>${perTask}</span></div>`;
    }

    const card = document.createElement('div');
    card.className = 'stat-card subject-card';
    card.innerHTML = `
      <div class="subject-card-head">
        <span class="swatch" style="background: ${courseColor(c)};"></span>
        <h3>${escapeHtml(c.code)}</h3>
      </div>
      <div class="card-title" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</div>
      <div class="value">${formatHM(c.total_seconds)}</div>
      <div class="subject-meta">
        ${goalHtml}
        ${tasksHtml}
      </div>
    `;
    container.appendChild(card);
  });

  if (editingGoalCourseId) {
    const input = document.getElementById(`goal-input-${editingGoalCourseId}`);
    if (input) {
      input.focus();
      input.select();
    }
  }
}

export function editCourseGoal(courseId) {
  editingGoalCourseId = courseId;
  renderSubjectCards();
}

export function cancelGoalEdit() {
  editingGoalCourseId = null;
  renderSubjectCards();
}

export async function saveCourseGoal(courseId) {
  const input = document.getElementById(`goal-input-${courseId}`);
  if (!input) return;

  // An empty box clears the goal.
  const hours = input.value.trim() === '' ? 0 : Number(input.value);
  if (!Number.isFinite(hours) || hours < 0 || hours > 168) {
    showToast('Enter a goal between 0 and 168 hours', { type: 'error' });
    return;
  }

  try {
    await window.api.setCourseGoal(courseId, hours * 3600);
    editingGoalCourseId = null;
    await reloadData();
    renderSubjectCards();
  } catch (err) {
    console.error('Failed to save weekly goal:', err);
    showToast('Could not save the goal', { message: errorText(err), type: 'error' });
  }
}

// Light or dark changed: the charts' colors are drawn in, so draw them again.
window.addEventListener('theme-changed', () => {
  if (isAnalyticsPageActive()) renderAnalyticsPage();
});
