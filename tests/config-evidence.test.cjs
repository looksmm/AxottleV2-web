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

function render(row, lang = 'ru', view = true, check) {
  const fileName = require.resolve('../components/new/workspace/config-details.jsx');
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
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
      useText: () => (ru, en) => (lang === 'ru' ? ru : en),
    },
    '../section-nav': { StatusLabel: 'span' },
    './configs.module.css': {},
  };
  const mod = {};
  new Function('exports', 'require', outputText)(mod, (key) => imports[key]);
  return renderToStaticMarkup(
    React.createElement(check ? mod.ProbeReading : mod.FlowEvidence, { row, check }),
  );
}

test('site response, tunnel and agent are independent checks for the same entry', () => {
  const member = { ...managed, role: 'entry', online: false };
  const row = { ...scenario(), members: [member], entries: [member] };
  const check = { name: 'entry', status: 'failed', code: 'ws_tunnel', site_http: 200 };
  const html = render(row, 'ru', true, check);
  assert.match(html, /data-probe-part="tunnel".*запрос через туннель не прошёл/);
  assert.match(html, /data-probe-part="site".*HTTP 200/);
  assert.match(html, /data-probe-part="agent".*Агент не в сети.*href="\/new\/nodes\/live"/);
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
