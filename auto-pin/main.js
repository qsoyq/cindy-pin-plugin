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

  const regular = ['dialogue', 'project'];
  const background = ['subtask', 'automation', 'worker', 'routine', 'plugin'];
  const enabled = (settings, key) => regular.includes(key)
    ? settings[key] !== false : background.includes(key) && settings[key] === true;
  const anyBackground = settings => background.some(key => enabled(settings, key));
  const localId = id => typeof id === 'string' && id.length > 0 && !id.includes('::');

  // List results can omit createdBySession, including for cross-device dispatch.
  // Only the first input establishes origin. Never inspect or persist its body.
  async function firstOrigin(id) {
    const page = await call('get_chat_history', {
      session_ids: [id], roles: ['user'], order: 'asc', limit: 1
    });
    const first = page.messages?.[0];
    if (first?.sessionId !== id || first.role !== 'user') return null;
    const origin = first.agentMeta?.origin;
    return { kind: origin?.kind, sender: origin?.senderSessionId };
  }

  // Share the same parent's origin between sibling tasks without caching message bodies.
  const parents = new Map();
  async function parentOrigin(id) {
    const cached = parents.get(id);
    if (cached && Date.now() - cached.at <= reversedEventWindow) return cached.value;
    const value = firstOrigin(id);
    parents.set(id, { at: Date.now(), value });
    if (parents.size > maxEntries) parents.delete(parents.keys().next().value);
    try {
      const origin = await value;
      if (!origin) parents.delete(id);
      return origin;
    } catch (error) {
      parents.delete(id);
      throw error;
    }
  }

  async function dispatchType(parent, settings) {
    if (settings.subtask !== true && settings.automation !== true) return null;
    const seen = new Set();
    while (typeof parent === 'string' && parent && !seen.has(parent) && seen.size < 8) {
      seen.add(parent);
      const origin = await parentOrigin(parent);
      if (!origin) return null;
      if (origin.kind === 'scheduler') return 'automation';
      if (origin.kind !== 'session') return 'subtask';
      const device = parent.includes('::') ? parent.split('::')[0] : null;
      parent = device && localId(origin.sender) ? device + '::' + origin.sender : origin.sender;
    }
    return null;
  }

  function eligible(row) {
    return localId(row.id) && row.status === 'active' && row.pinned === false && !row.hiddenAt &&
      regular.includes(row.workspaceKind) && ['desktop', 'scheduler', 'plugin', 'plugin-page', 'bot'].includes(row.source) &&
      !row.companion?.channel && !['channel', 'collab', 'group'].includes(row.companion?.role);
  }

  async function classify(row, settings) {
    if (row.orcaRole === 'worker') return 'worker';
    if (row.orcaRole || row.orcaRemoteLead) return null;
    if (row.companion?.role === 'routine' || row.companion?.routineId) return 'routine';
    if (row.source === 'scheduler') return 'automation';
    if (row.source === 'plugin' || row.source === 'plugin-page') return 'plugin';
    if (row.source !== 'desktop') return null;
    const creator = row.createdBySession;
    if (creator?.kind === 'session' || row.parentSessionId) {
      let parent = creator?.sessionId || row.parentSessionId;
      if (creator?.deviceId && localId(parent)) parent = creator.deviceId + '::' + parent;
      return dispatchType(parent, settings);
    }
    if (Number.isFinite(Date.parse(row.userSendAt))) return row.workspaceKind;
    if (settings.subtask !== true && settings.automation !== true) return null;
    const origin = await firstOrigin(row.id);
    if (origin?.kind === 'session' && origin.sender) return dispatchType(origin.sender, settings);
    if (origin?.kind === 'scheduler') return 'automation';
    return null;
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
      if (settings.dialogue === false && settings.project === false && !anyBackground(settings)) return log('disabled');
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
      const page = await call('list_sessions', {
        device: 'local', ...(anyBackground(settings) ? {} : { source: 'desktop' }), ...range, order: 'desc', limit: 25
      });
      if (sessions.get(id) !== entry) return log('invalidated');
      const row = page.sessions.find(item => item.id === id);
      if (!row) {
        if (!entry.created) return log('outside-creation-window');
        log('session-not-found');
        continue;
      }
      if (row.pinned === true) remember(id);
      if (!eligible(row)) return log(row.pinned ? 'already-pinned' : 'ineligible');
      const type = await classify(row, settings);
      if (type) {
        if (!entry.created && regular.includes(type) && !recentFirstTurn(row, entry.turnAt)) return log('not-first-turn');
        if (!entry.created && background.includes(type)) {
          const created = Date.parse(row.createdAt);
          if (!(created >= fallbackSince && created <= entry.turnAt && entry.turnAt - created <= reversedEventWindow &&
              row.messageCount > 0)) return log('not-first-turn');
        }
        return { row, type };
      }
      if (row.source !== 'desktop' || row.orcaRole || row.orcaRemoteLead || row.createdBySession || row.parentSessionId) {
        return log('ineligible');
      }
      log('missing-user-send-time');
    }
  }

  async function pin(id, entry, log) {
    const match = await inspect(id, entry, log);
    if (match && sessions.get(id) === entry) await commitPin(match.row, match.type, entry, log, generation);
  }

  async function commitPin(row, type, entry, log, epoch) {
    const id = row.id;
    const settings = await readSettings();
    if (epoch !== generation || (entry ? sessions.get(id) !== entry : cancelled.has(id))) return log('invalidated');
    if (!enabled(settings, type)) return log('type-disabled');
    if (settings.foregroundOnly === true && !entry?.foreground) return log('not-foreground');
    if (background.includes(type)) {
      const since = Math.max(settings.enabledAt?.[type] || 0, settings.enabledAt?.background || 0);
      if (since && !(Date.parse(row.createdAt) >= since)) return log('before-enabled');
      if (!entry && Date.now() - Date.parse(row.createdAt) > reversedEventWindow) return log('fallback-expired');
    }
    if (processed.has(id)) return log('already-handled');
    if (entry && !entry.created) {
      if (Date.now() - entry.turnAt > reversedEventWindow) return log('fallback-expired');
      log('fallback-matched');
    }
    if (entry) entry.handled = true;
    remember(id);
    log('pin_sessions');
    await call('pin_sessions', { session_ids: [id] });
    log('pin-request-ok');
  }

  // Worker, scheduler and companion sessions may never emit session/turn events.
  // Overlap two ticks for delayed first messages, with one scan in flight at a time.
  const cancelled = new Set();
  let scanning = false;
  let generation = 0;
  async function scan() {
    if (scanning) return;
    scanning = true;
    cancelled.clear();
    const epoch = generation;
    const now = Date.now();
    try {
      const settings = await readSettings();
      if (!anyBackground(settings) || settings.foregroundOnly === true) return;
      const from = Math.max(fallbackSince, now - reversedEventWindow);
      let cursor;
      do {
        const page = await call('list_sessions', {
          device: 'local', time_field: 'created', order: 'asc', limit: 100,
          from: new Date(from).toISOString(), to: new Date(now + 1).toISOString(),
          ...(cursor ? { cursor } : {})
        });
        for (const row of page.sessions) {
          if (generation !== epoch || Date.now() - now > reversedEventWindow) return;
          const id = row.id;
          const created = Date.parse(row.createdAt);
          if (!(created >= from && created <= now) || !localId(id) || processed.has(id)) continue;
          if (row.pinned === true) remember(id);
          if (!eligible(row) || !(row.messageCount > 0)) continue;
          const log = outcome => record({ name: 'background-check', sessionId: id, ts: now }, outcome);
          try {
            const type = await classify(row, settings);
            if (!background.includes(type) || !enabled(settings, type)) continue;
            await commitPin(row, type, null, log, epoch);
          } catch { log('request-failed'); }
        }
        if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor) break;
        cursor = page.nextCursor;
      } while (epoch === generation && Date.now() - now <= reversedEventWindow);
    } catch {
      console.warn('auto-pin could not check new background tasks.');
    } finally { scanning = false; }
  }
  setInterval(scan, 5000);

  cindy.onHostMessage(async message => {
    if (message?.type !== 'event') return;
    // A lost event can belong to any session. Invalidate in-flight lookups too.
    if (message.dropped > 0) {
      generation++;
      sessions.clear();
      parents.clear();
      foregroundId = undefined;
      fallbackSince = Date.now();
    }
    const id = message.data?.sessionId;
    const name = message.name;
    const local = localId(id);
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
      if (scanning) cancelled.add(id);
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
