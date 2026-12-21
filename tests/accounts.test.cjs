'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const runtime = require('react/jsx-runtime');

function load(file, dependencies = {}) {
  const js = ts.transpileModule(fs.readFileSync(require.resolve('../app/new/accounts/' + file), 'utf8'), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const output = {};
  new Function('exports', 'require', js)(output, name => dependencies[name]);
  return output;
}
const m = load('model.ts');
const { directoryController } = load('directory.ts', { './model': m });
const actor = { id: 'owner', permissions: ['*'], is_bootstrap_superuser: true };
const manager = { id: 'manager', permissions: ['accounts.manage', 'nodes.view'], is_bootstrap_superuser: false };
const target = { id: 'a', username: 'operator', display_name: 'Local User', permissions: ['nodes.view'],
  project_ids: ['p'], is_bootstrap_superuser: false, status: 'active' };
const groups = [
  { key: 'global', permissions: ['global.admin'] }, { key: 'nodes', permissions: ['nodes.view', 'nodes.edit'] },
  { key: 'accounts', permissions: ['accounts.manage'] }, { key: 'settings', permissions: ['settings.manage'] },
];
const directory = { accounts: [target], actor, groups };
const projects = [{ id: 'p', name: 'Team' }, { id: 'q', name: 'Other' }];
const edit = { kind: 'edit', row: target };
const destroy = { kind: 'delete', row: target };
const draft = { ...m.initialDraft(target, 'p'), display_name: 'New Name' };
const submit = { actor, intent: edit, draft, password: '', confirmation: '' };
const flush = () => new Promise(setImmediate);
const reject = status => { throw Object.assign(Error('private error'), { status }); };

function setup(as = actor) {
  const calls = [], events = [], fresh = { ...directory, actor: as };
  const handlers = {
    'auth/accounts': () => ({ accounts: fresh.accounts }),
    'auth/permissions': () => ({ groups, permissions: fresh.actor.permissions, is_bootstrap_superuser: fresh.actor.is_bootstrap_superuser }),
    'auth/me': () => fresh.actor,
    PATCH: patch => ({ ...target, ...patch }),
    DELETE: () => ({ status: 'account deleted' }),
    POST: value => ({ ...target, username: value.username, display_name: value.display_name || value.username }),
  };
  const call = async (path, options) => {
    calls.push({ path, ...options });
    return handlers[options.method || path](options.body, options.signal);
  };
  const callbacks = Object.fromEntries(['activity', 'failed', 'loaded', 'problem', 'finish'].map(name =>
    [name, value => events.push([name, value])]));
  return { calls, handlers, events, fresh, writes: () => calls.filter(c => c.method),
    log: k => events.filter(([name]) => name === k).map(([, value]) => value),
    controller: directoryController(call, as, 'p', callbacks) };
}

test('search combines name, project, permission and status without hiding unassigned accounts', () => {
  const list = [target, { ...target, id: 'b', project_ids: [], status: 'disabled' },
    { ...target, ...actor, project_ids: [] }];
  assert.deepEqual(m.matching(list, 'local TEAM .view', 'active', '', projects), [target]);
  assert.deepEqual(m.matching(list, 'operator', '', 'unassigned', projects), [list[1]]);
  assert.deepEqual(m.matching(list, '', '', 'id:q', projects), [list[2]]);
});

test('project wildcard is separate from global access and preserves other explicit capabilities', () => {
  assert.equal(m.canGive(manager, '*'), false);
  assert.equal(m.canGive({ ...manager, permissions: ['*'] }, 'subscribers.view'), true);
  assert.equal(m.canGive({ ...manager, permissions: ['*'] }, 'settings.manage'), false);
  assert.equal(m.canGive({ ...manager, permissions: ['global.admin'] }, 'global.admin'), false);
  assert.equal(m.canGive(actor, 'global.admin'), true);
  const a = m.togglePermission(['nodes.edit', 'settings.manage'], '*');
  assert.deepEqual(a, ['settings.manage', '*']);
  assert.deepEqual(m.togglePermission(a, '*'), ['settings.manage']);
  assert.deepEqual(m.togglePermission(a, 'global.admin'), ['global.admin']);
});

test('protected records allow only a name change and no delete', () => {
  for (const row of [{ ...target, ...actor }, { ...target, id: 'bootstrap', is_bootstrap_superuser: true }]) {
    const data = { ...directory, accounts: [row] };
    const next = { ...m.initialDraft(row, 'p'), display_name: 'New Name' };
    const operation = { kind: 'edit', row };
    assert.deepEqual(m.mutation(operation, next, data, 'p', '', '').body, { display_name: 'New Name' });
    for (const field of [{ project_ids: [] }, { status: 'disabled' }, { permissions: ['nodes.edit'] }])
      assert.equal(m.validate(operation, { ...next, ...field }, data, 'p'), 'forbidden');
    assert.equal(m.mutation({ kind: 'delete', row }, next, data, 'p', '', row.username), 'forbidden');
  }
});

test('unknown stored grants survive name patches. Only the owner may unassign an existing account', () => {
  const row = { ...target, permissions: ['legacy'] };
  const name = { ...m.initialDraft(row, 'p'), display_name: 'Short' };
  const result = m.mutation({ kind: 'edit', row }, name, { ...directory, accounts: [row] }, 'p', '', '');
  assert.deepEqual(result.body, { display_name: 'Short' });
  assert.equal(m.validate(edit, { ...draft, project_ids: [] }, directory, 'p'), null);
  const local = { ...directory, actor: manager };
  assert.equal(m.validate(edit, { ...draft, project_ids: [] }, local, 'p'), 'project');
  assert.equal(m.validate({ kind: 'create' }, { ...draft, project_ids: ['q'] }, local, 'p'), 'project');
  assert.equal(m.validate(edit, { ...draft, permissions: ['settings.manage'] }, local, 'p'), 'forbidden');
});

test('password byte bounds and exact username confirmation match the write contract', () => {
  for (const p of ['       ', '        ', '1234567', 'т'.repeat(37)]) assert.equal(m.validPassword(p), false);
  for (const p of ['т'.repeat(4), 'т'.repeat(36)]) assert.equal(m.validPassword(p), true);
  assert.equal(m.mutation(destroy, draft, directory, 'p', '', 'operator '), 'confirm');
  assert.deepEqual(m.mutation(destroy, draft, directory, 'p', '', 'operator'), { path: 'auth/accounts/a', method: 'DELETE' });
});

test('preflight, small patch and independent readback are serialized with a captured workspace', async () => {
  for (const user of [actor, manager]) {
    const ui = setup(user);
    const pending = Promise.withResolvers();
    ui.handlers.PATCH = () => pending.promise;
    const task = ui.controller.save({ ...submit, actor: user });
    await flush();
    await ui.controller.save({ ...submit, actor: user });
    await ui.controller.refresh();
    assert.equal(ui.calls.length, 4);
    assert.deepEqual(ui.writes()[0].body, { display_name: 'New Name' });
    assert.ok(ui.calls.every(call => call.project === (user === actor ? '' : 'p')));
    pending.resolve({ ...target, ...draft });
    await task;
    assert.equal(ui.calls.length, 7);
    assert.deepEqual(ui.log('finish'), ['saved']);
  }
});

test('changed target, lost grant and changed identity prevent edits to old data', async () => {
  const ui = setup();
  ui.fresh.accounts = [{ ...target, status: 'invited' }];
  await ui.controller.save(submit);
  assert.deepEqual(ui.log('problem'), ['changed']);
  ui.fresh.actor = manager;
  await ui.controller.save(submit);
  assert.deepEqual(ui.log('failed'), ['denied']);
  const scoped = setup(manager);
  scoped.fresh.actor = { ...manager, permissions: ['accounts.manage'] };
  await scoped.controller.save({ ...submit, actor: manager });
  assert.deepEqual(scoped.log('finish'), ['accessChanged']);
  scoped.fresh.actor = { ...manager, permissions: ['nodes.view'] };
  await scoped.controller.refresh();
  assert.deepEqual(scoped.log('failed'), ['denied']);
  assert.equal(ui.writes().length + scoped.writes().length, 0);
});

test('a denied response wins over a faster 503 and does not wait for a stalled sibling', async () => {
  const ui = setup();
  await ui.controller.refresh();
  ui.handlers['auth/accounts'] = () => reject(503);
  ui.handlers['auth/permissions'] = async () => { await flush(); reject(403); };
  ui.handlers['auth/me'] = () => new Promise(() => {});
  await ui.controller.refresh();
  assert.deepEqual(ui.log('failed'), ['denied']);
  assert.ok(ui.calls.at(-1).signal.aborted);
});

test('invalid or out-of-project data never replaces a verified list', async () => {
  const ui = setup(manager);
  ui.fresh.accounts = [{ ...target, project_ids: ['q'] }];
  await ui.controller.refresh();
  ui.fresh.accounts = [target, target];
  await ui.controller.refresh();
  ui.fresh.accounts = [{ ...target, project_ids: null }];
  await ui.controller.refresh();
  assert.deepEqual(ui.log('failed'), ['denied', 'stale', 'stale']);
  assert.deepEqual(ui.log('loaded'), []);
});

test('malformed write responses or ambiguous failures refresh without claiming success or retrying', async () => {
  for (const response of [() => ({}), () => target, () => reject(504), () => reject(500)]) {
    const ui = setup();
    ui.handlers.PATCH = response;
    await ui.controller.save(submit);
    assert.deepEqual(ui.log('finish'), ['uncertain']);
    assert.equal(ui.log('loaded').length, 2);
    assert.equal(ui.writes().length, 1);
  }
  const ui = setup();
  ui.handlers.DELETE = () => ({ status: 'ok' });
  await ui.controller.save({ ...submit, intent: destroy, confirmation: 'operator' });
  assert.deepEqual(ui.log('finish'), ['uncertain']);
});

test('POST excludes status and client-only fields, and 409 preserves a correctable draft', async () => {
  const ui = setup();
  ui.handlers.POST = () => reject(409);
  await ui.controller.save({ ...submit, intent: { kind: 'create' }, password: 'fake-test-value' });
  assert.deepEqual(ui.log('problem'), ['duplicate']);
  assert.deepEqual(Object.keys(ui.writes()[0].body).sort(), ['display_name', 'password', 'permissions', 'project_ids', 'username']);
  assert.equal(ui.log('finish').length, 0);
});

test('a closed project aborts reads, ignores late results and cancels preflight', async () => {
  const ui = setup();
  const slow = Promise.withResolvers();
  ui.handlers['auth/me'] = () => slow.promise;
  const pending = ui.controller.save(submit);
  await flush();
  ui.controller.close();
  assert.ok(ui.calls.every(call => call.signal.aborted));
  slow.resolve(actor);
  await pending;
  assert.equal(ui.writes().length, 0);
  assert.deepEqual(ui.log('loaded'), []);
});

test('404 for a scoped account list clears access, but 404 on an individual write refreshes the list', async () => {
  const ui = setup(manager);
  ui.handlers['auth/accounts'] = () => reject(404);
  await ui.controller.refresh();
  assert.deepEqual(ui.log('failed'), ['denied']);
  const other = setup(manager);
  other.handlers.PATCH = () => reject(404);
  await other.controller.save({ ...submit, actor: manager });
  assert.deepEqual(other.log('finish'), ['unavailable']);
  assert.equal(other.log('loaded').length, 2);
});

const flat = tree => Array.isArray(tree) ? tree.flatMap(flat) : tree?.props
  ? [tree, ...flat(tree.props.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join('') : tree?.props
  ? text(tree.props.children) : typeof tree === 'string' ? tree : '';
function screen(lang, intent) {
  let index = 0, tree, closed = 0;
  const hooks = [], writes = [], body = { scrollTop: 0 };
  const react = {
    useState(value) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof value === 'function' ? value() : value;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
    useRef(current) { return react.useState({ current })[0]; },
    useEffect(effect) { effect(); },
  };
  const { AccountEditor } = load('editor.tsx', {
    react, 'react/jsx-runtime': runtime,
    '@/components/new/dialog': { Dialog: 'dialog' }, '@/components/new/input': { Input: 'input' },
    '@/components/new/button': { Button: 'button' }, '@/components/new/select': { Select: 'select' },
    '@/lib/state': { useText: () => (r, e) => lang === 'ru' ? r : e },
    './model': m, './accounts.module.css': { default: {} },
  });
  const props = { actor, directory, projects, project: 'p', intent, busy: false, reading: false, stale: false,
    close() { closed++; }, save(request) { writes.push(request); }, reset() {} };
  const element = (field, value) => flat([tree, tree.props.footer]).find(el => el.props[field] === value);
  const input = id => element('id', 'account-' + id);
  const render = () => {
    index = 0;
    tree = AccountEditor(props);
    const dialog = element('data-account-dialog', intent.kind);
    dialog.props.ref.current = { parentElement: body };
    if (input('password')) input('password').props.ref.current ??= { value: '' };
  };
  render();
  return {
    writes, body, props, render, input, element,
    closed: () => closed, text: () => text(tree),
    step: () => element('data-account-dialog', intent.kind).props['data-step'],
    next() {
      const button = element('data-next', '');
      assert.equal(button.props.disabled, false);
      button.props.onClick(); render();
    },
    enter(key, value) {
      if (key === 'password') input(key).props.ref.current.value = value;
      input(key).props.onChange({ target: { value } }); render();
    },
    escape() { tree.props.onClose(); render(); },
  };
}
for (const lang of ['ru', 'en']) {
  test(lang + ' creation requires a password and permission, review never includes the password', () => {
    const ui = screen(lang, { kind: 'create' });
    ui.enter('login', 'new');
    ui.enter('password', 'short');
    ui.next();
    assert.equal(ui.step(), 'identity');
    ui.enter('password', 'fake-test-value');
    ui.next();
    assert.equal(ui.step(), 'access');
    ui.body.scrollTop = 500;
    ui.next();
    assert.equal(ui.step(), 'access');
    assert.equal(ui.body.scrollTop, 0);
    const grant = ui.element('data-grant', 'nodes.view');
    flat(grant).find(el => el.type === 'input').props.onChange();
    ui.render();
    ui.next();
    assert.equal(ui.step(), 'review');
    assert.doesNotMatch(ui.text(), /fake-test-value/);
    ui.next();
    assert.deepEqual(ui.writes[0].draft.permissions, ['nodes.view']);
    assert.equal(ui.writes[0].password, 'fake-test-value');
  });
  test(lang + ' Escape never discards an edit without confirmation. Updates block conflicting records', () => {
    const ui = screen(lang, edit);
    ui.enter('name', 'Updated');
    ui.escape();
    ui.escape();
    assert.equal(ui.closed(), 0);
    assert.equal(ui.input('name').props.value, 'Updated');
    ui.next(); ui.next();
    assert.equal(ui.step(), 'review');
    ui.props.directory = { ...directory, accounts: [{ ...target, display_name: 'Elsewhere' }] };
    ui.render();
    assert.equal(ui.element('data-next', ''), undefined);
    assert.equal(ui.writes.length, 0);
  });
  test(lang + ' delete requires an exact username even after automatic refresh', () => {
    const ui = screen(lang, destroy);
    ui.enter('delete', 'OPERATOR');
    assert.equal(ui.element('data-next', '').props.disabled, true);
    ui.enter('delete', 'operator');
    ui.props.stale = true;
    ui.render();
    assert.equal(ui.element('data-next', '').props.disabled, true);
    ui.props.stale = false;
    ui.render();
    ui.next();
    assert.equal(ui.writes[0].confirmation, 'operator');
  });
}
