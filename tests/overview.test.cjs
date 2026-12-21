const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { jsx, jsxs } = require('react/jsx-runtime');
const { renderToStaticMarkup } = require('react-dom/server');

const compile = path => ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const modelSource = compile('../app/new/overview.ts');
const pageSource = compile('../app/new/page.tsx');
function model(setTimer = setTimeout, clearTimer = clearTimeout) {
  const lib = {};
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', modelSource)(
    () => require('../components/new/operations/access.cjs'), lib, setTimer, clearTimer);
  return lib;
}
const lib = model();
const { readChecklist, projectNodeCount, overviewAccess } = lib;
const features = { name: 'Demo', state: 'ready', workspace_tools: 'enabled' };
const all = () => true;
const access = overviewAccess(all, features);
const project = { id: 'p', name: 'Sample', description: 'First project', node_count: 7, agentless_count: 3 };
const steps = [
  { id: 'connections', done: true }, { id: 'nodes', done: false },
  { id: 'flows', done: true }, { id: 'totp', done: false },
];

function client(p = project, rights = access, module = lib) {
  const calls = [], views = [];
  const controls = module.checklistClient(p, rights, async (path, options) => {
    const gate = Promise.withResolvers();
    calls.push({ path, ...options, ...gate });
    return gate.promise;
  }, view => views.push(view));
  return { ...controls, calls, views, state: () => views.at(-1), latest: () => calls.at(-1) };
}

test('project progress is independent from the personal authenticator and absent steps', () => {
  const view = readChecklist({ steps }, project, access);
  assert.equal(view.completed, 2);
  assert.equal(view.total, 3);
  assert.equal(view.totp, false);
  assert.deepEqual(view.steps, steps.slice(0, 3));
  assert.deepEqual(readChecklist({ steps: [steps[1], { id: 'totp', done: true }] }, project, access),
    { steps: [steps[1]], completed: 0, total: 1, totp: true });
});

test('only a positive count of exclusively agentless nodes exempts the agent step', () => {
  for (const [node_count, agentless_count, exempt] of [
    [3, 3, true], [3, 2, false], [3, 4, false], [0, 0, false], [2, undefined, false], [undefined, undefined, false],
  ]) {
    const data = readChecklist({ steps }, { ...project, node_count, agentless_count }, access);
    assert.equal(data.total, exempt ? 2 : 3);
    assert.equal(data.steps[1].done, exempt ? null : false);
  }
  const solo = readChecklist({ steps: [{ id: 'nodes', done: true }] }, { ...project, agentless_count: 7 }, access);
  assert.equal(solo.completed, 0);
  assert.equal(solo.total, 0);
});

test('hidden node counts and checklist rows are discarded even on legacy responses', () => {
  const rights = overviewAccess(k => k === 'health.view', features);
  assert.equal(projectNodeCount(project, rights), null);
  assert.equal(rights.availability, false);
  assert.equal(rights.security, false);
  const view = readChecklist({ steps }, project, rights);
  assert.deepEqual(view, { steps: [], completed: 0, total: 0, totp: false });
  for (const node_count of ['7', -1, 0.3, null, undefined])
    assert.equal(projectNodeCount({ ...project, node_count }, access), null);
  assert.equal(projectNodeCount({ ...project, node_count: 0 }, access), 0);
});

test('access rules match the project navigation including standalone nodes and all franchise grants', () => {
  const limited = overviewAccess(k => k !== 'subscribers.manage', { state: 'ready', node_agents: 'enabled' });
  assert.equal(limited.workspace, false);
  assert.equal(limited.nodes, true);
  assert.equal(limited.flows, false);
  assert.equal(limited.connections, false);
  assert.equal(limited.franchises, false);
  assert.equal(access.franchises, true);
  assert.equal(overviewAccess(k => k === 'abuse.view', features).security, true);
});

test('inactive workspace or no project cannot start a checklist GET', async () => {
  for (const ui of [client({ id: '' }), client(project, overviewAccess(all, { state: 'ready' })),
      client(project, overviewAccess(all, { ...features, state: 'error' }))]) {
    await ui.load();
    assert.equal(ui.calls.length, 0);
  }
});

test('foreign, empty, unknown and duplicate rows cannot present a completed project', () => {
  for (const raw of [null, {}, { project_id: 'p2', steps }, { steps: [] }, { steps: [null] },
    { steps: [...steps, steps[0]] }, { steps: [{ id: 'nodes', done: 1 }] },
    { steps: [{ id: 'other', done: true }] }]) assert.equal(readChecklist(raw, project, access), null);
});

test('a late response for the old project is discarded after project switch', async () => {
  const old = client();
  const first = old.load();
  old.dispose();
  const next = client({ ...project, id: 'other' });
  const second = next.load();
  assert(old.latest().signal.aborted);
  assert.equal(next.latest().project, 'other');
  next.latest().resolve({ steps: [steps[2]] });
  await second;
  old.latest().resolve({ steps });
  await first;
  assert.equal(old.views.length, 1);
  assert.equal(next.state().total, 1);
});

