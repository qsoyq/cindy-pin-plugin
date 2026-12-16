const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = readFileSync(require.resolve('../auto-pin/main.js'), 'utf8');
const created = 'did-session-created';
const started = 'did-turn-start';
const archived = 'did-session-archived';
const switched = 'did-session-switched';
const row = (id, fields = {}) => ({
  id, source: 'desktop', status: 'active', pinned: false, workspaceKind: 'dialogue',
  userSendAt: '2026-12-13T00:00:00Z', ...fields
});
const result = data => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true, ...data }) }] });

function boot({ rows = [row('a')], settings = {}, list, write, preferences, send, onDelay, origins = {} } = {}) {
  let receive, tick;
  const history = [];
  let time = 100_000;
  const reads = [];
  const writes = [];
  const warnings = [];
  const calls = [];
  const cindy = {
    send: send ?? (async () => ({ ok: true })),
    onHostMessage(handler) { receive = handler; },
    host: {
      async call(server, name, args) {
        calls.push(name);
        assert.equal(server, 'cindy_helper');
        if (name === 'list_sessions') {
          reads.push({ ...args });
          return list ? list(reads.length) : result({ sessions: rows });
        }
        if (name === 'get_chat_history') {
          history.push(JSON.parse(JSON.stringify(args)));
          const id = args.session_ids[0];
          return result({ messages: Object.hasOwn(origins, id) ? [{ sessionId: id, role: 'user',
            content: 'private body', agentMeta: { origin: origins[id] } }] : [] });
        }
        assert.equal(name, 'pin_sessions');
        writes.push(JSON.parse(JSON.stringify(args)));
        return write ? write() : result({ count: 1 });
      }
    }
  };
  vm.runInNewContext(source, {
    cindy,
    Date: class extends Date { static now() { return time; } },
    console: { warn: text => warnings.push(text) },
    setInterval(callback, delay) { assert.equal(delay, 5000); tick = callback; },
    setTimeout: (callback, delay) => {
      onDelay?.(delay);
      queueMicrotask(callback);
    },
    fetch: async path => {
      calls.push(path);
      assert.equal(path, '/kv');
      return preferences ? preferences() : { ok: true, json: async () => settings };
    }
  });
  const emit = (name, sessionId = 'a', extra = {}) => receive({ type: 'event', name, data: { sessionId }, ...extra });
  async function first(id) { await emit(created, id); await emit(started, id); }
  return { receive, emit, first, tick, history, reads, writes, warnings, calls, advance: ms => { time += ms; } };
}

test('new dialogue and project only pin their own local IDs, even with concurrent traffic', async () => {
  const h = boot({ rows: [row('other'), row('a'), row('b', { workspaceKind: 'project' })] });
  await Promise.all([h.first('a'), h.first('b')]);
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }, { session_ids: ['b'] }]);
  assert.deepEqual(h.reads[0], { device: 'local', source: 'desktop', time_field: 'activity', order: 'desc', limit: 25 });
  assert.deepEqual(h.warnings, []);
});

test('old chat, empty draft, unrelated events, remote IDs and archive do not trigger history reads', async () => {
  const h = boot();
  await h.emit(started, 'old');
  await h.emit(created, 'draft');
  await h.emit('did-session-switched', 'old');
  await h.receive({ type: 'tool-call', name: created, data: { sessionId: 'old' } });
  await h.first('other::a');
  await h.emit(created);
  await h.emit(archived);
  await h.emit(started);
  assert.deepEqual([h.reads, h.writes], [[], []]);
});

test('foreground filtering is opt-in and adds no requests to either success path', async () => {
  for (const settings of [{}, { foregroundOnly: false }, { foregroundOnly: true }]) {
    const h = boot({ settings });
    if (settings.foregroundOnly) await h.emit(switched);
    assert.deepEqual(h.calls, []);
    await h.first();
    assert.deepEqual(h.calls, ['/kv', 'list_sessions', '/kv', 'pin_sessions']);
    assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
  }
});

