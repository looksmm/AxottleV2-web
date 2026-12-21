const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const compile = path => ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
  fileName: path,
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const model = compile('../lib/workspace.ts');
const shell = compile('../components/shell.tsx');
const key = 'axo.workspace';
const pending = key + '.pending';
const account = { id: 'one', username: 'admin', permissions: ['settings.manage'] };
const a = { id: 'a', name: 'Москва', versioned: true, description: '1', node_count: 7, agentless_count: 1 };
const b = { id: 'b', name: 'London' };
const c = { id: 'c', name: 'Tokyo' };
const tick = () => new Promise(setImmediate);

class APIError extends Error {
  constructor(status) { super('sensitive backend details'); this.status = status; }
}
function storage() {
  const values = new Map();
  return {
    getItem: k => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: k => values.delete(k),
  };
}
function fixture(t, path = '/new/') {
  const calls = [], timers = new Map(), exports = {};
  const session = storage(), local = storage(), location = new URL(path, 'https://test.invalid');
  const visits = [], history = { replaceState: (state, title, url) => { location.href = new URL(url, location); } };
  location.replace = url => visits.push(url);
  const request = (path, { signal, project }) => {
    const call = { ...Promise.withResolvers(), path, project, signal };
    calls.push(call);
    signal.addEventListener('abort', () => call.reject(signal.reason));
    return call.promise;
  };
  new Function('require', 'exports', 'sessionStorage', 'localStorage', 'window', 'location', 'history',
    'setTimeout', 'clearTimeout', model)(
    () => ({ WORKSPACE_KEY: key, request, APIError }), exports, session, local, { location }, location, history,
    (fn, delay) => { timers.set(fn, delay); return fn; }, id => timers.delete(id));
  let cleared = 0;
  const store = new exports.WorkspaceStore(() => cleared++);
  const start = () => {
    const close = store.subscribe(() => {});
    t.after(close);
    return close;
  };
  t.after(() => {
    assert.equal(timers.size, 0, 'Request timer disposed');
    assert.ok(calls.every(call => call.project === ''), 'Both requests are independent of old workspace');
  });
  async function load(rows = [a, b], me = account) {
    start();
    calls.at(-1).resolve(me);
    await tick();
    if (calls.at(-1).path === 'projects') calls.at(-1).resolve({ projects: rows });
    await tick();
  }
  async function refresh(rows, me = account) {
    const result = store.refresh();
    assert.deepEqual(calls.slice(-2).map(c => c.path), ['auth/me', 'projects']);
    const answer = (call, value) => value instanceof Error ? call.reject(value) : call.resolve(value);
    answer(calls.at(-2), me);
    answer(calls.at(-1), rows instanceof Error ? rows : { projects: rows });
    return result;
  }
  return { store, snapshot: store.snapshot, calls, visits, location, session, local, load, refresh,
    cleared: () => cleared, start, timers };
}

test('loads full project metadata, respects tab before local preference and validates membership', async t => {
  const f = fixture(t);
  f.session.setItem(key, 'b');
  f.local.setItem(key, 'a');
  await f.load();
  assert.equal(f.snapshot().id, 'b');
  assert.deepEqual(f.snapshot().projects[0], a);
  assert.equal(f.store.choose('revoked'), false);
  assert.equal(f.session.getItem(key), 'b');
  assert.equal(f.store.choose('a'), true);
  assert.equal(f.session.getItem(key), 'a');
  assert.equal(f.local.getItem(key), 'a');
  await f.refresh([b, a, c]);
  assert.equal(f.snapshot().id, 'a');
  assert.equal(f.store.choose('c'), true, 'An immediate selection after creation uses the latest list');
});

test('missing project switches to first permitted, empty is distinct from failure', async t => {
  const f = fixture(t);
  f.local.setItem(key, 'b');
  await f.load();
  assert.equal(f.snapshot().id, 'b');
  await f.refresh([a]);
  assert.equal(f.snapshot().notice, 'changed');
  assert.equal(f.snapshot().id, 'a');
  await f.refresh([]);
  assert.equal(f.snapshot().id, '');
  assert.equal(f.snapshot().ready, true);
  assert.equal(f.snapshot().error, '');
  assert.equal(f.session.getItem(key), null);
  assert.equal(f.local.getItem(key), null);
  assert.equal(f.store.choose('a'), false);
  assert.ok(f.cleared());
});

test('stale tab on a detail route never requests an old resource in a different project', async t => {
  const f = fixture(t, '/new/node-groups/x/?tab=geo');
  f.session.setItem(key, 'removed');
  await f.load();
  assert.deepEqual(f.visits, ['/new/node-groups']);
  assert.equal(f.snapshot().ready, false);
  assert.equal(f.session.getItem(key), 'removed');
});