test('a malformed GET and an explicit retry issue exactly two project-scoped requests', async () => {
  const ui = client();
  const first = ui.load();
  assert.equal(ui.latest().path, 'workspace/checklist');
  assert.equal(ui.latest().project, project.id);
  ui.latest().resolve({});
  await first;
  assert.deepEqual(ui.state(), { status: 'error' });
  const next = ui.load();
  await ui.load();
  assert.equal(ui.calls.length, 2);
  ui.latest().resolve({ steps });
  await next;
  assert.equal(ui.state().completed, 2);
  assert.equal(ui.state().refreshing, false);
  const final = ui.load();
  assert.equal(ui.state().refreshing, true);
  ui.latest().reject({ status: 503, message: 'private' });
  await final;
  assert.deepEqual(ui.state(), { status: 'error' });
});

test('lost access drops previous progress immediately and a failed retry cannot restore it', async () => {
  const ui = client();
  const first = ui.load();
  ui.latest().resolve({ steps });
  await first;
  for (const status of [403, 503]) {
    const pending = ui.load();
    if (status === 503) assert.equal(ui.state().status, 'denied');
    ui.latest().reject({ status });
    await pending;
    assert.deepEqual(ui.state(), { status: 'denied', refreshing: false });
  }
  const restored = ui.load();
  ui.latest().resolve({ steps });
  await restored;
  assert.equal(ui.state().status, 'ready');
});

test('request timeout cannot publish late progress and permits another read', async () => {
  let expire;
  const ui = client(project, access, model((fn, ms) => { assert.equal(ms, 15000); expire = fn; }, () => {}));
  const pending = ui.load();
  expire();
  assert(ui.latest().signal.aborted);
  ui.latest().resolve({ steps });
  await pending;
  assert.equal(ui.state().status, 'error');
  const retry = ui.load();
  ui.latest().resolve({ steps });
  await retry;
  assert.equal(ui.state().status, 'ready');
});

test('opening and rechecking a versioned project read one current inventory and checklist together', async () => {
  const cached = { ...project, versioned: true };
  const ui = client(cached);
  for (const [node_count, agentless_count, total] of [[3, 3, 2], [4, 3, 3], [4, 4, 2], [0, 0, 3]]) {
    const before = ui.calls.length;
    const work = ui.load();
    await ui.load();
    const pending = ui.calls.slice(before);
    assert.deepEqual(pending.map(x => x.path), ['workspace/checklist', 'projects/p']);
    assert(pending.every(x => x.project === cached.id && x.signal === pending[0].signal));
    pending[0].resolve({ steps });
    pending[1].resolve({ ...cached, node_count, agentless_count });
    await work;
    assert.equal(ui.state().total, total);
    assert.equal(ui.state().count, node_count);
    assert.equal(ui.state().steps[1].done, total === 2 ? null : false);
  }
});

test('legacy projects and users without nodes.view require no extra reads', async () => {
  for (const ui of [client(), client({ ...project, versioned: true }, overviewAccess(k => k !== 'nodes.view', features))]) {
    const work = ui.load();
    assert.deepEqual(ui.calls.map(c => c.path), ['workspace/checklist']);
    ui.latest().resolve({ steps });
    await work;
    assert.equal(ui.state().status, 'ready');
  }
});

test('failed or inconsistent inventory data discard old counts and progress', async () => {
  const p = { ...project, versioned: true, agentless_count: 7 };
  for (const reply of [{ ...p, id: 'foreign' }, { ...p, node_count: 1 }, { ...p, node_count: undefined }, 503, 403]) {
    const ui = client(p);
    const initial = ui.load();
    ui.calls[0].resolve({ steps });
    ui.calls[1].resolve(p);
    await initial;
    assert.equal(ui.state().total, 2);
    const reload = ui.load();
    ui.calls[2].resolve({ steps });
    if (typeof reply === 'number') ui.calls[3].reject({ status: reply });
    else ui.calls[3].resolve(reply);
    await reload;
    assert.equal(ui.state().status, reply === 403 ? 'denied' : 'error');
    assert.equal(ui.state().count, undefined);
    assert.equal(ui.state().total, undefined);
  }
});

test('a pending project read cannot hide denied access or overwrite the next retry after timeout', async () => {
  let expire;
  const p = { ...project, versioned: true };
  const ui = client(p, access, model(fn => { expire = fn; }, () => {}));
  const first = ui.load();
  ui.calls[0].reject({ status: 403 });
  await first;
  assert.equal(ui.state().status, 'denied');
  assert(ui.calls[1].signal.aborted);
  const second = ui.load();
  expire();
  assert.equal(ui.state().status, 'denied');
  assert.equal(ui.state().refreshing, false);
  const third = ui.load();
  ui.calls[4].resolve({ steps: [steps[2]] });
  ui.calls[5].resolve(p);
  await third;
  ui.calls[2].resolve({ steps });
  ui.calls[3].resolve({ ...p, node_count: 100 });
  await second;
  assert.equal(ui.state().status, 'ready');
  assert.equal(ui.state().count, p.node_count);
  assert.equal(ui.state().total, 1);
});

