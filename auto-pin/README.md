# auto-pin

Pin a new conversation or project task when its first message starts a turn. Both types are enabled by default. Change either switch in the plugin settings. No account, key or chat command is required.

- Only sessions executed on this computer are eligible. Existing chats and empty drafts stay untouched.
- Unpin a task at any time. Later messages leave it unpinned. Disabling or removing auto-pin keeps your current pins.
- Shared, plugin, automation, Orca, child and archived tasks are excluded. The plugin also skips companion tasks marked as routines, channels or collaborations.

## Only pin foreground sessions on this computer

This option is off by default. Turn it on to reduce accidental pins from background tasks. At the start of the first turn, auto-pin checks which session Cindy last reported in the foreground on this computer. It accepts a switch up to 500 ms after the turn starts to allow for a delayed notification. Opening the task later does not pin it.

Conversations you start remotely may be skipped if Cindy reports no local switch. Foreground activity cannot identify the sender. A forwarded message in a foreground session may still trigger a pin.

## Permissions and limits

The plugin runs in the background and listens for session and turn events. It uses history access for recent local session metadata and control access to pin matching tasks. With both task types off, it makes no session queries. With one type on, it still needs metadata to identify the task type. The foreground check uses events in memory and makes no extra requests. The plugin does not request chat contents, call a model or send data to external services.

When a turn arrives first, the plugin waits 500 ms for the creation event. If it is missing, as can happen with remote conversations, the plugin checks local metadata. The session must have been created since startup, within 10 seconds before the turn. The send time must be within 10 seconds of both timestamps, with one or two visible messages. The same filters still apply. A reported event gap cancels pending checks.

Missing or late metadata may cause a new task to be skipped. After a restart the plugin recovers recently pinned IDs and prior pin attempts from its local log to avoid duplicate requests.

## Local diagnostics

The plugin uses file access to keep the latest 500 records in events.jsonl in its private data directory. Filter by sessionId to compare event time (ts), receipt time (receivedAt) and log time (loggedAt), all in Unix milliseconds. Records also include the event name, reported drop count and outcome. No chat text, titles, paths or raw responses are logged. Logs stay on this device.

Search by session ID on the execution computer. The plugin records waiting-for-created while awaiting creation, matched for a normal pair, fallback-matched for a metadata match, pin-request-ok for a successful request and already-handled when skipping a repeat.
