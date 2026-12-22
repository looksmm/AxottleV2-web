'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const model = require('../components/new/workspace/config-model.mjs');
const { result, filters, directory, flowEvidence } = model;

const flow = { id: 'f', project_id: 'p', active_version_id: 'v' };
const managed = { node_id: 'live', node_name: 'AMS', role: 'transit', management_mode: 'axottle_managed' };
const independent = { node_id: 'wl', node_name: 'WL-2', management_mode: 'agentless', online: false };
const pool = {
  group_id: 'pool',
  group_name: 'Transit',
  status: 'ok',
  code: 'pool_ok',
  freshness: 'fresh',
  applied_members: 2,
  healthy_runtime_members: 1,
  unknown_runtime_members: 0,
  failed_runtime_members: 0,
  agentless_members: 1,
  minimum_healthy: 1,
};
const capacity = {
  status: 'ok',
  code: 'capacity_ok',
  freshness: 'fresh',
  expected_evidence: 1,
  available_evidence: 1,
  agentless_nodes: 1,
  max_utilization_node_id: 'live',
  max_utilization_resource: 'cpu',
  max_utilization_percent: 15,
};
const failedPool = {
  ...pool,
  status: 'warning',
  code: 'pool_member_degraded',
  applied_members: 3,
  failed_runtime_members: 1,
  failed_node_ids: ['down'],
};
const load = {
  ...capacity,
  status: 'warning',
  code: 'capacity_warning',
  max_utilization_percent: 82,
};
function scenario(p = pool, c = capacity, extras = {}, stale = false) {
  const { status, code, freshness } = p;
  const analytics = {
    flow_id: flow.id,
    active_version_id: flow.active_version_id,
    tunnel: { status: 'ok', freshness: 'fresh' },
    pool_eligibility: { status, code, freshness, pools: [p] },
    capacity: c,
    ...extras,
  };
  const ready = {
    ...flow,
    members: [managed, independent, { ...managed, node_id: 'down', node_name: 'Exit' }],
  };
  return directory('p', [flow], [], [ready], [analytics], Date.now(), stale).flows[0];
}

