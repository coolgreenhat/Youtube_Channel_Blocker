// YouTube Channel Blocker Content Script
class YouTubeChannelBlocker {
    constructor() {
      this.blockedChannels = new Set();
      this.blockingPatterns = [];
      this.observer = null;
      this.processTimeout = null; // For debouncing
      this.init();
    }
  
    async init() {
      await this.loadBlockedChannels();
      await this.loadBlockingPatterns();
      this.startObserver();
      this.processExistingContent();
      
      // Listen for storage changes from background/popup
      chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace === 'sync') {
          if (changes.blockedChannels) {
            this.blockedChannels = new Set(changes.blockedChannels.newValue || []);
          }
          if (changes.blockingPatterns) {
            this.blockingPatterns = changes.blockingPatterns.newValue || [];
          }
          // Re-process to update buttons and hide/show videos
          this.processExistingContent();
        }
      });
    }
  
    async loadBlockedChannels() {
      try {
        const result = await chrome.storage.sync.get(['blockedChannels']);
        this.blockedChannels = new Set(result.blockedChannels || []);
      } catch (error) {
        console.error('Error loading blocked channels:', error);
      }
    }

    async loadBlockingPatterns() {
      try {
        const result = await chrome.storage.sync.get(['blockingPatterns']);
        this.blockingPatterns = result.blockingPatterns || [];
      } catch (error) {
        console.error('Error loading blocking patterns:', error);
      }
    }
  
    startObserver() {
      // Only observe the main content container if possible for better performance
      const targetNode = document.getElementById('contents') || document.body;
  
      this.observer = new MutationObserver(() => {
          // Debounce processing to avoid excessive calls
          clearTimeout(this.processTimeout);
          this.processTimeout = setTimeout(() => {
            this.processExistingContent();
          }, 100);
      });
  
      this.observer.observe(targetNode, {
        childList: true,
        subtree: true
      });
    }
  
    processExistingContent() {
      // Target the main video container elements on YouTube
      const videoContainers = document.querySelectorAll(
        'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-watch-next-secondary-results-renderer yt-lockup-view-model'
      );
      
      videoContainers.forEach((container) => {
          // Find channel name element within the container
          const channelLink = this.getChannelNameElement(container);
          if (!channelLink) {
              // Mark as processed even if no channel link is found to avoid re-querying
              container.setAttribute('data-block-processed', 'true');
              return;
          }
  
          const channelName = this.extractChannelName(channelLink);
          if (!channelName) return;

          const channelNameLower = channelName.toLowerCase();
          const videoTitle = this.getVideoTitle(container);
          
          // Check both direct channel blocking and pattern-based blocking
          const isDirectBlocked = this.blockedChannels.has(channelNameLower);
          const isPatternBlocked = this.shouldBlockByPattern(channelName, videoTitle);
          const isBlocked = isDirectBlocked || isPatternBlocked;
  
          // 1. Manage Block Button
          if (!container.hasAttribute('data-block-processed')) {
              this.addBlockButtonToContainer(container, channelName, isBlocked);
              container.setAttribute('data-block-processed', 'true');
          } else {
              // Update button state on existing container
              const button = container.querySelector('.yt-block-button');
              if (button) {
                  this.updateBlockButtonState(button, isBlocked);
              }
          }
          
          // 2. Hide/Show Video
          this.toggleVideoVisibility(container, isBlocked);
      });
    }
  
    addBlockButtonToContainer(container, channelName, isBlocked) {
      // Find the best container for the button inside the video card
      const channelLinkContainer = this.findButtonContainer(container);
      
      if (channelLinkContainer && !channelLinkContainer.querySelector('.yt-block-button')) {
        const blockButton = this.createBlockButton(channelName, isBlocked);
        channelLinkContainer.style.position = 'relative';
        channelLinkContainer.appendChild(blockButton);
      }
    }
  
    findButtonContainer(videoContainer) {
      // Try to find a common container for channel links/metadata
      let container = videoContainer.querySelector('.ytd-channel-name, .yt-content-metadata-view-model__metadata-row, ytd-video-meta-block');
      if (container) return container;
      
      // For "Up Next" section, look for the metadata row
      container = videoContainer.querySelector('.yt-content-metadata-view-model');
      if (container) return container;
      
      // Fallback to a parent that seems appropriate for the metadata
      return videoContainer.querySelector('#metadata-line') || videoContainer;
    }
  
    getChannelNameElement(container) {
      // More targeted selector for channel links inside the main container
      let channelElement = container.querySelector('a[href*="/@"]') || 
                          container.querySelector('ytd-channel-name a') ||
                          container.querySelector('.yt-core-attributed-string__link[href*="/channel/"]');
      
      // If no clickable channel link found, look for channel name text (like "Netflix India")
      if (!channelElement) {
        // Look for channel name in metadata text
        const metadataText = container.querySelector('.yt-content-metadata-view-model__metadata-text');
        if (metadataText && metadataText.textContent && !metadataText.querySelector('a')) {
          // This is likely a channel name that's not clickable
          channelElement = metadataText;
        }
      }
      
      return channelElement;
    }
  
    extractChannelNameFromLink(element) {
      // Handle both clickable links and plain text channel names
      let channelName = element.textContent?.trim();
      
      if (channelName) {
        // Remove verified badge text if present
        channelName = channelName.replace(/\s*✓\s*$/, '').trim();
      }
      
      // If no text content, try href attribute (for clickable links)
      if (!channelName && element.href) {
        const href = element.href || element.getAttribute('href');
        if (href) {
          const match = href.match(/\/@([^\/\?]+)/);
          if (match) {
            channelName = match[1];
          }
        }
      }
      
      return channelName;
    }
  
    extractChannelName(channelNameElement) {
      return this.extractChannelNameFromLink(channelNameElement);
    }

    // Wildcard pattern matching function
    matchesPattern(text, pattern) {
      if (!text || !pattern) return false;
      
      // Convert to lowercase for case-insensitive matching
      text = text.toLowerCase();
      pattern = pattern.toLowerCase();
      
      // Convert wildcard pattern to regex
      // Escape special regex characters except *
      const escapedPattern = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      // Replace * with .* for regex wildcard matching
      const regexPattern = escapedPattern.replace(/\\\*/g, '.*');
      
      // Create regex with case-insensitive flag
      const regex = new RegExp('^' + regexPattern + '$', 'i');
      
      return regex.test(text);
    }

    // Check if content should be blocked based on patterns
    shouldBlockByPattern(channelName, videoTitle) {
      return this.blockingPatterns.some(pattern => {
        if (pattern.type === 'channel' && channelName) {
          return this.matchesPattern(channelName, pattern.pattern);
        }
        if (pattern.type === 'video' && videoTitle) {
          return this.matchesPattern(videoTitle, pattern.pattern);
        }
        return false;
      });
    }

    // Get video title from container
    getVideoTitle(container) {
      const titleElement = container.querySelector('h3 a, .yt-lockup-metadata-view-model__title');
      return titleElement ? titleElement.textContent?.trim() : null;
    }
  
    createBlockButton(channelName, isBlocked) {
      const button = document.createElement('button');
      button.className = 'yt-block-button';
      this.updateBlockButtonState(button, isBlocked);
      
      button.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleChannelBlock(channelName);
      });
      return button;
    }
    
    updateBlockButtonState(button, isBlocked) {
      if (isBlocked) {
          button.classList.add('blocked');
          button.innerHTML = '✓';
          button.title = 'Unblock this channel';
      } else {
          button.classList.remove('blocked');
          button.innerHTML = '🚫';
          button.title = 'Block this channel';
      }
    }
  
    toggleVideoVisibility(videoElement, isBlocked) {
      // The styles.css rule: [data-blocked-by-extension="true"] { display: none !important; }
      if (isBlocked) {
        // Use CSS rule for hiding
        videoElement.setAttribute('data-blocked-by-extension', 'true');
      } else {
        // Remove attribute to unhide
        videoElement.removeAttribute('data-blocked-by-extension');
      }
    }
  
    async toggleChannelBlock(channelName) {
      const channelNameLower = channelName.toLowerCase();
      const wasBlocked = this.blockedChannels.has(channelNameLower);
  
      try {
        if (wasBlocked) {
          // Unblock channel
          await chrome.runtime.sendMessage({ action: 'removeBlockedChannel', channelName });
          console.log('Content: Unblocked channel:', channelName);
        } else {
          // Block channel
          await chrome.runtime.sendMessage({ action: 'addBlockedChannel', channelName });
          console.log('Content: Blocked channel:', channelName);
        }
        
        this.showNotification(
          !wasBlocked ? 
          `Blocked ${channelName}` : 
          `Unblocked ${channelName}`
        );
      } catch (error) {
        console.error('Error toggling channel block:', error);
        this.showNotification('Error updating channel block');
      }
    }
  
    showNotification(message) {
      // ... (No change to this function, it remains the same)
      const notification = document.createElement('div');
      notification.className = 'yt-block-notification';
      notification.textContent = message;
      document.body.appendChild(notification);
      setTimeout(() => {
        if (notification.parentNode) {
          notification.parentNode.removeChild(notification);
        }
      }, 3000);
    }
  }
  
  // Initialize the blocker when the page loads
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      new YouTubeChannelBlocker();
    });
  } else {
    new YouTubeChannelBlocker();
  }