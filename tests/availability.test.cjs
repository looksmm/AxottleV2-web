'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Availability,
  canReadAvailability,
  agentHint,
} = require('../components/new/operations/availability.cjs');

const at = 1766160000;
const now = new Date(at * 1000).toISOString();
const day = Math.floor(at / 86400);
const sample = { at, total: 1, ok: 1, code: 'ok', http: 403, server_hello: true, sent: 182, read: 755 };
const alarm = { at, total: 3, ok: 2, code: 'tunnel', alarm: true, flows: 1 };
const incident = { status: 'incident', since: at - 90, title: 'Проверка', percent: 67 };
const node = (fields = {}) => ({
  id: 'a',
  name: 'Edge',
  host: 'edge.example',
  management_mode: 'axottle_managed',
  has_agent: true,
  live: true,
  capable: true,
  supported: true,
  relay: null,
  updated_at: now,
  paused: false,
  stale: false,
  signal: { status: 'ok' },
  incident_sources: [],
  ...fields,
});
const report = (...nodes) => ({
  project: 'p',
  scheduler: true,
  peers: true,
  pair: true,
  https: true,
  confirm: 3,
  recover: 3,
  names: { a: 'Edge', b: 'Peer', c: 'Inactive' },
  days: 7,
  nodes,
  now,
});
const detail = (fields = {}) =>
  report(
    node({
      ip: '192.0.2.6',
      sources: { core: sample, xray: alarm },
      peer_ids: ['b'],
      history: [
        { ...sample, source: 'core' },
        { ...alarm, source: 'xray' },
      ],
      daily: [{ source: 'core', day, ok: 1, total: 2 }],
      signal: incident,
      incident_sources: ['xray'],
      ...fields,
    }),
  );
const by = (n, check) =>
  !n?.children ? [] : [...(check(n) ? [n] : []), ...n.children.flatMap((c) => by(c, check))];
const text = (n) =>
  n?.children
    ? n.children.map(text).filter(Boolean).join(' ').replace(/\s+/g, ' ')
    : ['number', 'string'].includes(typeof n)
      ? String(n)
      : '';
const elements = (n, type) => by(n, (e) => e.type === type);
const area = (n, name) => by(n, (e) => e.props.className?.split(' ').includes('av-' + name));
const source = (n, key) => area(n, 'source').find((e) => e.props['data-source'] === key);
const state = (n) => n.props['data-state'];
const button = (n, label) => elements(n, 'button').find((b) => text(b) === label);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function screen(t, initial, options = {}) {
  const timers = new Map(),
    calls = [],
    slots = [];
  global.document = new EventTarget();
  t.mock.method(global, 'setTimeout', (fn, delay) => {
    timers.set(fn, delay);
    return fn;
  });
  t.mock.method(global, 'clearTimeout', (fn) => timers.delete(fn));
  const loader = { get: () => initial };
  const api = {
    async get(path, settings) {
      calls.push(path);
      assert.ok(settings.timeout > 0);
      return loader.get();
    },
  };
  let index, previous, stop, tree;
  let input = { project: 'p', lang: 'ru', ...options };
  const React = {
    createElement(type, props, ...children) {
      if (type === 'SectionIntro') children = [props.title, props.context, props.description, props.actions];
      return { type, props: props || {}, children: children.flat() };
    },
    useState(initial) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      return [
        slots[i],
        (value) => {
          slots[i] = typeof value === 'function' ? value(slots[i]) : value;
        },
      ];
    },
    useRef(current) {
      return (slots[index++] ??= { current });
    },
    useEffect(effect, deps) {
      if (!previous || deps.some((v, j) => v !== previous[j])) {
        stop?.();
        previous = deps;
        stop = effect();
      }
    },
  };
  t.after(() => {
    stop();
    delete global.document;
  });
  function render(props = {}) {
    index = 0;
    input = { ...input, ...props };
    tree = Availability({ React, api, SectionIntro: 'SectionIntro', Button: 'button', ...input });
    return tree;
  }
  async function settle() {
    await flush();
    return render();
  }
  async function click(label) {
    const b = button(tree, label);
    assert.ok(b, label);
    assert.ok(!b.props.disabled);
    await b.props.onClick();
    return settle();
  }
  async function tick() {
    const polls = [...timers].filter(([fn]) => fn.name !== 'present');
    assert.deepEqual(
      polls.map(([, delay]) => delay),
      [30000],
    );
    assert.ok(timers.size <= 2, 'at most one local expiry deadline');
    const [[fn]] = polls;
    timers.delete(fn);
    await fn();
    return settle();
  }
  function hide(hidden) {
    document.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  render();
  return { render, settle, click, tick, hide, calls, timers, loader, stop: () => stop() };
}

