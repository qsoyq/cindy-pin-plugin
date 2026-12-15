(() => {
  const sessions = new Map();
  const maxEntries = 512;
  const reversedEventWindow = 10_000;
  const foregroundGrace = 500;
  let foregroundId;

  const limit = 500;
  const file = { type: 'fs-request', root: 'data', path: 'events.jsonl' };
  let history;
  let pending = [];
  let writing = false;

  // Only one writer. Coalesce bursts without delaying event matching or pinning.
  async function flush() {
    writing = true;
    try {
      if (!history) {
        const previous = await cindy.send({ ...file, op: 'read' });
        if (!previous.ok && previous.errorCode !== 'NOT_FOUND') throw new Error();
        history = (previous.content || '').split('\n').filter(Boolean).slice(-limit);
      }
      while (pending.length) {
        history = history.concat(pending).slice(-limit);
        pending = [];
        const result = await cindy.send({ ...file, op: 'write', content: history.join('\n') + '\n' });
        if (!result.ok) throw new Error();
      }
    } catch {
      console.warn('auto-pin could not persist diagnostics.');
    } finally {
      writing = false;
    }
  }

  function record(event, outcome) {
    pending.push(JSON.stringify({ ...event, outcome, loggedAt: Date.now() }));
    if (pending.length > limit) pending.shift();
    if (!writing) void flush();
  }

  record({ name: 'plugin-start', sessionId: null, ts: Date.now() }, 'ready');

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

  async function inspect(id, entry, log) {
    for (const delay of [0, 250, 750]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (sessions.get(id) !== entry) return log('invalidated');
      const settings = await readSettings();
      if (sessions.get(id) !== entry) return log('invalidated');
      if (settings.dialogue === false && settings.project === false) return log('disabled');
      if (settings.foregroundOnly === true && !entry.foreground) {
        // The UI switch may arrive just after the turn starts. Never poll for focus.
        const remaining = entry.turnAt + foregroundGrace - Date.now();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(remaining, foregroundGrace)));
        if (sessions.get(id) !== entry) return log('invalidated');
        if (!entry.foreground) return log('not-foreground');
      }
      log('list_sessions');
      const page = await call('list_sessions', {
        device: 'local', source: 'desktop', time_field: 'activity', order: 'desc', limit: 25
      });
      const row = page.sessions.find(item => item.id === id);
      if (!row) {
        log('session-not-found');
        continue;
      }
      if (row.source !== 'desktop' || row.status !== 'active' || row.pinned !== false ||
          row.hiddenAt || row.orcaRole || row.orcaRemoteLead || row.parentSessionId ||
          row.createdBySession?.kind === 'session' || row.companion?.channel || row.companion?.routineId ||
          ['routine', 'channel', 'collab'].includes(row.companion?.role) ||
          !['dialogue', 'project'].includes(row.workspaceKind)) return log(row.pinned ? 'already-pinned' : 'ineligible');
      if (Number.isFinite(Date.parse(row.userSendAt))) return row;
      log('missing-user-send-time');
    }
  }

  async function pin(id, entry, log) {
    const row = await inspect(id, entry, log);
    if (!row) return;
    if (sessions.get(id) !== entry) return log('invalidated');
    // The user may have changed the filters during the metadata request.
    const settings = await readSettings();
    if (sessions.get(id) !== entry) return log('invalidated');
    if (settings[row.workspaceKind] === false) return log('type-disabled');
    if (settings.foregroundOnly === true && !entry.foreground) return log('not-foreground');
    log('pin_sessions');
    await call('pin_sessions', { session_ids: [id] });
    log('pin-request-ok');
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
    const event = {
      name, sessionId: typeof id === 'string' ? id : null,
      ts: Number.isFinite(message.ts) ? message.ts : null, receivedAt: Date.now(),
      dropped: Number.isFinite(message.dropped) ? message.dropped : 0
    };
    const log = outcome => record(event, outcome);
    if (name === 'did-session-switched') {
      log('switched');
      foregroundId = local ? id : undefined;
      const entry = sessions.get(foregroundId);
      if (entry?.turnAt !== undefined && now >= entry.turnAt && now - entry.turnAt <= foregroundGrace) {
        entry.foreground = true;
      }
      return;
    }
    if (!local) return log(id ? 'remote-id' : 'missing-id');
    if (name === 'did-session-archived') {
      if (foregroundId === id) foregroundId = undefined;
      sessions.delete(id);
      log('archived');
      return;
    }
    if (name !== 'did-session-created' && name !== 'did-turn-start') return log('observed');
    const entry = sessions.get(id) ?? {};
    if (entry.handled) return log('already-handled');
    if (name === 'did-session-created') entry.created = true;
    else if (entry.turnAt === undefined) {
      entry.turnAt = now;
      entry.foreground = foregroundId === id;
    }
    sessions.set(id, entry);
    if (sessions.size > maxEntries) sessions.delete(sessions.keys().next().value);
    if (!entry.created) return log('waiting-for-created');
    if (entry.turnAt === undefined) return log('waiting-for-turn');
    // Consume even an expired pair so a later turn cannot become the first.
    entry.handled = true;
    if (now - entry.turnAt > reversedEventWindow) return log('pair-expired');
    log('matched');
    try {
      await pin(id, entry, log);
    } catch {
      log('request-failed');
      console.warn('auto-pin could not verify or pin a new conversation.');
    }
  });
})();