function render(row, lang = 'ru', view = true, check, probes) {
  const fileName = require.resolve('../components/new/workspace/config-details.jsx');
  const source = fs.readFileSync(fileName, 'utf8') + '\nexport { History };';
  const { outputText, diagnostics } = ts.transpileModule(source, {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  assert.equal(diagnostics.length, 0);
  const imports = {
    react: React,
    './config-model.mjs': model,
    './config-copy.mjs': require('../components/new/workspace/config-copy.mjs'),
    '@/lib/state': {
      useSession: () => ({ can: (key) => key === 'nodes.view' && view }),
      useResource: () => ({ data: { connection_unit_id: row.id, probes } }),
      useText: () => (ru, en) => (lang === 'ru' ? ru : en),
    },
    '../section-nav': { StatusLabel: 'span' },
    './configs.module.css': {},
  };
  const mod = {};
  new Function('exports', 'require', outputText)(mod, (key) => imports[key]);
  const component = probes ? mod.History : check ? mod.ProbeReading : mod.FlowEvidence;
  return renderToStaticMarkup(React.createElement(component, { row, check, id: row.id }));
}

test('site response, tunnel and agent are independent checks for the same entry', () => {
  const member = { ...managed, role: 'entry', online: false };
  const row = { ...scenario(), members: [member], entries: [member] };
  const check = { name: 'entry', status: 'failed', code: 'ws_tunnel', site_http: 200 };
  const html = render(row, 'ru', true, check);
  assert.match(html, /data-probe-part="tunnel".*запрос через туннель не прошёл/);
  assert.match(html, /data-probe-part="site".*HTTP 200/);
  assert.match(html, /data-probe-part="agent".*Агент не в сети.*href="\/new\/nodes\/live#flow-checks"/);
  assert.match(html, /Проверки ноды · AMS/);
  const other = render({ ...row, entries: [independent] }, 'en', true, { ...check, site_http: -1 });
  assert.match(other, /Home page did not respond over HTTPS/);
  assert.match(other, /Agentless/);
  assert.doesNotMatch(other, /Agent offline|[а-яА-Я]/);
  assert.doesNotMatch(render(row, 'en', false, check), /href=/);
  assert.doesNotMatch(render(row, 'ru', true, { ...check, site_http: 0 }), /data-probe-part="site"/);
  assert.match(render(row, 'ru', true, { ...check, site_http: 503 }), /ошибку сервера/);
  assert.match(render(row, 'en', true, { ...check, site_http: 405 }), /rejected the HEAD method/);
  assert.doesNotMatch(
    render(row, 'en', true, { name: 'template', code: 'template_missing', status: 'unknown' }),
    /HTTPS through Xray|href=/,
  );
});

test('a successful tunnel cannot hide a website error or a missing agent report', () => {
  const member = { ...managed, role: 'entry', online: true };
  const row = { ...scenario(), members: [member], entries: [member] };
  const passed = { name: 'entry', status: 'ok', latency_ms: 61 };
  assert.equal(model.showProbe(row, passed), false);
  for (const site_http of [-1, 403, 405, 502]) {
    assert.equal(model.showProbe(row, { ...passed, site_http }), true);
  }
  const en = render(row, 'en', true, { ...passed, site_http: 503 });
  assert.match(en, /Request succeeded.*HTTP 503.*Agent online.*Node checks · AMS/);
  assert.doesNotMatch(en, /[а-яА-Я]|offline/i);
  member.online = false;
  assert.equal(model.showProbe(row, passed), true);
  assert.match(render(row, 'en', true, passed), /Request succeeded.*Agent offline.*No recent report/);
  member.management_mode = 'agentless';
  assert.equal(model.showProbe(row, passed), false);
  const incomplete = { ...passed, latency_ms: 0 };
  assert.equal(model.showProbe(row, incomplete), true);
  assert.match(render(row, 'ru', true, incomplete), /Результат проверки туннеля неизвестен/);
});

test('history links only a bound current route and never attaches the current agent state to an old sample', () => {
  const row = scenario();
  const probe = {
    id: '1',
    node_id: 'down',
    checked_at: '2026-12-22T13:05:15Z',
    status: 'failed',
    error_code: 'ws_tunnel',
    details: { active_revision: 'v', path: 'r_down', node_source: 'route_binding', site_http: 200 },
  };
  const history = (lang, view = true) => render(row, lang, view, null, [probe]);
  assert.match(history('ru'), /href="\/new\/nodes\/down#flow-checks".*Проверки ноды · Exit/);
  assert.match(history('en'), /HTTPS through Xray.*tunnel request failed.*Entry website.*HTTP 200/);
  assert.doesNotMatch(history('en'), /[а-яА-Я]|Agent online|Agent offline/);
  assert.doesNotMatch(history('ru', false), /href=/);
  probe.details.active_revision = 'prior';
  assert.doesNotMatch(history('en'), /href=/);
  assert.match(history('ru'), /HTTP 200/);
});

test('a Flow link focuses the node diagnostic after mount, without carrying a stale result into the card', () => {
  const member = { ...managed, role: 'entry', online: false };
  const row = { ...scenario(), members: [member], entries: [member] };
  const probe = { name: 'entry', status: 'failed', code: 'timeout', site_http: 503 };
  const href = render(row, 'en', true, probe).match(/href="([^"]+)"/)[1];
  const url = new URL(href, 'https://panel.test');
  assert.equal(url.pathname, '/new/nodes/live');
  assert.equal(url.search, '');
  const fileName = require.resolve('../app/new/nodes/editor/overview.jsx');
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8') + '\nexport { Notice };', {
    fileName,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  });
  const calls = [];
  const imports = {
    react: {
      useRef: () => ({ current: { focus: () => calls.push('focus'), scrollIntoView: () => calls.push('scroll') } }),
      useEffect: (fn) => fn(),
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { CircleCheck: 'i' },
    './detail.module.css': { default: {} },
    '@/lib/state': { useText: () => (_ru, en) => en },
    './detail-model.mjs': require('../app/new/nodes/editor/detail-model.mjs'),
  };
  const mod = {};
  new Function('exports', 'require', 'window', outputText)(mod, (name) => imports[name] || {}, { location: url });
  const n = { id: member.node_id, agent: { tone: 'good', label: 'Online' }, notices: [], metrics: [] };
  const card = () => renderToStaticMarkup(React.createElement(mod.Notice, { n, rows: [], items: [] }));
  const html = card();
  assert.ok(html.includes('id="' + url.hash.slice(1) + '"'));
  assert.match(html, /Online.*latest node checks/);
  assert.doesNotMatch(html, /503|timed out|offline/i);
  assert.deepEqual(calls, ['focus', 'scroll']);
  url.hash = '';
  assert.doesNotMatch(card(), /latest node checks/);
  assert.equal(calls.length, 2);
});

