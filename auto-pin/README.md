# Auto Pin

Pin a new conversation or project task when its first message starts a turn. Both types are enabled by default. Change either switch in the plugin settings. No account, key or chat command is required.

- Only local sessions whose creation and turn start were observed while enabled are eligible. Existing chats and empty drafts stay untouched.
- Unpin a task at any time. Later messages leave it unpinned. Disabling or removing Auto Pin keeps your current pins.
- Shared, plugin, automation, Orca, child and archived tasks are excluded by event and metadata filters.

## Permissions and limits

The plugin runs in the background and listens for session and turn events. It uses history access for recent local session metadata and control access to pin matching tasks. It does not request chat contents, call a model or send data to external services.

Cindy does not expose a definitive creator identity. Auto Pin checks the desktop source, user send time and turn events. Forwarded inputs can look like manual sends. A missing event, a plugin restart or unavailable metadata can cause a conversation to be skipped.
