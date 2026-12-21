'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const model = {};
const source = fs.readFileSync(require.resolve('../app/new/projects/model.ts'), 'utf8');
new Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(model);

const v1 = '2026-02-04T20:12:04.014238+03:00';
const v2 = '2026-02-04T17:12:04.014239Z';
const old = { id: 'one', name: 'Основной', description: 'Россия', updated_at: v1 };
const p = { id: 'two', name: 'West', description: 'Европа', updated_at: v1, versioned: true };
const fresh = { ...p, description: 'Netherlands', updated_at: v2 };
const created = { ...p, id: 'three', name: 'New project', description: '' };
const flush = () => new Promise(setImmediate);
const fail = status => { throw Object.assign(new Error('private data'), { status }); };

function setup(owner = false, manage = true) {
  const calls = [], choices = [], events = [];
  let reads = 0;
  const handlers = {
    POST: () => created,
    PATCH: ({ project, body }) => ({ ...(project === old.id ? old : fresh), name: body.name, description: body.description }),
    GET: () => fresh, refresh: () => {},
  };
  const session = {
    me: { id: 'a', is_bootstrap_superuser: owner }, projects: [old, p],
    can: permission => permission === 'settings.manage' && manage,
    refresh: async () => { reads++; return handlers.refresh(); },
    choose: id => { choices.push(id); return true; },
  };
  const request = async (path, options) => {
    calls.push({ path, ...options });
    return handlers[options.method](options);
  };
  const controller = model.projectController(request, () => session, value => events.push(value));
  function edit(project = p, name = '  New project   ') {
    controller.begin(project);
    controller.change('name', name);
  }
  return {
    session, controller, calls, choices, handlers, events, edit,
    get view() { return events.at(-1) || model.initial; },
    get reads() { return reads; },
  };
}

test('search · current match first, case-insensitive name and description in RU and EN', () => {
  const projects = [old, p, { id: 'x', name: 'Europe' }];
  assert.deepEqual(model.matching(projects, '', p.id), [p, old, projects[2]]);
  assert.deepEqual(model.matching(projects, '  ЕВРО ', old.id), [p]);
  assert.deepEqual(model.matching(projects, 'west'), [p]);
  assert.deepEqual(model.matching(projects, 'asia'), []);
  assert.equal(projects[0], old);
});

test('roles · bootstrap alone creates, only settings.manage can edit a listed project', () => {
  const viewer = setup(false, false), manager = setup(), owner = setup(true, false);
  for (const ui of [viewer, manager]) {
    ui.controller.begin(null);
    assert.equal(ui.view.form, undefined);
  }
  viewer.controller.begin(p);
  assert.equal(viewer.view.form, undefined);
  manager.controller.begin(created);
  assert.equal(manager.view.form, undefined);
  manager.controller.begin(p);
  assert.equal(manager.view.form.source, p);
  owner.controller.begin(p);
  assert.equal(owner.view.form, undefined);
  owner.controller.begin(null);
  assert.equal(owner.view.form.source, null);
});

test('counts · suppress legacy node counts without nodes.view and never invent a zero', () => {
  const { session } = setup();
  assert.equal(model.nodeCount(session, { ...p, node_count: 234 }), undefined);
  session.can = value => value === 'nodes.view';
  assert.equal(model.nodeCount(session, p), undefined);
  assert.equal(model.nodeCount(session, { ...p, node_count: -1 }), undefined);
  assert.equal(model.nodeCount(session, { ...p, node_count: 0 }), 0);
});

test('editing · no-op and invalid fields do not write, count code points like Core', async () => {
  const ui = setup();
  const c = ui.controller;
  ui.edit(p, '  West ');
  await c.save();
  c.cancel();
  assert.equal(ui.view.form, undefined);
  ui.edit(p, '  ');
  await c.save();
  assert.equal(ui.view.form.problem, 'invalid');
  c.change('name', '🐾'.repeat(121));
  await c.save();
  c.change('name', '🐾'.repeat(120));
  c.change('description', 'я'.repeat(2001));
  await c.save();
  assert.equal(ui.calls.length, 0);
  c.change('description', 'я'.repeat(2000));
  await c.save();
  assert.equal(ui.calls.length, 1);
});

test('cancel · a second Escape resumes a dirty draft, only explicit discard removes it', async () => {
  const ui = setup();
  const c = ui.controller;
  ui.edit();
  c.cancel();
  assert.ok(ui.view.form.discard);
  await c.save();
  assert.equal(ui.calls.length, 0);
  c.cancel();
  c.discard();
  assert.equal(ui.view.form.draft.name.trim(), 'New project');
  c.cancel();
  c.discard();
  assert.equal(ui.view.form, undefined);
});

test('PATCH · preserve exact revision only for a versioned project and keep current selection', async () => {
  for (const project of [p, old]) {
    const ui = setup();
    ui.edit(project);
    await ui.controller.save();
    const [call] = ui.calls;
    assert.equal(call.method, 'PATCH');
    assert.equal(call.path, 'projects/' + project.id);
    assert.equal(call.project, project.id);
    assert.deepEqual(call.body, {
      name: 'New project', description: project.description,
      ...(project.versioned ? { expected_updated_at: v1 } : {}),
    });
    assert.equal(ui.reads, 1);
    assert.equal(ui.view.notice, 'saved');
    assert.deepEqual(ui.choices, []);
  }
});

