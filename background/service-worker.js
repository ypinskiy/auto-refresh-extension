// Auto Refresh — service worker (Manifest V3)
// All state lives in chrome.storage; timers use chrome.alarms (SW is ephemeral).

const DEFAULT_SETTINGS = {
  intervalSeconds: 300,
  clearCache: false,
  jitterEnabled: false,
  jitterSeconds: 60,
  stopOnDifferent: false,
  pauseOnBlur: false
};

const MIN_INTERVAL_SECONDS = 30; // Chrome alarm floor is 30 seconds.

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function getSettings() {
  const data = await chrome.storage.local.get({ settings: {} });
  const raw = data.settings || {};
  const merged = { ...DEFAULT_SETTINGS, ...raw };
  // Migrate legacy minute-based settings (v1.0) to seconds.
  if (!Number.isFinite(raw.intervalSeconds) && Number.isFinite(raw.intervalMinutes)) {
    merged.intervalSeconds = Math.max(MIN_INTERVAL_SECONDS, Math.round(raw.intervalMinutes * 60));
  }
  if (!Number.isFinite(raw.jitterSeconds) && Number.isFinite(raw.jitterMinutes)) {
    merged.jitterSeconds = Math.round(raw.jitterMinutes * 60);
  }
  return merged;
}

function stateKey(tabId) {
  return `tab_${tabId}`;
}

async function getState(tabId) {
  const data = await chrome.storage.local.get(stateKey(tabId));
  return data[stateKey(tabId)] || null;
}

async function setState(tabId, patch) {
  const current = (await getState(tabId)) || {};
  const next = { ...current, ...patch, tabId };
  await chrome.storage.local.set({ [stateKey(tabId)]: next });
  return next;
}

async function clearState(tabId) {
  await chrome.storage.local.remove(stateKey(tabId));
  await chrome.alarms.clear(`refresh-${tabId}`);
}

async function getTrackedTabs() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all)
    .filter((k) => k.startsWith('tab_'))
    .map((k) => all[k]);
}

// Random delay in ms: interval +/- jitter (jitter disabled => exact interval).
// Jitter has no 30s floor of its own — only the resulting delay is kept sane.
function computeDelayMs(settings) {
  const base = Math.max(MIN_INTERVAL_SECONDS, settings.intervalSeconds || 0) * 1000;
  if (!settings.jitterEnabled || !(settings.jitterSeconds > 0)) return base;
  const jitter = Math.min(settings.jitterSeconds, settings.intervalSeconds) * 1000;
  const min = Math.max(1000, base - jitter);
  const max = base + jitter;
  return Math.round(min + Math.random() * (max - min));
}

async function scheduleRefresh(tabId, settings) {
  const delayMs = computeDelayMs(settings);
  const nextRunAt = Date.now() + delayMs;
  await setState(tabId, { nextRunAt, paused: false });
  await chrome.alarms.create(`refresh-${tabId}`, { when: nextRunAt });
  await ensureTickAlarm();
  return delayMs;
}

async function ensureTickAlarm() {
  const existing = await chrome.alarms.get('tick');
  if (!existing) {
    await chrome.alarms.create('tick', { periodInMinutes: 0.5 });
  }
}

// Capture baseline URL + content hash for change detection.
async function captureBaseline(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      // Small djb2 hash of body text — cheap change heuristic, not cryptographic.
      const text = (document.body && document.body.innerText) || '';
      let hash = 5381;
      for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
      }
      return { url: location.href, hash: String(hash), title: document.title };
    }
  });
  return results?.[0]?.result || null;
}

async function updateBadgeForTab(tabId) {
  const state = await getState(tabId);
  if (!state || !state.running) {
    await chrome.action.setBadgeText({ tabId, text: '' });
    return;
  }
  if (state.paused) {
    await chrome.action.setBadgeText({ tabId, text: '||' });
    return;
  }
  const remainingMs = Math.max(0, (state.nextRunAt || Date.now()) - Date.now());
  await chrome.action.setBadgeText({ tabId, text: formatBadgeTime(remainingMs) });
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#2e7d32' });
}

function formatBadgeTime(remainingMs) {
  const totalSec = Math.ceil(remainingMs / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  return `${h}h${String(totalMin % 60).padStart(2, '0')}`;
}

async function refreshBadges() {
  const tracked = await getTrackedTabs();
  for (const state of tracked) {
    if (state.running) {
      await updateBadgeForTab(state.tabId);
    }
  }
}

async function stopRefresh(tabId, reason) {
  await clearState(tabId);
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
  } catch {
    // Tab may already be gone — fine.
  }
  if (reason) {
    console.info(`[Auto Refresh] Stopped for tab ${tabId}: ${reason}`);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install') {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  }
});

