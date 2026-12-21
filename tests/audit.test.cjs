'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const source = fs.readFileSync(require.resolve('../app/new/audit-log/feed.ts'), 'utf8');
const lib = {};
new Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)(lib);
const { auditFeed, actionName, outcome, parsePage, localFilter, feedPath } = lib;
const entry = (id, fields) => ({
  id, actor_id: 'operator', actor_type: 'admin', resource_type: 'node', resource_id: 'edge-1',
  resource_name: 'Нидерланды', action: 'node.created', status: 'ok', summary: 'Начало регистрации',
  created_at: '2026-12-19T13:12:34Z', ...fields,
});
const batch = (n = 100) => Array.from({ length: n }, (_, i) => entry(n - i));
const page = (entries, more = false) => ({
  entries, limit: 25, has_more: more, next_before: more ? String(entries.at(-1).id) : '',
});
const flush = () => new Promise(setImmediate);
const denied = status => Object.assign(Error('private'), { status });
const params = path => new URL(path, 'https://example.invalid/').searchParams;
function state(t) {
  const calls = [], views = [];
  const feed = auditFeed((path, options) => {
    const op = Promise.withResolvers();
    calls.push({ path, ...options, ...op });
    return op.promise;
  }, 'p', v => views.push(v));
  t.after(() => feed.dispose());
  return {
    ...feed, calls, view: () => views.at(-1), ids: () => views.at(-1).entries.map(e => e.id),
    async answer(data, request = calls.at(-1)) {
      if (data instanceof Error) request.reject(data); else request.resolve(data);
      await flush();
    },
  };
}

test('the seven existing labels can be searched in both languages on either server', () => {
  for (const [action, ru, en] of [
    ['project.created', 'Создан проект', 'Project created'], ['project.updated', 'Изменён проект', 'Project updated'],
    ['auth.account.created', 'Создан пользователь', 'User created'], ['auth.account.updated', 'Изменён пользователь', 'User updated'],
    ['auth.account.deleted', 'Удалён пользователь', 'User deleted'], ['settings.updated', 'Изменены настройки', 'Settings changed'],
    ['auth.password.changed', 'Изменён пароль', 'Password changed'],
  ]) {
    assert.equal(actionName(action, true), ru);
    assert.equal(actionName(action, false), en);
    for (const query of [ru.toUpperCase(), en.toUpperCase()]) {
      assert.ok(params(feedPath(query, 'all', '')).getAll('action_alias').includes(action));
      assert.equal(localFilter([entry(9, { action })], query, 'all').length, 1);
    }
  }
  assert.equal(actionName('constructor', true), 'constructor');
  assert.equal(params(feedPath(' ', 'all', '')).getAll('action_alias').length, 0);
});

test('server search preserves literal punctuation, full text and aliases without faking a total', () => {
  const path = params(feedPath('  100%_? # &  ', 'failed', '86'));
  assert.equal(path.get('q'), '100%_? # &');
  assert.equal(path.get('before_id'), '86');
  assert.equal(path.get('outcome'), 'failed');
  assert.equal(path.get('limit'), '25');
  assert.equal(path.get('view'), 'feed');
  assert.equal(path.has('total'), false);
  assert.deepEqual(params(feedPath('пользователь', 'ok', '')).getAll('action_alias'),
    ['auth.account.created', 'auth.account.updated', 'auth.account.deleted']);
  assert.ok(params(feedPath('e', 'all', '')).getAll('action_alias').length <= 64);
});

test('legacy matching covers the same visible fields and outcomes, including unknown results', () => {
  for (const term of ['operator', 'NODE.CREATED', 'Нидерланды', 'edge-1', 'начало', 'ok'])
    assert.equal(localFilter([entry(1)], term, 'all').length, 1);
  assert.equal(localFilter([entry(1, { resource_type: 'server' })], 'server', 'ok').length, 1);
  for (const status of ['ok', 'success']) assert.equal(outcome(status), 'ok');
  for (const status of ['failed', 'error', 'denied']) assert.equal(outcome(status), 'failed');
  for (const status of ['', 'other', undefined]) assert.equal(outcome(status), 'unknown');
  assert.deepEqual(localFilter([entry(1)], '', 'unknown'), []);
});

test('raw request fields and address details never enter the view, even on legacy pages', () => {
  const data = entry(17, {
    path: '/api/v1/auth/internal', method: 'DELETE', ip: '192.0.2.1', metadata: { credential: 'private' },
    summary: 'Отказ /private/path https://example.invalid/secret 192.0.2.4:443 2001:db8::1',
    actor_id: '192.0.2.3', created_at: 'bad',
  });
  for (const raw of [page([data]), { entries: [data] }]) {
    const decoded = parsePage(raw);
    assert.doesNotMatch(JSON.stringify(decoded), /private|credential|secret|192\.0|2001:db8|internal|DELETE/);
    assert.equal(decoded.entries[0].created_at, '');
    assert.match(decoded.entries[0].summary, /Отказ/);
  }
});

