// YouTube Channel Blocker Background Script
// FIX: Switched from chrome.storage.sync → chrome.storage.local
//   sync enforces QUOTA_BYTES_PER_ITEM = 8,192 bytes (≈120 channel objects).
//   At ~140 channels the set() silently fails inside the catch block.
//   local allows ~10 MB total with no per-item cap.

const STORAGE_KEY_CHANNELS = 'blockedChannels';
const STORAGE_KEY_PATTERNS = 'blockingPatterns';

// ─── Message Router ──────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  switch (request.action) {
    case 'getBlockedChannels':
      getBlockedChannels().then(sendResponse);
      return true; // keep channel open for async response
    case 'addBlockedChannel':
      addBlockedChannel(request.channelName).then(sendResponse);
      return true;
    case 'removeBlockedChannel':
      removeBlockedChannel(request.channelName).then(sendResponse);
      return true;
    case 'clearAllBlockedChannels':
      clearAllBlockedChannels().then(sendResponse);
      return true;
    case 'getBlockingPatterns':
      getBlockingPatterns().then(sendResponse);
      return true;
    case 'addBlockingPattern':
      addBlockingPattern(request.patternType, request.pattern).then(sendResponse);
      return true;
    case 'removeBlockingPattern':
      removeBlockingPattern(request.patternId).then(sendResponse);
      return true;
    default:
      sendResponse({ success: false, error: 'Unknown action' });
  }
});

// Broadcast storage changes to ALL YouTube tabs so content scripts
// stay in sync without needing a round-trip message.
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;

  const payload = {};
  if (changes[STORAGE_KEY_CHANNELS]) {
    payload.blockedChannels = changes[STORAGE_KEY_CHANNELS].newValue || [];
  }
  if (changes[STORAGE_KEY_PATTERNS]) {
    payload.blockingPatterns = changes[STORAGE_KEY_PATTERNS].newValue || [];
  }

  if (Object.keys(payload).length === 0) return;

  chrome.tabs.query({ url: '*://*.youtube.com/*' }, (tabs) => {
    for (const tab of tabs) {
      chrome.tabs.sendMessage(tab.id, { action: 'blocklistUpdated', ...payload })
        .catch(() => {}); // tab may not have content script yet
    }
  });
});

// ─── Migration: move data from sync → local (one-time) ──────────────────────

chrome.runtime.onInstalled.addListener(async (details) => {
  // On fresh install, seed local storage
  if (details.reason === 'install') {
    await chrome.storage.local.set({
      [STORAGE_KEY_CHANNELS]: [],
      [STORAGE_KEY_PATTERNS]: []
    });
    return;
  }

  // On update: migrate existing sync data to local if not already done
  const existing = await chrome.storage.local.get([STORAGE_KEY_CHANNELS, STORAGE_KEY_PATTERNS]);
  const migrated = await chrome.storage.sync.get([STORAGE_KEY_CHANNELS, STORAGE_KEY_PATTERNS]);

  const updates = {};
  if (existing[STORAGE_KEY_CHANNELS] === undefined && migrated[STORAGE_KEY_CHANNELS] !== undefined) {
    updates[STORAGE_KEY_CHANNELS] = migrated[STORAGE_KEY_CHANNELS];
  }
  if (existing[STORAGE_KEY_PATTERNS] === undefined && migrated[STORAGE_KEY_PATTERNS] !== undefined) {
    updates[STORAGE_KEY_PATTERNS] = migrated[STORAGE_KEY_PATTERNS];
  }
  if (Object.keys(updates).length > 0) {
    await chrome.storage.local.set(updates);
    // Optionally clear sync after successful migration
    await chrome.storage.sync.remove(Object.keys(updates));
    console.log('[YouTube Blocker] Migrated data from sync → local storage');
  }
});

// ─── Blocked Channels ────────────────────────────────────────────────────────

