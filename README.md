# YouTube Channel Blocker

A Chrome extension that allows you to block channels from appearing in your YouTube recommended videos.

## Features

- **Block Channels**: Click the red "Block" button next to any channel name to block that channel
- **Collaboration Videos**: Cards that show multiple channels (avatar stacks, "A and B", or "A and 2 more") are detected and hidden when any of their channels is blocked
- **Unblock Channels**: Click the green "Unblock" button to remove a channel from your blocked list
- **Automatic Hiding**: Videos from blocked channels are automatically hidden from your recommendations
- **Manage Blocked List**: Use the extension popup to view and manage all your blocked channels
- **Persistent Storage**: Your blocked channels list is saved and synced across devices

## Installation

1. Download or clone this repository
2. Open Chrome and go to `chrome://extensions/`
3. Enable "Developer mode" in the top right
4. Click "Load unpacked" and select the extension folder
5. The extension should now appear in your extensions list

## Usage

### Blocking a Channel
1. Visit YouTube homepage or any video page
2. Look for the red "Block" button next to channel names
3. Click the button to block that channel
4. The button will turn green and show "✓ Blocked"

### Managing Blocked Channels
1. Click the extension icon in your Chrome toolbar
2. View all your blocked channels in the popup
3. Click "Unblock" next to any channel to remove it from the blocked list
4. Use "Clear All Blocked" to unblock all channels at once

### How It Works
- The extension adds small block buttons next to channel names on YouTube
- When you block a channel, videos from that channel are hidden from your feed
- Your blocked channels list is stored in Chrome's sync storage
- The extension works on YouTube's homepage, video pages, and search results

## Files Structure

```
YouTube_Blocker/
├── manifest.json          # Extension manifest
├── content.js             # Main content script
├── background.js          # Background service worker
├── popup.html             # Extension popup HTML
├── popup.css              # Popup styles
├── popup.js               # Popup functionality
├── styles.css             # Content script styles
├── icons/                 # Extension icons (placeholder)
└── README.md              # This file
```

## Technical Details

- **Manifest Version**: 3 (latest Chrome extension format)
- **Storage**: Uses Chrome's sync storage API for cross-device sync
- **Content Script**: Injects block buttons and hides blocked content
- **Background Script**: Manages storage and handles extension events
- **Popup**: Provides UI for managing blocked channels

## Browser Compatibility

- Chrome (Manifest V3)
- Edge (Chromium-based)
- Other Chromium-based browsers

## Privacy

This extension:
- Only stores your blocked channels list locally and in Chrome sync
- Does not collect any personal data
- Does not communicate with external servers
- Only works on YouTube.com

## Development

To modify or extend this extension:

1. Edit the relevant files (content.js, popup.js, etc.)
2. Go to `chrome://extensions/`
3. Click the refresh button on the extension card
4. Test your changes on YouTube

## License

This project is open source and available under the MIT License.