test('malformed, duplicate and out-of-order results do not advance the cursor', () => {
  for (const bad of [null, {}, { entries: [null] }, { entries: batch(101) }, page(batch(26)),
    page([entry(2), entry(2)]), page([entry(1), entry(2)]), page([entry(0)]),
    { ...page([entry(2)]), next_before: '2' }, { ...page([entry(2)], true), next_before: '1' },
    { ...page([]), next_before: null }, { entries: [], has_more: false }])
    assert.throws(() => parsePage(bad));
  assert.throws(() => parsePage(page([entry(12)]), '12'));
  assert.deepEqual(parsePage(page([])).entries, []);
  assert.equal(parsePage(page([entry('9007199254740995')], true)).cursor, '9007199254740995');
});

test('the cursor stack supports previous, next and a first-page refresh after concurrent inserts', async t => {
  const ui = state(t);
  void ui.poll();
  await ui.answer(page([entry(9), entry(8)], true));
  assert.equal(ui.view().mode, 'feed');
  assert.equal(ui.calls[0].project, 'p');
  void ui.move(true);
  void ui.move(true);
  assert.equal(ui.calls.length, 2);
  assert.equal(params(ui.calls.at(-1).path).get('before_id'), '8');
  await ui.answer(page([entry(7)], true));
  void ui.move(true);
  await ui.answer(page([entry(4)]));
  assert.equal(ui.view().page, 3);
  assert.equal(ui.view().more, false);
  void ui.move(false);
  assert.equal(params(ui.calls.at(-1).path).get('before_id'), '8');
  await ui.answer(page([entry(7)], true));
  assert.equal(ui.view().page, 2);
  void ui.refresh();
  assert.equal(params(ui.calls.at(-1).path).has('before_id'), false);
  await ui.answer(page([entry(10), entry(9)], true));
  assert.deepEqual(ui.ids(), ['10', '9']);
  assert.equal(ui.view().page, 1);
});

test('filter changes discard page history and ignore an older request resolving late', async t => {
  const ui = state(t);
  void ui.poll();
  await ui.answer(page([entry(19)], true));
  void ui.move(true);
  const old = ui.calls.at(-1);
  void ui.filter('user created', 'failed');
  assert.equal(old.signal.aborted, true);
  assert.equal(params(ui.calls.at(-1).path).has('before_id'), false);
  await ui.answer(page([entry(14, { status: 'denied', action: 'auth.account.created' })]));
  await ui.answer(page([entry(16)]), old);
  assert.equal(ui.view().page, 1);
  assert.equal(ui.view().outcome, 'failed');
  assert.deepEqual(ui.ids(), ['14']);
});

test('the older Core batch is reloaded without search, cursor, or outcome; local navigation needs no extra requests', async t => {
  const ui = state(t);
  void ui.filter('Node created', 'ok');
  await ui.answer({ entries: [], items: [], has_more: true, total: 115 });
  assert.equal(ui.calls.at(-1).path, 'audit-log?limit=100');
  const entries = batch();
  await ui.answer({ entries, items: entries, total: 600, has_more: true });
  assert.equal(ui.view().mode, 'legacy');
  assert.equal(ui.view().available, 100);
  assert.equal(ui.ids().length, 25);
  ui.move(true);
  assert.equal(ui.ids()[0], '75');
  ui.move(false);
  assert.equal(ui.ids()[0], '100');
  ui.filter('Нидерланды', 'failed');
  assert.deepEqual(ui.ids(), []);
  assert.equal(ui.calls.length, 2);
  void ui.refresh();
  await ui.answer(page([]));
  assert.equal(ui.view().mode, 'feed');
});

test('standalone Engine uses its first batch, with last-page controls and explicit count', async t => {
  const ui = state(t);
  void ui.poll();
  await ui.answer({ entries: batch(26) });
  assert.equal(ui.view().available, 26);
  ui.move(true);
  assert.equal(ui.view().more, false);
  assert.deepEqual(ui.ids(), ['1']);
  assert.equal(ui.calls.length, 1);
  void ui.poll();
  ui.filter('edge', 'all');
  await ui.answer(denied(403));
  assert.equal(ui.view().phase, 'denied');
  assert.deepEqual(ui.ids(), []);
});

test('UTF-8 byte limit and debounce prevent obsolete requests', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ui = state(t);
  ui.filter('я'.repeat(129), 'all', true);
  assert.equal(ui.view().phase, 'invalid');
  ui.filter('a\0b', 'all');
  assert.equal(ui.calls.length, 0);
  ui.filter('я'.repeat(128), 'all', true);
  t.mock.timers.tick(250);
  ui.filter('updated', 'ok', true);
  t.mock.timers.tick(299);
  assert.equal(ui.calls.length, 0);
  t.mock.timers.tick(1);
  assert.equal(ui.calls.length, 1);
  assert.equal(params(ui.calls[0].path).get('q'), 'updated');
  await ui.answer(page([]));
});

