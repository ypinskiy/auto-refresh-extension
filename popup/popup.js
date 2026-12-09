// Auto Refresh — popup

const els = {
  status: document.getElementById('status'),
  intervalGroup: document.getElementById('intervalGroup'),
  intervalMin: document.getElementById('intervalMin'),
  intervalSec: document.getElementById('intervalSec'),
  intervalError: document.getElementById('interval-error'),
  countdown: document.getElementById('countdown'),
  clearCache: document.getElementById('clearCache'),
  jitterEnabled: document.getElementById('jitterEnabled'),
  jitterRow: document.getElementById('jitterRow'),
  jitterGroup: document.getElementById('jitterGroup'),
  jitterMin: document.getElementById('jitterMin'),
  jitterSec: document.getElementById('jitterSec'),
  jitterError: document.getElementById('jitter-error'),
  jitterHint: document.getElementById('jitterHint'),
  stopOnDifferent: document.getElementById('stopOnDifferent'),
  pauseOnBlur: document.getElementById('pauseOnBlur'),
  toggle: document.getElementById('toggle'),
  error: document.getElementById('error')
};

let currentTabId = null;
let running = false;
let countdownTimer = null;

const MIN_INTERVAL_SECONDS = 30; // Chrome alarm floor — applies to the main timer only.

// Last values that passed validation; these are what actually get saved.
const lastValid = { intervalSeconds: NaN, jitterSeconds: NaN };

// ---------------------------------------------------------------------------
// Settings <-> storage
// ---------------------------------------------------------------------------

const DEFAULTS = {
  intervalSeconds: 300,
  clearCache: false,
  jitterEnabled: false,
  jitterSeconds: 60,
  stopOnDifferent: false,
  pauseOnBlur: false
};

function migrateSettings(raw) {
  const s = { ...DEFAULTS, ...(raw || {}) };
  // Migrate legacy minute-based settings (v1.0) to seconds.
  if (!Number.isFinite(raw?.intervalSeconds) && Number.isFinite(raw?.intervalMinutes)) {
    s.intervalSeconds = Math.round(raw.intervalMinutes * 60);
  }
  if (!Number.isFinite(raw?.jitterSeconds) && Number.isFinite(raw?.jitterMinutes)) {
    s.jitterSeconds = Math.round(raw.jitterMinutes * 60);
  }
  return s;
}

function setSplitInputs(group, totalSeconds) {
  const [minEl, secEl] = group === els.intervalGroup
    ? [els.intervalMin, els.intervalSec]
    : [els.jitterMin, els.jitterSec];
  minEl.value = Math.floor(totalSeconds / 60);
  secEl.value = totalSeconds % 60;
}

async function loadSettings() {
  const data = await chrome.storage.local.get({ settings: {} });
  const s = migrateSettings(data.settings);
  setSplitInputs(els.intervalGroup, s.intervalSeconds);
  setSplitInputs(els.jitterGroup, s.jitterSeconds);
  els.clearCache.checked = s.clearCache;
  els.jitterEnabled.checked = s.jitterEnabled;
  els.stopOnDifferent.checked = s.stopOnDifferent;
  els.pauseOnBlur.checked = s.pauseOnBlur;
  lastValid.intervalSeconds = s.intervalSeconds;
  lastValid.jitterSeconds = s.jitterSeconds;
  updateJitterVisibility();
  updateJitterHint();
}

async function saveSettings() {
  const intervalOk = validateInterval();
  const jitterOk = !els.jitterEnabled.checked || validateJitter();
  if (!intervalOk || !jitterOk) return false;

  const settings = {
    intervalSeconds: lastValid.intervalSeconds,
    clearCache: els.clearCache.checked,
    jitterEnabled: els.jitterEnabled.checked,
    jitterSeconds: lastValid.jitterSeconds,
    stopOnDifferent: els.stopOnDifferent.checked,
    pauseOnBlur: els.pauseOnBlur.checked
  };
  await chrome.storage.local.set({ settings });
  updateJitterHint();
  if (running && currentTabId !== null) {
    await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', tabId: currentTabId });
    await refreshStatus();
  }
  return true;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function parseNonNegativeInt(el) {
  const v = el.valueAsNumber;
  return Number.isInteger(v) && v >= 0 ? v : NaN;
}

// List the error message id (data-error) in aria-describedby only while the
// field is invalid — a static reference would be read aloud even when hidden.
function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
}

function setGroupError(group, invalid) {
  group.classList.toggle('has-error', invalid);
  for (const input of group.querySelectorAll('input')) {
    input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    linkError(input, invalid);
  }
}

// One polite live region announces errors as they appear (rather than each
// error element being its own live region, which is announced unreliably).
const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.className = 'visually-hidden';
let announceTimer;
function announceError(errorEl) {
  clearTimeout(announceTimer);
  announcer.textContent = '';
  announceTimer = setTimeout(() => {
    announcer.textContent = errorEl.textContent.replace(/\s+/g, ' ').trim();
  }, 500);
}

function validateInterval(announce = false) {
  const m = parseNonNegativeInt(els.intervalMin);
  const s = parseNonNegativeInt(els.intervalSec);
  const secondsOk = Number.isInteger(s) && s <= 59;
  const total = Number.isNaN(m) || !secondsOk ? NaN : m * 60 + s;
  const ok = Number.isFinite(total) && total >= MIN_INTERVAL_SECONDS;
  setGroupError(els.intervalGroup, !ok);
  if (ok) {
    lastValid.intervalSeconds = total;
  } else if (announce) {
    announceError(els.intervalError);
  }
  return ok;
}

