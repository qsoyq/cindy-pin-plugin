# auto-pin

Pin a new conversation or project task when its first message starts a turn. Both types are enabled by default. Change either switch in the plugin settings. No account, key or chat command is required.

- Only local sessions whose creation and turn start were observed while enabled are eligible. Existing chats and empty drafts stay untouched.
- Unpin a task at any time. Later messages leave it unpinned. Disabling or removing auto-pin keeps your current pins.
- Shared, plugin, automation, Orca, child and archived tasks are excluded. The plugin also skips companion tasks marked as routines, channels or collaborations.

## Only pin foreground sessions on this computer

This option is off by default. Turn it on to reduce accidental pins from background tasks. At the start of the first turn, auto-pin checks which session Cindy last reported in the foreground on this computer. It accepts a switch up to 500 ms after the turn starts to allow for a delayed notification. Opening the task later does not pin it.

Conversations you start remotely may be skipped if Cindy reports no local switch. Foreground activity cannot identify the sender. A forwarded message in a foreground session may still trigger a pin.

## Permissions and limits

The plugin runs in the background and listens for session and turn events. It uses history access for recent local session metadata and control access to pin matching tasks. With both task types off, it makes no session queries. With one type on, it still needs metadata to identify the task type. The foreground check uses events in memory and makes no extra requests. The plugin does not request chat contents, call a model or send data to external services.

If the first turn arrives before the creation event, auto-pin waits up to 10 seconds for the pair. After that, it skips the session, including later turns. When Cindy reports lost events, the plugin clears pending matches and cancels any pin requests it has yet to send.

The plugin checks the desktop source, user send time and turn events. A missing event, a plugin restart or unavailable metadata can cause a conversation to be skipped.

## Local diagnostics

The plugin uses file access to keep the latest 500 records in events.jsonl in its private data directory. Filter by sessionId to compare event time (ts), receipt time (receivedAt) and log time (loggedAt), all in Unix milliseconds. Records also include the event name, reported drop count and outcome. No chat text, titles, paths or raw responses are logged. Logs stay on this device.

After waiting-for-created or waiting-for-turn, look for matched to confirm both events arrived. A remote-id belongs to another computer. Check the execution computer’s log when investigating remote tasks. Logging failures do not block pinning.