test('a background desktop task never queries sessions or pins on later focus', async () => {
  const h = boot({ settings: { foregroundOnly: true } });
  await h.emit(created);
  await h.emit(switched, 'other');
  await h.emit(started);
  h.advance(5000);
  await h.emit(switched);
  await h.emit(started);
  assert.deepEqual(h.calls, ['/kv']);
});

test('a burst of background starts only queries and pins the foreground session', async () => {
  const background = Array.from({ length: 20 }, (_, i) => 'other-' + i);
  const h = boot({ settings: { foregroundOnly: true }, rows: [row('a'), ...background.map(id => row(id))] });
  await h.emit(switched, 'a');
  await Promise.all(['a', ...background].map(id => h.first(id)));
  assert.deepEqual(h.calls.filter(name => name !== '/kv'), ['list_sessions', 'pin_sessions']);
  assert.equal(h.calls.filter(name => name === '/kv').length, background.length + 2);
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
  assert.deepEqual(h.warnings, []);
});

test('only a switch within 500 ms can confirm a turn without polling', async () => {
  for (const lag of [500, 501]) {
    const delays = [];
    const h = boot({ settings: { foregroundOnly: true }, onDelay: delay => {
      delays.push(delay);
      h.advance(lag);
      h.emit(switched);
    } });
    await h.first();
    assert.deepEqual(delays, [500]);
    assert.deepEqual(h.calls, lag === 500 ? ['/kv', 'list_sessions', '/kv', 'pin_sessions'] : ['/kv']);
  }
});

test('buffered events use host timestamps so a later visit does not count as focus', async () => {
  const h = boot({ settings: { foregroundOnly: true } });
  await h.emit(started, 'a', { ts: 98_000 });
  await h.emit(switched, 'a', { ts: 99_000 });
  await h.emit(created, 'a', { ts: 99_100 });
  assert.deepEqual(h.calls, ['/kv']);
});

test('a delayed creation cannot turn a later visit into first-turn focus', async () => {
  const h = boot({ settings: { foregroundOnly: true } });
  await h.emit(started);
  h.advance(2000);
  await h.emit(switched);
  await h.emit(created);
  assert.deepEqual(h.calls, ['/kv']);
});

test('first-turn focus survives a tab change and reversed creation for project tasks', async () => {
  const h = boot({ settings: { foregroundOnly: true }, rows: [row('a', { workspaceKind: 'project' })] });
  await h.emit(switched);
  await h.emit(started);
  await h.emit(switched, 'other');
  await h.emit(created);
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});

test('switching away, archiving and event loss invalidate stale foreground evidence', async () => {
  for (const event of [switched, archived, 'did-turn-end']) {
    const h = boot({ settings: { foregroundOnly: true } });
    await h.emit(switched);
    if (event === switched) await h.emit(switched, 'other');
    else if (event === archived) await h.emit(archived);
    else await h.emit(event, 'other', { dropped: 1 });
    await h.first();
    assert.deepEqual(h.calls, ['/kv']);
  }
});

test('losing events during the local wait cancels the pending match', async () => {
  const h = boot({ settings: { foregroundOnly: true }, onDelay: () => h.emit(switched, 'a', { dropped: 1 }) });
  await h.first();
  assert.deepEqual(h.calls, ['/kv']);
});

test('enabling the foreground filter during lookup prevents a background write', async () => {
  const settings = {};
  const h = boot({ settings, list: () => {
    settings.foregroundOnly = true;
    return result({ sessions: [row('a')] });
  } });
  await h.first();
  assert.deepEqual(h.calls, ['/kv', 'list_sessions', '/kv']);
});

test('out-of-order events work up to and including ten seconds only', async () => {
  const h = boot({ rows: [row('a'), row('b')] });
  await h.emit(started);
  await h.emit(started, 'b');
  h.advance(10000);
  await h.emit(created);
  h.advance(1);
  await h.emit(created, 'b');
  h.advance(300000);
  await h.emit(started, 'b');
  await h.first('b');
  assert.equal(h.reads.length, 1);
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});

