'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const { pollVisible } = require('../components/new/operations/poll.cjs');

const source = fs.readFileSync(require.resolve('../components/new/operations/notification-mutes.tsx'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const date = (delta = 0) => new Date(1766160000000 + delta).toISOString();
const endpoint = '/api/v1/health/notification-mutes';
const provider = { source: 'iwtsy', port: 443 };
const site = { ...provider, site_id: 'edge1', label: 'South' };
const options = [
  { source: 'core' }, { source: 'xray' }, { source: 'peer:b', label: 'Peer' },
  provider, site, { ...site, site_id: 'edge2' }, { ...provider, region: 'south' },
  { ...provider, port: 8443 }, { source: 'latencylab', port: 443 },
];
const rule = { ...site, id: 'm1', created_at: date(), expires_at: null, author: 'Owner', reason: 'Maintenance' };
const report = { project: 'p', node_id: 'n+1', now: date(), ready: true, can_manage: true, options, rules: [] };
const create = { action: 'create', scope: site, seconds: 3600, reason: '  Maintenance  ' };
const revoke = { action: 'revoke', id: rule.id };
const flush = () => new Promise(resolve => setImmediate(resolve));
const text = n => Array.isArray(n) ? n.map(text).join('') :
  n?.props ? text(n.props.children) : ['string', 'number'].includes(typeof n) ? String(n) : '';
const walk = n => Array.isArray(n) ? n.flatMap(walk) : n?.props ? [n, ...walk(n.props.children)] : [];

// Run the JSX with a controlled component lifetime, the production visibility
// poller and server clock. Each request stays pending until the test answers it.
function screen(t, ru = true, manage = true) {
  const page = new EventTarget(), calls = [], timers = new Map(), slots = [];
  let i, tree, store, stop, elapsed = 0;
  t.mock.method(Date, 'now', () => 1900000000000 + elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  const clock = {
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(id) { timers.delete(id); },
  };
  function request(path, body, settings) {
    const { promise, resolve, reject } = Promise.withResolvers();
    calls.push({ path, body, settings, resolve, reject });
    return promise;
  }
  const api = { get: (path, settings) => request(path, undefined, settings), post: request };
  const hooks = {
    useState(initial) {
      const index = i++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], value => { slots[index] = value; }];
    },
    useRef(current) { return slots[i++] ??= { current }; },
    useSyncExternalStore(subscribe, snapshot) {
      stop ??= subscribe(() => {});
      return snapshot();
    },
    useEffect(effect, deps) {
      const prev = slots[i];
      slots[i++] = deps;
      if (!prev || deps.some((d, j) => d !== prev[j])) effect();
    },
  };
  const modules = {
    react: hooks,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { Bell: 'svg', BellOff: 'svg', Plus: 'svg', RefreshCw: 'svg', Clock3: 'svg' },
    '@/lib/state': { useText: () => (r, e) => ru ? r : e },
    './poll.cjs': { pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) },
    '../workspace/node-clock.mjs': require('../components/new/workspace/node-clock.mjs'),
    '../button': { Button: 'button' },
    '../select': { Select: 'select' },
    './notification-mutes.module.css': { default: {} },
  };
  const ui = {};
  new Function('require', 'exports', 'document', 'location', 'setTimeout', 'clearTimeout', js)(
    k => modules[k], ui, page, { hash: '#telegram-pauses' }, clock.setTimeout, clock.clearTimeout,
  );
  function render() {
    i = 0;
    tree = ui.NotificationMutes({ project: 'p', id: 'n+1', name: 'CDN', api, ru, manage });
    return text(tree);
  }
  render();
  store = slots[0];
  const find = (type, label) => walk(tree).find(n => n.type === type && (!label || text(n) === label));
  function click(label) {
    const b = find('button', label);
    assert.ok(b && !b.props.disabled, label);
    b.props.onClick();
    return render();
  }
  async function answer(fields, status) {
    const last = calls.at(-1);
    if (status) last.reject({ status });
    else last.resolve({ ...report, ...fields });
    await flush();
    render();
    return render();
  }
  function select(index, label) {
    const { props } = walk(tree).filter(n => n.type === 'select')[index];
    const option = props.options.find(o => o.label === label);
    assert.ok(option, label);
    props.onChange(option.value);
    return render();
  }
  function visible(on) {
    page.hidden = !on;
    page.dispatchEvent(new Event('visibilitychange'));
    return render();
  }
  t.after(() => stop());
  return {
    store, calls, timers, find, click, answer, select, visible, render, stop,
    advance: ms => { elapsed += ms; },
    reason: value => { find('textarea').props.onChange({ target: { value } }); return render(); },
  };
}

