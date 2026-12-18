// YouTube Channel Blocker — Content Script
// Brave + Chrome. Works with Polymer cards and modern yt-lockup-view-model.

const BUTTON_CLASS = 'ycb-block-btn';
const HIDDEN_ATTR = 'data-blocked-by-extension';
const CHANNEL_ATTR = 'data-ycb-channel';
const DEBUG = false;

let blockedChannels = new Set();
let blockingPatterns = [];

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

  const observer = new MutationObserver(debounce(() => processAllVideos(), 200));
  observer.observe(document.documentElement, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action !== 'blocklistUpdated') return;
    if (msg.blockedChannels) {
      blockedChannels = new Set(
        msg.blockedChannels.map((c) =>
          typeof c === 'object' ? c.name.toLowerCase() : String(c).toLowerCase()
        )
      );
    }
    if (msg.blockingPatterns) blockingPatterns = msg.blockingPatterns;
    processAllVideos({ force: true });
  });
}

async function loadBlocklist() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'getBlockedChannels' });
    if (response?.success) {
      blockedChannels = new Set(
        response.blockedChannels.map((c) =>
          typeof c === 'object' ? c.name.toLowerCase() : String(c).toLowerCase()
        )
      );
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
  const channelInfo = extractChannelInfo(element);
  if (!channelInfo) return false;

  const { key, displayName } = channelInfo;
  const prevKey = element.getAttribute(CHANNEL_ATTR);
  const existingBtn = findExistingButton(element);
  const title = getVideoTitle(element);
  const isBlocked =
    isChannelBlocked(key, displayName) || matchesPattern(displayName, title);

  if (!force && prevKey === key && existingBtn) {
    applyBlockState(element, isBlocked);
    updateButtonState(existingBtn, key, displayName, isBlocked);
    return true;
  }

  element.setAttribute(CHANNEL_ATTR, key);
  applyBlockState(element, isBlocked);
  injectBlockButton(element, key, displayName, isBlocked);
  return true;
}

function isChannelBlocked(key, displayName) {
  return (
    blockedChannels.has(key.toLowerCase()) ||
    blockedChannels.has(displayName.toLowerCase())
  );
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
      const text = (link.innerText || link.textContent || '').trim();
      if (fromHref) return { key: fromHref, displayName: text || fromHref };
      if (text && !looksLikeMetadataNoise(text)) return { key: text, displayName: text };
    }
  }

  // Whole-card fallback (some lockups put channel link outside metadata VM)
  if (metadataRoot !== videoElement) {
    const links = deepQuerySelectorAll(videoElement, 'a[href*="/@"], a[href*="/channel/"]');
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      if (/\/(watch|shorts|playlist|clip)\b/i.test(href)) continue;
      const fromHref = channelKeyFromHref(href);
      const text = (link.innerText || link.textContent || '').trim();
      if (fromHref) return { key: fromHref, displayName: text || fromHref };
    }
  }

  const textSelectors = [
    '#channel-name #text',
    'ytd-channel-name #text',
    '#byline',
    '.yt-content-metadata-view-model__metadata-text',
  ];
  for (const sel of textSelectors) {
    const el = deepQuerySelector(metadataRoot, sel);
    if (!el) continue;
    const text = (el.innerText || el.textContent || '').trim().split('\n')[0].trim();
    if (text && !looksLikeMetadataNoise(text)) return { key: text, displayName: text };
  }

  return null;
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

function looksLikeMetadataNoise(text) {
  return (
    /^\d[\d,.]*\s*(views?|watching)/i.test(text) ||
    /^\d+\s*(second|minute|hour|day|week|month|year)s?\s+ago$/i.test(text) ||
    /^Streamed\s+\d+/i.test(text) ||
    /^\d+:\d+/i.test(text)
  );
}

function getVideoTitle(videoElement) {
  const titleEl =
    deepQuerySelector(videoElement, '#video-title') ||
    deepQuerySelector(videoElement, 'a.yt-lockup-metadata-view-model__title') ||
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

function injectBlockButton(videoElement, channelKey, displayName, isAlreadyBlocked) {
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
        const name = btn.dataset.channelName || key;
        if (key) handleBlockToggle(btn, key, name);
      },
      true
    );
  }

  updateButtonState(btn, channelKey, displayName, isAlreadyBlocked);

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

function updateButtonState(btn, channelKey, displayName, isBlocked) {
  btn.dataset.channelKey = channelKey;
  btn.dataset.channelName = displayName;
  btn.dataset.channel = channelKey;
  btn.title = isBlocked ? `Unblock "${displayName}"` : `Block "${displayName}"`;
  btn.setAttribute('aria-label', btn.title);
  btn.textContent = isBlocked ? '✓' : '✕';
  btn.classList.toggle('blocked', isBlocked);
  btn.style.background = isBlocked ? '#2e7d32' : '#cc0000';
}

async function handleBlockToggle(btn, channelKey, displayName) {
  const isCurrentlyBlocked = btn.classList.contains('blocked');
  const action = isCurrentlyBlocked ? 'removeBlockedChannel' : 'addBlockedChannel';

  btn.textContent = '…';
  btn.disabled = true;

  try {
    const response = await chrome.runtime.sendMessage({ action, channelName: channelKey });
    if (response?.success) {
      const keyLower = channelKey.toLowerCase();
      const nameLower = (displayName || '').toLowerCase();
      if (action === 'addBlockedChannel') {
        blockedChannels.add(keyLower);
        if (nameLower) blockedChannels.add(nameLower);
        updateButtonState(btn, channelKey, displayName, true);
      } else {
        blockedChannels.delete(keyLower);
        blockedChannels.delete(nameLower);
        updateButtonState(btn, channelKey, displayName, false);
      }
      processAllVideos({ force: true });
    } else {
      updateButtonState(btn, channelKey, displayName, isCurrentlyBlocked);
      console.error('[YCBlocker] Toggle failed:', response?.error);
    }
  } catch (e) {
    updateButtonState(btn, channelKey, displayName, isCurrentlyBlocked);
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
