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

function boot({ rows = [row('a')], settings = {}, list, write, preferences, onDelay } = {}) {
  let receive;
  let time = 100_000;
  const reads = [];
  const writes = [];
  const warnings = [];
  const calls = [];
  const cindy = {
    onHostMessage(handler) { receive = handler; },
    host: {
      async call(server, name, args) {
        calls.push(name);
        assert.equal(server, 'cindy_helper');
        if (name === 'list_sessions') {
          reads.push({ ...args });
          return list ? list(reads.length) : result({ sessions: rows });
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
  return { receive, emit, first, reads, writes, warnings, calls, advance: ms => { time += ms; } };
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
