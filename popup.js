// Popup script for YouTube Channel Blocker

class PopupManager {
  constructor() {
    this.blockedChannels = [];
    this.blockingPatterns = [];
    this.init();
  }

  async init() {
    await this.loadBlockedChannels();
    await this.loadBlockingPatterns();
    this.setupEventListeners();
    this.updateUI();
    
    // Refresh data every 2 seconds to catch any changes
    setInterval(async () => {
      await this.loadBlockedChannels();
      await this.loadBlockingPatterns();
      this.updateUI();
    }, 2000);
  }

  async loadBlockedChannels() {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'getBlockedChannels'
      });
      
      console.log('Blocked channels response:', response);
      
      // Ensure response is valid and blockedChannels is an array
      if (response && response.success && Array.isArray(response.blockedChannels)) {
        this.blockedChannels = response.blockedChannels;
        console.log('Loaded blocked channels:', this.blockedChannels);
      } else {
        console.error('Invalid or error response loading blocked channels:', response);
        this.blockedChannels = [];
      }
    } catch (error) {
      console.error('Error communicating with background script:', error);
      this.blockedChannels = [];
    }
  }

  async loadBlockingPatterns() {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'getBlockingPatterns'
      });
      
      // Ensure response is valid and blockingPatterns is an array
      if (response && response.success && Array.isArray(response.blockingPatterns)) {
        this.blockingPatterns = response.blockingPatterns;
      } else {
        console.error('Invalid or error response loading blocking patterns:', response);
        this.blockingPatterns = [];
      }
    } catch (error) {
      console.error('Error communicating with background script:', error);
      this.blockingPatterns = [];
    }
  }

  setupEventListeners() {
    // Tab switching
    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(button => {
      button.addEventListener('click', (e) => {
        const tabName = e.target.getAttribute('data-tab');
        this.switchTab(tabName);
      });
    });

    // Add pattern button
    const addPatternBtn = document.getElementById('addPatternBtn');
    addPatternBtn.addEventListener('click', () => {
      this.addPattern();
    });

    // Pattern input enter key
    const patternInput = document.getElementById('patternInput');
    patternInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        this.addPattern();
      }
    });
  }

  switchTab(tabName) {
    // Update tab buttons
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.remove('active');
    });
    document.querySelector(`[data-tab="${tabName}"]`).classList.add('active');

    // Update tab content
    document.querySelectorAll('.tab-content').forEach(content => {
      content.classList.remove('active');
    });
    document.getElementById(`${tabName}-tab`).classList.add('active');
  }

  async addPattern() {
    const patternType = document.getElementById('patternType').value;
    const patternInput = document.getElementById('patternInput');
    const pattern = patternInput.value.trim();

    if (!pattern) {
      this.showError('Please enter a pattern');
      return;
    }

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'addBlockingPattern',
        patternType: patternType,
        pattern: pattern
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
      console.error('Error adding pattern:', error);
      this.showError('Failed to add pattern');
    }
  }

  async removePattern(patternId) {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'removeBlockingPattern',
        patternId: patternId
      });

      if (response.success) {
        this.blockingPatterns = response.blockingPatterns;
        this.updateUI();
        this.showSuccess('Pattern removed successfully');
      } else {
        this.showError('Failed to remove pattern');
      }
    } catch (error) {
      console.error('Error removing pattern:', error);
      this.showError('Failed to remove pattern');
    }
  }

  updateUI() {
    this.updateStats();
    this.updateBlockedChannelsList();
    this.updatePatternsList();
  }

  updateStats() {
    const blockedCount = document.getElementById('blockedCount');
    blockedCount.textContent = this.blockedChannels.length;
    
    const patternCount = document.getElementById('patternCount');
    patternCount.textContent = this.blockingPatterns.length;
  }

  updateBlockedChannelsList() {
    const channelsList = document.getElementById('blockedChannelsList');
    
    console.log('Updating blocked channels list. Count:', this.blockedChannels.length, 'Channels:', this.blockedChannels);
    
    if (this.blockedChannels.length === 0) {
      channelsList.innerHTML = `
        <div class="empty-state">
          <p>No channels blocked yet</p>
          <small>Visit YouTube and click the "Block" button next to channel names to start blocking channels</small>
        </div>
      `;
      return;
    }

    const channelItems = this.blockedChannels.map(channelName => this.createChannelItem(channelName));
    console.log('Generated channel items:', channelItems);
    
    channelsList.innerHTML = channelItems.join('');
  }

  updatePatternsList() {
    const patternsList = document.getElementById('patternsList');
    
    if (this.blockingPatterns.length === 0) {
      patternsList.innerHTML = `
        <div class="empty-state">
          <p>No wildcard patterns added yet</p>
          <small>Add patterns to automatically block channels or videos matching specific criteria</small>
        </div>
      `;
      return;
    }

    patternsList.innerHTML = this.blockingPatterns
      .map(pattern => this.createPatternItem(pattern))
      .join('');
  }

  createChannelItem(channelName) {
    const displayName = this.formatChannelName(channelName);
    return `
      <div class="channel-item">
        <span class="channel-name">${displayName}</span>
        <button class="unblock-btn" data-channel="${channelName}">
          Unblock
        </button>
      </div>
    `;
  }

  createPatternItem(pattern) {
    const typeDisplay = pattern.type === 'channel' ? 'Channel Name' : 'Video Title';
    return `
      <div class="pattern-item">
        <div class="pattern-info">
          <div class="pattern-text">${pattern.pattern}</div>
          <div class="pattern-type">${typeDisplay}</div>
        </div>
        <button class="remove-pattern-btn" data-pattern-id="${pattern.id}">
          Remove
        </button>
      </div>
    `;
  }

  formatChannelName(channelName) {
    // Convert channel name to a more readable format
    return channelName
      .replace(/[_-]/g, ' ')
      .replace(/\b\w/g, l => l.toUpperCase());
  }

  async unblockChannel(channelName) {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'removeBlockedChannel',
        channelName: channelName
      });

      if (response.success) {
        this.blockedChannels = response.blockedChannels;
        this.updateUI();
      } else {
        console.error('Error unblocking channel:', response.error);
        this.showError('Failed to unblock channel');
      }
    } catch (error) {
      console.error('Error communicating with background script:', error);
      this.showError('Failed to communicate with extension');
    }
  }


  showSuccess(message) {
    this.showNotification(message, 'success');
  }

  showError(message) {
    this.showNotification(message, 'error');
  }

  showNotification(message, type = 'info') {
    // Create notification element
    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    notification.textContent = message;
    
    // Style the notification
    notification.style.cssText = `
      position: fixed;
      top: 10px;
      left: 50%;
      transform: translateX(-50%);
      padding: 8px 16px;
      border-radius: 4px;
      font-size: 12px;
      font-weight: 500;
      z-index: 1000;
      opacity: 0;
      transition: opacity 0.3s ease;
      ${type === 'success' ? 'background: #4caf50; color: white;' : ''}
      ${type === 'error' ? 'background: #f44336; color: white;' : ''}
      ${type === 'info' ? 'background: #2196f3; color: white;' : ''}
    `;

    document.body.appendChild(notification);

    // Show notification
    setTimeout(() => {
      notification.style.opacity = '1';
    }, 10);

    // Hide and remove notification
    setTimeout(() => {
      notification.style.opacity = '0';
      setTimeout(() => {
        if (notification.parentNode) {
          notification.parentNode.removeChild(notification);
        }
      }, 300);
    }, 2000);
  }
}

// Initialize popup when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
  const popupManager = new PopupManager();
  
  // Handle unblock button clicks (This delegation works for dynamically created elements)
  document.addEventListener('click', (e) => {
    if (e.target.classList.contains('unblock-btn')) {
      const channelName = e.target.getAttribute('data-channel');
      popupManager.unblockChannel(channelName);
    } else if (e.target.classList.contains('remove-pattern-btn')) {
      const patternId = e.target.getAttribute('data-pattern-id');
      popupManager.removePattern(patternId);
    }
  });
});
