// YouTube Channel Blocker — Content Script
// Brave + Chrome. Works with Polymer cards and modern yt-lockup-view-model.
// Handles single-channel cards and collaboration cards (avatar stack,
// combined bylines such as "A and B", and "A and 2 more").

const BUTTON_CLASS = 'ycb-block-btn';
const HIDDEN_ATTR = 'data-blocked-by-extension';
const CHANNEL_ATTR = 'data-ycb-channel';
const COLLAB_ATTR = 'data-ycb-collab';
const DEBUG = false;

let blockedChannels = new Set();
let blockedEntryIndex = new Map();
let blockingPatterns = [];
const aliasSyncInFlight = new Set();

init();

async function init() {
  log('content script loaded', location.href);
  await loadBlocklist();
  registerListeners();
  processAllVideos({ force: true });
  // YouTube hydrates cards after first paint — sweep a few more times
  [600, 1500, 3000].forEach((ms) => setTimeout(() => processAllVideos(), ms));
}

function registerListeners() {
  window.addEventListener('yt-navigate-finish', () => {
    setTimeout(() => processAllVideos({ force: true }), 300);
    setTimeout(() => processAllVideos(), 1000);
  });

  const scheduleProcess = debounce(() => processAllVideos(), 200);
  const observer = new MutationObserver((mutations) => {
    if (hasRelevantMutation(mutations)) scheduleProcess();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action !== 'blocklistUpdated') return;
    if (msg.blockedChannels) {
      blockedChannels = buildBlockedSet(msg.blockedChannels);
      rememberBlockedEntries(msg.blockedChannels);
    }
    if (msg.blockingPatterns) blockingPatterns = msg.blockingPatterns;
    processAllVideos({ force: true });
  });
}

function hasRelevantMutation(mutations) {
  for (const mutation of mutations) {
    if (mutation.type === 'childList') return true;
    if (mutation.type === 'attributes' && mutation.attributeName === 'src') {
      const value = mutation.target?.getAttribute?.('src') || mutation.target?.currentSrc || '';
      if (/yt3\.(?:ggpht\.com|googleusercontent\.com)/i.test(value)) return true;
    }
  }
  return false;
}

// ─── Blocklist ───────────────────────────────────────────────────────────────

function buildBlockedSet(list) {
  const set = new Set();
  for (const item of list || []) {
    if (item && typeof item === 'object') {
      addBlockedIdentity(set, item.name);
      addBlockedIdentity(set, item.displayName);
      if (Array.isArray(item.aliases)) {
        for (const alias of item.aliases) addBlockedIdentity(set, alias);
      }
    } else {
      addBlockedIdentity(set, item);
    }
  }
  return set;
}

function addBlockedIdentity(set, value) {
  if (value === undefined || value === null) return;
  const raw = cleanText(value).toLowerCase();
  if (!raw) return;
  set.add(raw);
  // Avatar fingerprints are already normalised and must not be stripped.
  if (raw.startsWith('avatar:')) return;
  const normalised = normaliseIdentity(raw);
  if (normalised) set.add(normalised);
}

function rememberBlockedEntries(list) {
  const index = new Map();
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const identities = [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])];
    for (const identity of identities) {
      const raw = cleanText(identity).toLowerCase();
      if (!raw) continue;
      if (!index.has(raw)) index.set(raw, item);
      if (raw.startsWith('avatar:')) continue;
      const normalised = normaliseIdentity(raw);
      if (normalised && !index.has(normalised)) index.set(normalised, item);
    }
  }
  blockedEntryIndex = index;
}

function findBlockedEntry(info) {
  const candidates = [
    info.key,
    info.displayName,
    ...(info.identities || []),
    ...(info.aliases || []),
  ];
  for (const candidate of candidates) {
    const raw = cleanText(candidate).toLowerCase();
    if (!raw) continue;
    if (blockedEntryIndex.has(raw)) return blockedEntryIndex.get(raw);
    if (raw.startsWith('avatar:')) continue;
    const normalised = normaliseIdentity(raw);
    if (normalised && blockedEntryIndex.has(normalised)) {
      return blockedEntryIndex.get(normalised);
    }
  }
  return null;
}