for (const ru of [true, false]) {
  const lang = ru ? 'ru' : 'en';
  test(lang + ' · confirm exact site, port, term and reason, then revoke by ID', async t => {
    const ui = screen(t, ru);
    assert.equal(ui.calls[0].path, endpoint + '?node_id=n%2B1');
    await ui.answer();
    ui.click(ru ? 'Добавить паузу' : 'Add pause');
    assert.equal(ui.find('select').props.options.length, 6);
    ui.select(0, 'IWTSY · TCP 443');
    ui.reason('  Maintenance  ');
    const submit = ru ? 'Приостановить' : 'Pause alerts';
    assert.ok(ui.find('button', submit).props.disabled);
    ui.select(1, (ru ? 'Точка' : 'Site') + ' · South · edge1');
    ui.click(ru ? '7 дней' : '7 days');
    assert.match(ui.render(), /CDN · IWTSY · TCP 443 · (Точка|Site) · South · edge1 · 7 (дней|days)/);
    ui.click(submit);
    await ui.store.refresh();
    await ui.store.run(create);
    assert.equal(ui.calls.length, 2);
    assert.equal(ui.calls[1].path, endpoint);
    assert.deepEqual(ui.calls[1].body, {
      project: 'p', node_id: 'n+1', action: 'create', source: 'iwtsy', port: 443,
      site_id: 'edge1', region: '', seconds: 604800, reason: 'Maintenance',
    });
    const expires_at = date(604800000);
    const saved = await ui.answer({ rules: [{ ...rule, expires_at }] });
    assert.match(saved, /Maintenance.*Owner/);
    assert.equal(ui.find('time').props.dateTime, expires_at);
    assert.equal(ui.find('textarea'), undefined);
    ui.click(ru ? 'Снять паузу' : 'Resume alerts');
    assert.deepEqual(ui.calls[2].body, { project: 'p', node_id: 'n+1', ...revoke });
    assert.doesNotMatch(await ui.answer(), /Maintenance/);
  });

  test(lang + ' · changed options cannot silently widen a site pause', async t => {
    const ui = screen(t, ru);
    await ui.answer();
    ui.click(ru ? 'Добавить паузу' : 'Add pause');
    ui.select(0, 'IWTSY · TCP 443');
    ui.select(1, (ru ? 'Точка' : 'Site') + ' · South · edge2');
    ui.reason('Reason');
    void ui.store.refresh();
    assert.match(await ui.answer({ options: [provider, site] }), /больше недоступен|no longer available/);
    assert.ok(ui.find('button', ru ? 'Приостановить' : 'Pause alerts').props.disabled);
    assert.equal(ui.find('textarea').props.value, 'Reason');
    void ui.store.refresh();
    const denied = await ui.answer({ can_manage: false, rules: [rule] });
    assert.doesNotMatch(denied, /Owner|Maintenance|Reason|Снять паузу|Resume alerts/);
    assert.match(denied, /edge1/);
    assert.equal(ui.find('textarea'), undefined);
    await ui.store.run(revoke);
    assert.equal(ui.calls.length, 3);
  });
}

test('locally read-only access also hides private fields and prevents mutations', async t => {
  const ui = screen(t, true, false);
  assert.doesNotMatch(await ui.answer({ rules: [rule] }), /Owner|Maintenance|Снять паузу|Добавить паузу/);
  await ui.store.run(revoke);
  assert.equal(ui.calls.length, 1);
});

test('older Watch disables creation but removed sources can still be revoked', async t => {
  const ui = screen(t);
  const value = await ui.answer({ ready: false, options: [], rules: [rule] });
  assert.match(value, /Watch.*Сохранено/);
  assert.doesNotMatch(value, /Добавить паузу|На паузе/);
  await ui.store.run(create);
  await ui.store.run({ ...revoke, id: 'other' });
  assert.equal(ui.calls.length, 1);
  ui.click('Снять паузу');
  assert.equal(ui.calls[1].body.id, 'm1');
});

