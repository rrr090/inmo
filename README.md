# inmo

A desktop study tracker for university courses. Time your study sessions per subject, keep a to-do list for each one, and see where your hours actually go. All your data stays on your machine.

[![Latest release](https://img.shields.io/github/v/release/rrr090/inmo?style=flat-square)](https://github.com/rrr090/inmo/releases/latest)
![Windows](https://img.shields.io/badge/Windows-0078d4?style=flat-square)
![Tauri](https://img.shields.io/badge/Tauri-24c8db?style=flat-square&logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-000000?style=flat-square&logo=rust&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-003b57?style=flat-square&logo=sqlite&logoColor=white)

![inmo's Timer page during a session: the streak in the header; the running clock; a card for the current subject with its weekly goal and exam countdown; its task list; and a timeline of today's sessions](docs/timer.jpg)

<p>
  <img src="docs/analytics.jpg" width="49%" alt="Analytics page: summary stats, a 7-day study trend with average, goal and previous-week lines, a 90-day activity heatmap, and each subject's share of the time">
  <img src="docs/history.jpg" width="49%" alt="History page: every session grouped by day with each day's total, showing the subject, the note and the duration">
</p>

<sub>Screenshots use sample data.</sub>

## Features

- **Focus timer:** a stopwatch, or Pomodoros with automatic short and long breaks (lengths are up to you, and the next Pomodoro can start by itself after a break), logged against the subject you pick. A ring around the clock fills up as a Pomodoro or break runs, and otherwise with today's study time against your daily goal. The clock runs in the app's backend, so it keeps exact time while the window is minimized.
- **Today at a glance:** below the clock on the Timer page, a timeline shows each of today's sessions as a block in its subject's color, the running one included. A card for the current subject shows its time today, this week and in total, its weekly goal (set it right there) and its exam countdown.
- **Away detection:** if the stopwatch runs with no keyboard or mouse activity for a while (10 minutes by default), inmo asks when you're back whether to keep that time.
- **Tray and shortcut:** start or stop the timer from the tray icon or with Ctrl+Alt+S from any app. inmo can start with Windows, and the close button can send it to the tray instead of quitting.
- **Subjects and tasks:** add, edit and archive courses, each with its own to-do list. Archived subjects keep their history and still count in analytics.
- **Terms and colors:** put subjects in a term ("Fall 2026") to group the library, folding away old terms, and show one term at a time in Analytics. Each subject can have its own color, used in the library, the timer, history and every chart. Subjects left on the automatic color get one that no other subject uses, while there is one.
- **Better tasks:** due dates, drag (or arrow-key) reordering, and a "Due soon" list across all subjects on the Timer page. Pick a task to work on and the sessions are logged against it: each task shows the time spent on it, and History shows and searches it.
- **Weekly review:** the first time you open inmo each week, a look back at last week: hours per day against your daily goal, each subject against its weekly goal, tasks done, and exams and due tasks coming up. Also on the Analytics page, for any week.
- **Keyboard shortcuts:** Space starts and stops the timer, Ctrl+1 to Ctrl+5 switch pages, Alt+↑/↓ changes subject, and single keys add a task, a subject or a note. Press ? for the list.
- **Analytics:** a 7/30/90-day focus trend (total or split by subject) with daily average, goal and previous-period lines, summary stats, week-over-week comparison, a 90-day activity heatmap, each subject's share of your time, weekday averages and a weekday × hour grid of when you study.
- **Goals and streaks:** a daily target (2 hours unless you change it), optional weekly goals per subject, a running study streak and your longest streak ever.
- **Session notes:** type what you're working on under the timer, and it's saved with the session. History shows the notes and can search them, along with subject names.
- **Session history:** every session, newest first, grouped by day with each day's total. Add time you studied without the timer, edit or delete any session, and export or import CSV (notes included).
- **Exams:** give a subject an exam date and, optionally, how many hours you want to have studied by then. The Timer page counts down to upcoming exams and shows the weekly pace needed, which you can turn into the subject's weekly goal in one click.
- **Undo:** deleting a session, task or subject, or resetting a subject's time, shows an Undo button for a few seconds.
- **Notifications:** Windows notifications when a Pomodoro or break ends, when you're back after being away, and when a session is saved, each of which can be turned off, plus an optional chime at the end of a Pomodoro or break.
- **Floating timer:** an optional always-on-top widget that appears when you minimize the app or close it to the tray, so you can see or stop the timer from anywhere.
- **Crash recovery:** a running session is saved as soon as it starts, so a crash or power cut doesn't lose your time. Closing inmo saves it normally.
- **Backups:** a weekly copy of your data (the newest 8 are kept), a "Back up now" button, and restore from any backup in Settings.
- **Auto-updates:** new versions download in the background and install when you close inmo. Settings also has "Check now".
- **Accounts (optional):** create an account in Settings with your email (confirmed by an emailed link), and sign in, change your name or delete the account there. While you're signed in, your subjects, tasks and sessions sync with the account, so they follow you to other computers, along with your daily goal, Pomodoro lengths and the other timer settings. Settings about the computer itself (tray, notifications, away detection, the shortcut, starting with Windows) stay on each computer. inmo keeps working from its own database, offline included, and catches up when it's back online.
- **Friends (optional, needs an account):** add people by their 8-character friend code and accept their requests on the Friends page. Friends see whether you're studying right now and for how long, your hours today and this week, and your streak. They see the subject only if you turn that on. Notes, tasks and sessions are never shared. A "This week" ranking lists you and your friends by hours since Monday.
- **Study together (needs an account):** start a study room on the Friends page and invite friends. Everyone's timer follows the same focus blocks and breaks, each logging to their own subject; someone who joins late starts partway through the current block. The Timer page shows who you're studying with, and stopping the timer leaves the room.
- **Light and dark:** a light theme alongside the dark one, or follow Windows (Settings → Appearance). The charts, the floating timer and the title bar follow it.
- **One window:** opening inmo while it's already running brings the existing window forward instead of starting a second copy.

## Install

Download the latest `inmo_<version>_x64-setup.exe` from [Releases](https://github.com/rrr090/inmo/releases/latest) and run it. It installs in one click, for your Windows account only (no administrator rights needed), and starts inmo when it's done. Windows is the only platform with a packaged build.

### Upgrading from 1.1 or earlier

Auto-updates start with 1.2, so 1.1 and earlier need one manual install: close inmo and run the latest installer. It replaces 1.1 in place and keeps your data. From then on, updates arrive by themselves.

### Upgrading from 1.0.x (Electron)

Versions up to 1.0.5 were built with Electron and won't update themselves to 1.1. To upgrade:

1. Close inmo.
2. Install the latest `inmo_<version>_x64-setup.exe`.
3. Uninstall the old version from **Settings → Apps → Installed apps** (the entry named `inmo` with version 1.0.x).
4. If the `inmo` shortcut disappeared from the desktop or Start menu, run the new installer again to restore it. The old uninstaller removes shortcuts with that name.

Your subjects, sessions and tasks carry over automatically. The Tauri version reads the same database file, and the first time it opens it, it saves a copy to `%APPDATA%\inmo\backups\academic_steam_spotify-before-tauri.db`. To go back, close inmo and copy that file over `%APPDATA%\inmo\academic_steam_spotify.db`.

## Why inmo moved from Electron to Tauri

Up to 1.0.5, inmo was an Electron app. Electron bundles a full copy of Chromium and Node.js with every app, which is a lot of weight for a study timer. In 1.1 the backend was rewritten in Rust on [Tauri](https://tauri.app), which renders the same interface with the WebView2 engine that already ships with Windows.

| | 1.0.5 (Electron) | 1.1.0 (Tauri) |
|---|---|---|
| Installer | 107 MB | 2.3 MB |
| Installed size | 378 MB | 5.4 MB |
| Backend | Node.js + `sqlite3` native module | Rust + `rusqlite` |

The interface and your data didn't change in the move: the database is the same SQLite file in the same place. Since 1.2 the Tauri version also has everything the Electron one did, including auto-updates.

## Run from source

Requires [Node.js](https://nodejs.org) and [Rust](https://www.rust-lang.org/tools/install). WebView2 is already part of Windows 10 and 11.

```bash
git clone https://github.com/rrr090/inmo.git
cd inmo
npm install
npm start
```

Rust unit tests cover the timer, Pomodoro cycles, away detection, crash recovery, manual sessions, notes and search, tasks (order, due dates, time per task), undo, CSV import/export and backup restore. They also run on every push (the CI workflow):

```bash
node build-ui.js   # once: the Rust build embeds its output, tauri-ui-dist/
cargo test --manifest-path src-tauri/Cargo.toml
```

Accounts use the Supabase project set in `src/supabase-config.js`; [supabase/README.md](supabase/README.md) explains how to point a copy at a project of your own.

To build the Windows installer into `src-tauri/target/release/bundle/nsis/`, set the update-signing key first (see Releasing):

```bash
npm run build
```

## Releasing

Updates are signed, and installed copies only accept updates signed with the key whose public half is in `src-tauri/tauri.conf.json`. Keep the private key (`~/.tauri/inmo.key`) backed up: without it, existing installs can't be updated.

1. Bump the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`.
2. Push a tag: `git tag v1.2.0 && git push origin v1.2.0`.
3. The **Release** workflow tests, builds and signs the installer, and attaches it and `latest.json` to a draft release. It needs the repository secret `TAURI_SIGNING_PRIVATE_KEY` (the contents of the key file).
4. Edit the draft's notes and publish it. Installed copies pick it up within six hours, or at their next launch.

To build a signed installer locally instead, set `TAURI_SIGNING_PRIVATE_KEY` to the key file's path and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to an empty string before `npm run build`.

## How it works

| Part | File | Role |
|---|---|---|
| App setup | `src-tauri/src/lib.rs` | Starts everything, the floating timer window, quitting |
| Database | `src-tauri/src/db.rs` | Schema and migrations, settings, automatic backups |
| Timer | `src-tauri/src/timer.rs` | The clock, Pomodoro breaks, away detection, crash recovery |
| Commands | `src-tauri/src/commands.rs`, `trash.rs` | Subjects, sessions, exams, tasks and settings for the interface; undo for deletes |
| Import/export | `src-tauri/src/data_io.rs` | CSV export and import, backup and restore |
| Tray, updates | `src-tauri/src/tray.rs`, `updater.rs`, `idle.rs` | Tray icon, global shortcut, start with Windows, auto-updates, idle time |
| API bridge | `src/tauri-api.js` | Exposes `window.api`, where each method invokes one Rust command |
| Interface | `src/index.html`, `src/app.js` and one module per page | Timer, subjects, tasks, analytics, history, friends, settings |
| Accounts | `src/account.js`, `reset-link.js`, `sync.js`, `servertime.js`, `friends.js`, `rooms.js`, `supabase/schema.sql` | Sign-in, syncing study data, friends and their status, study rooms |
| Floating timer | `src/mini-widget.html`, `src/tauri-mini.js` | Always-on-top widget fed by the backend timer |
| Frontend build | `build-ui.js` | Copies `src/` and the libraries it loads from `node_modules` into `tauri-ui-dist/` for bundling |

The interface never touches the database directly. It reaches it only through the commands registered in `lib.rs`, and a content security policy stops the page from loading anything from the internet.

**Crash recovery:** when a session starts, its start time goes into a single-row `active_session` table, and the row is cleared when the session ends. A running session also records a heartbeat every 30 seconds. If a row is still there at the next launch, the app credits the time up to the last heartbeat to that subject, so time spent with the app closed doesn't count. Pomodoro sessions are capped at the Pomodoro length, and anything under 30 seconds or over 12 hours is discarded as unreliable.

**Single instance:** only one copy of inmo runs at a time. A second launch focuses the running window and exits before it opens the database, so two copies can never write the same session.

## Data and privacy

Your study data lives in `%APPDATA%\inmo\academic_steam_spotify.db`, a local SQLite file. Weekly backups go to `%APPDATA%\inmo\backups\`. Without an account, your study data never leaves this computer.

Accounts are optional. If you create one (Settings → Account), the server keeps your email address, your password (hashed) and the name you choose, and, while you're signed in, a copy of your subjects, tasks and sessions (notes included) and of your timer settings (daily goal, Pomodoro lengths, the weekly review and the theme) so other devices can sync. Other settings aren't uploaded. Only you can read your rows, except that friends you've accepted can see your name and status (see below). Deleting a subject, task or session clears it from the server too, leaving only its id so your other devices delete it. Deleting the account in Settings removes all of it from the server; the copy on this computer stays. If someone signs in with a different account on this computer, inmo asks before copying your data into it. Without an account, the only network request is the update check against GitHub Releases.

Friends: everyone with an account has a friend code. Someone who has your code can send you a request, and only after you accept can they see your name and your status: whether you're studying or on a break, how long the session has run, your hours today and this week, your streak and when you last studied. The subject is shown only if you turn on "Show friends what I'm studying". While you're signed in, inmo updates that status on the server when a session starts or stops and once a minute during one. "New code" on the Friends page makes the old code stop working; removing a friend stops you both seeing each other's status.

Study rooms: the server keeps who started each room, who's invited and who's in it, and its focus and break lengths. Everyone in a room sees each other's name and whether they're in a session, including people who aren't your friends (a friend of the host, say). Subjects, notes and sessions aren't shared. Rooms end when the last person leaves.
