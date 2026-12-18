// Popup script for YouTube Channel Blocker

class PopupManager {
  constructor() {
    this.blockedChannels = []; // [{name, blockedAt}], newest first
    this.blockingPatterns = [];
    this.searchQuery = '';
    this.init();
  }

  async init() {
    await this.loadBlockedChannels();
    await this.loadBlockingPatterns();
    this.setupEventListeners();
    this.updateUI();
  }

  async loadBlockedChannels() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getBlockedChannels' });
      if (response && response.success && Array.isArray(response.blockedChannels)) {
        this.blockedChannels = response.blockedChannels;
      } else {
        this.blockedChannels = [];
      }
    } catch (error) {
      console.error('Error communicating with background script:', error);
      this.blockedChannels = [];
    }
  }

  async loadBlockingPatterns() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getBlockingPatterns' });
      if (response && response.success && Array.isArray(response.blockingPatterns)) {
        this.blockingPatterns = response.blockingPatterns;
      } else {
        this.blockingPatterns = [];
      }
    } catch (error) {
      console.error('Error communicating with background script:', error);
      this.blockingPatterns = [];
    }
  }

  setupEventListeners() {
    // Tab switching
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', e => this.switchTab(e.target.getAttribute('data-tab')));
    });

    // Clear all
    document.getElementById('clearAllBtn').addEventListener('click', () => this.clearAllBlockedChannels());

    // Search
    const searchInput = document.getElementById('searchInput');
    const clearSearchBtn = document.getElementById('clearSearchBtn');

    searchInput.addEventListener('input', () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      clearSearchBtn.hidden = this.searchQuery === '';
      this.updateBlockedChannelsList();
      this.updateFilterNote();
    });

    clearSearchBtn.addEventListener('click', () => {
      searchInput.value = '';
      this.searchQuery = '';
      clearSearchBtn.hidden = true;
      this.updateBlockedChannelsList();
      this.updateFilterNote();
      searchInput.focus();
    });

    // Add pattern
    document.getElementById('addPatternBtn').addEventListener('click', () => this.addPattern());
    document.getElementById('patternInput').addEventListener('keypress', e => {
      if (e.key === 'Enter') this.addPattern();
    });

    // Unblock / remove pattern (event delegation)
    document.addEventListener('click', e => {
      if (e.target.classList.contains('unblock-btn')) {
        this.unblockChannel(e.target.getAttribute('data-channel'));
      } else if (e.target.classList.contains('remove-pattern-btn')) {
        this.removePattern(e.target.getAttribute('data-pattern-id'));
      }
    });
  }

  switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    document.getElementById(`${tabName}-tab`).classList.add('active');
  }

  // ─── UI updates ─────────────────────────────────────────────────────────────

  updateUI() {
    this.updateStats();
    this.updateBlockedChannelsList();
    this.updatePatternsList();
    this.updateFilterNote();
  }

  updateStats() {
    document.getElementById('blockedCount').textContent = this.blockedChannels.length;
    document.getElementById('patternCount').textContent = this.blockingPatterns.length;
    document.getElementById('clearAllBtn').disabled = this.blockedChannels.length === 0;
  }

  filteredChannels() {
    if (!this.searchQuery) return this.blockedChannels;
    return this.blockedChannels.filter(c => {
      const name = typeof c === 'object' ? c.name : c;
      const aliases = typeof c === 'object' && Array.isArray(c.aliases)
        ? c.aliases.filter(a => !String(a).startsWith('avatar:'))
        : [];
      return [name, ...aliases].join(' ').toLowerCase().includes(this.searchQuery);
    });
  }

  updateFilterNote() {
    const note = document.getElementById('filterNote');
    if (this.searchQuery) {
      note.textContent = `(${this.filteredChannels().length} of ${this.blockedChannels.length})`;
    } else {
      note.textContent = '';
    }
  }

  updateBlockedChannelsList() {
    const list = document.getElementById('blockedChannelsList');
    const visible = this.filteredChannels();

    if (this.blockedChannels.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          <p>No channels blocked yet</p>
          <small>Visit YouTube and click the ❌ button next to channel names to block them</small>
        </div>`;
      return;
    }

    if (visible.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          <p>No results for "<strong>${this.escapeHtml(this.searchQuery)}</strong>"</p>
        </div>`;
      return;
    }

    list.innerHTML = visible
      .map(c => this.createChannelItem(typeof c === 'object' ? c.name : c))
      .join('');
  }

  updatePatternsList() {
    const list = document.getElementById('patternsList');
    if (this.blockingPatterns.length === 0) {
      list.innerHTML = `
        <div class="empty-state">
          <p>No wildcard patterns added yet</p>
          <small>Add patterns to automatically block channels or videos matching specific criteria</small>
        </div>`;
      return;
    }
    list.innerHTML = this.blockingPatterns.map(p => this.createPatternItem(p)).join('');
  }

  createChannelItem(channelName) {
    const displayName = this.formatChannelName(channelName);
    const highlighted = this.highlightMatch(displayName, this.searchQuery);
    return `
      <div class="channel-item">
        <span class="channel-name">${highlighted}</span>
        <button class="unblock-btn" data-channel="${this.escapeHtml(channelName)}">Unblock</button>
      </div>`;
  }

  createPatternItem(pattern) {
    const typeDisplay = pattern.type === 'channel' ? 'Channel Name' : 'Video Title';
    return `
      <div class="pattern-item">
        <div class="pattern-info">
          <div class="pattern-text">${this.escapeHtml(pattern.pattern)}</div>
          <div class="pattern-type">${typeDisplay}</div>
        </div>
        <button class="remove-pattern-btn" data-pattern-id="${pattern.id}">Remove</button>
      </div>`;
  }

  formatChannelName(channelName) {
    // Keep @handles and channel IDs as-is; only prettify free-form names
    if (channelName.startsWith('@') || /^UC[\w-]{20,}$/.test(channelName)) {
      return channelName;
    }
    return channelName.replace(/[_-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
  }

  highlightMatch(text, query) {
    if (!query) return this.escapeHtml(text);
    const safe = this.escapeHtml(text);
    const safeQuery = this.escapeHtml(query);
    const re = new RegExp(`(${safeQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
    return safe.replace(re, '<mark>$1</mark>');
  }

  escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ─── Actions ─────────────────────────────────────────────────────────────────

  async unblockChannel(channelName) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'removeBlockedChannel', channelName });
      if (response.success) {
        this.blockedChannels = response.blockedChannels;
        this.updateUI();
        this.showSuccess(`Unblocked ${this.formatChannelName(channelName)}`);
      } else {
        this.showError('Failed to unblock channel');
      }
    } catch (error) {
      this.showError('Failed to communicate with extension');
    }
  }

  async clearAllBlockedChannels() {
    if (this.blockedChannels.length === 0) return;
    if (!confirm(`Are you sure you want to unblock all ${this.blockedChannels.length} channels?`)) return;
    try {
      const response = await chrome.runtime.sendMessage({ action: 'clearAllBlockedChannels' });
      if (response.success) {
        this.blockedChannels = response.blockedChannels;
        this.searchQuery = '';
        document.getElementById('searchInput').value = '';
        document.getElementById('clearSearchBtn').hidden = true;
        this.updateUI();
        this.showSuccess('All channels unblocked');
      } else {
        this.showError('Failed to clear blocked channels');
      }
    } catch (error) {
      this.showError('Failed to communicate with extension');
    }
  }

  async addPattern() {
    const patternType = document.getElementById('patternType').value;
    const patternInput = document.getElementById('patternInput');
    const pattern = patternInput.value.trim();
    if (!pattern) { this.showError('Please enter a pattern'); return; }

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'addBlockingPattern',
        patternType,
        pattern
      });
      if (response.success) {
        this.blockingPatterns = response.blockingPatterns;
        this.updateUI();
        patternInput.value = '';
        this.showSuccess('Pattern added successfully');
      } else {
        this.showError('Failed to add pattern');
      }
    } catch (error) {
      this.showError('Failed to add pattern');
    }
  }

  async removePattern(patternId) {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'removeBlockingPattern', patternId });
      if (response.success) {
        this.blockingPatterns = response.blockingPatterns;
        this.updateUI();
        this.showSuccess('Pattern removed');
      } else {
        this.showError('Failed to remove pattern');
      }
    } catch (error) {
      this.showError('Failed to remove pattern');
    }
  }

  // ─── Notifications ───────────────────────────────────────────────────────────

  showSuccess(message) { this.showNotification(message, 'success'); }
  showError(message)   { this.showNotification(message, 'error'); }

  showNotification(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `notification notification-${type}`;
    el.textContent = message;
    el.style.cssText = `
      position: fixed; top: 10px; left: 50%; transform: translateX(-50%);
      padding: 8px 16px; border-radius: 4px; font-size: 12px; font-weight: 500;
      z-index: 1000; opacity: 0; transition: opacity 0.3s ease;
      ${type === 'success' ? 'background:#4caf50;color:white;' : ''}
      ${type === 'error'   ? 'background:#f44336;color:white;' : ''}
      ${type === 'info'    ? 'background:#2196f3;color:white;' : ''}
    `;
    document.body.appendChild(el);
    setTimeout(() => (el.style.opacity = '1'), 10);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.parentNode && el.parentNode.removeChild(el), 300);
    }, 2000);
  }
}

document.addEventListener('DOMContentLoaded', () => new PopupManager());
