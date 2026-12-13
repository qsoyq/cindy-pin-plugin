(() => {
  const sessions = new Map();
  const maxEntries = 512;
  const reversedEventWindow = 10_000;

  async function call(tool, args) {
    const result = await cindy.host.call('cindy_helper', tool, args);
    if (result?.isError) throw new Error(tool);
    const data = JSON.parse(result.content.find(block => block.type === 'text').text);
    if (data.ok !== true) throw new Error(tool);
    return data;
  }

  async function readSettings() {
    const response = await fetch('/kv');
    if (!response.ok) throw new Error('settings');
    return response.json();
  }

  async function inspect(id, entry) {
    for (const delay of [0, 250, 750]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (sessions.get(id) !== entry) return;
      const settings = await readSettings();
      if (sessions.get(id) !== entry || (settings.dialogue === false && settings.project === false)) return;
      const page = await call('list_sessions', {
        device: 'local', source: 'desktop', time_field: 'activity', order: 'desc', limit: 25
      });
      const row = page.sessions.find(item => item.id === id);
      if (!row) continue;
      if (row.source !== 'desktop' || row.status !== 'active' || row.pinned !== false ||
          row.hiddenAt || row.orcaRole || row.orcaRemoteLead || row.parentSessionId ||
          !['dialogue', 'project'].includes(row.workspaceKind)) return;
      if (Number.isFinite(Date.parse(row.userSendAt))) return row;
    }
  }

  async function pin(id, entry) {
    const row = await inspect(id, entry);
    if (!row || sessions.get(id) !== entry) return;
    // The user may have disabled this type while the metadata request was pending.
    const settings = await readSettings();
    if (sessions.get(id) !== entry || settings[row.workspaceKind] === false) return;
    await call('pin_sessions', { session_ids: [id] });
  }

  cindy.onHostMessage(async message => {
    if (message?.type !== 'event') return;
    // A lost event can belong to any session. Invalidate in-flight lookups too.
    if (message.dropped > 0) sessions.clear();
    const id = message.data?.sessionId;
    if (typeof id !== 'string' || !id || id.includes('::')) return;
    const name = message.name;
    if (name === 'did-session-archived') {
      sessions.delete(id);
      return;
    }
    if (name !== 'did-session-created' && name !== 'did-turn-start') return;
    const now = Date.now();
    const entry = sessions.get(id) ?? {};
    if (entry.handled) return;
    if (name === 'did-session-created') entry.created = true;
    else entry.turnAt ??= now;
    sessions.set(id, entry);
    if (sessions.size > maxEntries) sessions.delete(sessions.keys().next().value);
    if (!entry.created || entry.turnAt === undefined) return;
    // Consume even an expired pair so a later turn cannot become the first.
    entry.handled = true;
    if (now - entry.turnAt > reversedEventWindow) return;
    try {
      await pin(id, entry);
    } catch {
      console.warn('Auto Pin could not verify or pin a new conversation.');
    }
  });
})();
