// Auto Refresh — popup

const els = {
  status: document.getElementById('status'),
  interval: document.getElementById('interval'),
  countdown: document.getElementById('countdown'),
  clearCache: document.getElementById('clearCache'),
  jitterEnabled: document.getElementById('jitterEnabled'),
  jitterRow: document.getElementById('jitterRow'),
  jitter: document.getElementById('jitter'),
  jitterHint: document.getElementById('jitterHint'),
  stopOnDifferent: document.getElementById('stopOnDifferent'),
  pauseOnBlur: document.getElementById('pauseOnBlur'),
  toggle: document.getElementById('toggle'),
  error: document.getElementById('error')
};

let currentTabId = null;
let running = false;
let countdownTimer = null;

// ---------------------------------------------------------------------------
// Settings <-> storage
// ---------------------------------------------------------------------------

async function loadSettings() {
  const data = await chrome.storage.local.get({
    settings: {
      intervalMinutes: 5,
      clearCache: false,
      jitterEnabled: false,
      jitterMinutes: 1,
      stopOnDifferent: false,
      pauseOnBlur: false
    }
  });
  const s = data.settings;
  els.interval.value = s.intervalMinutes;
  els.clearCache.checked = s.clearCache;
  els.jitterEnabled.checked = s.jitterEnabled;
  els.jitter.value = s.jitterMinutes;
  els.stopOnDifferent.checked = s.stopOnDifferent;
  els.pauseOnBlur.checked = s.pauseOnBlur;
  updateJitterVisibility();
}

function readSettings() {
  return {
    intervalMinutes: Math.max(0.5, parseFloat(els.interval.value) || 5),
    clearCache: els.clearCache.checked,
    jitterEnabled: els.jitterEnabled.checked,
    jitterMinutes: Math.max(0.5, parseFloat(els.jitter.value) || 1),
    stopOnDifferent: els.stopOnDifferent.checked,
    pauseOnBlur: els.pauseOnBlur.checked
  };
}

async function saveSettings() {
  const settings = readSettings();
  await chrome.storage.local.set({ settings });
  updateJitterHint();
  if (running && currentTabId !== null) {
    await chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', tabId: currentTabId });
    await refreshStatus();
  }
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

function updateJitterVisibility() {
  els.jitterRow.classList.toggle('hidden', !els.jitterEnabled.checked);
  updateJitterHint();
}

function updateJitterHint() {
  const interval = parseFloat(els.interval.value) || 0;
  const jitter = parseFloat(els.jitter.value) || 0;
  if (els.jitterEnabled.checked && interval > 0 && jitter > 0) {
    const min = Math.max(0.5, interval - jitter);
    const max = interval + jitter;
    els.jitterHint.textContent = `Refreshes randomly between ${min} and ${max} minutes.`;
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
    els.countdown.textContent = 'Refreshing…';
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
  const res = await chrome.runtime.sendMessage({ type: 'GET_STATUS', tabId: currentTabId });
  if (res?.ok) {
    renderRunState(res.state);
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

for (const el of [els.interval, els.jitter]) {
  el.addEventListener('change', saveSettings);
}
for (const el of [els.clearCache, els.jitterEnabled, els.stopOnDifferent, els.pauseOnBlur]) {
  el.addEventListener('change', () => {
    updateJitterVisibility();
    saveSettings();
  });
}

els.toggle.addEventListener('click', async () => {
  showError('');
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