test('a draft can wait longer than ten seconds for its first turn', async () => {
  const h = boot();
  await h.emit(created);
  h.advance(300000);
  await h.emit(started);
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});

test('another turn cannot extend the window for a late creation event', async () => {
  const h = boot();
  await h.emit(started);
  h.advance(10001);
  await h.emit(started);
  await h.emit(created);
  assert.deepEqual([h.reads, h.writes], [[], []]);
});

test('a gap discards both kinds of pending events, then accepts fresh pairs', async () => {
  const h = boot({ rows: [row('a'), row('b'), row('c')] });
  await h.emit(created);
  await h.emit(started, 'b');
  await h.emit(created, 'c', { dropped: 2 });
  await h.emit(started);
  await h.emit(created, 'b');
  await h.emit(started, 'c', { dropped: 0 });
  assert.equal(h.reads.length, 1);
  assert.deepEqual(h.writes, [{ session_ids: ['c'] }]);
});

test('a drop on the next turn or an unrelated event invalidates pending creations', async () => {
  const h = boot({ rows: [row('a'), row('b')] });
  await h.emit(created);
  await h.emit(started, 'a', { dropped: 1 });
  await h.emit(created, 'b');
  await h.receive({ type: 'event', name: 'did-turn-end', dropped: 1 });
  await h.emit(started, 'b');
  assert.deepEqual([h.reads, h.writes], [[], []]);
});

test('duplicates, subsequent turns after unpin and a restart never cause a repeat write', async () => {
  const h = boot();
  await h.emit(created);
  await Promise.all([h.emit(started), h.emit(started), h.emit(created)]);
  await h.emit(started);
  await h.first();
  assert.equal(h.reads.length, 1);
  assert.equal(h.writes.length, 1);
  const restarted = boot();
  await restarted.emit(started);
  assert.equal(restarted.writes.length, 0);
});

test('skips ineligible sources, participants and ambiguous metadata', async t => {
  for (const fields of [
    { source: 'shared' }, { source: 'plugin' }, { source: 'scheduler' }, { source: 'bot' },
    { status: 'archived' }, { status: 'deleted' }, { hiddenAt: 'yesterday' },
    { orcaRole: 'worker' }, { orcaRole: 'lead' }, { orcaRemoteLead: true },
    { createdBySession: { kind: 'session', sessionId: 'dispatcher' } },
    { companion: { role: 'routine' } }, { companion: { role: 'channel' } },
    { companion: { role: 'collab' } }, { companion: { channel: 'slack' } },
    { companion: { routineId: 'daily' } },
    { parentSessionId: 'parent' }, { workspaceKind: 'unknown' }, { pinned: true },
    { pinned: undefined }, { userSendAt: undefined }, { userSendAt: 'invalid' }
  ]) {
    const [key, value] = Object.entries(fields)[0];
    await t.test(key + '=' + JSON.stringify(value), async () => {
      const h = boot({ rows: [row('a', fields)] });
      await h.first();
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.warnings, []);
    });
  }
});

test('a companion without routine, collaboration or channel markers stays eligible', async () => {
  const h = boot({ rows: [row('a', { companion: { id: 'helper', role: 'thread' } })] });
  await h.first();
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});

test('reads both type switches at the time of use, including changes while running', async () => {
  const settings = { dialogue: false };
  const h = boot({ settings, rows: [row('a'), row('b', { workspaceKind: 'project' }), row('c')] });
  await h.first();
  Object.assign(settings, { dialogue: true, project: false });
  await h.first('b');
  await h.first('c');
  await h.emit(started);
  assert.deepEqual(h.writes, [{ session_ids: ['c'] }]);
});

test('both type switches off skips history and enabling later never backfills', async () => {
  const settings = { dialogue: false, project: false };
  const h = boot({ settings, rows: [row('a'), row('b', { workspaceKind: 'project' })] });
  await h.first();
  assert.deepEqual([h.reads, h.writes], [[], []]);
  settings.project = true;
  await h.emit(started);
  await h.first('b');
  assert.equal(h.reads.length, 1);
  assert.deepEqual(h.writes, [{ session_ids: ['b'] }]);
});