// ---------------------------------------------------------------------------
// Messages from popup
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'START': {
          const tabId = message.tabId;
          const settings = await getSettings();
          const baseline = await captureBaseline(tabId);
          if (!baseline) {
            sendResponse({ ok: false, error: 'Cannot attach to this page (browser internal page?).' });
            return;
          }
          const tab = await chrome.tabs.get(tabId);
          await setState(tabId, {
            running: true,
            paused: false,
            windowId: tab.windowId,
            baselineUrl: baseline.url,
            baselineHash: baseline.hash,
            baselineTitle: baseline.title,
            pendingCheck: false,
            startedAt: Date.now()
          });
          await scheduleRefresh(tabId, settings);
          await updateBadgeForTab(tabId);
          const state = await getState(tabId);
          sendResponse({ ok: true, state });
          break;
        }
        case 'STOP': {
          await stopRefresh(message.tabId, 'user stopped');
          sendResponse({ ok: true });
          break;
        }
        case 'GET_STATUS': {
          const state = await getState(message.tabId);
          sendResponse({ ok: true, state });
          break;
        }
        case 'SETTINGS_UPDATED': {
          // Reschedule immediately if a timer is running for this tab.
          const state = await getState(message.tabId);
          if (state && state.running && !state.paused) {
            const settings = await getSettings();
            await scheduleRefresh(message.tabId, settings);
          }
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: 'Unknown message type.' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true; // async response
});

// ---------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'tick') {
    await refreshBadges();
    return;
  }
  if (!alarm.name.startsWith('refresh-')) return;

  const tabId = Number(alarm.name.slice('refresh-'.length));
  const state = await getState(tabId);
  if (!state || !state.running || state.paused) return;

  const settings = await getSettings();
  // Reschedule BEFORE reloading so the tab's onUpdated events (and any open
  // popup) immediately see the fresh nextRunAt instead of a stale past time.
  await scheduleRefresh(tabId, settings);
  try {
    await setState(tabId, { pendingCheck: true });
    await chrome.tabs.reload(tabId, { bypassCache: settings.clearCache });
  } catch (err) {
    // Tab closed or navigation race — clean up.
    await stopRefresh(tabId, `reload failed: ${err?.message || err}`);
    return;
  }
  await updateBadgeForTab(tabId);
});

// ---------------------------------------------------------------------------
// Stop-on-different-page detection
// ---------------------------------------------------------------------------

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const state = await getState(tabId);
  if (!state || !state.running) return;

  // Refresh the badge as soon as the reload starts/finishes so the toolbar icon
  // shows the new time remaining immediately (not up to 30s later on tick).
  if (changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    await updateBadgeForTab(tabId);
  }

  const settings = await getSettings();
  if (!settings.stopOnDifferent) return;

  // URL change / redirect detection (covers navigations while waiting and after reload).
  if (changeInfo.url && tab.url && tab.url !== state.baselineUrl) {
    await stopRefresh(tabId, 'page URL changed (redirect/navigation detected)');
    return;
  }

  // Post-reload content check.
  if (changeInfo.status === 'complete' && state.pendingCheck) {
    await setState(tabId, { pendingCheck: false });
    if (tab.url !== state.baselineUrl) {
      await stopRefresh(tabId, 'page URL changed after refresh');
      return;
    }
    try {
      const fresh = await captureBaseline(tabId);
      if (fresh && fresh.hash !== state.baselineHash) {
        await stopRefresh(tabId, 'page content changed after refresh');
      }
    } catch {
      // Page may be mid-teardown; next complete event will re-evaluate.
    }
  }
});

// ---------------------------------------------------------------------------
// Pause-on-blur detection
// ---------------------------------------------------------------------------

// Pause only on tab switches: when the user activates a different tab, the
// tracked tab pauses; when the tracked tab is activated again, it resumes.
// Losing window/browser focus (e.g. multi-monitor use) does NOT pause —
// chrome.windows.onFocusChanged is deliberately not used here.
async function handleTabActivated(activeTabId) {
  const settings = await getSettings();
  if (!settings.pauseOnBlur) return;

  const tracked = await getTrackedTabs();
  for (const state of tracked) {
    if (!state.running) continue;
    if (state.tabId === activeTabId) {
      if (state.paused) {
        // Re-selected: resume with a fresh full interval.
        await scheduleRefresh(state.tabId, settings);
        await updateBadgeForTab(state.tabId);
      }
    } else if (!state.paused) {
      await chrome.alarms.clear(`refresh-${state.tabId}`);
      await setState(state.tabId, { paused: true });
      await updateBadgeForTab(state.tabId);
    }
  }
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await handleTabActivated(tabId);
});

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState(tabId);
  if (state) {
    await clearState(tabId);
  }
});