async function getBlockedChannels() {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
    const raw = result[STORAGE_KEY_CHANNELS] || [];
    // Normalise legacy entries (plain strings) to objects
    const normalised = raw
      .map(c => (typeof c === 'object' && c !== null ? c : { name: String(c), blockedAt: 0 }))
      .sort((a, b) => (b.blockedAt || 0) - (a.blockedAt || 0));
    return { success: true, blockedChannels: normalised };
  } catch (error) {
    console.error('[getBlockList]', error);
    return { success: false, error: error.message };
  }
}

async function addBlockedChannel(channelName) {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
    let stored = (result[STORAGE_KEY_CHANNELS] || []).map(c =>
      typeof c === 'object' && c !== null ? c : { name: String(c), blockedAt: 0 }
    );

    const nameLower = channelName.toLowerCase().trim();
    if (!nameLower) {
      return { success: false, error: 'Empty channel name' };
    }

    // Prevent duplicates (case-insensitive; also collapse legacy mixed-case)
    if (stored.some(c => String(c.name).toLowerCase() === nameLower)) {
      const sorted = [...stored].sort((a, b) => (b.blockedAt || 0) - (a.blockedAt || 0));
      return { success: true, blockedChannels: sorted, alreadyExists: true };
    }

    stored.push({ name: nameLower, blockedAt: Date.now() });
    await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: stored });

    const sorted = [...stored].sort((a, b) => (b.blockedAt || 0) - (a.blockedAt || 0));
    return { success: true, blockedChannels: sorted };
  } catch (error) {
    console.error('[addBlockedChannel]', error);
    return { success: false, error: error.message };
  }
}

async function removeBlockedChannel(channelName) {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
    let stored = (result[STORAGE_KEY_CHANNELS] || []).map(c =>
      typeof c === 'object' && c !== null ? c : { name: String(c), blockedAt: 0 }
    );

    const nameLower = channelName.toLowerCase().trim();
    // Match case-insensitively so legacy mixed-case entries still unblock
    const filtered = stored.filter(c => String(c.name).toLowerCase() !== nameLower);
    await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: filtered });

    const sorted = [...filtered].sort((a, b) => (b.blockedAt || 0) - (a.blockedAt || 0));
    return { success: true, blockedChannels: sorted };
  } catch (error) {
    console.error('[removeBlockedChannel]', error);
    return { success: false, error: error.message };
  }
}

async function clearAllBlockedChannels() {
  try {
    await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: [] });
    return { success: true, blockedChannels: [] };
  } catch (error) {
    console.error('[clearAll]', error);
    return { success: false, error: error.message };
  }
}

// ─── Blocking Patterns ───────────────────────────────────────────────────────

async function getBlockingPatterns() {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_PATTERNS]);
    return { success: true, blockingPatterns: result[STORAGE_KEY_PATTERNS] || [] };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function addBlockingPattern(patternType, pattern) {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_PATTERNS]);
    const patterns = result[STORAGE_KEY_PATTERNS] || [];

    // Prevent exact duplicates
    if (patterns.some(p => p.type === patternType && p.pattern === pattern)) {
      return { success: true, blockingPatterns: patterns, alreadyExists: true };
    }

    patterns.push({
      id: Date.now().toString(),
      type: patternType,
      pattern: pattern,
      createdAt: new Date().toISOString()
    });
    await chrome.storage.local.set({ [STORAGE_KEY_PATTERNS]: patterns });
    return { success: true, blockingPatterns: patterns };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

async function removeBlockingPattern(patternId) {
  try {
    const result = await chrome.storage.local.get([STORAGE_KEY_PATTERNS]);
    const filtered = (result[STORAGE_KEY_PATTERNS] || []).filter(p => p.id !== patternId);
    await chrome.storage.local.set({ [STORAGE_KEY_PATTERNS]: filtered });
    return { success: true, blockingPatterns: filtered };
  } catch (error) {
    return { success: false, error: error.message };
  }
}
