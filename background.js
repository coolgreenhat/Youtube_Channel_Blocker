// YouTube Channel Blocker Background Script

// Initialize storage on install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    // Initialize blocked channels and patterns storage
    chrome.storage.sync.set({
      blockedChannels: [],
      blockingPatterns: []
    });
  }
});

// Handle messages from content script and popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  switch (request.action) {
    case 'getBlockedChannels':
      getBlockedChannels().then(sendResponse);
      return true; // Keep message channel open for async response

    case 'addBlockedChannel':
      addBlockedChannel(request.channelName).then(sendResponse);
      return true;

    case 'removeBlockedChannel':
      removeBlockedChannel(request.channelName).then(sendResponse);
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

// Get blocked channels from storage
async function getBlockedChannels() {
  try {
    const result = await chrome.storage.sync.get(['blockedChannels']);
    console.log('Background: Retrieved blocked channels from storage:', result);
    return {
      success: true,
      blockedChannels: result.blockedChannels || []
    };
  } catch (error) {
    console.error('Error getting blocked channels:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Add a channel to blocked list
async function addBlockedChannel(channelName) {
  try {
    const result = await chrome.storage.sync.get(['blockedChannels']);
    const blockedChannels = result.blockedChannels || [];
    
    console.log('Background: Adding channel to blocked list:', channelName);
    console.log('Background: Current blocked channels:', blockedChannels);
    
    const channelNameLower = channelName.toLowerCase();
    if (!blockedChannels.includes(channelNameLower)) {
      blockedChannels.push(channelNameLower);
      await chrome.storage.sync.set({ blockedChannels });
      console.log('Background: Updated blocked channels:', blockedChannels);
    } else {
      console.log('Background: Channel already in blocked list:', channelNameLower);
    }
    
    return {
      success: true,
      blockedChannels
    };
  } catch (error) {
    console.error('Error adding blocked channel:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Remove a channel from blocked list
async function removeBlockedChannel(channelName) {
  try {
    const result = await chrome.storage.sync.get(['blockedChannels']);
    const blockedChannels = result.blockedChannels || [];
    
    const channelNameLower = channelName.toLowerCase();
    const filteredChannels = blockedChannels.filter(channel => channel !== channelNameLower);
    
    await chrome.storage.sync.set({ blockedChannels: filteredChannels });
    
    return {
      success: true,
      blockedChannels: filteredChannels
    };
  } catch (error) {
    console.error('Error removing blocked channel:', error);
    return {
      success: false,
      error: error.message
    };
  }
}


// Handle tab updates to inject content script on YouTube pages
// The manifest.json already handles content script injection on youtube.com/*
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && tab.url && tab.url.includes('youtube.com')) {
    // This is just for logging/debugging purposes, content script injection is automatic
    console.log('YouTube page loaded, content script should be active');
  }
});

/* // REMOVED: This listener is redundant and can interfere with the manifest's default_popup action.
chrome.action.onClicked.addListener((tab) => {
  if (tab.url && tab.url.includes('youtube.com')) {
    // Open popup (handled by manifest action)
    console.log('Extension icon clicked on YouTube page');
  }
});
*/

// Get blocking patterns from storage
async function getBlockingPatterns() {
  try {
    const result = await chrome.storage.sync.get(['blockingPatterns']);
    return {
      success: true,
      blockingPatterns: result.blockingPatterns || []
    };
  } catch (error) {
    console.error('Error getting blocking patterns:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Add a blocking pattern
async function addBlockingPattern(patternType, pattern) {
  try {
    const result = await chrome.storage.sync.get(['blockingPatterns']);
    const blockingPatterns = result.blockingPatterns || [];
    
    // Generate unique ID for the pattern
    const patternId = Date.now().toString();
    
    // Add new pattern
    blockingPatterns.push({
      id: patternId,
      type: patternType,
      pattern: pattern,
      createdAt: new Date().toISOString()
    });
    
    await chrome.storage.sync.set({ blockingPatterns });
    
    return {
      success: true,
      blockingPatterns
    };
  } catch (error) {
    console.error('Error adding blocking pattern:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Remove a blocking pattern
async function removeBlockingPattern(patternId) {
  try {
    const result = await chrome.storage.sync.get(['blockingPatterns']);
    const blockingPatterns = result.blockingPatterns || [];
    
    const filteredPatterns = blockingPatterns.filter(pattern => pattern.id !== patternId);
    
    await chrome.storage.sync.set({ blockingPatterns: filteredPatterns });
    
    return {
      success: true,
      blockingPatterns: filteredPatterns
    };
  } catch (error) {
    console.error('Error removing blocking pattern:', error);
    return {
      success: false,
      error: error.message
    };
  }
}

// Export functions for potential future use
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    getBlockedChannels,
    addBlockedChannel,
    removeBlockedChannel,
    getBlockingPatterns,
    addBlockingPattern,
    removeBlockingPattern
  };
}
