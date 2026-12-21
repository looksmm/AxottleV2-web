'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Infrastructure } = require('../components/new/operations/infrastructure.cjs');

function hooks() {
  const slots = [];
  let i;
  return {
    reset() { i = 0; return this; },
    useRef(current) { return slots[i++] ??= { current }; },
    useState(initial) { const j = i++; return [slots[j] ??= initial, value => { slots[j] = value; }]; },
    useEffect() {},
  };
}

const h = (tag, props, ...children) => ({ tag, ...props, children: children.flat().filter(c => c != null && c !== false) });
const all = tree => tree?.tag ? [tree, ...tree.children.flatMap(all)] : [];
const text = tree => tree?.tag ? tree.children.map(text).join('') : String(tree);
const hits = item => all(item).filter(el => el['data-threshold']);
const fields = item => all(item).filter(el => el.tag === 'dd').map(text);
const stamp = '2026-12-19T13:42:00Z';
const monitor = {
  enabled: true, detector_interval_sec: 60, connections_enabled: true, peak_mbps: 200, sustained_mbps: 100,
  connection_count: 50000, unique_ports: 500, udp_dest_fanout: 1000, smtp_count: 50, telegram_alerts_enabled: true,
};
const policy = { revision: 'r1', can_manage: true, mode: 'report_only', monitor };
const node = (id, fields) => ({
  id, name: 'Edge ' + id, project: 'p', online: true, paused: false, rates: true, window: true,
  peak_mbps: 200, mean_mbps: 100, snapshot: 'ok',
  counts: { tcp_udp_count: 50000, unique_ports: 500, udp_dest_fanout: 1000, smtp_count: 50 },
  ...fields,
});
const runtime = { revision: 'r1', at: stamp, now: stamp, telegram_ready: true, nodes: [node('one')] };
function screen(options = {}, lang = 'ru', runtimeState = 'current', react = hooks()) {
  const calls = [];
  const ui = {
    h, t: (ru, en) => lang === 'ru' ? ru : en,
    badge: (label, tone) => h('span', { tone }, label),
    btn: (label, onClick) => h('button', { onClick }, label),
    time: v => v,
  };
  const root = Infrastructure({
    React: react.reset(),
    data: { project: 'p', policy, runtime, 'service-identities': { items: [] }, 'qos-overrides': { overrides: [] }, ...options },
    ui, runtimeState, reload: () => calls.push('refresh'),
  });
  const items = all(root);
  return {
    items, calls, coverage: items.find(el => el['data-coverage']), nodes: items.filter(el => el['data-snapshot']),
    accounts: items.find(el => el['data-registry'] === 'accounts'), limits: items.find(el => el['data-registry'] === 'qos'),
  };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ': all six monitor thresholds include equality, with no cross-project nodes', () => {
    const { nodes: [item], coverage, items } = screen({ runtime: { ...runtime, nodes: [node('one'), node('foreign', { project: 'other' })] } }, lang);
    assert.equal(coverage['data-coverage'], 'current');
    assert.doesNotMatch(text(coverage), /foreign/);
    assert.deepEqual(fields(coverage).slice(0, 4), ['1 / 1', '1 / 1', '1 / 1', '0 / 1']);
    assert.equal(item['data-snapshot'], 'ok');
    assert.equal(hits(item).length, 6);
    assert.match(text(item), ru ? /Порог · 200 Мбит/ : /Threshold · 200 Mbps/);
    assert.match(text(coverage), ru ? /Telegram готов.*не блокирует пользователей/ : /Telegram ready.*do not block users/);
    assert.equal(items.find(el => el.tag === 'a').href, '/new/settings?tab=antiabuse');
    assert.equal(items.find(el => el.tag === 'time').dateTime, stamp);
  });

  test(lang + ': partial snapshots retain valid counters the detector still evaluates', () => {
    const { nodes, coverage } = screen({ runtime: { ...runtime, nodes: [
      node('pure', { snapshot: 'udp_only', counts: { udp_dest_fanout: 0 }, rates: false }),
      node('mixed', { snapshot: 'udp_only', counts: { udp_dest_fanout: 11, tcp_udp_count: 100000, smtp_count: 550 }, rates: false }),
      node('incomplete', { counts: { partial: true, udp_dest_fanout: 1500 }, rates: false }),
      node('broken', { counts: null, rates: false }),
    ] } }, lang);
    assert.deepEqual(nodes.map(n => n['data-snapshot']), ['udp_only', 'limited', 'incomplete', 'incomplete']);
    assert.deepEqual(nodes.map(n => hits(n).length), [0, 2, 0, 0]);
    assert.deepEqual(fields(coverage).slice(0, 4), ['0 / 4', '0 / 4', '0 / 4', '2 / 4']);
    assert.match(text(nodes[0]), ru ? /Только UDP.*Нет свежих замеров/ : /UDP only.*No recent samples/);
    assert.match(text(nodes[1]), /TCP.*SMTP/);
    assert.doesNotMatch(text(nodes[1]), /Порты назначения|Destination ports/);
    assert.doesNotMatch(text(nodes[2]), /1500|1.500/);
  });

  test(lang + ': empty first cycle placeholders do not report an offline failure', () => {
    const { nodes } = screen({ runtime: { ...runtime, nodes: [
      node('new', { project: '', snapshot: 'waiting', online: false }),
      node('paused', { paused: true }),
      node('offline', { online: false }),
      node('later', { snapshot: 'waiting', window: false }),
    ] } }, lang);
    assert.deepEqual(nodes.map(n => n['data-snapshot']), ['waiting', 'paused', 'offline', 'waiting']);
    assert.match(text(nodes[0]), ru ? /Связь ещё не проверена/ : /Connectivity is not yet known/);
    assert.deepEqual(nodes.map(n => hits(n).length), [0, 0, 0, 1]);
    assert.match(text(nodes[3]), ru ? /Недостаточно замеров/ : /Insufficient samples/);
  });

  test(lang + ': accounts and QoS show recorded values, never assume exemption, role or enforcement', () => {
    const name = 'x'.repeat(250);
    const { accounts, limits } = screen({
      'service-identities': { items: [
        { id: 'one', username: name, status: 'active', identity_class: 'service', internal_squad_name: 'internal',
          service_role: 'observer', protected_from_auto_actions: true },
        { id: 'two', status: 'inactive', protected_from_auto_actions: false },
        { id: 'three' },
      ] },
      'qos-overrides': { overrides: [
        { id: 'q1', node_id: 'one', user_username: name, rate_kbps: 800, expires_at: null },
        { id: 'q2', node_id: 'missing', rate_kbps: -1 },
      ] },
    }, lang);
    assert.ok(text(accounts).includes(name) && text(limits).includes(name));
    assert.deepEqual(fields(accounts).slice(0, 4), ['observer', 'service', 'internal', ru ? 'Да' : 'Yes']);
    assert.equal(fields(accounts)[7], ru ? 'Нет' : 'No');
    assert.equal(fields(accounts)[11], ru ? 'Нет данных' : 'Unknown');
    assert.match(text(limits), ru ? /не проверяется.*800 кбит.*Edge one.*Без срока/ : /not verified.*800 Kbps.*Edge one.*No expiry/);
    assert.doesNotMatch(text(limits), /-1|undefined/);
  });
}

