# Auto Refresh

A Manifest V3 Chrome extension that automatically refreshes the current page on a timer.

## Features

- **Timer-based refresh** — set any interval with separate minutes and seconds inputs
  (30 seconds minimum; Chrome's alarm floor) and the extension refreshes the active tab
  automatically. A live countdown and a toolbar badge show time remaining, updated
  immediately after each refresh.
- **Clear cache** — optionally bypass the browser cache on every refresh.
- **Random jitter** — optionally add a random ± variation to the interval so refreshes
  don't land on an exact schedule (e.g. 5 min ± 1 min → refreshes between 4 and 6 minutes).
  Jitter can be any value above 0 (no 30-second floor) as long as it doesn't exceed the
  main interval.
- **Input validation** — interval and jitter inputs are validated with inline error
  messages; invalid values are never saved.
- **Dark mode** — the popup automatically follows your browser/OS light-dark setting.
- **Stop on different page** — optionally stop refreshing if the page changes
  (URL redirect or content change) after the timer started.
- **Pause when tab not selected** — optionally suspend refreshing when you switch to
  a different tab; it resumes automatically when you return to the tracked tab.
  Switching windows or losing browser focus does not pause the timer.

## Installation (unpacked)

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this folder (`auto-refresh-extension`).

## Usage

1. Click the extension toolbar icon to open the popup.
2. Set the refresh interval using the minutes and seconds inputs.
3. Toggle any options:
   - **Clear cache before refreshing** (default: off)
   - **Add random variation to the timer** (default: off) — reveals a ± min/sec input
   - **Stop if the page is different** (default: off)
   - **Pause when this tab is not selected** (default: off) — only tab switches pause;
     window/browser focus loss does not
4. Click **Start**. The badge on the toolbar icon shows the time until the next refresh
   (`90s`, `5m`, `1h05`; `||` when paused).
5. Click **Stop** to end auto-refresh for the tab.

Settings persist across sessions; the timer state is per-tab and cleared when the tab
is closed or stopped.

## Notes & limitations

- Chrome caps scheduled alarms at 30 seconds, so the minimum main interval is 30 seconds.
- "Content change" detection hashes the page's visible text; heavily dynamic pages
  (live feeds, clocks in the body text) may register as "different" after every refresh
  when that option is enabled.
- Not injectable on `chrome://` pages, the Chrome Web Store, or other browser-internal
  pages.

## Project structure

```
manifest.json                 # MV3 manifest
background/service-worker.js  # Alarm scheduling, reload + change detection logic
popup/                        # Popup UI (HTML/CSS/JS)
PLAN.md                       # Architecture overview
TODO.md                       # Development steps
```