for (const status of [401, 403]) test('denial ' + status + ' drops content, cached batches and pending search', async t => {
  const ui = state(t);
  void ui.poll();
  const old = ui.calls[0];
  void ui.filter('sensitive', 'unknown');
  await ui.answer(denied(status));
  await ui.answer(page([entry(9)]), old);
  await ui.poll();
  assert.equal(ui.view().phase, 'denied');
  assert.equal(ui.view().query, '');
  assert.deepEqual(ui.ids(), []);
  assert.equal(ui.calls.length, 2);
  void ui.retry();
  await ui.answer(page([entry(10)]));
  assert.equal(ui.view().phase, 'ready');
});

test('a 503 retries the same page. Unmount aborts work and prevents a late publication', async t => {
  const ui = state(t);
  void ui.poll();
  await ui.answer(page([entry(91)], true));
  void ui.move(true);
  const path = ui.calls.at(-1).path;
  await ui.answer(denied(503));
  assert.equal(ui.view().phase, 'error');
  assert.deepEqual(ui.ids(), []);
  void ui.retry();
  assert.equal(ui.calls.at(-1).path, path);
  await ui.answer(page([entry(70)]));
  assert.deepEqual(ui.ids(), ['70']);
  void ui.poll();
  ui.dispose();
  assert.equal(ui.calls.at(-1).signal.aborted, true);
  await ui.answer(page([entry(71)]));
  assert.deepEqual(ui.ids(), ['70']);
});

test('a username of system is distinct from a system actor; clock times survive address redaction', () => {
  const values = entry(5, { actor_id: 'system', actor_type: 'admin',
    summary: 'Смена окна с 12:34:56 до 23:59:59 · ::1 · 2001:0db8:0:0:0:0:0:1' });
  const row = parsePage(page([values])).entries[0];
  assert.equal(row.summary, 'Смена окна с 12:34:56 до 23:59:59 · … · …');
  assert.deepEqual(lib.actorName(row, true), { type: 'Администратор', name: 'system' });
  assert.equal(lib.actorName({ ...row, actor_type: 'system' }, true).name, 'Система');
  assert.equal(lib.actorName({ ...row, actor_type: 'system' }, false).name, 'System');
});

test('the project filter resets the cursor and keeps the selected outcome and search', async t => {
  const ui = state(t);
  const local = entry(30, { project_id: 'p' });
  const external = entry(29, { project_id: 'other' });
  ui.poll();
  await ui.answer({ ...page([local, external], true), scope_project_id: '' });
  assert.equal(ui.view().canScope, true);
  ui.move(true);
  const stale = ui.calls.at(-1);
  ui.scope(true);
  assert(stale.signal.aborted);
  assert.equal(params(ui.calls.at(-1).path).get('project_id'), 'p');
  assert.equal(params(ui.calls.at(-1).path).has('before_id'), false);
  await ui.answer({ ...page([local]), scope_project_id: 'p' });
  await ui.answer({ ...page([entry(20)]), scope_project_id: '' }, stale);
  assert.deepEqual(ui.ids(), ['30']);
  ui.filter('operator', 'ok');
  const q = params(ui.calls.at(-1).path);
  assert.equal(q.get('project_id'), 'p');
  assert.equal(q.get('outcome'), 'ok');
  assert.equal(q.get('q'), 'operator');
  await ui.answer({ ...page([local]), scope_project_id: 'p' });
  ui.clear();
  assert.equal(params(ui.calls.at(-1).path).has('project_id'), false);
  await ui.answer({ ...page([local, external]), scope_project_id: '' });
  assert.deepEqual(ui.ids(), ['30','29']);
  assert.equal(ui.view().currentOnly, false);
});

test('scoped views fail closed on missing scope, mismatched records or legacy responses', async t => {
  const ui = state(t);
  ui.poll();
  await ui.answer({ ...page([]), scope_project_id: '' });
  for (const raw of [page([]), { entries: [] }, { ...page([]), scope_project_id: 'x' },
    { ...page([entry(4, { project_id: 'other' })]), scope_project_id: 'p' }]) {
    ui.scope(true);
    await ui.answer(raw);
    assert.deepEqual(ui.ids(), []);
    assert.equal(ui.view().phase, 'error');
  }
  ui.retry();
  await ui.answer(denied(403));
  assert.equal(ui.view().canScope, false);
  assert.equal(ui.view().currentOnly, false);
  assert.equal(ui.view().phase, 'denied');
});

test('project controls stay hidden on older servers, invalid separators do not go to the server', async t => {
  const ui = state(t);
  ui.poll();
  await ui.answer(page([entry(2)]));
  ui.scope(true);
  assert.equal(ui.view().canScope, false);
  assert.equal(ui.calls.length, 1);
  ui.filter('bad\x1fdata', 'ok');
  assert.equal(ui.view().phase, 'invalid');
  assert.equal(ui.calls.length, 1);
});