test('trim Unicode reason, reject invalid fields, duplicate and removed targets before POST', async t => {
  const ui = screen(t);
  await ui.answer({ rules: [rule] });
  const scope = options[0];
  for (const change of [
    {}, { scope, seconds: 600 }, { scope: { source: 'peer:z' } }, { scope, reason: '   ' },
    { scope, reason: 'a\nb' }, { scope, reason: '😃'.repeat(301) },
  ]) await ui.store.run({ ...create, ...change });
  assert.equal(ui.calls.length, 1);
  for (const [seconds, index] of [[3600, 0], [86400, 1], [604800, 2], [0, 6], [0, 8]]) {
    const target = options[index];
    void ui.store.run({ ...create, scope: target, seconds, reason: '😃'.repeat(300) });
    const body = ui.calls.at(-1).body;
    assert.equal(body.seconds, seconds);
    assert.equal(body.source, target.source);
    assert.equal(body.region, target.region || '');
    assert.equal(body.port, target.port || 0);
    assert.equal(body.site_id, '');
    await ui.answer({ rules: [{ id: 'm2', ...target, created_at: date(), expires_at: null }] });
  }
});

test('expiry follows server time during a pending read and stale snapshots cannot renew a pause', async t => {
  const ui = screen(t);
  const rules = [{ ...rule, expires_at: date(5000) }];
  await ui.answer({ rules });
  assert.ok([...ui.timers.values()].includes(5000));
  void ui.store.refresh();
  ui.visible(false);
  ui.advance(5000);
  assert.doesNotMatch(ui.visible(true), /edge1/);
  assert.equal(ui.calls.length, 2);
  assert.doesNotMatch(await ui.answer({ rules }), /edge1/);
  ui.visible(false);
  ui.advance(85000);
  assert.match(ui.visible(true), /Нет свежих данных/);
  assert.doesNotMatch(await ui.answer({ rules: [rule] }), /edge1/);
  void ui.store.refresh();
  assert.match(await ui.answer({ rules: [rule], now: date(90000) }), /edge1/);
});

for (const status of [401, 403, 404]) {
  test(status + ' · old panel or lost permissions clear data and suspend automatic retries', async t => {
    const ui = screen(t);
    await ui.answer({ rules: [rule] });
    void ui.store.refresh();
    const message = await ui.answer(null, status);
    assert.match(message, status === 404 ? /недоступны/ : /Нет доступа/);
    assert.doesNotMatch(message, /Owner|Maintenance|edge1/);
    ui.visible(false);
    ui.visible(true);
    await flush();
    assert.equal(ui.calls.length, 2);
  });
}

for (const status of [409, 503]) {
  test(status + ' · conflicting or uncertain writes require a fresh read and are never replayed', async t => {
    const ui = screen(t);
    await ui.answer();
    void ui.store.run(create);
    const message = await ui.answer(null, status);
    assert.match(message, status === 409 ? /изменился/ : /Результат не подтверждён/);
    await ui.store.run(create);
    assert.equal(ui.calls.length, 2);
    void ui.store.refresh();
    assert.equal(ui.calls[2].body, undefined);
    assert.match(await ui.answer({ rules: [rule] }), /edge1/);
  });
}

test('discard cross-project, wrong-node, malformed and late responses', async t => {
  const ui = screen(t);
  for (const fields of [{ project: 'other' }, { node_id: 'n' }, { options: [{ source: 'iwtsy' }] }]) {
    const result = await ui.answer({ rules: [rule], ...fields });
    assert.match(result, /Нет свежих данных/);
    assert.doesNotMatch(result, /edge1/);
    void ui.store.refresh();
  }
  await ui.answer();
  void ui.store.run(create);
  ui.stop();
  ui.calls.at(-1).resolve({ ...report, rules: [rule] });
  await flush();
  assert.deepEqual(ui.store.snapshot(), {});
  assert.equal(ui.timers.size, 0);
});