test('availability matches Core permissions and distinguishes agentless from absent, offline and obsolete agents', () => {
  const allowed = (...permissions) => canReadAvailability((p) => permissions.includes(p));
  assert.equal(allowed('nodes.view'), false);
  for (const permission of ['health.view', 'health.manage', 'settings.view', 'settings.manage']) {
    assert.equal(allowed(permission), false);
    assert.equal(allowed(permission, 'nodes.view'), true);
  }
  const hint = (n) => agentHint(n, (r) => r);
  assert.equal(hint({ has_agent: false, management_mode: 'agentless' }), 'Без агента');
  assert.equal(hint({ has_agent: false }), 'Агент отсутствует');
  assert.equal(hint({ has_agent: true, live: false }), 'Нет связи');
  assert.equal(hint({ live: true, capable: false }), 'Обновите агент');
  assert.equal(hint({ live: true, capable: true, supported: false }), 'Нужны домен и публичный IP');
  assert.equal(hint(node()), 'edge.example');
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(
    lang + ' · managed overview, pending, stale, pause, independent exclusions and matching links',
    async (t) => {
      const names = 'long.edge.'.repeat(45);
      const ui = screen(
        t,
        report(
          node(),
          node({ id: 'n+2', name: names, signal: incident, incident_sources: ['xray', 'b'] }),
          node({ id: 'late', stale: true, signal: incident }),
          node({ id: 'paused', paused: true, signal: incident }),
          node({ id: 'retry', signal: { status: 'pending' } }),
          node({ id: 'empty', signal: { status: 'unknown' } }),
          node({ id: 'agentless', name: 'Ignored', management_mode: 'agentless', signal: incident }),
        ),
        { lang },
      );
      const root = await ui.settle();
      assert.deepEqual(ui.calls, ['/api/v1/health/availability']);
      assert.deepEqual(area(root, 'node').map(state), [
        'ok',
        'incident',
        'stale',
        'paused',
        'pending',
        'unknown',
      ]);
      assert.doesNotMatch(text(root), /Ignored|Проверка/);
      const card = area(root, 'node')[1];
      assert.match(text(card), ru ? /Xray · HTTPS с нод · Peer/ : /Xray · HTTPS from peers · Peer/);
      assert.ok(text(card).includes(names));
      assert.equal(elements(card, 'a')[0].props.href, '/new/nodes/n%2B2?tab=monitoring');
      const stats = elements(area(root, 'stats')[0], 'button');
      assert.deepEqual(
        stats.map((b) => Number(text(elements(b, 'strong')[0]))),
        [1, 1, 1, 2, 1],
      );
      stats[3].props.onClick();
      assert.deepEqual(area(ui.render(), 'node').map(state), ['stale', 'unknown']);
      elements(ui.render(), 'input')[0].props.onChange({ target: { value: 'absent' } });
      assert.match(text(ui.render()), ru ? /Нет совпадений/ : /No matches/);
      assert.equal(area(await ui.click(ru ? 'Сбросить' : 'Clear'), 'node').length, 6);
      ui.loader.get = () => ({ ...report(node({ signal: incident })), scheduler: false });
      assert.equal(state(area(await ui.tick(), 'node')[0]), 'paused');
      ui.loader.get = () => report();
      assert.match(text(await ui.tick()), ru ? /нет активных управляемых нод/ : /No active managed/);
    },
  );

  test(
    lang + ' · real evidence, HTTP 403, separate failures and recovery counts, no fictitious peer results',
    async (t) => {
      const ui = screen(
        t,
        detail({
          sources: { core: sample, xray: alarm, b: { ...sample, code: 'tls_timeout', failed: 2, ok: 0 } },
        }),
        { id: 'a', lang },
      );
      const root = await ui.settle();
      assert.deepEqual(ui.calls, ['/api/v1/health/availability?node_id=a']);
      assert.equal(state(source(root, 'core')), 'ok');
      assert.match(text(source(root, 'core')), /HTTP 403.*182 B.*755 B.*ServerHello/);
      assert.equal(state(source(root, 'xray')), 'incident');
      assert.match(text(source(root, 'xray')), /2 \/ 3.*Flow.*1/);
      assert.equal(state(source(root, 'b')), 'pending');
      assert.match(text(source(root, 'b')), /TLS.*2 \/ 3/);
      assert.equal(source(root, 'c'), undefined);
      ui.loader.get = () =>
        detail({
          sources: {
            core: { ...sample, ok: 0, code: 'tls', evidence: 'zero', alarm: true },
            xray: { ...alarm, code: 'ok', ok: 3, passed: 1 },
          },
        });
      const changed = await ui.tick();
      assert.equal(state(source(changed, 'b')), 'missing');
      assert.equal(state(source(changed, 'xray')), 'recovering');
      assert.match(text(source(changed, 'xray')), /1 \/ 3/);
      assert.match(text(source(changed, 'core')), ru ? /0 входящих байт/ : /zero incoming bytes/);
    },
  );

  test(
    lang + ' · intentionally agentless history, no agent guidance, only fresh independent alarms',
    async (t) => {
      const fields = {
        management_mode: 'agentless',
        has_agent: false,
        live: false,
        capable: false,
        signal: incident,
        incident_sources: ['b'],
        sources: { b: alarm, xray: { ...alarm, stale: true } },
        history: [
          { ...alarm, source: 'b' },
          { ...alarm, source: 'xray' },
        ],
        daily: [
          { source: 'peers', day, total: 1, ok: 0 },
          { source: 'xray', day, total: 2, ok: 1 },
        ],
      };
      const ui = screen(t, detail(fields), { id: 'a', lang });
      const root = await ui.settle();
      assert.equal(state(area(root, 'target')[0]), 'agentless');
      assert.equal(area(root, 'peers').length, 0);
      assert.equal(state(source(root, 'xray')), 'stale');
      assert.deepEqual(
        area(root, 'chart').map((e) => e.props['data-source']),
        ['xray'],
      );
      assert.match(text(root), ru ? /Без агента/ : /Agentless/);
      assert.doesNotMatch(
        text(root),
        /Peer|Обновите агент|Нет связи|Агент отсутствует|Update agent|Offline|No agent/,
      );
      ui.loader.get = () => detail({ ...fields, incident_sources: ['xray'], sources: { xray: alarm } });
      const active = await ui.tick();
      assert.equal(state(area(active, 'target')[0]), 'incident');
      assert.equal(state(source(active, 'xray')), 'incident');
      assert.equal(source(active, 'b'), undefined);
    },
  );
}

test('pause link targets a single node without reading every pause list', async (t) => {
  const ui = screen(t, report(node({ id: 'n+2' })), { NotificationMutes: 'MuteView' });
  const root = await ui.settle();
  assert.equal(elements(root, 'MuteView').length, 0);
  const link = elements(root, 'a').find((a) => text(a) === 'Паузы Telegram');
  assert.equal(link.props.href, '/new/nodes/n%2B2?tab=monitoring#telegram-pauses');
  assert.doesNotMatch(text(ui.render({ NotificationMutes: undefined })), /Паузы Telegram/);
});

for (const mode of ['axottle_managed', 'agentless']) {
  test(mode + ' · detail scopes Telegram pauses by project, node and write access', async (t) => {
    const ui = screen(t, detail({ management_mode: mode }), { id: 'a', NotificationMutes: 'MuteView' });
    const [block] = elements(await ui.settle(), 'MuteView');
    assert.equal(block.props.id, 'a');
    assert.equal(block.props.name, 'Edge');
    assert.equal(block.props.manage, false);
    const [enabled] = elements(ui.render({ canManageMutes: true }), 'MuteView');
    assert.equal(enabled.props.manage, true);
    assert.notEqual(enabled.props.key, block.props.key);
    assert.equal(elements(ui.render({ project: 'p2' }), 'MuteView').length, 0);
    assert.equal(elements(ui.render({ NotificationMutes: undefined }), 'MuteView').length, 0);
  });
}

test('unknown, missing, disabled and stale readings never inherit a former alarm', async (t) => {
  const ui = screen(
    t,
    detail({
      sources: {
        core: { at, code: 'unknown', ok: 0, total: 0, alarm: true },
        xray: { ...alarm, at: at + 61 },
      },
      signal: { status: 'unknown' },
    }),
    { id: 'a' },
  );
  const root = await ui.settle();
  assert.equal(state(source(root, 'core')), 'unknown');
  assert.equal(state(source(root, 'xray')), 'stale');
  assert.equal(state(source(root, 'b')), 'missing');
  ui.loader.get = () => ({ ...detail(), https: false, peers: false });
  const off = await ui.tick();
  assert.equal(state(source(off, 'core')), 'off');
  assert.equal(state(source(off, 'b')), 'off');
  ui.loader.get = () => detail({ paused: true });
  const paused = await ui.tick();
  assert.equal(state(area(paused, 'target')[0]), 'paused');
  assert.equal(state(source(paused, 'xray')), 'paused');
});

test('daily chart includes UTC gaps, uses sample totals, excludes invalid and out-of-period readings', async (t) => {
  const ui = screen(
    t,
    detail({
      daily: [
        { day: day - 7, source: 'core', ok: 0, total: 5 },
        { day: day - 2, source: 'core', ok: 1, total: 2 },
        { day: day - 1, source: 'core', ok: 5, total: 2 },
        { day, source: 'core', ok: 1, total: 1 },
        { day, source: 'xray', ok: 0, total: 0 },
      ],
    }),
    { id: 'a' },
  );
  const root = await ui.settle();
  const [chart] = area(root, 'chart');
  assert.equal(area(root, 'chart').length, 1);
  assert.match(text(chart), /66,7%.*2 \/ 3/);
  assert.equal(elements(chart, 'li').length, 7);
  assert.equal(elements(chart, 'li').filter((li) => text(li).includes('Нет замера')).length, 5);
  assert.equal(elements(area(root, 'recent')[0], 'li').length, 2);
});

test('relay provider export includes only the 50 newest valid Core samples, and the bound port', async (t) => {
  const entries = Array.from({ length: 55 }, (_, i) => ({
    ...sample,
    at: at - i,
    source: 'core',
    client: 'row-' + i,
    revision: 'relay:23',
  }));
  const ui = screen(
    t,
    detail({
      relay: { port: 4443 },
      history: [{ source: 'core', at: -1 }, { ...alarm, source: 'b', client: 'private' }, ...entries],
    }),
    { id: 'a' },
  );
  const root = await ui.settle();
  assert.match(text(root), /TCP\/4443/);
  assert.equal(area(root, 'peers').length, 0);
  let link, blob;
  document.createElement = () => ({
    click() {
      link = this;
    },
  });
  t.mock.method(URL, 'createObjectURL', (file) => {
    blob = file;
    return 'blob:example';
  });
  await ui.click('Отчёт для хостера');
  assert.equal(link.download, 'HTTPS-edge.example.txt');
  const body = await blob.text();
  assert.equal(body.split('\n').length, 53);
  assert.match(body, /TCP\/4443.*\n.*\n.*row-0/);
  assert.doesNotMatch(body, /row-50|private|TCP\/443\b|NaN|Invalid Date/);
  ui.loader.get = () => detail({ relay: {}, supported: false, history: [], sources: {}, daily: [] });
  const unverified = await ui.click('Обновить');
  assert.match(text(unverified), /Мост не подтверждён/);
  assert.equal(button(unverified, 'Отчёт для хостера'), undefined);
});

test('polling preserves filters through visibility and transport error, merges simultaneous refreshes and stops cleanly', async (t) => {
  const ui = screen(t, report(node(), node({ id: 'b', name: 'Search', signal: incident })));
  const list = await ui.settle();
  const search = elements(list, 'input')[0];
  search.props.onChange({ target: { value: 'SeaRCH' } });
  elements(area(list, 'stats')[0], 'button')[1].props.onClick();
  assert.equal(area(ui.render(), 'node').length, 1);
  ui.hide(true);
  assert.equal(ui.timers.size, 0);
  const op = Promise.withResolvers();
  ui.loader.get = () => op.promise;
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
  const refresh = button(ui.render(), 'Обновить');
  assert.equal(refresh.props.disabled, true);
  const manual = refresh.props.onClick();
  ui.hide(true);
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
  op.resolve(report(node({ id: 'b', name: 'Search refresh', signal: incident })));
  await manual;
  assert.match(text(await ui.settle()), /Search refresh/);
  ui.loader.get = () => {
    throw Object.assign(Error('internal'), { status: 503 });
  };
  const error = await ui.tick();
  assert.equal(area(error, 'error').length, 1);
  assert.doesNotMatch(text(error), /internal|Search refresh/);
  const retry = Promise.withResolvers();
  ui.loader.get = () => retry.promise;
  const retrying = ui.click('Повторить');
  const waiting = ui.render();
  assert.match(text(waiting), /Получаем результаты/);
  assert.equal(area(waiting, 'error').length, 0);
  assert.equal(button(waiting, 'Повторить'), undefined);
  retry.resolve(
    report(node({ name: 'Search next', signal: incident }), node({ id: 'other', name: 'Search' })),
  );
  const again = await retrying;
  assert.equal(elements(again, 'input')[0].props.value, 'SeaRCH');
  assert.equal(area(again, 'node').length, 1);
  assert.equal(elements(area(again, 'stats')[0], 'button')[1].props['aria-pressed'], true);
  ui.stop();
  assert.equal(ui.timers.size, 0);
  ui.hide(false);
  assert.equal(ui.calls.length, 4);
});

test('project switch ignores a late success, malformed, missing and forbidden reports hide node data', async (t) => {
  const op = Promise.withResolvers();
  const ui = screen(t, op.promise, { id: 'a', lang: 'en' });
  assert.match(text(ui.render()), /Loading results/);
  ui.loader.get = () => ({ ...detail({ id: 'b+2', name: 'New node' }), project: 'q' });
  ui.render({ id: 'b+2', project: 'q' });
  assert.match(text(await ui.settle()), /New node/);
  op.resolve(detail({ name: 'Old node' }));
  assert.doesNotMatch(text(await ui.settle()), /Old node/);
  assert.deepEqual(ui.calls, [
    '/api/v1/health/availability?node_id=a',
    '/api/v1/health/availability?node_id=b%2B2',
  ]);
  for (const data of [
    detail({ id: 'b+2' }),
    { ...detail(), project: 'q' },
    null,
    { project: 'q', nodes: [] },
  ]) {
    ui.loader.get = () => data;
    assert.match(text(await ui.tick()), /does not match/);
  }
  for (const status of [403, 401, 404]) {
    ui.loader.get = () => {
      throw { status };
    };
    const error = await ui.tick();
    assert.match(text(error), status === 404 ? /unavailable in this project/ : /Permission/);
    assert.equal(area(error, 'history').length, 0);
    assert.equal(button(error, 'Provider report'), undefined);
  }
});

test('a late poll after unmount does not schedule another request', async (t) => {
  const op = Promise.withResolvers();
  const ui = screen(t, op.promise);
  ui.stop();
  op.resolve(report(node()));
  await flush();
  assert.equal(ui.timers.size, 0);
  ui.hide(false);
  assert.equal(ui.calls.length, 1);
});

test('independent measurements distinguish pending and recovering from a confirmed incident', async (t) => {
  const partial = {
    management_mode: 'agentless',
    signal: { status: 'pending' },
    incident_sources: [],
    sources: { xray: { ...alarm, alarm: false, failed: 1 } },
  };
  const ui = screen(t, detail(partial), { id: 'a' });
  assert.equal(state(source(await ui.settle(), 'xray')), 'pending');
  ui.loader.get = () =>
    detail({
      ...partial,
      signal: incident,
      incident_sources: ['xray'],
      sources: { xray: { ...alarm, code: 'ok', passed: 1, ok: 3 } },
    });
  const result = await ui.tick();
  assert.equal(state(source(result, 'xray')), 'recovering');
  assert.equal(state(area(result, 'target')[0]), 'recovering');
  assert.match(text(result), /Подтверждения восстановления · 1 \/ 3/);
});

test('after a long hidden interval, a repeated report cannot renew freshness or clear filters', async (t) => {
  let clock = Date.parse(now);
  t.mock.method(Date, 'now', () => clock);
  const ui = screen(t, report(node()));
  const root = await ui.settle();
  elements(root, 'input')[0].props.onChange({ target: { value: 'EdGe' } });
  ui.hide(true);
  clock += 3600000;
  const slow = Promise.withResolvers();
  ui.loader.get = () => slow.promise;
  ui.hide(false);
  assert.equal(state(area(ui.render(), 'node')[0]), 'stale');
  slow.resolve(report(node()));
  assert.equal(state(area(await ui.settle(), 'node')[0]), 'stale');
  ui.loader.get = () => ({
    ...report(node({ updated_at: new Date(clock).toISOString() })),
    now: new Date(clock).toISOString(),
  });
  const current = await ui.tick();
  assert.equal(state(area(current, 'node')[0]), 'ok');
  assert.equal(elements(current, 'input')[0].props.value, 'EdGe');
});

test('a replay cannot renew a near-expired row even if the device clock moves backwards', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(Date, 'now', () => Date.parse(now) - elapsed);
  const old = node({ updated_at: new Date(Date.parse(now) - 170000).toISOString() });
  const ui = screen(t, report(old, node({ id: 'b' })));
  await ui.settle();
  elapsed += 15000;
  assert.deepEqual(area(await ui.tick(), 'node').map(state), ['stale', 'ok']);
  ui.loader.get = () => ({ ...report(node()), now: new Date(Date.parse(now) - 600000).toISOString() });
  assert.equal(state(area(await ui.tick(), 'node')[0]), 'stale');
});