function validateJitter(announce = false) {
  const m = parseNonNegativeInt(els.jitterMin);
  const s = parseNonNegativeInt(els.jitterSec);
  const secondsOk = Number.isInteger(s) && s <= 59;
  const total = Number.isNaN(m) || !secondsOk ? NaN : m * 60 + s;
  // No 30s floor for jitter — only: > 0 and cannot exceed the main interval.
  const ok = Number.isFinite(total) && total > 0 && total <= lastValid.intervalSeconds;
  setGroupError(els.jitterGroup, !ok);
  if (ok) {
    lastValid.jitterSeconds = total;
  } else if (announce) {
    announceError(els.jitterError);
  }
  return ok;
}

function firstInvalidInput() {
  return document.querySelector('#intervalGroup.has-error input, #jitterGroup.has-error input');
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

function updateJitterVisibility() {
  els.jitterRow.classList.toggle('hidden', !els.jitterEnabled.checked);
  updateJitterHint();
}

function formatDuration(totalSeconds) {
  if (totalSeconds >= 60) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return s > 0 ? `${m} min ${s} sec` : `${m} min`;
  }
  return `${totalSeconds} sec`;
}

function updateJitterHint() {
  if (
    els.jitterEnabled.checked &&
    Number.isFinite(lastValid.intervalSeconds) &&
    Number.isFinite(lastValid.jitterSeconds)
  ) {
    const min = Math.max(0, lastValid.intervalSeconds - lastValid.jitterSeconds);
    const max = lastValid.intervalSeconds + lastValid.jitterSeconds;
    els.jitterHint.textContent =
      `Refreshes randomly between ${formatDuration(min)} and ${formatDuration(max)}.`;
  } else {
    els.jitterHint.textContent = '';
  }
}

function showError(msg) {
  els.error.textContent = msg || '';
  els.error.classList.toggle('hidden', !msg);
}

function renderRunState(state) {
  running = Boolean(state && state.running);
  const paused = Boolean(state && state.paused);

  els.toggle.textContent = running ? 'Stop' : 'Start';
  els.toggle.classList.toggle('stop', running);

  if (running && paused) {
    els.status.textContent = 'Paused (tab not selected)';
    els.status.className = 'status paused';
    els.countdown.classList.add('hidden');
  } else if (running) {
    els.status.textContent = 'Running';
    els.status.className = 'status running';
    els.countdown.classList.remove('hidden');
  } else {
    els.status.textContent = 'Stopped';
    els.status.className = 'status idle';
    els.countdown.classList.add('hidden');
    els.countdown.textContent = '';
  }

  if (countdownTimer) {
    clearInterval(countdownTimer);
    countdownTimer = null;
  }
  if (running && !paused && state.nextRunAt) {
    tickCountdown(state.nextRunAt);
    countdownTimer = setInterval(() => tickCountdown(state.nextRunAt), 500);
  }
}

function tickCountdown(nextRunAt) {
  const remainingMs = nextRunAt - Date.now();
  if (remainingMs <= 0) {
    // The page is refreshing right now. Keep polling status so we pick up the
    // newly scheduled nextRunAt instead of sticking on "Refreshing…" until the
    // popup is reopened.
    els.countdown.textContent = 'Refreshing…';
    refreshStatus();
    return;
  }
  const totalSec = Math.floor(remainingMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  els.countdown.textContent =
    h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

async function refreshStatus() {
  if (currentTabId === null) return;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS', tabId: currentTabId });
    if (res?.ok) {
      renderRunState(res.state);
    }
  } catch {
    // Service worker may be mid-restart; the next tick retries.
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

for (const el of [els.intervalMin, els.intervalSec]) {
  // 'change' fires on commit (blur / arrow step), so errors appear only after
  // interaction — not while the user is still typing.
  el.addEventListener('change', async () => {
    validateInterval();
    await saveSettings();
    updateJitterHint();
  });
}
for (const el of [els.jitterMin, els.jitterSec]) {
  el.addEventListener('change', async () => {
    validateJitter();
    await saveSettings();
  });
}
for (const el of [els.clearCache, els.stopOnDifferent, els.pauseOnBlur]) {
  el.addEventListener('change', saveSettings);
}
els.jitterEnabled.addEventListener('change', () => {
  updateJitterVisibility();
  saveSettings();
});

els.toggle.addEventListener('click', async () => {
  showError('');
  const intervalOk = validateInterval(true);
  const jitterOk = !els.jitterEnabled.checked || validateJitter(true);
  if (!intervalOk || !jitterOk) {
    showError('Please fix the highlighted inputs before starting.');
    firstInvalidInput()?.focus();
    return;
  }
  try {
    if (running) {
      await chrome.runtime.sendMessage({ type: 'STOP', tabId: currentTabId });
      renderRunState(null);
    } else {
      await saveSettings();
      const res = await chrome.runtime.sendMessage({ type: 'START', tabId: currentTabId });
      if (!res?.ok) {
        showError(res?.error || 'Could not start auto-refresh.');
        return;
      }
      renderRunState(res.state);
    }
  } catch (err) {
    showError(err?.message || String(err));
  }
});

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  document.body.append(announcer);
  // Start every numeric field at aria-invalid="false".
  for (const el of document.querySelectorAll('input[type="number"]')) {
    el.setAttribute('aria-invalid', 'false');
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab?.id ?? null;
  if (currentTabId === null) {
    showError('No active tab found.');
    els.toggle.disabled = true;
    return;
  }
  await loadSettings();
  await refreshStatus();
});