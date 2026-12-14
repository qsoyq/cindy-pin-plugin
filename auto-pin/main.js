(() => {
  const sessions = new Map();
  const maxEntries = 512;
  const reversedEventWindow = 10_000;
  const foregroundGrace = 500;
  let foregroundId;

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
      if (settings.foregroundOnly === true && !entry.foreground) {
        // The UI switch may arrive just after the turn starts. Never poll for focus.
        const remaining = entry.turnAt + foregroundGrace - Date.now();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(remaining, foregroundGrace)));
        if (sessions.get(id) !== entry || !entry.foreground) return;
      }
      const page = await call('list_sessions', {
        device: 'local', source: 'desktop', time_field: 'activity', order: 'desc', limit: 25
      });
      const row = page.sessions.find(item => item.id === id);
      if (!row) continue;
      if (row.source !== 'desktop' || row.status !== 'active' || row.pinned !== false ||
          row.hiddenAt || row.orcaRole || row.orcaRemoteLead || row.parentSessionId ||
          row.createdBySession?.kind === 'session' || row.companion?.channel || row.companion?.routineId ||
          ['routine', 'channel', 'collab'].includes(row.companion?.role) ||
          !['dialogue', 'project'].includes(row.workspaceKind)) return;
      if (Number.isFinite(Date.parse(row.userSendAt))) return row;
    }
  }

  async function pin(id, entry) {
    const row = await inspect(id, entry);
    if (!row || sessions.get(id) !== entry) return;
    // The user may have changed the filters during the metadata request.
    const settings = await readSettings();
    if (sessions.get(id) !== entry || settings[row.workspaceKind] === false ||
        (settings.foregroundOnly === true && !entry.foreground)) return;
    await call('pin_sessions', { session_ids: [id] });
  }

  cindy.onHostMessage(async message => {
    if (message?.type !== 'event') return;
    // A lost event can belong to any session. Invalidate in-flight lookups too.
    if (message.dropped > 0) {
      sessions.clear();
      foregroundId = undefined;
    }
    const id = message.data?.sessionId;
    const name = message.name;
    const local = typeof id === 'string' && id && !id.includes('::');
    const now = Number.isFinite(message.ts) ? message.ts : Date.now();
    if (name === 'did-session-switched') {
      foregroundId = local ? id : undefined;
      const entry = sessions.get(foregroundId);
      if (entry?.turnAt !== undefined && now >= entry.turnAt && now - entry.turnAt <= foregroundGrace) {
        entry.foreground = true;
      }
      return;
    }
    if (!local) return;
    if (name === 'did-session-archived') {
      if (foregroundId === id) foregroundId = undefined;
      sessions.delete(id);
      return;
    }
    if (name !== 'did-session-created' && name !== 'did-turn-start') return;
    const entry = sessions.get(id) ?? {};
    if (entry.handled) return;
    if (name === 'did-session-created') entry.created = true;
    else if (entry.turnAt === undefined) {
      entry.turnAt = now;
      entry.foreground = foregroundId === id;
    }
    sessions.set(id, entry);
    if (sessions.size > maxEntries) sessions.delete(sessions.keys().next().value);
    if (!entry.created || entry.turnAt === undefined) return;
    // Consume even an expired pair so a later turn cannot become the first.
    entry.handled = true;
    if (now - entry.turnAt > reversedEventWindow) return;
    try {
      await pin(id, entry);
    } catch {
      console.warn('auto-pin could not verify or pin a new conversation.');
    }
  });
})();