test('policy, runtime and registry errors remain distinct from loading or empty data', () => {
  for (const [options, state] of [
    [{ policy: undefined }, 'loading'], [{ runtime: undefined }, 'loading'],
    [{ policy: null }, 'error'], [{ runtime: null }, 'error'],
    [{ runtime: { ...runtime, nodes: null } }, 'error'],
    [{ runtime: { ...runtime, at: '0001-01-01T00:00:00Z', revision: '' } }, 'waiting'],
    [{ runtime: { ...runtime, revision: 'past' } }, 'stale'],
    [{ policy: { ...policy, monitor: { ...monitor, enabled: false } }, runtime: null }, 'paused'],
  ]) {
    const { coverage, nodes } = screen(options);
    assert.equal(coverage['data-coverage'], state);
    assert.equal(nodes.length, 0);
    assert.equal(all(coverage).filter(el => el.tag === 'button').length, ['error', 'stale'].includes(state) ? 1 : 0);
  }
  const { accounts, limits, calls, coverage } = screen({ 'service-identities': undefined, 'qos-overrides': null }, 'en', 'stale');
  assert.match(text(accounts), /Loading entries/);
  assert.match(text(coverage), /Report is stale/);
  assert.match(text(limits), /Registry unavailable/);
  all(limits).find(el => el.tag === 'button').onClick();
  assert.deepEqual(calls, ['refresh']);
  assert.match(text(screen({}, 'en').limits), /No entries/);
});

test('connection collection can be disabled independently from rates and settings permissions', () => {
  const { nodes, items, coverage } = screen({
    policy: { ...policy, can_manage: false, monitor: { ...monitor, connections_enabled: false } },
    runtime: { ...runtime, telegram_ready: false },
  }, 'en');
  assert.equal(nodes[0]['data-snapshot'], 'off');
  assert.equal(hits(nodes[0]).length, 2);
  assert.equal(items.some(el => el.tag === 'a'), false);
  assert.match(text(coverage), /Telegram unconfirmed/);
});