function entryHasIdentity(entry, value) {
  const targetRaw = cleanText(value).toLowerCase();
  if (!targetRaw) return true;
  const targetNorm = targetRaw.startsWith('avatar:') ? '' : normaliseIdentity(targetRaw);
  const stored = [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])];
  for (const item of stored) {
    const raw = cleanText(item).toLowerCase();
    if (!raw) continue;
    if (raw === targetRaw) return true;
    if (raw.startsWith('avatar:') || targetRaw.startsWith('avatar:')) continue;
    if (targetNorm && normaliseIdentity(raw) === targetNorm) return true;
  }
  return false;
}

// Backfill aliases for legacy handle-only entries using single-channel cards.
// This lets watch-page cards (display name only) match later.
function maybeSyncAliases(info) {
  if (!info || info.isCollab || !info.key) return;
  const entry = findBlockedEntry(info);
  if (!entry) return;

  const missing = [];
  if (!entryHasIdentity(entry, info.key)) missing.push(info.key);
  for (const alias of info.aliases || []) {
    if (!entryHasIdentity(entry, alias)) missing.push(alias);
  }
  if (!missing.length) return;

  const flightKey = cleanText(entry.name).toLowerCase();
  if (aliasSyncInFlight.has(flightKey)) return;
  aliasSyncInFlight.add(flightKey);

  chrome.runtime
    .sendMessage({
      action: 'syncBlockedChannelAliases',
      channelName: info.key,
      aliases: info.aliases,
    })
    .then((response) => {
      if (response?.success && Array.isArray(response.blockedChannels)) {
        blockedChannels = buildBlockedSet(response.blockedChannels);
        rememberBlockedEntries(response.blockedChannels);
      }
    })
    .catch(() => {
      // A failed backfill only means the old entry stays handle-only.
    })
    .finally(() => aliasSyncInFlight.delete(flightKey));
}

async function loadBlocklist() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'getBlockedChannels' });
    if (response?.success) {
      blockedChannels = buildBlockedSet(response.blockedChannels);
      rememberBlockedEntries(response.blockedChannels);
    }
  } catch (e) {
    console.error('[YCBlocker] Failed to load blocked channels:', e);
  }

  try {
    const response = await chrome.runtime.sendMessage({ action: 'getBlockingPatterns' });
    if (response?.success) blockingPatterns = response.blockingPatterns || [];
  } catch (e) {
    console.error('[YCBlocker] Failed to load patterns:', e);
  }
}

// ─── Deep DOM helpers (open shadow roots) ────────────────────────────────────

function deepQuerySelector(root, selector) {
  if (!root) return null;
  if (root.querySelector) {
    const hit = root.querySelector(selector);
    if (hit) return hit;
  }
  const children = root.children || root.childNodes || [];
  for (const child of children) {
    if (child.nodeType !== 1) continue;
    if (child.shadowRoot) {
      const hit = deepQuerySelector(child.shadowRoot, selector);
      if (hit) return hit;
    }
    const hit = deepQuerySelector(child, selector);
    if (hit) return hit;
  }
  return null;
}

function deepQuerySelectorAll(root, selector, acc = []) {
  if (!root) return acc;
  if (root.querySelectorAll) {
    try {
      acc.push(...root.querySelectorAll(selector));
    } catch (_) {
      /* invalid selector in this root */
    }
  }
  const children = root.children || [];
  for (const child of children) {
    if (child.shadowRoot) deepQuerySelectorAll(child.shadowRoot, selector, acc);
    deepQuerySelectorAll(child, selector, acc);
  }
  return acc;
}

// ─── Video cards ─────────────────────────────────────────────────────────────

const VIDEO_SELECTORS = [
  'ytd-rich-item-renderer',
  'ytd-video-renderer',
  'ytd-compact-video-renderer',
  'ytd-grid-video-renderer',
  'ytd-playlist-video-renderer',
  'ytd-reel-item-renderer',
  'yt-lockup-view-model',
].join(', ');

