# Lidl receipts download

A browser extension for exporting Lidl Plus purchase history to **CSV** and **JSON**.

> This project is unofficial and is not affiliated with Lidl.

## Features

- Browse the Lidl purchase history and select a date range.
- Export receipt item summaries to CSV.
- Export complete parsed receipt data to JSON.
- Keep all parsing and export processing inside the browser.
- Support multiple Lidl country domains.

## Installation

### Chrome

1. Download `lidl-receipts-download-chrome-1.1.1.zip` and extract it.
2. Open `chrome://extensions/`.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder.

You can also load the repository folder directly with **Load unpacked**.

## Privacy

The extension only runs on supported Lidl domains and processes the currently signed-in user's open purchase-history and receipt pages. Receipt data is parsed locally and exported to your Downloads folder.

The extension does not send receipt data to third-party servers or use analytics. Browser session storage is used only for UI state such as date ranges and panel position.

See the [privacy policy](./index.html).

## Development

This is a plain Manifest V3 browser extension. The main source files are:

- `manifest.json` - extension configuration
- `content.js` - Lidl page integration and exports
- `bg.js` - download handling
- `offscreen.js` - Chrome blob URL support
- `index.html` - privacy policy

## License

Licensed under the [GNU General Public License v3.0](./LICENSE).
