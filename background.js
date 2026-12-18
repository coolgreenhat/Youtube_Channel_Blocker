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
      addBlockedChannel(request.channelName, request.aliases).then(sendResponse);
      return true;
    case 'syncBlockedChannelAliases':
      syncBlockedChannelAliases(request.channelName, request.aliases).then(sendResponse);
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

// Each entry is { name, aliases, blockedAt }.
// aliases hold other identities for the same channel/collab card:
// display names, additional handles, and avatar fingerprints ("avatar:...")
// so collaboration cards (which often expose only a display name or avatars)
// still match a blocked channel after a reload.

function normaliseAliases(aliases, excludeName = '') {
  const out = new Set();
  const list = Array.isArray(aliases) ? aliases : [];
  const exclude = String(excludeName || '').toLowerCase().trim();
  for (const alias of list) {
    const value = String(alias ?? '').toLowerCase().trim();
    if (!value || value === exclude) continue;
    out.add(value);
  }
  return [...out];
}

function normaliseStoredChannels(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((c) => {
      if (typeof c === 'object' && c !== null) {
        const name = String(c.name ?? c.displayName ?? '').toLowerCase().trim();
        return {
          name,
          aliases: normaliseAliases(c.aliases, name),
          blockedAt: Number(c.blockedAt) || 0
        };
      }
      return { name: String(c).toLowerCase().trim(), aliases: [], blockedAt: 0 };
    })
    .filter((c) => c.name);
}

function sortChannels(channels) {
  return [...channels].sort((a, b) => (b.blockedAt || 0) - (a.blockedAt || 0));
}

let channelQueue = Promise.resolve();

function queueChannelTask(task) {
  const result = channelQueue.then(task, task);
  channelQueue = result.then(() => {}, () => {});
  return result;
}

function getBlockedChannels() {
  return queueChannelTask(async () => {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
      const normalised = sortChannels(normaliseStoredChannels(result[STORAGE_KEY_CHANNELS]));
      return { success: true, blockedChannels: normalised };
    } catch (error) {
      console.error('[getBlockList]', error);
      return { success: false, error: error.message };
    }
  });
}

function splitAliases(aliases) {
  const nonAvatar = [];
  const avatars = [];
  for (const alias of Array.isArray(aliases) ? aliases : []) {
    if (String(alias).startsWith('avatar:')) avatars.push(alias);
    else nonAvatar.push(alias);
  }
  return { nonAvatar, avatars };
}

function normaliseChannelKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[\s._-]+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function addChannelKeys(set, value) {
  const raw = String(value || '').toLowerCase().trim();
  if (!raw) return;
  set.add(raw);
  const normalised = normaliseChannelKey(raw);
  if (normalised) set.add(normalised);
}

function entryNameKeys(entry) {
  const { nonAvatar } = splitAliases(entry.aliases);
  const keys = new Set();
  addChannelKeys(keys, entry.name);
  for (const alias of nonAvatar) addChannelKeys(keys, alias);
  return keys;
}

function addBlockedChannel(channelName, aliases = []) {
  return queueChannelTask(async () => {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
      let stored = normaliseStoredChannels(result[STORAGE_KEY_CHANNELS]);

      const nameLower = String(channelName || '').toLowerCase().trim();
      if (!nameLower) {
        return { success: false, error: 'Empty channel name' };
      }

      const incomingAliases = normaliseAliases(aliases, nameLower);
      const incomingKeys = new Set();
      addChannelKeys(incomingKeys, nameLower);
      for (const alias of splitAliases(incomingAliases).nonAvatar) {
        addChannelKeys(incomingKeys, alias);
      }

      // Merge entries that describe the same channel/collaboration by name or
      // handle, so unblocking from either card never leaves a duplicate behind.
      const matches = stored.filter((c) => {
        const keys = entryNameKeys(c);
        for (const key of incomingKeys) {
          if (keys.has(key)) return true;
        }
        return false;
      });

      if (matches.length) {
        const target = matches[0];
        for (const other of matches.slice(1)) {
          target.aliases = normaliseAliases(
            [...(target.aliases || []), other.name, ...(other.aliases || [])],
            target.name
          );
          stored = stored.filter((c) => c !== other);
        }
        target.aliases = normaliseAliases(
          [...(target.aliases || []), nameLower, ...incomingAliases],
          target.name
        );
        await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: stored });
        return { success: true, blockedChannels: sortChannels(stored), alreadyExists: true };
      }

      stored.push({ name: nameLower, aliases: incomingAliases, blockedAt: Date.now() });
      await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: stored });

      return { success: true, blockedChannels: sortChannels(stored) };
    } catch (error) {
      console.error('[addBlockedChannel]', error);
      return { success: false, error: error.message };
    }
  });
}

// Merge extra aliases into an existing entry only. Never creates an entry,
// so a stale sync cannot re-block a channel the user just unblocked.
function syncBlockedChannelAliases(channelName, aliases = []) {
  return queueChannelTask(async () => {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
      let stored = normaliseStoredChannels(result[STORAGE_KEY_CHANNELS]);

      const nameLower = String(channelName || '').toLowerCase().trim();
      if (!nameLower) {
        return { success: true, blockedChannels: sortChannels(stored), skipped: true };
      }

      const incomingAliases = normaliseAliases(aliases, nameLower);
      const incomingKeys = new Set();
      addChannelKeys(incomingKeys, nameLower);
      for (const alias of splitAliases(incomingAliases).nonAvatar) {
        addChannelKeys(incomingKeys, alias);
      }

      const matches = stored.filter((c) => {
        const keys = entryNameKeys(c);
        for (const key of incomingKeys) {
          if (keys.has(key)) return true;
        }
        return false;
      });
      if (!matches.length) {
        return { success: true, blockedChannels: sortChannels(stored), skipped: true };
      }

      const target = matches[0];
      for (const other of matches.slice(1)) {
        target.aliases = normaliseAliases(
          [...(target.aliases || []), other.name, ...(other.aliases || [])],
          target.name
        );
        stored = stored.filter((c) => c !== other);
      }
      target.aliases = normaliseAliases(
        [...(target.aliases || []), nameLower, ...incomingAliases],
        target.name
      );
      await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: stored });
      return { success: true, blockedChannels: sortChannels(stored), alreadyExists: true };
    } catch (error) {
      console.error('[syncBlockedChannelAliases]', error);
      return { success: false, error: error.message };
    }
  });
}

function removeBlockedChannel(channelName) {
  return queueChannelTask(async () => {
    try {
      const result = await chrome.storage.local.get([STORAGE_KEY_CHANNELS]);
      let stored = normaliseStoredChannels(result[STORAGE_KEY_CHANNELS]);

      const removeKeys = new Set();
      addChannelKeys(removeKeys, channelName);
      // Match the stored name or any non-avatar alias, case-insensitively.
      const filtered = stored.filter((c) => {
        const keys = entryNameKeys(c);
        for (const key of removeKeys) {
          if (keys.has(key)) return false;
        }
        return true;
      });
      await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: filtered });

      return { success: true, blockedChannels: sortChannels(filtered) };
    } catch (error) {
      console.error('[removeBlockedChannel]', error);
      return { success: false, error: error.message };
    }
  });
}

function clearAllBlockedChannels() {
  return queueChannelTask(async () => {
    try {
      await chrome.storage.local.set({ [STORAGE_KEY_CHANNELS]: [] });
      return { success: true, blockedChannels: [] };
    } catch (error) {
      console.error('[clearAll]', error);
      return { success: false, error: error.message };
    }
  });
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
