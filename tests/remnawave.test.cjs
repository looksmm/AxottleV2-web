'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const model = require('../components/new/workspace/infra-model.mjs');
const { connectionResult, connectionCause, connectionDraft, sampleAge } = model;
const ru = (r) => r;
const en = (_, e) => e;
const item = { id: 'rw', name: 'Fixture', project_id: 'p', api_url: 'https://demo.invalid', revision: '8' };
const partial = {
  ok: false,
  status: 'partial',
  connection_id: item.id,
  failed_resources: ['/api/config-profiles'],
  nodes_count: 5,
  squads_count: 0,
  snapshot_saved: false,
};
const full = {
  ok: true,
  status: 'connected',
  connection_id: item.id,
  nodes_count: 5,
  config_profiles_count: 3,
  squads_count: 0,
  snapshot_saved: true,
  failed_resources: [],
};
const path = 'remnawave/connections/rw/sync';

test('Sync distinguishes zero counts from failed resources, also for older Core', () => {
  const read = (body) => connectionResult('sync', item, body);
  assert.deepEqual(read(full).counts, { nodes: 5, profiles: 3, squads: 0 });
  assert.equal(read(full).saved, true);
  assert.equal(read(partial).saved, false);
  assert.deepEqual(read(partial).counts, { nodes: 5, profiles: null, squads: 0 });
  assert.equal(read({ ...partial, snapshot_saved: undefined }).saved, undefined);
  assert.equal(read({ ...full, failed_resources: undefined, snapshot_saved: undefined }).saved, true);
  for (const body of [
    { ...full, connection_id: 'other' },
    { ...full, status: 'error' },
    { ...full, failed_resources: ['/api/nodes'] },
    { ...full, snapshot_saved: false },
    { ...full, nodes_count: -1 },
    { ...full, config_profiles_count: undefined },
    { ...full, squads_count: 1.5 },
    { ...full, nodes_count: Number.MAX_SAFE_INTEGER + 1 },
    { ...partial, squads_count: undefined },
    { ...partial, config_profiles_count: 1 },
    { ...partial, status: 'error' },
    { ...partial, failed_resources: ['/api/config-profiles', '/api/config-profiles'] },
    { ...partial, failed_resources: ['private text'] },
    { ...partial, snapshot_saved: true },
  ])
    assert.throws(() => read(body));
});

test('API check never infers success from HTTP 200 or an unknown payload', () => {
  for (const body of [
    {},
    { ok: true },
    { ok: true, status: 'error' },
    { ok: false, status: 'connected' },
    { ok: true, status: 'connected', connection_id: 'other' },
  ])
    assert.throws(() => connectionResult('test', item, body));
  const result = connectionResult('test', item, {
    ok: false,
    status: 'error',
    code: 'remnawave.unauthorized',
    error: 'private text',
  });
  assert.equal(result.status, 'error');
  assert.match(connectionCause(en, result.code), /denied/);
  assert.match(connectionCause(ru, result.code), /токен/);
  assert.doesNotMatch(JSON.stringify(result), /private text/);
  for (const t of [ru, en]) {
    assert.doesNotMatch(connectionCause(t, 'private text'), /private text/);
    const codes = ['unavailable', 'unauthorized', 'invalid_response', 'timeout'];
    assert.equal(new Set(codes.map((code) => connectionCause(t, 'remnawave.' + code))).size, 4);
  }
});

test('Connection address excludes credentials, query strings and non-HTTP schemes', () => {
  const input = new Map([
    ['name', 'Sandbox'],
    ['token', 'fixture'],
  ]);
  for (const v of [
    'https://x:y@demo.invalid',
    'file:///path',
    'https://demo.invalid?x',
    'https://demo.invalid#title',
    'https://',
  ]) {
    input.set('api_url', v);
    assert.equal(connectionDraft(input), null);
  }
  input.set('api_url', 'http://demo.invalid/api/');
  assert.equal(connectionDraft(input).api_url, 'http://demo.invalid/api');
});

test('Snapshot age dates each sample separately, showing absent and future samples honestly', () => {
  const at = '2026-01-02T03:04:05Z',
    now = Date.parse(at);
  assert.equal(sampleAge(en, undefined, now), null);
  assert.equal(sampleAge(en, 'broken', now), null);
  assert.match(sampleAge(en, at, now - 120000), /clock/);
  assert.match(sampleAge(en, at, now + 120000), /2 minutes ago/);
  assert.match(sampleAge(ru, at, now + 3 * 3600000), /3 часа назад/);
  assert.match(sampleAge(ru, at, now + 2 * 86400000), /2 дня назад/);
});