function processAllVideos(options = {}) {
  const cards = document.querySelectorAll(VIDEO_SELECTORS);
  let processed = 0;
  let withChannel = 0;
  let withButton = 0;

  cards.forEach((element) => {
    // Prefer outer Polymer wrapper when it contains a lockup
    if (
      element.matches('yt-lockup-view-model') &&
      element.closest('ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer')
    ) {
      return;
    }
    // Skip shelf / ad shells with no real video card
    if (element.matches('ytd-rich-item-renderer') && !hasVideoSurface(element)) return;

    processed += 1;
    const ok = processVideoElement(element, options);
    if (ok) {
      withChannel += 1;
      if (findExistingButton(element)) withButton += 1;
    }
  });

  log(`sweep cards=${cards.length} checked=${processed} channel=${withChannel} buttons=${withButton}`);
}

function hasVideoSurface(element) {
  return !!(
    deepQuerySelector(element, 'yt-lockup-view-model') ||
    deepQuerySelector(element, 'ytd-rich-grid-media') ||
    deepQuerySelector(element, 'a#thumbnail') ||
    deepQuerySelector(element, 'a[href*="/watch"]') ||
    deepQuerySelector(element, 'a[href*="/shorts/"]')
  );
}

function processVideoElement(element, { force = false } = {}) {
  const info = extractChannelInfo(element);
  if (!info) return false;

  const identityKey = info.identities.join('|');
  const prevKey = element.getAttribute(CHANNEL_ATTR);
  const existingBtn = findExistingButton(element);
  const title = getVideoTitle(element);
  const isBlocked = isCardBlocked(info, title);
  if (isBlocked) maybeSyncAliases(info);

  if (!force && prevKey === identityKey && existingBtn) {
    applyBlockState(element, isBlocked);
    updateButtonState(existingBtn, info, isBlocked);
    return true;
  }

  element.setAttribute(CHANNEL_ATTR, identityKey);
  element.setAttribute(COLLAB_ATTR, info.isCollab ? 'true' : 'false');
  applyBlockState(element, isBlocked);
  injectBlockButton(element, info, isBlocked);
  return true;
}

function isCardBlocked(info, title) {
  for (const identity of info.identities) {
    if (blockedChannels.has(identity)) return true;
    if (!identity.startsWith('avatar:')) {
      const normalised = normaliseIdentity(identity);
      if (normalised && blockedChannels.has(normalised)) return true;
    }
  }
  for (const name of info.names) {
    if (matchesPattern(name, title)) return true;
  }
  return false;
}

function applyBlockState(element, isBlocked) {
  if (isBlocked) {
    element.setAttribute(HIDDEN_ATTR, 'true');
    element.style.setProperty('display', 'none', 'important');
  } else {
    element.removeAttribute(HIDDEN_ATTR);
    element.style.removeProperty('display');
  }
}

// ─── Channel extraction ──────────────────────────────────────────────────────