test('returning while the previous detail request is still in flight expires old alarms without a second request', async (t) => {
  let clock = Date.parse(now);
  t.mock.method(Date, 'now', () => clock);
  const ui = screen(t, detail(), { id: 'a' });
  const old = await ui.settle();
  const slow = Promise.withResolvers();
  ui.loader.get = () => slow.promise;
  const pending = button(old, 'Обновить').props.onClick();
  ui.hide(true);
  clock += 3600000;
  ui.hide(false);
  const waiting = ui.render();
  assert.equal(state(area(waiting, 'target')[0]), 'stale');
  assert.equal(state(source(waiting, 'core')), 'stale');
  assert.equal(state(source(waiting, 'xray')), 'stale');
  assert.equal(ui.calls.length, 2);
  slow.resolve(detail());
  await pending;
  assert.equal(state(source(await ui.settle(), 'core')), 'stale');
});

for (const lang of ['ru', 'en']) {
  test(lang + ' · distinguish a reachable protected page from a server error', async (t) => {
    const ui = screen(t, detail({ sources: { core: sample } }), { id: 'a', lang });
    const forbidden = source(await ui.settle(), 'core');
    assert.match(text(forbidden), lang === 'ru' ? /Есть ответ.*HTTP 403/ : /Response received.*HTTP 403/);
    assert.doesNotMatch(text(forbidden), /Успешно|Passed/);
    ui.loader.get = () =>
      detail({
        signal: incident,
        incident_sources: ['core'],
        sources: { core: { ...sample, code: 'http', http: 503, ok: 0, alarm: true } },
      });
    const failed = source(await ui.tick(), 'core');
    assert.equal(state(failed), 'incident');
    assert.match(text(failed), lang === 'ru' ? /Ошибка сервера.*HTTP 503/ : /Server error.*HTTP 503/);
    assert.doesNotMatch(text(failed), /Есть ответ|Response received/);
  });
}