test('disabling while inspecting stops writes and further history lookups', async () => {
  for (const rows of [[], [row('a')]]) {
    const settings = { project: false };
    const h = boot({ settings, list: () => {
      settings.dialogue = false;
      return result({ sessions: rows });
    } });
    await h.first();
    assert.equal(h.reads.length, 1);
    assert.deepEqual(h.writes, []);
  }
});

test('tolerates a delayed session and asynchronous user send timestamp', async () => {
  const h = boot({ list: n => result({ sessions: n === 1 ? [] : [row('a', n === 2 ? { userSendAt: null } : {})] }) });
  await h.first();
  assert.equal(h.reads.length, 3);
  assert.equal(h.writes.length, 1);
  const missing = boot({ rows: [row('other')] });
  await missing.first();
  assert.equal(missing.reads.length, 3);
  assert.deepEqual(missing.writes, []);
});

test('archive or a gap during lookup cancels retries and the pending pin', async () => {
  for (const name of [archived, 'did-turn-end']) {
    for (const rows of [[row('a')], []]) {
      const h = boot({ list: async () => {
        if (name === archived) await h.emit(archived);
        else await h.emit(name, 'other', { dropped: 1 });
        return result({ sessions: rows });
      } });
      await h.first();
      assert.equal(h.reads.length, 1);
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.warnings, []);
    }
  }
});

test('a gap while reading preferences cancels the next history or pin request', async () => {
  for (const completedReads of [0, 1]) {
    const h = boot({ preferences: async () => {
      if (h.reads.length === completedReads) await h.emit('did-session-switched', 'other', { dropped: 1 });
      return { ok: true, json: async () => ({}) };
    } });
    await h.first();
    assert.equal(h.reads.length, completedReads);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.warnings, []);
  }
});

test('failed metadata or settings checks fail closed and never log host payloads', async () => {
  for (const options of [
    { list: () => ({ isError: true, content: [] }) },
    { list: () => result({ ok: false, sessions: [row('a')] }) },
    { list: () => ({ content: [{ type: 'text', text: 'sensitive' }] }) },
    { preferences: () => ({ ok: false }) },
    { preferences: () => { throw new Error('sensitive'); } }
  ]) {
    const h = boot(options);
    await h.first();
    assert.deepEqual(h.writes, []);
    assert.equal(h.warnings.length, 1);
    assert.doesNotMatch(h.warnings[0], /sensitive/);
  }
});

test('an uncertain write is never retried', async () => {
  const h = boot({ write: () => result({ ok: false, errorCode: 'TIMEOUT' }) });
  await h.first();
  await h.emit(started);
  assert.equal(h.warnings.length, 1);
  assert.equal(h.writes.length, 1);
});

function diagnostics() {
  let file;
  const send = async ({ type, root, path, op, content }) => {
    assert.deepEqual([type, root, path], ['fs-request', 'data', 'events.jsonl']);
    if (op === 'read') return file ? { ok: true, content: file } : { ok: false, errorCode: 'NOT_FOUND' };
    assert.equal(op, 'write');
    file = content;
    return { ok: true };
  };
  return { send, rows: async () => {
    await new Promise(resolve => setImmediate(resolve));
    return file.trim().split('\n').map(line => JSON.parse(line));
  } };
}

