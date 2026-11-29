// Light or dark: the `theme` setting is "system" (follow Windows), "light" or
// "dark". Unset means dark, which is how inmo looked before themes. The colors
// are the variables in index.css; this sets <html data-theme>, matches the
// window's title bar, and tells charts to redraw ("theme-changed").
//
// The choice is also kept in localStorage, where theme-boot.js reads it before
// the page draws (so it doesn't flash dark first) and the floating timer
// follows it.

const CHOICES = ['system', 'light', 'dark'];
const STORAGE_KEY = 'inmo-theme';
const media = window.matchMedia('(prefers-color-scheme: light)');

let choice = 'dark';

export const themeChoice = () => choice;

export function resolvedTheme() {
  return choice === 'light' || (choice === 'system' && media.matches) ? 'light' : 'dark';
}

function apply() {
  const theme = resolvedTheme();
  const root = document.documentElement;
  const changed = root.dataset.theme !== theme;
  root.dataset.theme = theme;
  try { localStorage.setItem(STORAGE_KEY, choice); } catch { /* storage blocked */ }
  window.__TAURI__?.window?.getCurrentWindow?.().setTheme(theme).catch(() => {});
  if (changed) window.dispatchEvent(new CustomEvent('theme-changed', { detail: theme }));
  document.querySelectorAll('[data-theme-choice]').forEach(btn => {
    const on = btn.dataset.themeChoice === choice;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
}

// At startup, and when the setting arrives from another computer.
export async function loadTheme() {
  const saved = await window.api.getSetting('theme');
  choice = CHOICES.includes(saved) ? saved : 'dark';
  apply();
}

export async function setTheme(next) {
  if (!CHOICES.includes(next)) return;
  choice = next;
  apply();
  await window.api.setSetting('theme', next);
}

media.addEventListener('change', () => {
  if (choice === 'system') apply();
});

// A CSS variable's value now, for drawing with colors (charts).
export function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