const ids = (root) => area(root, 'node').map((n) => n.props['data-node-id']);
function choose(ui, name, value) {
  const selector = area(ui.render(), name)[0];
  assert.ok(
    elements(selector, 'option').some((option) => option.props.value === value),
    name + ' = ' + value,
  );
  selector.props.onChange({ target: { value } });
  return ui.render();
}

for (const lang of ['ru', 'en']) {
  test(
    lang +
      ' · search uses node identity and actual incident sources while stale alarms stay out of source filters',
    async (t) => {
      const ui = screen(
        t,
        report(
          node(),
          node({ id: 'stale', stale: true, signal: incident, incident_sources: ['xray'] }),
          node({ id: 'relay', host: 'edge-relay.test', relay: { port: 4443 }, live: false }),
          node({ id: 'offline', has_agent: false, capable: false }),
          node({ id: 'x', name: 'West', signal: incident, incident_sources: ['xray', 'b'] }),
          node({ id: 'https', signal: incident, incident_sources: ['core'] }),
          node({ id: 'other', management_mode: 'agentless', signal: incident, incident_sources: ['xray'] }),
        ),
        { lang },
      );
      await ui.settle();
      for (const [key, expected] of [
        ['xray', ['x']],
        ['core', ['https']],
        ['peers', ['x']],
        ['stale', ['stale']],
        ['relay', ['relay']],
        ['agent', ['relay', 'offline']],
      ])
        assert.deepEqual(ids(choose(ui, 'scope', key)), expected);
      choose(ui, 'scope', '');
      const ranked = choose(ui, 'order', 'attention');
      assert.deepEqual(ids(ranked).slice(0, 3), ['x', 'https', 'stale']);
      elements(ranked, 'input')[0].props.onChange({ target: { value: 'WEST    PEER' } });
      assert.deepEqual(ids(ui.render()), ['x']);
      assert.equal(ui.calls.length, 1);
      assert.deepEqual(ids(await ui.tick()), ['x']);
      elements(ui.render(), 'input')[0].props.onChange({ target: { value: '4443' } });
      assert.deepEqual(ids(ui.render()), ['relay']);
    },
  );
  test(
    lang +
      ' · history is chronological and filterable without losing chart data or including retired peer and relay samples',
    async (t) => {
      const history = [
        { ...sample, at: at - 12, source: 'core' },
        { ...alarm, source: 'xray' },
        { ...sample, at: at - 1, source: 'core', revision: 'relay:1' },
        { ...sample, source: 'b' },
        { ...sample, source: 'core', at: at + 70 },
        { code: 'unknown', at: at - 5, source: 'xray', ok: 0, total: 0 },
      ];
      const ui = screen(t, detail({ management_mode: 'agentless', history }), { id: 'a', lang });
      const rows = (root) => elements(area(root, 'recent')[0], 'li');
      const all = await ui.settle();
      assert.deepEqual(
        rows(all).map((e) => [e.props['data-source'], e.props['data-result']]),
        [
          ['xray', 'failed'],
          ['xray', 'unknown'],
          ['core', 'passed'],
        ],
      );
      assert.ok(!elements(area(all, 'history-source')[0], 'option').some((e) => e.props.value === 'peers'));
      choose(ui, 'history-source', 'xray');
      const failures = choose(ui, 'history-outcome', 'failed');
      assert.equal(rows(failures).length, 1);
      assert.equal(rows(failures)[0].props['data-source'], 'xray');
      const none = choose(ui, 'history-source', 'core');
      assert.equal(rows(none).length, 0);
      assert.equal(area(none, 'chart').length, 1);
      assert.equal(rows(await ui.click(lang === 'ru' ? 'Сбросить' : 'Clear')).length, 3);
      assert.equal(ui.calls.length, 1);
    },
  );
}