function extractChannelInfo(videoElement) {
  // Prefer metadata regions so we don't grab unrelated @ links
  const metadataRoot =
    deepQuerySelector(videoElement, 'yt-content-metadata-view-model') ||
    deepQuerySelector(videoElement, '.yt-lockup-metadata-view-model__metadata') ||
    deepQuerySelector(videoElement, '#channel-name') ||
    deepQuerySelector(videoElement, 'ytd-channel-name') ||
    deepQuerySelector(videoElement, '#byline-container') ||
    deepQuerySelector(videoElement, '#byline') ||
    videoElement;

  const identities = [];
  const names = [];
  const aliases = [];
  const seen = new Set();
  const linkKeys = new Set();

  const addIdentity = (value) => {
    if (value === undefined || value === null) return null;
    const lower = cleanText(value).toLowerCase();
    if (!lower || lower.length < 2) return null;
    if (lower.startsWith('avatar:')) {
      if (!seen.has(lower)) {
        seen.add(lower);
        identities.push(lower);
      }
      return lower;
    }
    if (looksLikeMetadataNoise(lower)) return null;
    if (!seen.has(lower)) {
      seen.add(lower);
      identities.push(lower);
    }
    return lower;
  };

  const addName = (value) => {
    const name = cleanText(value);
    if (!name || looksLikeMetadataNoise(name)) return;
    if (names.some((n) => n.toLowerCase() === name.toLowerCase())) return;
    names.push(name);
  };

  let primaryKey = null;
  let primaryName = null;

  const setPrimary = (key, name) => {
    if (primaryKey) return;
    primaryKey = key;
    primaryName = name || key;
  };

  // 1) Channel links (single-channel cards, some collaboration variants)
  const linkSelectors = [
    'a.yt-core-attributed-string__link[href*="/@"]',
    'a.yt-core-attributed-string__link[href*="/channel/"]',
    'a.yt-simple-endpoint[href*="/@"]',
    'a.yt-simple-endpoint[href*="/channel/"]',
    'a.yt-simple-endpoint[href*="/c/"]',
    'a.yt-simple-endpoint[href*="/user/"]',
    '#channel-name a[href]',
    'ytd-channel-name a[href]',
    '#byline a[href]',
    'a[href*="/@"]',
    'a[href*="/channel/"]',
  ];

  for (const sel of linkSelectors) {
    const links = deepQuerySelectorAll(metadataRoot, sel);
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      if (/\/(watch|shorts|playlist|clip)\b/i.test(href)) continue;
      const fromHref = channelKeyFromHref(href);
      const text = cleanText(link.innerText || link.textContent || '');
      if (fromHref) {
        linkKeys.add(fromHref.toLowerCase());
        addIdentity(fromHref);
        if (text && !looksLikeMetadataNoise(text)) {
          addIdentity(text);
          addName(text);
          aliases.push(text);
        }
        setPrimary(fromHref, text || fromHref);
      } else if (text && !looksLikeMetadataNoise(text)) {
        linkKeys.add(text.toLowerCase());
        addIdentity(text);
        addName(text);
        aliases.push(text);
        setPrimary(text, text);
      }
    }
  }

  // Whole-card fallback (some lockups put channel link outside metadata VM)
  if (!primaryKey && metadataRoot !== videoElement) {
    const links = deepQuerySelectorAll(videoElement, 'a[href*="/@"], a[href*="/channel/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      if (/\/(watch|shorts|playlist|clip)\b/i.test(href)) continue;
      const fromHref = channelKeyFromHref(href);
      const text = cleanText(link.innerText || link.textContent || '');
      if (fromHref) {
        linkKeys.add(fromHref.toLowerCase());
        addIdentity(fromHref);
        if (text && !looksLikeMetadataNoise(text)) {
          addIdentity(text);
          addName(text);
          aliases.push(text);
        }
        setPrimary(fromHref, text || fromHref);
      }
    }
  }

  // 2) Collaboration byline (newer cards expose names as plain text, often
  //    "Primary and 2 more", and no channel links at all).
  const avatarStack = deepQuerySelector(videoElement, 'yt-avatar-stack-view-model');
  const hasCollabLink = !!deepQuerySelector(
    metadataRoot,
    'a[role="button"][href^="javascript:"], a.yt-core-attributed-string__link[href^="javascript:"]'
  );
  const bylineText = avatarStack || !primaryKey || hasCollabLink ? getBylineText(metadataRoot) : '';
  const isCollab =
    !!avatarStack ||
    hasCollabLink ||
    linkKeys.size > 1 ||
    /\band\s+\d+\s+more\b/i.test(bylineText);

  if (isCollab || !primaryKey) {
    const parsedNames = isCollab
      ? parseChannelNames(bylineText)
      : bylineText
        ? [bylineText]
        : [];

    for (const name of parsedNames) {
      addIdentity(name);
      addName(name);
      aliases.push(name);
    }
    if (!primaryKey && parsedNames.length) {
      setPrimary(parsedNames[0], parsedNames[0]);
    }
  }

  // 2b) Avatar channel label (new watch-page cards expose the name here).
  const avatarLabelName = getChannelNameFromAvatar(videoElement);
  if (avatarLabelName) {
    addIdentity(avatarLabelName);
    addName(avatarLabelName);
    aliases.push(avatarLabelName);
    if (!primaryKey) setPrimary(avatarLabelName, avatarLabelName);
  }

  // 3) Avatar fingerprints. Collaboration cards often show only avatars for
  //    the other channels ("and N more"), so this lets a blocked channel
  //    match even when its name is not rendered on the card.
  const avatarRoot =
    avatarStack ||
    deepQuerySelector(videoElement, '.ytLockupMetadataViewModelAvatar') ||
    deepQuerySelector(videoElement, '.yt-lockup-metadata-view-model__avatar') ||
    deepQuerySelector(videoElement, 'yt-decorated-avatar-view-model') ||
    deepQuerySelector(videoElement, '#avatar');

  const avatarIds = collectAvatarIds(avatarRoot);
  for (const id of avatarIds) {
    addIdentity(id);
    aliases.push(id);
  }

  if (!primaryKey) return null;

  const primaryLower = primaryKey.toLowerCase();
  const uniqueAliases = [
    ...new Set(
      aliases
        .map((value) => cleanText(value).toLowerCase())
        .filter((value) => value && value !== primaryLower)
    ),
  ];

  return {
    key: primaryKey,
    displayName: primaryName || primaryKey,
    names,
    identities,
    aliases: uniqueAliases,
    avatarIds,
    isCollab,
    bylineText: bylineText || primaryName || primaryKey,
  };
}