test('denied access takes precedence over concurrent server errors in either request', async () => {
  for (const status of [401, 403, 404]) {
    for (const first of [0, 1]) {
      const ui = client({ ...project, versioned: true });
      const work = ui.load();
      ui.calls[first].reject({ status: 503 });
      await new Promise(setImmediate);
      ui.calls[1 - first].reject({ status });
      await work;
      assert.equal(ui.state().status, 'denied');
    }
  }
});

// Render the real page with session and response snapshots. No external
// framework, router, shared resource cache or live API is involved.
function render({ lang = 'ru', user = {}, can = all, selected = project, list = [selected], view, response = { steps } } = {}) {
  const session = { me: { id: 'user', username: 'operator', ...user }, can, project: selected, projects: list };
  const status = view || { status: 'ready', refreshing: false, at: 1, count: selected?.node_count,
    ...readChecklist(response, selected || project, overviewAccess(can, features)) };
  const modules = {
    react: { ...React, useState: value => React.useState(value?.status === 'loading' ? status : value) },
    'react/jsx-runtime': { jsx, jsxs, Fragment: React.Fragment },
    'next/link': { default: ({ prefetch, ...props }) => {
      assert.equal(prefetch, false, 'load ' + props.href + ' only on navigation');
      return jsx('a', props);
    } },
    'lucide-react': new Proxy({}, { get: () => 'svg' }),
    '@/lib/state': { useText: () => (r, e) => lang === 'ru' ? r : e, useSession: () => session },
    '@/lib/presentation': { usePresentation: () => features },
    '@/components/new/button': { Button: ({ children }) => jsx('button', { children }) },
    '@/components/new/section-intro': {
      SectionIntro: ({ title, description, actions, footer }) => jsxs('section', { children: [title, description, actions, footer] }),
      Facts: ({ items }) => items.map(item => item[1]),
    },
    './overview': lib, './overview.module.css': { default: {} },
  };
  const page = {};
  new Function('require', 'exports', pageSource)(key => modules[key], page);
  return renderToStaticMarkup(jsx(page.default, {}));
}

for (const lang of ['ru', 'en']) test(lang + ' · summary, progress, role-specific actions and accessible retry', () => {
  const page = render({ lang });
  assert.match(page, /data-engine-screen="checklist"[^>]*><summary/);
  assert.match(page, /data-overview-progress="" max="3" value="2"/);
  assert.match(page, /data-overview-step="totp" data-done="false"/);
  assert.match(page, /data-overview-node-count="">7/);
  assert.match(page, /data-overview-action="franchises"/);
  const failed = render({ lang, view: { status: 'error' } });
  assert.match(failed, lang === 'ru' ? /role="alert".*Не удалось прочитать шаги.*Повторить/ :
    /role="alert".*Could not read the project setup steps.*Retry/);
  const noAccess = render({ lang, view: { status: 'denied' } });
  assert.doesNotMatch(noAccess, /Sample|First project|data-overview-node-count|data-overview-action="(nodes|accounts)"/);
});

test('only an owner may create the first project, and stale selection never mounts project controls', () => {
  assert.match(render({ list: [], user: { is_bootstrap_superuser: true } }), /data-overview-action="create"/);
  const limited = render({ list: [] });
  assert.match(limited, /Нет доступных проектов/);
  assert.doesNotMatch(limited, /data-overview-action="(create|accounts)"|data-overview-checklist/);
  assert.match(render({ list: [], user: { is_bootstrap_superuser: true } }), /data-overview-action="accounts"/);
  assert.doesNotMatch(render({ view: { status: 'denied' }, user: { is_bootstrap_superuser: true } }),
    /data-overview-action="accounts"/);
  const missing = render({ list: [{ ...project, id: 'other' }] });
  assert.match(missing, /data-overview="missing"/);
  assert.doesNotMatch(missing, /data-overview-action="nodes"|data-overview-checklist/);
});

test('role-limited and fully agentless projects display distinct states without a false failure', () => {
  const restricted = render({ can: () => false });
  assert.doesNotMatch(restricted, /data-overview-node-count|data-overview-step="nodes"|data-overview-action="accounts"/);
  assert.match(restricted, /data-overview-step="totp"/);
  const allAgentless = render({ selected: { ...project, agentless_count: 7 } });
  assert.match(allAgentless, /data-overview-step="nodes" data-exempt="true"/);
  assert.match(allAgentless, /data-overview-progress="" max="2" value="2"/);
  assert.match(allAgentless, /Не требуется/);
});