test('large reports keep the whole inventory searchable without rendering hundreds of cards or extra GETs', async (t) => {
  const ui = screen(
    t,
    report(...Array.from({ length: 111 }, (_, i) => node({ id: 'id' + i, name: 'Node ' + i }))),
  );
  let root = await ui.settle();
  assert.equal(ids(root).length, 24);
  assert.equal(text(elements(area(root, 'stats')[0], 'strong')[0]), '111');
  area(root, 'more-nodes')[0].props.onClick();
  root = ui.render();
  assert.equal(ids(root).length, 48);
  elements(root, 'input')[0].props.onChange({ target: { value: 'id110' } });
  assert.deepEqual(ids(ui.render()), ['id110']);
  assert.equal(ui.calls.length, 1);
});
test('large peer lists put confirmed failures first and peer search is independent of history', async (t) => {
  const peers = Array.from({ length: 45 }, (_, i) => 'p' + i);
  const history = peers.map((source, i) => ({ ...sample, at: at - i, source }));
  const ui = screen(
    t,
    detail({ peer_ids: peers, history, sources: { p43: alarm }, incident_sources: ['p43'] }),
    { id: 'a' },
  );
  const root = await ui.settle();
  const visible = (root) => area(area(root, 'peers')[0], 'source').map((v) => v.props['data-source']);
  assert.equal(visible(root).length, 12);
  assert.equal(visible(root)[0], 'p43');
  area(root, 'more-peers')[0].props.onClick();
  assert.equal(visible(ui.render()).length, 24);
  assert.equal(elements(area(root, 'recent')[0], 'li').length, 30);
  area(ui.render(), 'more-history')[0].props.onClick();
  elements(area(ui.render(), 'peer-search')[0], 'input')[0].props.onChange({ target: { value: 'p44' } });
  assert.deepEqual(visible(ui.render()), ['p44']);
  assert.equal(elements(area(ui.render(), 'recent')[0], 'li').length, 45);
  assert.equal(ui.calls.length, 1);
});