function compile(file, extra = '') {
  return ts.transpileModule(fs.readFileSync(require.resolve(file), 'utf8') + extra, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
const apiSource = compile('../lib/api.ts');
test('API errors carry only allowed fields for 502 on the matching sync POST', async () => {
  async function error(url = path, method = 'POST', status = 502, body = partial) {
    const exports = {};
    const request = async () =>
      new Response(JSON.stringify({ ...body, error: 'private text', opaque: 'private text' }), { status });
    new Function('exports', 'fetch', 'require', apiSource)(exports, request, () => ({}));
    return exports.request(url, { method, project: 'p' }).catch((e) => e);
  }
  assert.deepEqual((await error()).sync, partial);
  assert.equal((await error(path, 'GET')).sync, undefined);
  assert.equal((await error(path, 'POST', 504)).sync, undefined);
  assert.equal((await error(path.replace('/rw/', '/different/'))).sync, undefined);
  assert.equal((await error(path.replace('sync', 'test'))).sync, undefined);
  assert.equal(
    (await error(path, 'POST', 502, { ...partial, failed_resources: ['private text'] })).sync,
    undefined,
  );
});

const hookSource = compile('../components/new/workspace/remnawave.jsx', '\nexport { useConnection };');
async function screen() {
  const state = [],
    calls = [];
  let index = 0;
  const react = {
    useState(initial) {
      const k = index++;
      if (!(k in state)) state[k] = initial;
      return [state[k], (value) => (state[k] = value)];
    },
    useRef(value) {
      return (state[index++] ??= { current: value });
    },
    useEffect() {},
  };
  const replies = {
    list: { connections: [item], can_manage: true },
    overview: { connection_id: 'rw', project_id: 'p', revision: '8', dependencies: { nodes: 2 } },
    post: full,
  };
  const request = async (path, opts) => {
    assert.equal(opts.project, 'p');
    calls.push(opts.method + ' ' + path);
    const next =
      opts.method === 'POST' ? replies.post : path.endsWith('overview') ? replies.overview : replies.list;
    if (next?.status && Number.isInteger(next.status)) throw next;
    return next;
  };
  const exports = {};
  const deps = {
    react,
    './infra-model.mjs': model,
    '@/lib/api': { request },
    '@/lib/state': { useText: () => en },
  };
  new Function('exports', 'require', hookSource)(exports, (name) => deps[name] || {});
  function render() {
    index = 0;
    return exports.useConnection(
      'p',
      () => {},
      () => {},
    );
  }
  function sync() {
    return render().run('sync', async (send) => connectionResult('sync', item, await send(path, {})));
  }
  await render().run();
  return { render, sync, replies, posts: () => calls.filter((c) => c.startsWith('POST')).length };
}
test('An in-flight sync and an unavailable readback cannot produce duplicate writes', async () => {
  const ui = await screen();
  const gate = Promise.withResolvers();
  ui.replies.post = gate.promise;
  ui.replies.list = { status: 503 };
  const active = ui.sync();
  await ui.sync();
  assert.equal(ui.posts(), 1);
  gate.resolve(full);
  await active;
  assert.equal(ui.render().result.saved, true);
  assert.equal(ui.render().stale, true);
  assert.match(ui.render().error, /current data/);
  await ui.sync();
  assert.equal(ui.posts(), 1);
  ui.replies.list = { connections: [item], can_manage: false };
  await ui.render().run();
  assert.equal(ui.render().result, null);
  assert.equal(ui.render().data.manage, false);
  await ui.sync();
  assert.equal(ui.posts(), 1);
});
test('Unknown outcome requires a refresh, revoked access clears connection and late success', async () => {
  const ui = await screen();
  ui.replies.post = { status: 504 };
  await ui.sync();
  assert.equal(ui.render().stale, true);
  await ui.sync();
  assert.equal(ui.posts(), 1);
  await ui.render().run();
  const gate = Promise.withResolvers();
  ui.replies.post = gate.promise;
  const active = ui.sync();
  ui.render().denied(403);
  gate.resolve(full);
  await active;
  assert.equal(ui.render().data, null);
  assert.equal(ui.render().result, null);
  assert.match(ui.render().error, /Access denied/);
});
test('A receipt from the preceding revision cannot confirm a newer connection', async () => {
  for (const body of [full, partial]) {
    const ui = await screen();
    ui.replies.post = { ...body, revision: '9' };
    await ui.sync();
    assert.equal(ui.render().data.item.revision, '8');
    assert.equal(ui.render().result, null);
    assert.match(ui.render().error, /connection changed/);
    ui.replies.list = { connections: [{ ...item, revision: '9' }], can_manage: true };
    ui.replies.overview = { ...ui.replies.overview, revision: '9' };
    await ui.sync();
    assert.equal(ui.render().result.revision, '9');
  }
});
test('Connection removal needs a confirmed empty set of dependencies', async () => {
  const ui = await screen();
  const zeros = { nodes: 0, agents: 0, pages: 0, flows: 0, services: 0, backups: 0 };
  for (const [dependencies, can_remove] of [
    [zeros, 'false'],
    [{}, true],
    [{ ...zeros, nodes: 1 }, true],
  ]) {
    ui.replies.overview = { ...ui.replies.overview, dependencies, can_remove };
    await ui.render().run();
    assert.equal(ui.render().stale, true);
  }
  ui.replies.overview = { ...ui.replies.overview, dependencies: zeros, can_remove: true };
  await ui.render().run();
  assert.equal(ui.render().stale, false);
  assert.equal(ui.render().data.details.can_remove, true);
});