test('QoS expiry follows the latest valid Core time, regardless of which request returns first', () => {
  const later = '2026-12-19T13:43:00Z';
  for (const [overview, cycle] of [[later, stamp], [stamp, later], [undefined, later]]) {
    const { limits } = screen({
      now: overview, runtime: { ...runtime, now: cycle },
      'qos-overrides': { overrides: [{ id: 'q', node_id: 'one', rate_kbps: 600, expires_at: later }] },
    }, 'en');
    assert.match(text(limits), /Expired/);
  }
});

test('the same runtime response ages without new GETs, including its QoS expiry', t => {
  const react = hooks();
  let elapsed = 0;
  t.mock.method(Date,'now', () => elapsed);
  const expires = new Date(Date.parse(stamp) + 60000).toISOString();
  const view = (run = runtime) => screen({runtime:run,'qos-overrides':{overrides:[{id:'one', expires_at:expires}]}}, 'en', 'current', react);
  assert.equal(view().nodes[0]['data-alerts'], 6);
  elapsed = 125000;
  const old = view();
  assert.equal(old.coverage['data-coverage'], 'stale');
  assert.equal(old.nodes.length, 0);
  assert.match(text(old.limits), /Expired/);
  const late = view({...runtime,now:new Date(Date.parse(stamp) + 1000).toISOString()});
  assert.equal(late.coverage['data-coverage'], 'stale');
  assert.match(text(late.limits), /Expired/);
  const now = new Date(Date.parse(stamp) + elapsed).toISOString();
  assert.equal(view({...runtime,now,at:now}).nodes.length, 1);
});

test('node and registry failures never masquerade as an empty scope', () => {
  for (const nodes of [[null],[node('a'),node('a')],[node('b',{project:'other'})]]) {
    assert.equal(screen({ runtime: {...runtime,nodes} }).coverage['data-coverage'],'error');
  }
  const view = screen({
    runtime:{...runtime,nodes:[node('manual',{management_mode:'agentless',online:false})]},
    'qos-overrides':{overrides:[{}, {id:'one'}]},
    'service-identities':{items:[{id:'private',project_id:'other'}]}
  },'en');
  assert.equal(view.nodes.length,0);
  assert.match(text(view.limits),/Registry unavailable/);
  assert.match(text(view.accounts),/Registry unavailable/);
  assert.doesNotMatch(text(view.accounts),/private/);
});

test('filter by reached thresholds excludes paused and disconnected nodes', () => {
  const react = hooks();
  const view = () => screen({runtime:{...runtime,nodes:[node('a',{paused:true}), node('b'), node('c',{online:false})]}},'en','current',react);
  assert.deepEqual(view().nodes.map(row=>row['data-alerts']),[0,6,0]);
  view().items.find(item=>item['aria-pressed']===false).onClick();
  assert.deepEqual(view().nodes.map(row=>row['data-node-id']),['b']);
});

