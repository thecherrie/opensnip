# OpenSnip

I found the hunt for a reliable screenshotting tool strenuous. The one built-in to mac had poor UX, and no redaction functionality; I found myself constantly pulling in undesired content from my screen and accidentally sharing these messages with colleagues on slack 🫣. The alternatives I found online were either paywalled, or stored data in the cloud which I wasn't comfortable with (since these are images of my own desktop, right?)

OpenSnip features a small quantized built-in AI model (Rampart) that will attempt to identify sensitive information and prompt you to redact/ignore. **Everything in this app runs locally and no data is sent to the cloud or elsewhere.** 

There are more features to come, so watch this space.

## Features

### Capture

- **Region:** drag over a frozen view of your screen to select an area. The selection's pixel size shows as you drag. Press Esc or right-click to cancel.
- **Fullscreen:** captures the monitor your mouse pointer is on.
- **Multiple monitors:** region capture works on whichever monitor you drag on.
- **Tray / menu bar app:** start a capture, open Settings or quit from the OpenSnip icon.
- **Global shortcuts:** capture without switching apps.

| Action             | macOS | Windows      |
| ------------------ | ----- | ------------ |
| Capture region     | ⇧⌘2   | Ctrl+Shift+2 |
| Capture fullscreen | ⇧⌘1   | Ctrl+Shift+1 |

### Editor

Each screenshot opens in its own editor window.

- **Annotate** with arrows, lines, rectangles, ellipses and text.
- **Adjust** your annotations: select, move or delete them. Resize rectangles, ellipses and redaction blocks, and drag the ends of lines and arrows.
- **Edit text** by double-clicking it with the Select tool. Shift+Enter adds a new line.
- **Style** with seven colors and three stroke widths. The width also sets the text size.
- **Constrain** shapes by holding Shift: lines and arrows snap to 45° angles, rectangles become squares and ellipses become circles.
- **Undo and redo** your changes.
- **New photo** takes another region capture. The current editor hides while you capture, then comes back with its annotations.

### Redaction

The Redact tool covers content with solid black blocks, which are part of the image you copy or save.

- Click a word to cover it.
- Drag across text to cover the words you touch.
- Hold ⌥ (Alt) while clicking or dragging to cover whole lines.
- Drag over an area without text to cover that area.

Clicking on words relies on text recognition, which currently works on macOS only. Elsewhere, drag to cover an area.

### Sensitive info detection (macOS)

OpenSnip checks new screenshots for sensitive text and highlights what it finds. Nothing is redacted until you click **Redact**. The shield button in the toolbar shows how many items are left and reopens the review.

It looks for:

- **Personal info:** names, street addresses, email addresses, phone numbers, labeled dates of birth, card numbers, US Social Security number formats, IBANs and IP addresses.
- **Secrets:** private keys, API keys and tokens, JWTs, bearer tokens, cookies, passwords and connection strings with credentials.
- **Developer details:** file paths, network paths, `user@host` text and internal hostnames.

Names and street addresses are found by a small model bundled with the app. The other items are found with pattern matching. City, state and ZIP code are not covered by address detection.

> **Check your screenshot before sharing it.** Detection can miss things and can flag text that isn't sensitive.

### Copy and save

- **Copy** the finished image to the clipboard. The editor stays open.
- **Save** it as a PNG with a date and time in the suggested filename. The editor closes after saving, and the app offers the same folder next time while it stays running.

### Editor shortcuts

On Windows, use Ctrl in place of ⌘.

| Key           | Action                                       |
| ------------- | -------------------------------------------- |
| V             | Select                                       |
| A             | Arrow                                        |
| L             | Line                                         |
| R             | Rectangle                                    |
| O             | Ellipse                                      |
| T             | Text                                         |
| X             | Redact                                       |
| 1–7           | Pick a color                                 |
| Delete        | Delete the selected annotation               |
| ⌘C            | Copy                                         |
| ⌘S            | Save                                         |
| ⌘Z / ⇧⌘Z      | Undo / redo (Ctrl+Y also redoes on Windows)  |
| ⌘W            | Close the editor                             |
| Esc           | Dismiss the review, deselect or close        |

### Settings

- Change either capture shortcut, or restore the defaults.
- Turn sensitive info detection on or off. Changes apply to new screenshots. Manual redaction stays available.

### Privacy

Text recognition and sensitive info detection run on your device. OpenSnip doesn't upload your screenshots.
