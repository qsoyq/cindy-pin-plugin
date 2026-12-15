(() => {
  const sessions = new Map();
  const maxEntries = 512;
  const reversedEventWindow = 10_000;
  const foregroundGrace = 500;
  const creationGrace = 500;
  let fallbackSince = Date.now();
  let foregroundId;

  const processed = new Set();
  function remember(id) {
    processed.add(id);
    if (processed.size > maxEntries) processed.delete(processed.values().next().value);
  }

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
        // Recover recent decisions without creating a second store of session IDs.
        for (const line of history) {
          try {
            const { sessionId, outcome } = JSON.parse(line);
            if (typeof sessionId === 'string' && ['pin_sessions', 'pin-request-ok', 'already-pinned'].includes(outcome)) {
              remember(sessionId);
            }
          } catch { /* Ignore an incomplete record. */ }
        }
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

  function recentFirstTurn(row, turnAt) {
    const createdAt = Date.parse(row.createdAt);
    const sentAt = Date.parse(row.userSendAt);
    // The controller can timestamp the send slightly before the host creates the row.
    return createdAt >= fallbackSince && createdAt <= turnAt &&
      turnAt - createdAt <= reversedEventWindow &&
      Math.abs(sentAt - createdAt) <= reversedEventWindow &&
      Math.abs(sentAt - turnAt) <= reversedEventWindow &&
      Number.isInteger(row.messageCount) && row.messageCount >= 1 && row.messageCount <= 2;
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
      const range = entry.created ? { time_field: 'activity' } : {
        time_field: 'created', from: new Date(Math.max(fallbackSince, entry.turnAt - reversedEventWindow)).toISOString(),
        to: new Date(entry.turnAt + 1).toISOString()
      };
      const page = await call('list_sessions', { device: 'local', source: 'desktop', ...range, order: 'desc', limit: 25 });
      if (sessions.get(id) !== entry) return log('invalidated');
      const row = page.sessions.find(item => item.id === id);
      if (!row) {
        if (!entry.created) return log('outside-creation-window');
        log('session-not-found');
        continue;
      }
      if (row.pinned === true) remember(id);
      if (row.source !== 'desktop' || row.status !== 'active' || row.pinned !== false ||
          row.hiddenAt || row.orcaRole || row.orcaRemoteLead || row.parentSessionId ||
          row.createdBySession?.kind === 'session' || row.companion?.channel || row.companion?.routineId ||
          ['routine', 'channel', 'collab'].includes(row.companion?.role) ||
          !['dialogue', 'project'].includes(row.workspaceKind)) return log(row.pinned ? 'already-pinned' : 'ineligible');
      if (Number.isFinite(Date.parse(row.userSendAt))) {
        if (!entry.created && !recentFirstTurn(row, entry.turnAt)) return log('not-first-turn');
        return row;
      }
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
    if (processed.has(id)) return log('already-handled');
    if (!entry.created) {
      if (Date.now() - entry.turnAt > reversedEventWindow) return log('fallback-expired');
      log('fallback-matched');
    }
    entry.handled = true;
    remember(id);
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
      fallbackSince = Date.now();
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
    let entry = sessions.get(id) ?? {};
    if (entry.handled || processed.has(id)) return log('already-handled');
    if (name === 'did-session-created') {
      // Replace the entry to invalidate any fallback timer or read already in flight.
      entry = { ...entry, created: true };
    } else {
      if (entry.turnAt !== undefined) return log('duplicate-turn');
      entry.turnAt = now;
      entry.foreground = foregroundId === id;
    }
    sessions.set(id, entry);
    if (sessions.size > maxEntries) sessions.delete(sessions.keys().next().value);
    if (entry.turnAt === undefined) return log('waiting-for-turn');
    if (!entry.created) {
      log('waiting-for-created');
      if (event.ts === null || event.dropped || now < fallbackSince || now > event.receivedAt) return;
      await new Promise(resolve => setTimeout(resolve, creationGrace));
      if (sessions.get(id) !== entry || processed.has(id)) return log('fallback-cancelled');
      if (Date.now() - now > reversedEventWindow) return log('fallback-expired');
      log('fallback-check');
    } else {
      // Consume even an expired pair so a later turn cannot become the first.
      entry.handled = true;
      if (now - entry.turnAt > reversedEventWindow) return log('pair-expired');
      log('matched');
    }
    try {
      await pin(id, entry, log);
    } catch {
      log('request-failed');
      console.warn('auto-pin could not verify or pin a new conversation.');
    }
  });
})();
