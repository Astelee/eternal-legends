# Capturing the official Hot Events roster

The official server sends the visible Hot Events roster in decoded client protocol **4475** (`U_C_SUM_ACTIVE_TEMP`). The local game server cannot read another browser tab's socket, so this capture must run inside the official game's client frame.

## Capture steps

1. Open the official client and its Hot Events panel.
2. Open browser DevTools and select the game iframe in the Console execution-context menu if the game is embedded.
3. Paste and run [`../tools/capture_official_hot_events.js`](../tools/capture_official_hot_events.js) in the Console. It only observes decoded protocol 4475 and does not send requests or change official account data.
4. Reopen/visit the Hot Events categories you want included (regular, new-server, Wonderland, returning-player). The capture only sees packets received after the snippet is installed. If the client does not request a category again, reconnect to the official client and rerun the snippet before opening the panel.
5. Check the Console with `window.__officialHotEventCapture.status()`. When rows have arrived, run `window.__officialHotEventCapture.download()` to save a JSON file.
6. Provide that downloaded JSON file in this project. It contains only the generic roster packet, not the per-character progress/claim packet 4476.

The file preserves each decoded 4475 payload as received, including event IDs/types, dates, titles, package rows, rewards, and condition templates where the official client exposes them. Once captured, the roster can be compared with the local release assets and wired into the local server's feed. A screenshot alone cannot supply those server-fed fields.