function getChannelNameFromAvatar(videoElement) {
  const controls = deepQuerySelectorAll(videoElement, '[aria-label^="Go to channel "]');
  for (const control of controls) {
    const label = cleanText(control.getAttribute('aria-label') || '');
    const match = label.match(/^Go to channel\s+(.+)$/i);
    if (!match) continue;
    const name = cleanText(match[1]);
    if (name && name.length >= 2) return name;
  }
  return '';
}

function getMetadataRows(metadataRoot) {
  const rowSelector = [
    '.ytContentMetadataViewModelMetadataRow',
    '.yt-content-metadata-view-model__metadata-row',
    '#metadata-row',
  ].join(', ');
  let rows = deepQuerySelectorAll(metadataRoot, rowSelector);
  if (!rows.length) rows = deepQuerySelectorAll(metadataRoot, '[role="group"]');
  return rows;
}

function getBylineText(metadataRoot) {
  const rows = getMetadataRows(metadataRoot);
  for (const row of rows) {
    const parts = [];
    let stoppedAtMetrics = false;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        const tag = parent.tagName.toLowerCase();
        if (tag === 'script' || tag === 'style' || tag === 'svg') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let node;
    while ((node = walker.nextNode())) {
      const text = cleanText(node.nodeValue);
      if (!text) continue;
      // Newer lockup cards put the byline and the views/time in one row.
      if (isViewsAndTimeText(text)) {
        stoppedAtMetrics = true;
        break;
      }
      if (/^[\s•·|/–—-]+$/.test(text)) continue;
      parts.push(text);
    }
    const byline = cleanText(parts.join(' '));
    if (byline && !looksLikeMetadataNoise(byline)) return byline;
    if (!stoppedAtMetrics) continue;
  }
  return '';
}

function parseChannelNames(text) {
  let value = cleanText(text);
  if (!value) return [];

  // Drop the "and N more" / "N more" suffix shown on collaboration cards.
  value = value.replace(/\s+and\s+\d+\s+more(?:\s+channels?)?\s*$/i, '');
  value = value.replace(/\s+and\s+\d+\s+others?\s*$/i, '');
  value = value.replace(/\s+\d+\s+more(?:\s+channels?)?\s*$/i, '');
  value = cleanText(value);
  if (!value) return [];

  return value
    .split(/\s*(?:,|\s&\s|\band\b)\s*/i)
    .map((part) => cleanText(part))
    .filter((part) => part && !/^[\s•·|/–—-]+$/.test(part) && !looksLikeMetadataNoise(part));
}