test('local expiry updates a single row during an unfinished GET and cannot renew it with a replay', async (t) => {
  let elapsed = 0;
  t.mock.method(Date, 'now', () => Date.parse(now) - elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  const data = report(
    node({ updated_at: new Date(Date.parse(now) - 179000).toISOString() }),
    node({ id: 'b' }),
  );
  const ui = screen(t, data);
  const initial = await ui.settle();
  const slow = Promise.withResolvers();
  ui.loader.get = () => slow.promise;
  const waiting = button(initial, 'Обновить').props.onClick();
  assert.deepEqual(area(initial, 'node').map(state), ['ok', 'ok']);
  const deadline = [...ui.timers].find(([, delay]) => delay < 1500);
  assert.ok(deadline);
  elapsed = deadline[1];
  deadline[0]();
  assert.deepEqual(area(ui.render(), 'node').map(state), ['stale', 'ok']);
  assert.equal(ui.calls.length, 2);
  slow.resolve(data);
  await waiting;
  assert.deepEqual(area(await ui.settle(), 'node').map(state), ['stale', 'ok']);
});
test('agentless source deadlines are independent of summary updates, including while hidden', async (t) => {
  let elapsed = 0;
  t.mock.method(Date, 'now', () => Date.parse(now) + elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  const initial = detail({
    management_mode: 'agentless',
    sources: { core: sample, xray: { ...alarm, at: at - 179 } },
  });
  const ui = screen(t, initial, { id: 'a' });
  const start = await ui.settle();
  assert.equal(state(source(start, 'xray')), 'incident');
  ui.hide(true);
  assert.equal(ui.timers.size, 0);
  elapsed = 2000;
  ui.hide(false);
  const after = await ui.settle();
  assert.equal(state(source(after, 'xray')), 'stale');
  assert.equal(state(source(after, 'core')), 'ok');
  assert.equal(state(area(after, 'target')[0]), 'agentless');
  assert.equal(elements(area(after, 'recent')[0], 'li').length, 2);
});
test('a summary without a valid timestamp cannot show newly confirmed incidents or healthy results', async (t) => {
  const fields = [null, 'not-a-time', new Date(Date.parse(now) + 61000).toISOString()];
  const ui = screen(t, report(...fields.map((updated_at, i) => node({ id: 'n' + i, updated_at }))));
  assert.deepEqual(area(await ui.settle(), 'node').map(state), ['stale', 'stale', 'stale']);
});
test('denied access clears prior criteria and a stale reply cannot reveal the previous node or restore a download', async (t) => {
  const ui = screen(t, detail(), { id: 'a' });
  await ui.settle();
  choose(ui, 'history-source', 'xray');
  ui.loader.get = () => Promise.reject({ status: 403 });
  assert.equal(area(await ui.tick(), 'history').length, 0);
  ui.loader.get = () => detail();
  const replay = await ui.tick();
  assert.equal(area(replay, 'history').length, 0);
  assert.equal(button(replay, 'Отчёт для хостера'), undefined);
  ui.loader.get = () => ({ ...detail(), now: new Date(Date.parse(now) + 1000).toISOString() });
  const refreshed = await ui.tick();
  assert.equal(area(refreshed, 'history-source')[0].props.value, '');
  assert.equal(area(refreshed, 'history').length, 1);
});

test('a late GET with a slightly newer server stamp does not revive expired readings on return', async (t) => {
  let time = Date.parse(now);
  t.mock.method(Date, 'now', () => time);
  const ui = screen(t, detail(), { id: 'a' });
  const first = await ui.settle();
  const slow = Promise.withResolvers();
  ui.loader.get = () => slow.promise;
  const waiting = button(first, 'Обновить').props.onClick();
  ui.hide(true);
  time += 3600000;
  ui.hide(false);
  assert.equal(state(source(ui.render(), 'core')), 'stale');
  slow.resolve({ ...detail(), now: new Date(Date.parse(now) + 1200).toISOString() });
  await waiting;
  const after = await ui.settle();
  assert.equal(state(source(after, 'core')), 'stale');
  assert.equal(state(source(after, 'xray')), 'stale');
  assert.equal(ui.calls.length, 2);
  // A subsequent on-time response can correct a jump in the device clock.
  const newer = new Date(Date.parse(now) + 32000).toISOString();
  ui.loader.get = () => ({
    ...detail({ updated_at: newer, sources: { core: { ...sample, at: at + 32 } } }),
    now: newer,
  });
  assert.equal(state(source(await ui.tick(), 'core')), 'ok');
});

const ttl = { core: 120, xray: 130, peers: 150 };
test('a barely advancing Core clock does not renew old observations, a fresh measurement restores service', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const ui = screen(t, detail(), { id: 'a' });
  await ui.settle();
  ui.hide(true);
  wall += 185000;
  ui.loader.get = () => ({ ...detail(), now: isoTime(1) });
  ui.hide(false);
  const expired = await ui.settle();
  assert.equal(state(area(expired, 'target')[0]), 'stale');
  assert.equal(state(source(expired, 'core')), 'stale');
  ui.loader.get = () => ({
    ...detail({
      updated_at: isoTime(185),
      sources: { core: { ...sample, at: at + 185 } },
      signal: { status: 'ok' },
      incident_sources: [],
    }),
    now: isoTime(185),
  });
  assert.equal(state(area(await ui.tick(), 'target')[0]), 'ok');
});

function isoTime(seconds) {
  return new Date(Date.parse(now) + 1000 * seconds).toISOString();
}

test('Core, Xray and peer deadlines expire independently under a fresh managed summary', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const data = {
    ...detail({
      sources: {
        core: { ...sample, at: at - 95 },
        xray: { ...alarm, at: at - 129 },
        b: { ...sample, at: at - 130 },
      },
    }),
    source_ttl: ttl,
  };
  const ui = screen(t, data, { id: 'a' });
  assert.equal(state(source(await ui.settle(), 'xray')), 'incident');
  ui.hide(true);
  wall += 3000;
  ui.loader.get = () => ({ ...data, now: isoTime(1), nodes: [{ ...data.nodes[0], updated_at: isoTime(1) }] });
  ui.hide(false);
  const expired = await ui.settle();
  assert.equal(state(source(expired, 'xray')), 'stale');
  assert.equal(state(area(expired, 'target')[0]), 'stale');
  assert.equal(state(source(expired, 'b')), 'ok');
  assert.equal(state(source(expired, 'core')), 'ok');
  ui.hide(true);
  wall += 20000;
  ui.hide(false);
  const next = await ui.settle();
  assert.equal(state(source(next, 'b')), 'stale');
  assert.equal(state(source(next, 'core')), 'ok');
});

test('managed recovery is shown separately from an active outage while remaining in the incident filter', async (t) => {
  const ui = screen(
    t,
    report(node({ signal: incident, incident_sources: ['xray'], recovering_sources: ['xray'] })),
  );
  const root = await ui.settle();
  assert.equal(state(area(root, 'node')[0]), 'recovering');
  assert.equal(state(area(choose(ui, 'scope', 'xray'), 'node')[0]), 'recovering');
  ui.loader.get = () =>
    report(node({ signal: incident, incident_sources: ['xray', 'b'], recovering_sources: ['xray'] }));
  assert.equal(state(area(await ui.tick(), 'node')[0]), 'incident');
});

test('heartbeat expiry and agent recovery do not determine endpoint health', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const old = detail({
    heartbeat_at: isoTime(-119),
    sources: { core: sample },
    signal: { status: 'ok' },
    incident_sources: [],
  });
  const ui = screen(t, old, { id: 'a' });
  const agent = (root) => area(root, 'agent')[0].props['data-agent-state'];
  const first = await ui.settle();
  assert.equal(agent(first), 'online');
  const pending = Promise.withResolvers();
  ui.loader.get = () => pending.promise;
  ui.hide(true);
  wall += 2100;
  ui.hide(false);
  assert.equal(agent(ui.render()), 'unknown');
  assert.equal(state(source(ui.render(), 'core')), 'ok');
  pending.resolve({ ...old, now: isoTime(1) });
  assert.equal(agent(await ui.settle()), 'unknown');
  ui.loader.get = () => ({ ...detail({ live: false, heartbeat_at: isoTime(-119) }), now: isoTime(2) });
  assert.equal(agent(await ui.tick()), 'offline');
  ui.loader.get = () => ({ ...detail({ heartbeat_at: isoTime(2) }), now: isoTime(2) });
  const fresh = await ui.tick();
  assert.equal(agent(fresh), 'online');
  assert.equal(state(area(fresh, 'target')[0]), 'incident');
  ui.loader.get = () => ({ ...detail({ heartbeat_at: isoTime(83) }), now: isoTime(3) });
  assert.equal(agent(await ui.tick()), 'unknown');
  ui.loader.get = () => ({ ...detail({ management_mode: 'agentless' }), now: isoTime(4) });
  assert.equal(area(await ui.tick(), 'agent').length, 0);
});