test('ambiguous routes and unrelated history never link an arbitrary node', () => {
  const row = scenario();
  row.entries = [managed, independent];
  assert.equal(model.probeMember(row, { name: 'entry' }), null);
  const details = { path: 'r_exit', node_source: 'route_binding', active_revision: 'v' };
  const probe = { details, node_id: 'down' };
  assert.equal(model.probeMember(row, probe)?.node_name, 'Exit');
  for (const other of [
    { ...probe, node_id: 'another-project' },
    { ...probe, details: { ...details, active_revision: 'old' } },
    { ...probe, details: { ...details, path: 'template' } },
    { ...probe, details: { ...details, node_source: 'entry_fallback' } },
  ])
    assert.equal(model.probeMember(row, other), null);
  assert.equal(model.probeMember({ ...row, ready: { pending: true } }, probe), null);
  const unbound = render(row, 'en', true, { name: 'entry', code: 'timeout', status: 'failed' });
  assert.match(unbound, /tunnel request timed out.*No separate website result.*does not identify a node/);
  assert.doesNotMatch(unbound, /href=|Agent offline|[а-яА-Я]/);
  row.entries = [managed];
  assert.equal(model.probeMember(row, { name: 'entry', active_revision: 'old' }), null);
  assert.equal(model.probeMember(row, { name: 'entry', node_source: 'route_binding', node_id: '' }), null);
});

test('one managed reading completes a mixed pool and WL-2 does not create an outage', () => {
  const healthy = scenario();
  assert.equal(filters.Сбои(healthy), false);
  assert.deepEqual(result(healthy.cells.pool_eligibility), ['ok', 'Норма']);
  assert.deepEqual(result(healthy.cells.capacity), ['ok', 'Норма']);
  const text = render(healthy);
  assert.match(text, /Без агента · 1/);
  assert.doesNotMatch(text, /href=|Нет связи|Частично|Есть сбой/);
  const partial = { ...pool, code: 'pool_runtime_partial', status: 'unknown', minimum_healthy: 2 };
  assert.deepEqual(result(scenario(partial).cells.pool_eligibility), ['muted', 'Частично']);
  const agentless = {
    ...partial,
    code: 'pool_runtime_unavailable',
    applied_members: 1,
    healthy_runtime_members: 0,
  };
  const only = scenario(agentless, {
    ...capacity,
    status: 'unknown',
    code: 'capacity_unavailable',
    expected_evidence: 0,
    available_evidence: 0,
  });
  for (const cell of [only.cells.pool_eligibility, only.cells.capacity])
    assert.deepEqual(result(cell), ['muted', 'Без агента']);
  assert.equal(filters.Сбои(only), false);
});

test('a remaining healthy route cannot mask load, degraded membership or a pool below minimum', () => {
  for (const row of [
    scenario(pool, load),
    scenario(failedPool),
    scenario({ ...failedPool, status: 'critical', code: 'pool_runtime_below_minimum', minimum_healthy: 3 }),
    scenario(pool, { ...load, freshness: 'partial', expected_evidence: 2 }),
  ])
    assert.equal(filters.Сбои(row), true);
  const row = scenario(failedPool, load);
  const text = render(row, 'en');
  assert.match(text, /Load.*CPU · 82%.*Highest usage.*href="\/new\/nodes\/live">AMS/);
  assert.match(text, /Pool · Transit.*Failed nodes.*href="\/new\/nodes\/down">Exit/);
  assert.doesNotMatch(text, /\/nodes\/wl|[а-яА-Я]/);
  assert.doesNotMatch(render(row, 'ru', false), /href=/);
});

test('waiting catalog edits are not an outage and cannot conceal another pool failure', () => {
  const pending = { ...pool, code: 'pool_changes_waiting', status: 'warning' };
  assert.equal(filters.Сбои(scenario(pending)), false);
  const row = scenario(pool, capacity, {
    pool_eligibility: { ...pending, pools: [pending, { ...failedPool, group_id: 'p2' }] },
  });
  assert.equal(filters.Сбои(row), true);
  assert.deepEqual(row.statusInfo, ['warn', 'Пулы · Есть сбой']);
});

test('do not link stale, superseded, agentless, duplicate or untrusted targets', () => {
  const stale = scenario({ ...failedPool, freshness: 'stale' }, { ...load, freshness: 'stale' });
  assert.equal(filters.Сбои(stale), false);
  assert.deepEqual(result(stale.cells.capacity), ['muted', 'Устарело']);
  for (const row of [
    stale,
    scenario(failedPool, load, { active_version_id: 'old' }),
    scenario(failedPool, load, {}, true),
  ])
    assert.deepEqual(flowEvidence(row), []);
  const bad = scenario(
    { ...failedPool, failed_node_ids: ['wl', '../other', 'down', 'down', 'a?tab=x', null] },
    { ...load, max_utilization_node_id: 'wl' },
  );
  assert.deepEqual(
    flowEvidence(bad).flatMap((item) => item.nodes.map((target) => target.node_id)),
    ['down'],
  );
  const legacy = scenario(
    { ...failedPool, failed_node_ids: undefined },
    { ...load, max_utilization_node_id: undefined },
  );
  assert.equal(filters.Сбои(legacy), true);
  assert.doesNotMatch(render(legacy), /href=/);
});