const tagged = (root, key, value) => all(root).find((item) => item[key] === value);
const find = (root, query) => tagged(root, 'type', 'search').onChange({ target: { value: query } });
const entries = (root) =>
  all(root)
    .filter((item) => item['data-record'])
    .map((item) => item['data-record']);

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · search and threshold filters cover the whole report, including nodes outside page one', () => {
    const react = hooks();
    const rows = [
      ...Array.from({ length: 13 }, (_, i) => node('agent-' + i, { paused: true })),
      node('edge', { name: 'Съёмка', snapshot: 'udp_only', counts: { udp_dest_fanout: 1000 } }),
      node('quiet', { online: false }),
      node('new', { project: '', snapshot: 'waiting', online: false }),
    ];
    const view = (list = rows) => screen({ runtime: { ...runtime, nodes: list } }, lang, 'current', react);
    const initial = view();
    assert.equal(initial.nodes.length, 12);
    tagged(initial.coverage, 'data-more', 'nodes').onClick();
    assert.equal(view().nodes.length, 16);
    assert.equal(view([...rows]).nodes.length, 16);
    tagged(view().coverage, 'data-filter', 'threshold').onClick();
    assert.deepEqual(
      view().nodes.map((el) => el['data-node-id']),
      ['edge'],
    );
    assert.equal(view().nodes[0]['data-alerts'], 3);
    assert.equal(view().nodes[0]['data-quality'], 'partial');
    tagged(view().coverage, 'data-filter', 'partial').onClick();
    assert.deepEqual(
      view().nodes.map((el) => el['data-node-id']),
      ['edge', 'new'],
    );
    find(view().coverage, 'сЪЕМ');
    assert.deepEqual(
      view().nodes.map((el) => el['data-node-id']),
      ['edge'],
    );
    tagged(view().coverage, 'data-filter', 'offline').onClick();
    assert.match(text(view().coverage), ru ? /Совпадений нет/ : /No matches/);
    find(view().coverage, '');
    assert.deepEqual(
      view().nodes.map((el) => el['data-node-id']),
      ['quiet'],
    );
    assert.deepEqual(view().calls, []);
  });
  test(lang + ' · independent account and QoS searches include groups, assigned nodes and the loaded scope', () => {
    const react = hooks();
    const users = Array.from({ length: 15 }, (_, i) => ({
      id: 's' + i,
      username: 'operator-' + i,
      service_role: 'ops-' + i,
      internal_squad_name: i === 14 ? 'Дальний' : 'Nearby',
    }));
    const limits = Array.from({ length: 14 }, (_, i) => ({
      id: 'q' + i,
      user_username: 'user-' + i,
      node_id: 'nn' + i,
      node_name: i === 13 ? 'Somewhere-else' : 'Here',
      rate_kbps: 100,
      expires_at: null,
    }));
    const view = () =>
      screen(
        {
          'service-identities': { items: users, total: 120, project: 'p' },
          'qos-overrides': { items: limits, total: 14, project: 'p' },
        },
        lang,
        'current',
        react,
      );
    const first = view();
    assert.equal(entries(first.accounts).length, 12);
    assert.equal(entries(first.limits).length, 12);
    assert.match(
      text(first.accounts),
      ru ? /Загружено 15 из 120.*среди загруженных/ : /Loaded 15 of 120.*loaded entries/,
    );
    tagged(first.limits, 'data-more', 'qos').onClick();
    assert.equal(entries(view().limits).length, 14);
    assert.equal(entries(view().accounts).length, 12);
    find(view().accounts, 'ДАЛЬНИЙ');
    find(view().limits, 'somewhere-else');
    assert.deepEqual(entries(view().accounts), ['s14']);
    assert.deepEqual(entries(view().limits), ['q13']);
    find(view().accounts, 'OPS-12');
    assert.deepEqual(entries(view().accounts), ['s12']);
    assert.deepEqual(entries(view().limits), ['q13']);
    find(view().limits, 'unknown-node');
    assert.match(text(view().limits), ru ? /Совпадений нет/ : /No matches/);
    assert.doesNotMatch(text(view().limits), ru ? /Записей нет/ : /No entries/);
    assert.deepEqual(view().calls, []);
  });
}

test('registry navigation focuses the chosen heading, even when its query has failed', () => {
  const view = screen({ 'service-identities': null });
  const calls = [];
  for (const [key, root] of [
    ['nodes', view.coverage],
    ['accounts', view.accounts],
    ['qos', view.limits],
  ]) {
    const title = all(root).find((el) => el.tag === 'h2');
    assert.equal(title.tabIndex, -1);
    title.ref.current = { focus: () => calls.push(key), scrollIntoView: () => calls.push('scroll') };
    view.items.find((el) => el['data-jump'] === key).onClick();
  }
  assert.deepEqual(calls, ['nodes', 'scroll', 'accounts', 'scroll', 'qos', 'scroll']);
});

test('denied, unscoped or inconsistent replies do not expose references or masquerade as empty registries', () => {
  const entry = { id: 'private', username: 'hidden', user_username: 'hidden' };
  for (const bad of [
    { project: 'other' },
    { denied: true },
    { items: [{ ...entry, project: 'other' }] },
    { items: [{ ...entry, project_id: 'other' }] },
    { items: null },
    { items: [], total: 1 },
    { total: 0 },
  ]) {
    const source = { project: 'p', items: [entry], total: 1, overrides: [entry], ...bad };
    const out = screen({ 'service-identities': source, 'qos-overrides': source }, 'en');
    for (const root of [out.accounts, out.limits]) {
      assert.equal(tagged(root, 'role', 'alert').tag, 'div');
      assert.doesNotMatch(text(root), /private|hidden|No entries/);
    }
  }
  for (const key of ['policy', 'runtime']) {
    const out = screen({ [key]: { denied: true } });
    assert.equal(out.coverage['data-coverage'], 'denied');
    assert.equal(out.nodes.length, 0);
    assert.equal(
      out.items.some((el) => el.tag === 'a'),
      false,
    );
  }
});