test('detail navigation is deferred until the destination validates the hash and ID', async t => {
  for (const section of ['nodes', 'connection-units', 'node-groups']) {
    const f = fixture(t, '/new/' + section + '/id/?task=1');
    await f.load();
    f.store.choose('b');
    assert.equal(f.snapshot().id, 'a');
    assert.equal(f.session.getItem(key), 'a');
    assert.ok(f.visits[0].startsWith('/new/' + section + '#workspace-'));
    const destination = fixture(t, f.visits[0]);
    destination.session.setItem(pending, f.session.getItem(pending));
    await destination.load();
    assert.equal(destination.snapshot().id, 'b');
    assert.equal(destination.location.hash, '');
    assert.equal(destination.session.getItem(pending), null);
    const cancelled = fixture(t);
    cancelled.session.setItem(pending, f.session.getItem(pending));
    await cancelled.load();
    assert.equal(cancelled.snapshot().id, 'a');
  }
});

test('malformed pending preference and a requested project no longer on the list are ignored', async t => {
  for (const raw of ['{', 'null', JSON.stringify({ hash: '#workspace-1', id: 'gone' })]) {
    const f = fixture(t, '/new/nodes#workspace-1');
    f.session.setItem(pending, raw);
    await f.load();
    assert.equal(f.snapshot().id, 'a');
    assert.equal(f.session.getItem(pending), null);
  }
});

test('switch removes resource identifiers but preserves unrelated settings', async t => {
  for (const [path, expected] of [
    ['/new/connection-units/verification?tab=report', '?tab=report'],
    ['/new/connection-units?show=flow&tab=1', '?tab=1'],
    ['/new/haproxy/?resource=q', ''],
    ['/new/franchises?franchise=old&section=pay', ''],
    ['/new/settings?tab=health', '?tab=health'],
  ]) {
    const f = fixture(t, path);
    await f.load();
    f.store.choose('b');
    assert.equal(f.location.search, expected);
    assert.deepEqual(f.visits, []);
    assert.equal(f.session.getItem(key), 'b');
  }
});

test('a later refresh and a newer user choice win even when previous reads have already resolved', async t => {
  const f = fixture(t);
  await f.load();
  const old = f.store.refresh();
  f.calls.at(-2).resolve(account);
  f.calls.at(-1).resolve({ projects: [a] });
  const result = f.refresh([a, b, c]);
  assert.equal(f.store.choose('b'), true);
  await assert.rejects(old, /superseded/);
  await result;
  assert.equal(f.snapshot().id, 'b');
  assert.equal(f.snapshot().projects.length, 3);
});

test('temporary errors preserve confirmed state and an unmounted response cannot set the project', async t => {
  const f = fixture(t);
  await f.load();
  const previous = f.snapshot();
  await assert.rejects(f.refresh(new APIError(503)), /workspace_unavailable/);
  await assert.rejects(f.refresh([a, b], new APIError(503)), /workspace_unavailable/);
  assert.equal(f.snapshot(), previous);
  const late = fixture(t);
  const stop = late.start();
  late.calls[0].resolve(account);
  await tick();
  stop();
  await tick();
  assert.ok(late.calls[1].signal.aborted);
  assert.equal(late.snapshot().ready, false);
  assert.equal(late.session.getItem(key), null);
});

test('a revoked permission, a new account or denial cannot keep the old privilege', async t => {
  const f = fixture(t);
  await f.load();
  await f.refresh([a], { ...account, permissions: [] });
  assert.deepEqual(f.snapshot().me.permissions, []);
  for (const [projects, me] of [
    [new APIError(403), new APIError(503)],
    [new APIError(503), new APIError(401)],
    [new APIError(503), { ...account, permissions: [] }],
    [[b], new APIError(503)],
    [[a], new APIError(503)],
    [[a], { ...account, id: 'another' }],
  ]) {
    const g = fixture(t);
    await g.load();
    await assert.rejects(g.refresh(projects, me), /workspace_access/);
    assert.equal(g.snapshot().me, null);
    assert.equal(g.snapshot().error, 'access');
    assert.deepEqual(g.snapshot().projects, []);
    assert.equal(g.store.choose('a'), false);
  }
});

test('broken rows do not silently become an empty project list, including on an initial load', async t => {
  const f = fixture(t);
  await f.load();
  const previous = f.snapshot();
  for (const rows of [null, {}, [null], [a, a], [{ ...a, id: "../x" }], [{ ...a, id: 'bad\n' }], [{ ...b, name: '' }],
    [{ ...a, agentless_count: -1 }], [{ ...a, node_count: '0' }], [{ ...b, versioned: 1 }]]) {
    await assert.rejects(f.refresh(rows), /workspace_invalid/);
    assert.equal(f.snapshot(), previous);
  }
  const startup = fixture(t);
  await startup.load([a, null]);
  assert.equal(startup.snapshot().error, 'invalid');
  assert.equal(startup.snapshot().me, null);
  const auth = fixture(t);
  await auth.load([], { ...account, permissions: { '*': true } });
  assert.equal(auth.snapshot().error, 'invalid');
  assert.equal(auth.calls.length, 1);
});