test('create · double submit and delayed refresh cannot write twice, retry reads only', async () => {
  const ui = setup(true);
  const c = ui.controller;
  const post = Promise.withResolvers(), list = Promise.withResolvers();
  ui.handlers.POST = () => post.promise;
  ui.handlers.refresh = () => list.promise;
  ui.edit(null);
  const pending = c.save();
  await c.save();
  c.cancel();
  assert.equal(ui.view.phase, 'writing');
  post.resolve(created);
  await flush();
  assert.equal(ui.view.phase, 'refreshing');
  assert.equal(ui.view.notice, 'created');
  assert.equal(ui.view.form, undefined);
  await c.save();
  await c.refresh();
  list.reject(new Error('workspace_unavailable'));
  await pending;
  c.begin(null);
  await c.save();
  assert.ok(ui.view.stale);
  assert.equal(ui.view.form, undefined);
  assert.equal(ui.reads, 1);
  assert.deepEqual(ui.choices, []);
  ui.handlers.refresh = () => {};
  await c.refresh();
  assert.equal(ui.reads, 2);
  assert.deepEqual(ui.choices, [created.id]);
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.calls[0].method, 'POST');
  assert.equal(ui.calls[0].path, 'projects');
  assert.equal(ui.calls[0].project, '');
  assert.deepEqual(ui.calls[0].body, { name: 'New project', description: '' });
});

test('409 · retain draft, merge untouched fields, send latest revision only after explicit save', async () => {
  const ui = setup();
  const c = ui.controller;
  ui.handlers.PATCH = () => fail(409);
  ui.edit();
  await c.save();
  await c.save();
  assert.deepEqual(ui.calls.map(call => call.method), ['PATCH', 'GET']);
  assert.ok(ui.calls.every(call => call.path === 'projects/two' && call.project === 'two'));
  assert.equal(ui.view.form.latest, fresh);
  assert.equal(ui.view.form.draft.name, '  New project   ');
  assert.equal(ui.view.form.draft.description, p.description);
  c.rebase();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.view.form.draft.description, fresh.description);
  ui.handlers.PATCH = () => ({ ...fresh, name: 'New project' });
  await c.save();
  assert.deepEqual(ui.calls.at(-1).body, { name: 'New project', description: 'Netherlands', expected_updated_at: v2 });
  assert.equal(ui.view.notice, 'saved');
});

test('409 · failed reads and incompatible versions only retry the read, never downgrade to a blind write', async () => {
  const ui = setup();
  const c = ui.controller;
  ui.handlers.PATCH = () => fail(409);
  ui.handlers.GET = () => fail(503);
  ui.edit();
  await c.save();
  assert.equal(ui.view.form.problem, 'unavailable');
  for (const bad of [old, { ...p, versioned: undefined }, { ...fresh, updated_at: '' }]) {
    ui.handlers.GET = () => bad;
    await c.retryRead();
    c.rebase();
    await c.save();
    assert.equal(ui.view.form.problem, 'unavailable');
  }
  ui.handlers.GET = () => fresh;
  await c.retryRead();
  assert.equal(ui.view.form.latest, fresh);
  assert.equal(ui.calls.filter(call => call.method === 'PATCH').length, 1);
});

test('stale version · missing token must first reload the project', async () => {
  const ui = setup();
  ui.edit({ ...p, updated_at: '' });
  await ui.controller.save();
  assert.deepEqual(ui.calls.map(call => call.method), ['GET']);
  assert.equal(ui.view.form.problem, 'conflict');
});

test('lost access · hide immediately and refresh on 401/403/404 or before saving a removed project', async () => {
  for (const code of [401, 403, 404, null]) {
    const ui = setup();
    ui.edit();
    if (code) ui.handlers.PATCH = () => fail(code);
    else ui.session.projects = [old];
    ui.handlers.refresh = () => fail(503);
    await ui.controller.save();
    assert.equal(ui.view.notice, 'denied');
    assert.ok(ui.view.stale);
    assert.equal(ui.view.form, undefined);
    assert.equal(ui.reads, 1);
    assert.equal(ui.calls.length, code ? 1 : 0);
    assert.ok(!JSON.stringify(ui.view).includes('private data'));
  }
});

test('lost access · late project read cannot bring back a revoked editor', async () => {
  const ui = setup();
  const latest = Promise.withResolvers();
  ui.handlers.PATCH = () => fail(409);
  ui.handlers.GET = () => latest.promise;
  ui.edit();
  const save = ui.controller.save();
  await flush();
  ui.session.can = () => false;
  ui.controller.revoked();
  assert.equal(ui.view.form, undefined);
  assert.ok(ui.calls.at(-1).signal.aborted);
  latest.resolve(fresh);
  await save;
  assert.equal(ui.view.form, undefined);
});

test('timeout, malformed responses and wrong IDs are unconfirmed and never select a workspace', async () => {
  for (const handler of [() => fail(408), () => fail(504), () => ({}), () => old, () => p, () => fresh]) {
    const ui = setup();
    ui.handlers.PATCH = handler;
    ui.edit();
    await ui.controller.save();
    await ui.controller.save();
    assert.equal(ui.view.notice, 'unconfirmed');
    assert.equal(ui.reads, 1);
    assert.equal(ui.calls.length, 1);
    assert.deepEqual(ui.choices, []);
  }
});

test('unmount · a late success does not trigger a refresh or change the next account', async () => {
  const ui = setup(true);
  const response = Promise.withResolvers();
  ui.handlers.POST = () => response.promise;
  ui.edit(null);
  const save = ui.controller.save();
  ui.controller.close();
  assert.ok(ui.calls[0].signal.aborted);
  response.resolve(created);
  await save;
  assert.equal(ui.reads, 0);
  assert.deepEqual(ui.choices, []);
});