test('diagnostics distinguish missing events, remote IDs and a successful pair without payloads', async () => {
  const d = diagnostics();
  const h = boot({ send: d.send });
  await h.emit(started, 'b', { ts: 99000, dropped: 2, data: { sessionId: 'b', text: 'private' } });
  await h.emit(created, 'device::c');
  await h.first('a');
  const rows = await d.rows();
  assert.deepEqual(rows[1], { name: started, sessionId: 'b', ts: 99000, receivedAt: 100000,
    dropped: 2, outcome: 'waiting-for-created', loggedAt: 100000 });
  assert.equal(rows[2].outcome, 'remote-id');
  assert.deepEqual(rows.slice(3).map(r => r.outcome), ['waiting-for-turn', 'matched', 'list_sessions', 'pin_sessions', 'pin-request-ok']);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test('diagnostics preserve recent history across restarts and explain expired reversed pairs', async () => {
  const d = diagnostics();
  const h = boot({ send: d.send });
  await Promise.all(Array.from({ length: 520 }, (_, i) => h.emit(switched, String(i))));
  assert.equal((await d.rows()).length, 500);
  const next = boot({ send: d.send });
  await next.emit(started);
  next.advance(10001);
  await next.emit(created);
  const rows = await d.rows();
  assert.equal(rows.length, 500);
  assert.equal(rows.at(-4).sessionId, '519');
  assert.equal(rows.at(-1).outcome, 'pair-expired');
  assert.deepEqual(next.writes, []);
});

test('unavailable or blocked diagnostics never block pinning', async () => {
  for (const send of [async () => ({ ok: false }), () => new Promise(() => {}), async () => { throw Error('private'); }]) {
    const h = boot({ send });
    await h.first();
    assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
    assert.doesNotMatch(JSON.stringify(h.warnings), /private/);
  }
});

const iso = ms => new Date(ms).toISOString();
function fresh(fields = {}) {
  return row('a', { createdAt: iso(100100), userSendAt: iso(100038), messageCount: 1, ...fields });
}
function remote(options = {}) {
  const h = boot({ rows: [fresh()], ...options });
  h.advance(400);
  h.turn = () => h.emit(started, 'a', { ts: 100400 });
  return h;
}

test('a missing create uses a single bounded query and accepts controller clock skew', async () => {
  for (const messageCount of [1, 2]) {
    const delays = [];
    const d = diagnostics();
    const h = remote({ send: d.send, rows: [fresh({ messageCount })], onDelay: ms => delays.push(ms) });
    await Promise.all([h.turn(), h.turn()]);
    await h.emit(created);
    assert.deepEqual(delays, [500]);
    assert.deepEqual(h.reads, [{ device: 'local', source: 'desktop', limit: 25, order: 'desc',
      time_field: 'created', from: iso(100000), to: iso(100401) }]);
    assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
    assert.ok((await d.rows()).some(r => r.outcome === 'fallback-matched'));
  }
});

test('unpin is sticky across repeat turns, event loss, restart and a replayed create', async () => {
  const d = diagnostics();
  const h = remote({ send: d.send });
  await h.turn();
  assert.equal(h.writes.length, 1);
  // The host reports pinned=false again after the user removes the pin.
  await h.emit('did-turn-end', 'a', { dropped: 2 });
  await h.turn();
  await h.first();
  assert.equal(h.writes.length, 1);
  await d.rows();
  const next = remote({ send: d.send });
  await next.turn();
  await next.first();
  assert.equal(next.writes.length, 0);
  assert.ok((await d.rows()).some(r => r.outcome === 'already-handled'));
});

test('an uncertain fallback write is consumed before sending', async () => {
  const h = remote({ write: () => { throw Error('timeout'); } });
  await h.turn();
  await h.first();
  assert.equal(h.writes.length, 1);
  assert.equal(h.warnings.length, 1);
});

test('a delayed creation wins during the grace period or metadata read without a double write', async () => {
  let arrival;
  const h = remote({ onDelay: () => { arrival = h.emit(created); } });
  await h.turn();
  await arrival;
  assert.deepEqual(h.reads.map(r => r.time_field), ['activity']);
  assert.equal(h.writes.length, 1);
  const other = remote({ list: async n => {
    if (n === 1) await other.emit(created);
    return result({ sessions: [fresh()] });
  } });
  await other.turn();
  assert.deepEqual(other.reads.map(r => r.time_field), ['created', 'activity']);
  assert.equal(other.writes.length, 1);
});

test('fallback rejects older, pre-start, ambiguous or ineligible sessions', async () => {
  for (const fields of [
    { createdAt: iso(99999) }, { createdAt: iso(100401) }, { createdAt: undefined },
    { userSendAt: iso(90000) }, { userSendAt: 'bad' }, { userSendAt: iso(110401) },
    { messageCount: 0 }, { messageCount: 3 }, { messageCount: undefined },
    { source: 'scheduler' }, { status: 'archived' }, { orcaRole: 'worker' },
    { pinned: true }, { pinned: undefined }, { companion: { role: 'routine' } }, { parentSessionId: 'x' }
  ]) {
    const h = remote({ rows: [fresh(fields)] });
    await h.turn();
    assert.equal(h.writes.length, 0, JSON.stringify(fields));
  }
  const old = remote({ rows: [] });
  await old.turn();
  await old.turn();
  assert.equal(old.reads.length, 1);
  assert.equal(old.writes.length, 0);
});

test('creation window includes exactly ten seconds and expires on a stalled lookup', async () => {
  for (const age of [10000, 10001]) {
    const h = boot({ rows: [fresh({ userSendAt: iso(100100) })] });
    h.advance(age + 100);
    await h.emit(started, 'a', { ts: 100100 + age });
    assert.equal(h.writes.length, age === 10000 ? 1 : 0);
  }
  const h = remote({ list: () => { h.advance(10001); return result({ sessions: [fresh()] }); } });
  await h.turn();
  assert.equal(h.writes.length, 0);
});

test('foreground preference, type settings, archival and lost events also gate fallback', async () => {
  for (const settings of [{ foregroundOnly: true }, { dialogue: false }, { project: false, dialogue: false }]) {
    const h = remote({ settings });
    await h.turn();
    assert.equal(h.writes.length, 0);
  }
  for (const name of [archived, 'did-turn-end']) {
    const h = remote({ onDelay: () => h.emit(name, 'a', name === archived ? {} : { dropped: 1 }) });
    await h.turn();
    assert.deepEqual(h.calls, []);
  }
  const h = remote({ settings: { foregroundOnly: true }, onDelay: () => h.emit(switched) });
  await h.turn();
  assert.equal(h.writes.length, 1);
});

const dispatch = senderSessionId => ({ kind: 'session', senderSessionId });
const backgroundOnly = { dialogue: false, project: false };

test('three cross-device dispatches without parent metadata or userSendAt use the first input only', async () => {
  const d = diagnostics();
  const ids = ['win', 'mac', 'linux'];
  const rows = ids.map(id => ({ ...fresh({ userSendAt: undefined, messageCount: 12 }), id }));
  const origins = { 'controller::root': undefined };
  for (const id of ids) origins[id] = dispatch('controller::root');
  const h = boot({ rows, origins, settings: { ...backgroundOnly, subtask: true }, send: d.send });
  h.advance(1000);
  await h.tick();
  await h.tick();
  assert.deepEqual(h.writes, ids.map(id => ({ session_ids: [id] })));
  assert.equal(h.history.filter(q => q.session_ids[0] === 'controller::root').length, 1);
  for (const query of h.history) assert.deepEqual(query, {
    session_ids: [query.session_ids[0]], roles: ['user'], order: 'asc', limit: 1
  });
  assert.doesNotMatch(JSON.stringify(await d.rows()), /private body|controller/);
  const defaults = boot({ rows, origins });
  await defaults.tick();
  assert.deepEqual(defaults.reads, []);
  await defaults.first('win');
  assert.deepEqual([defaults.history, defaults.writes], [[], []]);
});

test('a nested automated dispatch stays under automation, including remote local-relative parents', async () => {
  const origins = { 'pc::child': dispatch('root'), 'pc::root': { kind: 'scheduler' } };
  for (const key of ['subtask', 'automation']) {
    const h = boot({ origins, settings: { [key]: true }, rows: [row('a', {
      createdBySession: { kind: 'session', deviceId: 'pc', sessionId: 'child' }
    })] });
    await h.first();
    assert.equal(h.writes.length, key === 'automation' ? 1 : 0);
    assert.deepEqual(h.history.map(x => x.session_ids[0]), ['pc::child', 'pc::root']);
  }
});

test('missing input, inaccessible parent, cycles and message text never establish dispatch', async () => {
  for (const origins of [{}, { a: undefined }, { a: dispatch('missing') }, { a: dispatch('a') }]) {
    const h = boot({ origins, settings: { subtask: true }, rows: [fresh({ userSendAt: null })] });
    await h.first();
    assert.deepEqual(h.writes, []);
  }
});

const cases = {
  subtask: { parentSessionId: 'root' },
  automation: { source: 'scheduler' },
  worker: { orcaRole: 'worker', orcaRemoteLead: { deviceId: 'remote' } },
  routine: { source: 'bot', companion: { role: 'routine', routineId: 'daily' } },
  plugin: { source: 'plugin' }
};

test('every background setting is opt-in, independent of workspace, and works without events', async () => {
  const rows = Object.entries(cases).map(([id, fields]) => ({ ...fresh({ ...fields, userSendAt: undefined,
    workspaceKind: 'project' }), id }));
  for (const key of Object.keys(cases)) {
    const h = boot({ rows, settings: { ...backgroundOnly, [key]: true }, origins: { root: undefined } });
    h.advance(5000);
    await h.tick();
    await h.tick();
    assert.deepEqual(h.writes, [{ session_ids: [key] }]);
    assert.equal(h.reads[0].device, 'local');
    assert.equal(h.reads[0].from, iso(100000));
    assert.equal(h.reads[0].source, undefined);
    if (!['automation', 'subtask'].includes(key)) assert.deepEqual(h.history, []);
  }
});

test('scan filters out hidden, old, empty, remote, ineligible and already pinned tasks', async () => {
  const rows = [{ source: 'shared' }, { source: 'side-chat', parentSessionId: 'p' }, { orcaRole: 'lead' },
    { source: 'bot', companion: { role: 'channel', routineId: 'id' } }, { source: 'bot' }, { source: 'unknown' },
    { status: 'archived' }, { pinned: true }, { hiddenAt: iso(100000) }, { messageCount: 0 },
    { createdAt: iso(99999) }, { createdAt: iso(109000) }, { id: 'pc::a' }]
    .map((fields, i) => fresh({ source: 'plugin', id: 'task' + i, ...fields }));
  const h = boot({ rows, settings: Object.fromEntries(Object.keys(cases).map(key => [key, true])) });
  h.advance(1000);
  await h.tick();
  assert.deepEqual(h.writes, []);
});

test('background scan respects foreground-only, settings changes, archival and event loss', async () => {
  for (const mode of ['foreground', 'changed', 'archive', 'gap', 'enabled-after-creation']) {
    const settings = { plugin: true, foregroundOnly: mode === 'foreground' };
    if (mode === 'enabled-after-creation') settings.enabledAt = { plugin: 100200 };
    const h = boot({ settings, list: async () => {
      if (mode === 'changed') settings.plugin = false;
      if (mode === 'archive') await h.emit(archived);
      if (mode === 'gap') await h.emit(switched, 'other', { dropped: 1 });
      return result({ sessions: [fresh({ source: 'plugin-page' })] });
    } });
    h.advance(500);
    await h.tick();
    if (mode === 'foreground') assert.deepEqual(h.reads, []);
    assert.deepEqual(h.writes, [], mode);
  }
});

test('the scan and live event share a single decision even if the write fails', async () => {
  const h = boot({ settings: { plugin: true }, rows: [fresh({ source: 'plugin' })],
    write: () => { throw Error('unknown result'); } });
  h.advance(500);
  await Promise.all([h.tick(), h.tick(), h.first()]);
  await h.tick();
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});

test('scan handles pagination and recovers delayed first input, without repinning after unpin', async () => {
  const h = boot({ settings: { plugin: true }, list: n => n === 1
    ? result({ sessions: [], hasMore: true, nextCursor: 'page2' })
    : result({ sessions: [fresh({ source: 'plugin', messageCount: n === 2 ? 0 : 1 })] }) });
  h.advance(1000);
  await h.tick();
  assert.equal(h.reads[1].cursor, 'page2');
  assert.deepEqual(h.writes, []);
  await h.tick();
  await h.tick();
  assert.deepEqual(h.writes, [{ session_ids: ['a'] }]);
});