test('15 second timeout releases initial loading and denies stale choices', async t => {
  const f = fixture(t);
  f.start();
  const [[fn, delay]] = f.timers;
  assert.equal(delay, 15000);
  fn();
  await tick();
  assert.equal(f.snapshot().error, 'timeout');
  assert.equal(f.snapshot().ready, true);
  assert.equal(f.store.choose('a'), false);
});

test('storage failures do not mix the API workspace and the visible one', async t => {
  for (const path of ['/new/', '/new/nodes/id']) {
    const f = fixture(t, path);
    f.local.setItem = () => { throw Error(); };
    await f.load();
    f.session.setItem = () => { throw Error(); };
    assert.equal(f.store.choose('b'), false);
    assert.equal(f.session.getItem(key), 'a');
    assert.equal(f.snapshot().id, 'a');
    assert.equal(f.snapshot().notice, 'storage');
    assert.deepEqual(f.visits, []);
  }
});

test('denial wins if a concurrent read times out, even for an unselected project', async t => {
  for (const [index, response] of [[-2, { ...account, permissions: [] }], [-1, { projects: [a] }]]) {
    const f = fixture(t);
    await f.load();
    const refreshing = f.store.refresh();
    f.calls.at(index).resolve(response);
    await tick();
    const [[expire]] = f.timers;
    expire();
    await assert.rejects(refreshing, /workspace_access/);
    assert.equal(f.snapshot().me, null);
    assert.equal(f.store.choose('b'), false);
  }
});

function selector(projects, ru, canNodes = false) {
  const request = id => {
    if (id === 'react/jsx-runtime') return require(id);
    if (id === 'react') return { useMemo: fn => fn() };
    if (id === '@/lib/state') return {
      useSession: () => ({ projects, project: projects.at(-1), can: p => canNodes && p === 'nodes.view' }),
      useText: () => (r, e) => ru ? r : e,
    };
    if (id === './workspace.module.css') return { default: {} };
    return {};
  };
  const Switch = new Function('require', 'exports', shell + '\nreturn WorkspaceSwitch;')(request, {});
  const current = Switch({ onChange: () => {} });
  return current.props.children[0].props;
}

test('the shared selector keeps the active item in search results and respects visibility of node counts', () => {
  const long = 'Москва'.repeat(100);
  const projects = Array.from({ length: 104 }, (_, i) => ({ ...a, id: 'id' + i, name: i > 101 ? long : 'P' + i }));
  for (const ru of [true, false]) {
    const empty = selector([], ru);
    assert.equal(empty.disabled, true);
    assert.equal(empty.placeholder, ru ? 'Нет проектов' : 'No projects');
    const small = selector([a, b], ru);
    assert.equal(small.searchable, false);
    assert.equal(small.options[0].hint.props.children[1], false);
    assert.equal(small.options[0].hint.props['aria-hidden'], true);
    const large = selector(projects, ru, true);
    assert.equal(large.searchable, true);
    assert.equal(large.searchPlaceholder, ru ? 'Поиск проекта' : 'Search projects');
    assert.equal(large.ariaLabel, ru ? 'Текущий проект' : 'Current project');
    assert.equal(large.options.length, projects.length);
    assert.equal(large.options[0].value, large.value);
    assert.equal(large.options[0].searchText, long);
    assert.equal(large.options[0].label.props.children, long);
    assert.equal(large.options[0].hint.props['aria-hidden'], false);
    assert.equal(large.options[0].hint.props.children[1].props.children.at(-1), 7);
  }
});

test('explicit assignment withdrawal wins over an older project list, while global accounts retain access', async t => {
  const local = { ...account, is_bootstrap_superuser: false, global_projects: false, project_ids: ['a'] };
  const global = { ...local, global_projects: true };
  for (const me of [global, { ...local, is_bootstrap_superuser: true }, { ...local, global_projects: undefined }]) {
    const f = fixture(t);
    await f.load([a, b], me);
    assert.ok(f.store.choose('b'));
    await assert.rejects(f.refresh(new APIError(503), me), /workspace_unavailable/);
    assert.equal(f.snapshot().id, 'b');
    await f.refresh([a, b], local);
    assert.equal(f.snapshot().id, 'a');
    assert.equal(f.store.choose('b'), false);
  }
  const f = fixture(t);
  await f.load([a, b], global);
  await assert.rejects(f.refresh(new APIError(503), local), /workspace_access/);
  assert.equal(f.store.choose('b'), false);
});