function collectAvatarIds(root) {
  if (!root) return [];
  const ids = [];
  const imgs = deepQuerySelectorAll(root, 'img');
  for (const img of imgs) {
    const src = img.currentSrc || img.getAttribute('src') || img.getAttribute('data-src') || '';
    const id = avatarIdFromSrc(src);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function avatarIdFromSrc(src) {
  if (!src) return null;
  try {
    const url = new URL(src, location.origin);
    if (!/^yt3\.(?:ggpht\.com|googleusercontent\.com)$/i.test(url.hostname)) return null;
    const path = url.pathname.replace(/^\/+/, '').split('=')[0];
    if (!path || path.length < 12) return null;
    if (/default|unnamed|placeholder/i.test(path)) return null;
    return `avatar:${path.toLowerCase()}`;
  } catch (_) {
    return null;
  }
}

function channelKeyFromHref(href) {
  if (!href) return null;
  try {
    const path = href.startsWith('http') ? new URL(href).pathname : href;
    const handle = path.match(/\/(@[\w.-]+)/);
    if (handle) return handle[1];
    const channelId = path.match(/\/channel\/(UC[\w-]+)/);
    if (channelId) return channelId[1];
    const custom = path.match(/\/(?:c|user)\/([\w.-]+)/);
    if (custom) return custom[1];
  } catch (_) {
    /* ignore */
  }
  return null;
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

// Compare identities without case, "@", spaces or punctuation so that
// "@HBOmax" and "HBO Max" resolve to the same key.
function normaliseIdentity(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[\s._-]+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function isViewsAndTimeText(text) {
  const value = cleanText(text);
  return (
    /^\d[\d,.]*\s*(?:[kmb]|thousand|million|billion)?\s*(views?|watching)\b/i.test(value) ||
    /^\d[\d,.]*\s*[kmb]?\s+\d+\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months|y|year|years)\s+ago\b/i.test(value) ||
    /^\d[\d,.]*\s*[kmb]?$/i.test(value) ||
    /^\d+\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|week|weeks|mo|month|months|y|year|years)\s+ago\b/i.test(value) ||
    /^(?:Streamed|Premiered)\s+\d+/i.test(value) ||
    /^\d+:\d+/.test(value)
  );
}

function looksLikeMetadataNoise(text) {
  const value = cleanText(text);
  return (
    isViewsAndTimeText(value) ||
    /^Streamed\s+\d+/i.test(value) ||
    /^and\s+\d+\s+more\b/i.test(value) ||
    /^\d+\s+more(?:\s+channels?)?$/i.test(value)
  );
}

function getVideoTitle(videoElement) {
  const titleEl =
    deepQuerySelector(videoElement, '#video-title') ||
    deepQuerySelector(videoElement, 'a.yt-lockup-metadata-view-model__title') ||
    deepQuerySelector(videoElement, 'a.ytLockupMetadataViewModelTitle') ||
    deepQuerySelector(videoElement, 'h3 a') ||
    deepQuerySelector(videoElement, '#video-title-link');
  return (titleEl?.innerText || titleEl?.textContent || '').trim();
}

function matchesPattern(channelName, videoTitle = '') {
  if (!blockingPatterns?.length) return false;
  for (const p of blockingPatterns) {
    try {
      const regex = globToRegExp(p.pattern);
      if (p.type === 'channel' && regex.test(channelName)) return true;
      if (p.type === 'video' && videoTitle && regex.test(videoTitle)) return true;
    } catch (e) {
      console.warn('[YCBlocker] Invalid pattern:', p.pattern, e);
    }
  }
  return false;
}

function globToRegExp(pattern) {
  const regexStr = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(regexStr, 'i');
}

// ─── Button injection ────────────────────────────────────────────────────────

function findExistingButton(videoElement) {
  return (
    videoElement.querySelector(`:scope > .${BUTTON_CLASS}`) ||
    deepQuerySelector(videoElement, `.${BUTTON_CLASS}`)
  );
}

function injectBlockButton(videoElement, info, isAlreadyBlocked) {
  let btn = findExistingButton(videoElement);

  if (!btn) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BUTTON_CLASS;
    // Inline styles required: extension CSS does not pierce YouTube shadow DOM
    applyButtonBaseStyles(btn);
    btn.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const key = btn.dataset.channelKey || btn.dataset.channel;
        if (!key) return;
        handleBlockToggle(btn, {
          key,
          displayName: btn.dataset.channelName || key,
          aliases: parseAliasDataset(btn.dataset.channelAliases),
          isCollab: btn.dataset.collab === 'true',
          bylineText: btn.dataset.byline || btn.dataset.channelName || key,
        });
      },
      true
    );
  }

  updateButtonState(btn, info, isAlreadyBlocked);

  // Always mount on the light-DOM card host so styles + clicks stay reliable.
  // Metadata rows often live in shadow trees where extension CSS is ignored.
  const host = videoElement;
  if (getComputedStyle(host).position === 'static') {
    host.style.position = 'relative';
  }

  btn.classList.add('ycb-overlay');
  btn.classList.remove('ycb-inline');
  Object.assign(btn.style, {
    position: 'absolute',
    top: '8px',
    right: '8px',
    margin: '0',
  });

  if (btn.parentElement !== host) host.appendChild(btn);
}

