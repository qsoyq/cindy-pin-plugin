# auto-pin

Pin new tasks in the Cindy sidebar. No account, key or chat command is required. Only tasks executed on this computer are pinned. For cross-device dispatch, enable the plugin and the corresponding switch on the computer running the child task.

## Settings

- New conversations and new project tasks are on by default. The first message triggers pinning. Existing tasks and empty drafts stay untouched.
- The five background switches are off by default. Each works independently of the regular task switches.
  - Subtasks dispatched by a main task include local, cross-device and nested dispatches.
  - Automation tasks include scheduled runs and their descendants.
  - Orca Worker tasks exclude Leads.
  - Companion routines require a routine marker.
  - Plugin-created tasks include tasks from plugin pages.
- Only pin foreground sessions on this computer is off by default. It applies to every type. When enabled, the first turn needs a local foreground event, allowing 500 ms for a late switch. Background checks stop and remotely started tasks may be skipped. Opening a task later does not pin it.

Shared, hidden, archived, channel and group tasks are excluded. Later messages leave manually unpinned tasks unpinned. Disabling or removing auto-pin keeps current pins.

## Permissions and limits

The resident plugin listens for session and turn events. It uses history access to identify tasks and control access to pin matches. If the creation event is missing, a regular task must have been created since startup, with creation, send and first turn times within 10 seconds of each other and one or two visible messages. Reported event loss cancels pending checks.

Some background tasks do not emit session events. With any background type enabled and foreground-only mode off, the plugin checks every 5 seconds for local tasks created in the last 10 seconds with at least one message. They must have been created since startup and since enabling the applicable switch. Delays, sleep or missing metadata may cause missed pins.

Only the subtask and automation options may use get_chat_history to request the first user input of a task or its ancestors. When dispatch markers and the user send time are missing, the first input identifies a dispatch. To distinguish automation, the plugin follows up to 8 ancestors, possibly on authorized computers on the same account. The API includes message text. The plugin uses structured origin fields and never analyzes or stores the body. Unresolved dispatch chains are skipped. The plugin does not call a model or send data to third-party services.

## Local diagnostics

The plugin uses file access to keep the latest 500 records in events.jsonl in its private data directory. Filter by sessionId to compare event time (ts), receipt time (receivedAt) and log time (loggedAt), all in Unix milliseconds. Records also include the event name, reported drop count and outcome. No chat text, titles, paths or raw responses are logged. Logs stay on this device.

Search by session ID on the execution computer. The plugin records waiting-for-created while awaiting creation, matched for a normal pair, fallback-matched for a metadata match, pin-request-ok for a successful request and already-handled when skipping a repeat.