for (const lang of ['ru', 'en']) {
  test(lang + ' · relay HTTPS, absent measurements, recovery and invalid results are distinct', async (t) => {
    const fields = {
      relay: { port: 4443 },
      sources: { core: { ...sample, revision: 'relay:33' } },
      signal: { status: 'ok' },
      incident_sources: [],
    };
    const ui = screen(t, detail(fields), { id: 'a', lang });
    const first = await ui.settle();
    assert.match(text(source(first, 'core')), lang === 'ru' ? /HTTPS через мост/ : /HTTPS via relay/);
    assert.equal(state(source(first, 'xray')), 'missing');
    assert.equal(area(first, 'peers').length, 0);
    ui.loader.get = () => detail({ ...fields, relay: {}, supported: false });
    const unbound = await ui.tick();
    assert.equal(state(source(unbound, 'core')), 'off');
    assert.equal(state(area(unbound, 'target')[0]), 'unknown');
    ui.loader.get = () =>
      detail({
        sources: { core: { ...sample, http: 500 }, xray: { ...alarm, passed: 1, code: 'ok', ok: 3 } },
      });
    const recovered = await ui.tick();
    assert.equal(state(source(recovered, 'core')), 'unknown');
    assert.equal(state(area(recovered, 'target')[0]), 'recovering');
    ui.loader.get = () => detail({ sources: { core: { ...sample, at: null } } });
    const missing = await ui.tick();
    assert.equal(state(source(missing, 'core')), 'unknown');
    assert.equal(state(area(missing, 'target')[0]), 'unknown');
    assert.equal(state(source(missing, 'xray')), 'missing');
  });
}

test('a delayed first read cannot establish a healthy result after three minutes in a suspended tab', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const pending = Promise.withResolvers();
  const ui = screen(t, pending.promise);
  ui.hide(true);
  wall += 181000;
  pending.resolve(report(node()));
  assert.equal(state(area(await ui.settle(), 'node')[0]), 'stale');
  ui.loader.get = () => ({ ...report(node({ updated_at: isoTime(181) })), now: isoTime(181) });
  ui.hide(false);
  assert.equal(state(area(await ui.settle(), 'node')[0]), 'ok');
});

test('the first Core confirmation deadline ages only affected rows, without a stale outage in filters', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const fields = { signal: incident, incident_sources: ['xray'], recovering_sources: [] };
  const initially = report(
    node({ ...fields, expires_at: isoTime(2) }),
    node({ ...fields, id: 'b', expires_at: isoTime(45) }),
  );
  const ui = screen(t, initially);
  assert.deepEqual(area(await ui.settle(), 'node').map(state), ['incident', 'incident']);
  ui.hide(true);
  wall += 3000;
  ui.loader.get = () => ({ ...initially, now: isoTime(1) });
  ui.hide(false);
  assert.deepEqual(area(await ui.settle(), 'node').map(state), ['stale', 'incident']);
  assert.deepEqual(ids(choose(ui, 'scope', 'xray')), ['b']);
});

test('missing detail readings cannot establish availability, and old relay samples are not website checks', async (t) => {
  const ui = screen(t, detail({ sources: null, signal: { status: 'ok' }, incident_sources: [] }), {
    id: 'a',
  });
  assert.equal(state(area(await ui.settle(), 'target')[0]), 'unknown');
  ui.loader.get = () =>
    detail({ management_mode: 'agentless', sources: { core: { ...sample, revision: 'relay:8' } } });
  assert.equal(state(source(await ui.tick(), 'core')), 'missing');
});

for (const lang of ['ru', 'en']) {
  test(
    lang + ' · group failing peer checks by exact origin across filters, ignoring recoveries',
    async (t) => {
      const target = (id, keys, extra = {}) =>
        node({ id, signal: incident, incident_sources: keys, ...extra });
      const data = report(
        target('a', ['b', 'b']),
        target('d', ['b', 'core']),
        target('e', ['b', 'xray']),
        target('f', ['b', 'c']),
        target('g', ['b', 'xray'], { recovering_sources: ['b'] }),
        target('h', ['c']),
        target('i', ['b'], { stale: true }),
        target('j', ['b'], { paused: true }),
        target('k', ['b'], { relay: { port: 4443 } }),
        target('l', ['b'], { management_mode: 'agentless' }),
      );
      data.names.c = data.names.b;
      const ui = screen(t, data, { lang });
      const group = (root) => area(root, 'origin-list').flatMap((el) => elements(el, 'button'));
      const root = await ui.settle();
      assert.deepEqual(
        group(root).map((el) => el.props['data-origin']),
        ['b', 'c'],
      );
      assert.match(text(group(root)[0]), lang === 'ru' ? /Целей · 4/ : /Targets · 4/);
      const limited = choose(ui, 'scope', 'xray');
      group(limited)[0].props.onClick();
      assert.deepEqual(ids(ui.render()), ['a', 'd', 'e', 'f']);
      assert.equal(group(ui.render())[0].props['aria-pressed'], true);
      group(ui.render())[1].props.onClick();
      assert.deepEqual(ids(ui.render()), ['f', 'h']);
      assert.equal(ui.calls.length, 1);
      ui.loader.get = () => ({ ...data, peers: false });
      assert.equal(group(await ui.tick()).length, 0);
      assert.deepEqual(ids(ui.render()), []);
      assert.ok(ids(await ui.click(lang === 'ru' ? 'Все источники' : 'All origins')).includes('e'));
    },
  );
}