function applyButtonBaseStyles(btn) {
  Object.assign(btn.style, {
    boxSizing: 'border-box',
    cursor: 'pointer',
    border: '1px solid rgba(0,0,0,0.25)',
    borderRadius: '999px',
    background: '#cc0000',
    color: '#fff',
    fontSize: '12px',
    fontWeight: '700',
    fontFamily: 'Roboto, Arial, sans-serif',
    width: '22px',
    height: '22px',
    minWidth: '22px',
    minHeight: '22px',
    padding: '0',
    lineHeight: '1',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: '2147483647',
    opacity: '0.95',
    pointerEvents: 'auto',
    boxShadow: '0 1px 4px rgba(0,0,0,0.4)',
  });
}

function parseAliasDataset(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch (_) {
    return [];
  }
}

function updateButtonState(btn, info, isBlocked) {
  const { key, displayName, aliases, isCollab, bylineText } = info;
  btn.dataset.channelKey = key;
  btn.dataset.channelName = displayName;
  btn.dataset.channel = key;
  btn.dataset.channelAliases = JSON.stringify(aliases || []);
  btn.dataset.collab = isCollab ? 'true' : 'false';
  btn.dataset.byline = bylineText || displayName;

  const label = isCollab
    ? `collaboration "${bylineText || displayName}"`
    : `"${displayName}"`;
  btn.title = isBlocked ? `Unblock ${label}` : `Block ${label}`;
  btn.setAttribute('aria-label', btn.title);
  btn.textContent = isBlocked ? '✓' : '✕';
  btn.classList.toggle('blocked', isBlocked);
  btn.style.background = isBlocked ? '#2e7d32' : '#cc0000';
}

async function handleBlockToggle(btn, info) {
  const isCurrentlyBlocked = btn.classList.contains('blocked');
  const action = isCurrentlyBlocked ? 'removeBlockedChannel' : 'addBlockedChannel';

  btn.textContent = '…';
  btn.disabled = true;

  try {
    const response = await chrome.runtime.sendMessage({
      action,
      channelName: info.key,
      displayName: info.displayName,
      aliases: info.aliases,
    });
    if (response?.success) {
      updateButtonState(btn, info, action === 'addBlockedChannel');
      await loadBlocklist();
      processAllVideos({ force: true });
    } else {
      updateButtonState(btn, info, isCurrentlyBlocked);
      console.error('[YCBlocker] Toggle failed:', response?.error);
    }
  } catch (e) {
    updateButtonState(btn, info, isCurrentlyBlocked);
    console.error('[YCBlocker] Communication error:', e);
  } finally {
    btn.disabled = false;
  }
}

function debounce(fn, delay) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function log(...args) {
  if (DEBUG) console.log('[YCBlocker]', ...args);
  else if (args[0] === 'content script loaded') console.log('[YCBlocker]', ...args);
}