test('report quality, missing limits and threshold rounding never turn partial evidence into complete coverage', () => {
  const rows = [
    node('a', { window: false }),
    node('b', { rates: false }),
    node('c', { snapshot: 'partial' }),
    node('d', { snapshot: 'incomplete' }),
    node('e', { online: null }),
    node('f', { peak_mbps: 199.999999 }),
  ];
  const view = screen({ runtime: { ...runtime, nodes: rows } }, 'en');
  assert.deepEqual(
    view.nodes.map((el) => el['data-quality']),
    ['partial', 'partial', 'partial', 'partial', 'partial', 'complete'],
  );
  assert.equal(view.nodes.at(-1)['data-alerts'], 5);
  assert.match(text(view.nodes.at(-1)), /< 200 Mbps/);
  const broken = screen({ policy: { ...policy, monitor: { ...monitor, peak_mbps: null } } }, 'en');
  assert.equal(broken.nodes[0]['data-quality'], 'partial');
  assert.match(text(broken.nodes[0]), /Unknown threshold/);
  assert.equal(hits(broken.nodes[0]).length, 5);
});

test('a report from the future remains unusable even with a newer overview, and missing time is not a first cycle', () => {
  const later = '2026-12-19T13:45:00Z';
  const future = screen({ now: later, runtime: { ...runtime, at: later } }, 'en');
  assert.equal(future.coverage['data-coverage'], 'stale');
  assert.equal(future.nodes.length, 0);
  assert.equal(screen({ runtime: { ...runtime, at: 'not-a-date', revision: '' } }).coverage['data-coverage'], 'error');
  const view = screen(
    { runtime: null, 'qos-overrides': { items: [{ id: 'one', node_name: 'Edge', expires_at: later }] } },
    'en',
  );
  assert.match(text(view.limits), /Expiry unconfirmed/);
  assert.match(text(future.coverage), /ahead of Core time/);
  assert.doesNotMatch(text(future.coverage), /Age · 0 s/);
});

test('a report and QoS row expire at their own boundaries between regular clock ticks', (t) => {
  const react = hooks();
  react.useEffect = (setup) => setup();
  let elapsed = 0;
  const delays = [];
  t.mock.method(Date, 'now', () => elapsed);
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(global, 'setTimeout', (_fn, delay) => delays.push(delay));
  const at = new Date(Date.parse(stamp) - 115000).toISOString();
  const expires = new Date(Date.parse(stamp) + 2000).toISOString();
  const view = () =>
    screen(
      {
        runtime: { ...runtime, at },
        'qos-overrides': { items: [{ id: 'one', expires_at: expires }] },
      },
      'en',
      'current',
      react,
    );
  const initial = view();
  assert.equal(initial.coverage['data-coverage'], 'current');
  assert.equal(tagged(initial.limits, 'data-record', 'one')['data-expired'], false);
  assert.deepEqual(delays, [2000]);
  elapsed = 2000;
  assert.equal(tagged(view().limits, 'data-record', 'one')['data-expired'], true);
  assert.deepEqual(delays, [2000, 3001]);
  elapsed = 5001;
  assert.equal(view().coverage['data-coverage'], 'stale');
  assert.deepEqual(delays, [2000, 3001]);
});

test('denial erases registry searches even if a stale response still carries items', () => {
  const react = hooks();
  react.useEffect = (setup) => setup();
  const items = [
    { id: 'old', username: 'prior' },
    { id: 'new', username: 'other' },
  ];
  const view = (denied) => screen({ 'service-identities': { items, denied } }, 'en', 'current', react).accounts;
  find(view(false), 'prior');
  assert.deepEqual(entries(view(false)), ['old']);
  const out = view(true);
  assert.doesNotMatch(text(out), /prior|other/);
  assert.deepEqual(entries(view(false)), ['old', 'new']);
  assert.equal(tagged(view(false), 'type', 'search').value, '');
});

test('a very small nonzero rate stays distinct from zero and revoked QoS rows cannot be shown as active', () => {
  const view = screen(
    {
      runtime: { ...runtime, nodes: [node('small', { peak_mbps: 0.00001 })] },
      'qos-overrides': { project: 'p', total: 1, items: [{ id: 'one', state: 'revoked', user_username: 'wrong' }] },
    },
    'en',
  );
  assert.match(text(view.nodes[0]), /< 0\.001 Mbps/);
  assert.doesNotMatch(text(view.limits), /wrong/);
  assert.match(text(view.limits), /Registry unavailable/);
});