const partial = {
  signal: { status: 'partial' },
  partial_sources: ['b'],
  incident_sources: [],
  recovering_sources: [],
  expires_at: isoTime(25),
};
const failedPeer = { at, total: 1, ok: 0, code: 'tls_timeout', failed: 1 };
for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · isolated peer routes remain searchable outside incident and agent filters', async (t) => {
    const data = report(
      node({ ...partial, path_counts: { expires_at: isoTime(10), peers: { ok: 1, total: 2 } } }),
      node({ ...partial, id: 'offline', live: false }),
      node({ id: 'x', signal: incident, incident_sources: ['xray'] }),
      node({ id: 'web', signal: incident, incident_sources: ['core'] }),
      node({ id: 'none', signal: incident, incident_sources: ['c'] }),
      node({ id: 'pending', signal: { status: 'pending' } }),
    );
    const ui = screen(t, data, { lang });
    const root = await ui.settle();
    const cards = area(root, 'node');
    assert.deepEqual(cards.map(state), ['partial', 'partial', 'incident', 'incident', 'incident', 'pending']);
    assert.match(text(cards[0]), ru ? /Часть маршрутов.*HTTPS с нод · Peer/ : /Some routes.*HTTPS from peers · Peer/);
    assert.match(text(cards[0]), /1 \/ 2/);
    assert.equal(area(cards[0], 'alarm').length, 0);
    assert.equal(area(cards[1], 'agent')[0].props['data-agent-state'], 'offline');
    assert.match(text(cards[1]), ru ? /Нет связи/ : /Offline/);
    const stats = elements(area(root, 'stats')[0], 'button');
    const incidents = stats.find((e) => state(e) === 'incident');
    const routes = stats.find((e) => state(e) === 'partial');
    assert.equal(text(elements(incidents, 'strong')[0]), '3');
    assert.equal(text(elements(routes, 'strong')[0]), '2');
    incidents.props.onClick();
    assert.deepEqual(ids(ui.render()), ['x', 'web', 'none']);
    routes.props.onClick();
    assert.deepEqual(ids(ui.render()), ['a', 'offline']);
    await ui.click(ru ? 'Сбросить' : 'Clear');
    assert.deepEqual(ids(choose(ui, 'scope', 'peers')), ['none']);
    assert.deepEqual(ids(choose(ui, 'scope', 'agent')), ['offline']);
    assert.deepEqual(ids(choose(ui, 'scope', 'xray')), ['x']);
    assert.deepEqual(ids(choose(ui, 'scope', 'core')), ['web']);
    choose(ui, 'scope', '');
    elements(ui.render(), 'input')[0].props.onChange({ target: { value: 'Peer' } });
    assert.deepEqual(ids(ui.render()), ['a', 'offline']);
    assert.equal(ui.calls.length, 1);
  });

  test(lang + ' · partial routes keep exact readings, recovery, history and the corroborating deadline', async (t) => {
    let wall = Date.parse(now);
    t.mock.method(Date, 'now', () => wall);
    const fields = {
      ...partial,
      peer_ids: ['b', 'c'],
      history: [{ ...failedPeer, source: 'b' }],
      sources: { b: failedPeer, c: sample },
    };
    const ui = screen(t, detail(fields), { id: 'a', lang });
    const root = await ui.settle();
    assert.equal(state(area(root, 'target')[0]), 'partial');
    assert.equal(state(source(root, 'b')), 'partial');
    assert.match(text(source(root, 'b')), ru ? /Тайм-аут TLS/ : /TLS timeout/);
    assert.equal(state(source(root, 'c')), 'ok');
    assert.match(text(area(root, 'recent')[0]), ru ? /Тайм-аут TLS/ : /TLS timeout/);
    for (const b of [{ ...failedPeer, alarm: true, failed: 4 }, { ...sample, alarm: true, passed: 1 }]) {
      ui.loader.get = () => detail({ ...fields, sources: { b, core: sample } });
      const current = await ui.tick();
      assert.equal(state(area(current, 'target')[0]), 'partial');
      assert.equal(state(source(current, 'b')), 'partial');
      if (b.passed) assert.match(text(source(current, 'b')), ru ? /Маршрут восстанавливается/ : /Route recovering/);
    }
    ui.hide(true);
    wall += 26000;
    ui.loader.get = () => new Promise(() => {});
    ui.hide(false);
    const expired = await ui.settle();
    assert.equal(state(area(expired, 'target')[0]), 'stale');
    assert.equal(state(source(expired, 'b')), 'stale');
    assert.equal(state(source(expired, 'core')), 'ok');
    assert.match(text(area(expired, 'recent')[0]), ru ? /Тайм-аут TLS/ : /TLS timeout/);
  });
}

test('partial status requires explicit peer IDs, honors scoped summaries and never replaces an independent alarm', async (t) => {
  const ui = screen(t, detail({ ...partial, sources: null }), { id: 'a', lang: 'en' });
  const summary = await ui.settle();
  assert.equal(state(area(summary, 'target')[0]), 'partial');
  assert.equal(state(source(summary, 'b')), 'missing');
  ui.loader.get = () => detail({ ...partial, sources: { b: failedPeer, xray: sample } });
  assert.equal(state(area(await ui.tick(), 'target')[0]), 'unknown');
  ui.loader.get = () => detail({ ...partial, sources: { b: failedPeer, core: sample, c: { ...sample, stale: true } } });
  const mixed = await ui.tick();
  assert.equal(state(area(mixed, 'target')[0]), 'partial');
  assert.equal(state(source(mixed, 'c')), 'stale');
  for (const key of ['core', 'xray']) {
    ui.loader.get = () => detail({ ...partial, sources: { [key]: alarm }, signal: incident, incident_sources: [key] });
    const current = await ui.tick();
    assert.equal(state(area(current, 'target')[0]), 'incident');
    assert.equal(state(source(current, key)), 'incident');
  }
  for (const partial_sources of [[], ['core'], ['xray'], ['a']]) {
    ui.loader.get = () => detail({ ...partial, partial_sources, sources: null });
    assert.equal(state(area(await ui.tick(), 'target')[0]), 'unknown');
  }
});

test('the earliest sample expires path counts alone while the active incident stays visible', async (t) => {
  let wall = Date.parse(now);
  t.mock.method(Date, 'now', () => wall);
  const fields = { signal: incident, incident_sources: ['b'], expires_at: isoTime(40) };
  const summary = report(
    node({
      ...fields,
      path_counts: {
        expires_at: isoTime(2),
        core: { ok: 1, total: 1 },
        peers: { ok: 12, total: 13 },
        xray: { ok: 23, total: 24 },
      },
    }),
    node({ ...fields, id: 'd', expires_at: isoTime(2) }),
    node({ ...fields, id: 'e', path_counts: { expires_at: isoTime(45), core: { ok: 2, total: 1 } } }),
  );
  const ui = screen(t, summary, { lang: 'ru' });
  const root = await ui.settle();
  assert.equal(area(root, 'outcomes').length, 1);
  assert.match(text(area(root, 'outcomes')[0]), /HTTPS с панели 1 \/ 1 HTTPS с нод 12 \/ 13 Xray 23 \/ 24/);
  assert.match(text(area(root, 'origin-list')[0]), /Целей · 3/);
  ui.hide(true);
  wall += 3000;
  ui.loader.get = () => new Promise(() => {});
  ui.hide(false);
  const current = await ui.settle();
  assert.equal(area(current, 'outcomes').length, 0);
  assert.match(text(area(current, 'origin-list')[0]), /Целей · 2/);
  assert.deepEqual(area(current, 'node').map(state), ['incident', 'stale', 'incident']);
});

test('statistics-only failures stay visible without downgrading the target or hiding Xray', async t => {
  const ui = screen(t, detail({
    signal: {status:'ok',statistics:{sources:['b'],ok:0,total:1}},
    incident_sources: [],
    sources: {core: sample, b: {...alarm,ok:0,total:1,code:'tcp'}},
  }), { id:'a' });
  const healthy = await ui.settle();
  assert.equal(state(area(healthy,'target')[0]),'ok');
  assert.equal(state(source(healthy,'b')),'statistics');
  assert.match(text(source(healthy,'b')),/Только статистика/);
  ui.loader.get = () => detail({
    signal: {...incident,statistics:{sources:['b'],ok:0,total:1}},
    sources: {core:sample,xray:alarm,b:{...alarm,ok:0,total:1,code:'tcp'}},
  });
  const failed = await ui.tick();
  assert.equal(state(area(failed,'target')[0]),'incident');
  assert.equal(state(source(failed,'xray')),'incident');
  assert.equal(state(source(failed,'b')),'statistics');
});
