import test from 'node:test';
import assert from 'node:assert/strict';
import { nodeRow } from '../components/new/workspace/node-model.mjs';
import {
  channels,
  chartWindow,
  segments,
  tabName,
  supportsTab,
  showInstallStatus,
  eventTarget,
  siteReasons,
  timeline,
  checkRows,
  diagnosis,
} from '../app/new/nodes/editor/detail-model.mjs';

const as_of = '2026-12-18T16:30:45Z';
const ts = Date.parse(as_of) / 1000;
const ago = (minutes) => new Date((ts - minutes * 60) * 1000).toISOString();
const network = channels.find((c) => c.id === 'network');

test('node chart keeps measured zeroes, individual gaps and the requested time window', () => {
  const data = {
    as_of,
    hours: 6,
    samples: [
      { at: ago(361), rx: 10000 },
      { at: ago(360), rx: 0 },
      { at: ago(3), rx: 1, tx: 0 },
      { at: ago(2), rx: null, tx: 1 },
      { at: ago(1), rx: 0, tx: -1 },
      { at: ago(0), rx: 2 },
    ],
  };
  assert.equal(chartWindow(data, 1, network), null);
  const { points, max } = chartWindow(data, 6, network);
  assert.equal(max, 2);
  assert.equal(points.length, 361);
  assert.equal(points[0].rx, 0);
  assert.equal(points.at(-2).tx, undefined);
  assert.equal(points.at(-3).rx, undefined);
  assert.deepEqual(
    segments(points, 'rx', max).map((p) => p.length),
    [1, 1, 2],
  );
  assert.deepEqual(
    segments(points, 'tx', max).map((p) => p.length),
    [2],
  );
  assert.equal(chartWindow(data, 6, channels[1]).hasSamples, false);
});

test('legacy availability links select the monitoring tab', () => {
  assert.equal(tabName(''), 'overview');
  assert.equal(tabName('?tab=availability'), 'monitoring');
  assert.equal(tabName('?tab=services'), 'services');
});

test('subscription server keeps the install journal and omits unrelated VPN controls', () => {
  const node = { management_mode: 'axottle_managed', node_type: 'subscription' };
  assert.equal(showInstallStatus(node, 'overview'), true);
  for (const key of ['services', 'site', 'relay', 'warp']) assert.equal(supportsTab(node, key), false);
  for (const key of ['agent', 'metrics', 'monitoring', 'events', 'tasks']) assert.equal(supportsTab(node, key), true);
  const n = nodeRow({ ...node, id: 'sub', directory: { as_of } }, true);
  const health = { now: as_of, nodes: [{ id: 'sub', sources: { xray: { at: ts, ok: 0, total: 1 } } }] };
  const rows = checkRows(n, health, as_of);
  assert.deepEqual(rows.map((r) => r.name), ['Агент Axottle', 'HTTPS с панели']);
});

test('overview reads the install journal before registration and skips explicit agentless nodes', () => {
  const pending = { status: 'active', management_mode: 'managed', agent_status: 'not_installed' };
  assert.equal(showInstallStatus(pending, 'overview'), true);
  assert.equal(showInstallStatus(pending, 'events'), false);
  assert.equal(showInstallStatus({ status: 'imported', management_mode: 'unmanaged' }, 'overview'), true);
  for (const agent_status of ['not_installed', 'offline', 'online']) {
    const node = { ...pending, agent_status };
    assert.equal(showInstallStatus({ ...node, management_mode: 'axottle_managed' }, 'overview'), true);
    assert.equal(showInstallStatus({ ...node, management_mode: 'agentless' }, 'overview'), false);
  }
});

test('agentless detail skips agent-only tabs but keeps domain checks, routes and task history', () => {
  const node = { management_mode: 'agentless' };
  for (const key of ['agent', 'services', 'metrics', 'relay', 'warp']) {
    assert.equal(supportsTab(node, key), false);
    assert.equal(supportsTab({ management_mode: 'axottle_managed', agent_status: 'offline' }, key), true);
  }
  for (const key of ['overview', 'network', 'domains', 'events', 'tasks', 'site', 'monitoring'])
    assert.equal(supportsTab(node, key), true);
  const reasons = ['agent_missing', 'agent_offline', 'cdn_agent_required', 'dns_mismatch', 'ssl_expired']
    .map((code) => ({ code }));
  assert.deepEqual(siteReasons(reasons, true), reasons.slice(3));
  assert.deepEqual(siteReasons(reasons, false), reasons);
});

test('agentless relay keeps independent results and has no implied bridge or agent failure', () => {
  const n = nodeRow({
    id: 'relay', node_type: 'relay', management_mode: 'agentless', agent_status: 'offline',
    directory: { as_of, relay: { state: 'verified', verified: false, checked_at: ago(1) } },
  });
  assert.deepEqual(checkRows(n, null, as_of), []);
  assert.deepEqual(checkRows(n, { nodes: [] }, as_of), []);
  const note = diagnosis(n, []);
  assert.equal(note.title, 'Без агента');
  assert.equal(note.tab, null);
  assert.match(note.body, /по выбору владельца/i);
  const sources = {
    core: { at: ts, total: 1, ok: 1, code: 'ok' },
    xray: { at: ts, total: 2, ok: 0, code: 'failed' },
  };
  const health = { nodes: [{ id: n.id, sources }] };
  const rows = checkRows(n, health, as_of);
  assert.deepEqual(rows.map((r) => [r.name, r.tone]), [['HTTPS с панели', 'good'], ['Туннели Xray', 'bad']]);
  assert.equal(diagnosis(n, rows).tone, 'bad');
  sources.xray.stale = true;
  assert.match(diagnosis(n, checkRows(n, health, as_of)).body, /устарело/);
});

test('agentless detail still reports a Remnawave failure without sending the reader to agent services', () => {
  const n = nodeRow({
    id: 'a', management_mode: 'agentless', remnawave_node_id: 'rw',
    remnawave_status: 'disconnected', remnawave_status_updated_at: ago(1),
    directory: { as_of, remnanode: { state: 'inactive', at: ago(1) } },
  });
  const rows = checkRows(n, null, as_of);
  assert.deepEqual(rows.map((r) => r.name), ['Remnawave']);
  assert.equal(rows[0].tab, null);
  assert.equal(diagnosis(n, rows).tone, 'bad');
});

test('a failed source retains its own warning alongside independent HTTPS, Xray and agent results', () => {
  const n = { id: 'one', agent: { tone: 'good', label: 'В сети' }, notices: [], metrics: [] };
  const sources = {
    core: { at: ts, total: 1, ok: 1, code: 'ok' },
    xray: { at: ts, total: 2, ok: 0, code: 'failed' },
  };
  const health = { nodes: [{ id: n.id, sources }] };
  const status = (t) => diagnosis(n, checkRows(n, health, as_of, t), t);
  assert.equal(status().tab, 'monitoring');
  assert.match(status().title, /Туннели Xray 0 из 2/);
  assert.match(status().body, /через Xray.*HTTPS с панели · Доступен.*Агент на связи/);
  n.agent = { tone: 'bad', label: 'Нет связи' };
  assert.equal(status().tab, 'agent');
  assert.match(status().title, /Нет связи с агентом/);
  assert.match(status().body, /службу агента.*HTTPS с панели · Доступен.*Xray · 0 из 2/);
  Object.assign(sources.core, { ok: 0, code: 'failed' });
  Object.assign(sources.xray, { ok: 2, code: 'ok' });
  assert.match(status().body, /Сбой HTTPS.*Xray · 2 из 2/);
  n.agent = { tone: 'good', label: 'Online' };
  const en = (_ru, english) => english;
  assert.match(status(en).title, /HTTPS from panel · HTTPS failed/);
  assert.match(status(en).body, /Xray checks passed · 2 of 2.*Agent online/);
  sources.xray.stale = true;
  assert.doesNotMatch(status(en).body, /Xray checks passed|[а-яА-Я]/);
});

test('historical service changes only link to available destinations outside the current tab', () => {
  const [event] = timeline([{ id: 1, kind: 'remnanode.state', created_at: ago(1) }], null, 'one');
  const tabs = (management_mode) =>
    [['events'], ['services']].filter(([key]) => supportsTab({ management_mode }, key));
  assert.equal(eventTarget(event.tab, tabs('agentless'), true), null);
  assert.equal(eventTarget(event.tab, tabs('agentless'), false), 'events');
  assert.equal(eventTarget(event.tab, tabs('axottle_managed'), true), 'services');
  assert.equal(eventTarget(event.tab, tabs('axottle_managed'), false), 'services');
  assert.equal(eventTarget('events', tabs('axottle_managed'), true), null);
});

test('timeline shows actual transitions, ignoring stale or repeated samples and other nodes', () => {
  const history = [false, false, true, false, true]
    .map((ok, i) => ({
      source: 'xray',
      total: 2,
      at: ts + i,
      code: ok ? 'ok' : 'failed',
      ok: ok ? 2 : 0,
      stale: i === 2,
    }))
    .reverse();
  const events = [{ kind: 'remnanode.state', details: { to: 'active' }, created_at: ago(1), id: 1 }];
  const health = { nodes: [{ id: 'one', history }] };
  assert.deepEqual(
    timeline(events, health, 'one').map((e) => [e.marker, e.tone, e.tab]),
    [
      ['Восстановление', 'good', 'monitoring'],
      ['Запуск', 'good', 'services'],
    ],
  );
  assert.equal(timeline([], health, 'two').length, 0);
});

test('a relay uses its bridge check and missing access does not invent a tunnel failure', () => {
  const n = {
    id: 'a',
    isRelay: true,
    relay: { backend: 'nginx', target: 'RU-5' },
    agent: { tone: 'good' },
    service: { tone: 'good' },
    notices: [{ tone: 'good', label: 'В сети' }],
    metrics: [],
  };
  const rows = checkRows(n, null, as_of);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['Агент Axottle', 'Nginx Stream → RU-5'],
  );
  const health = {
    nodes: [
      {
        id: 'a',
        sources: {
          core: { at: ts, total: 1, ok: 1, code: 'ok' },
          xray: { at: ts - 60, total: 2, ok: 0, code: 'failed', stale: true },
        },
      },
    ],
  };
  const stale = checkRows(n, health, as_of);
  assert.equal(diagnosis(n, stale).tone, 'muted');
  health.nodes[0].sources.xray.stale = false;
  assert.equal(diagnosis(n, checkRows(n, health, as_of)).tone, 'bad');
  health.scheduler = false;
  assert.equal(checkRows(n, health, as_of).at(-1).label, 'Отключено');
});

test('unassigned and disabled probes do not mark a verified bridge as incomplete', () => {
  const n = {
    id: 'relay',
    isRelay: true,
    service: { tone: 'good' },
    agent: { tone: 'good' },
    notices: [{ tone: 'good', label: 'Мост доступен' }],
    metrics: [],
  };
  const health = { nodes: [{ id: n.id, sources: { core: { at: ts, total: 1, ok: 1, code: 'ok' } } }] };
  const rows = checkRows(n, health, as_of);
  assert.equal(
    rows.some((r) => r.source === 'xray'),
    false,
  );
  assert.equal(diagnosis(n, rows).title, 'Мост доступен');
  health.scheduler = false;
  assert.equal(diagnosis(n, checkRows(n, health, as_of)).title, 'Мост доступен');
  health.scheduler = true;
  health.nodes[0].sources = {};
  assert.match(diagnosis(n, checkRows(n, health, as_of)).body, /HTTPS/);
});

test('site install polls slow down, missing or old timestamps explain the delay', async () => {
  const { siteDelay, siteWait } = await import('../app/new/nodes/editor/detail-model.mjs');
  const start = Date.parse('2026-01-30T00:00:00Z');
  const site = { metadata: { last_install_scheduled_at: new Date(start).toISOString() } };
  assert.equal(siteDelay(site, start), 4000);
  assert.equal(siteDelay(site, start + 120000), 12000);
  assert.equal(siteDelay(site, start + 720000), 30000);
  assert.match(siteWait(site, start + 721000), /задерживается.*12 мин 1 с/);
  assert.match(siteWait({}, start), /Нет времени/);
});

test('the monitoring tab follows the managed inventory exclusion for bot runners only', () => {
  const bot = { node_type: 'bot_runner', management_mode: 'axottle_managed', status: 'active' };
  assert.equal(supportsTab(bot, 'monitoring'), false);
  assert.equal(supportsTab(bot, 'overview'), true);
  assert.equal(supportsTab({ ...bot, management_mode: 'agentless' }, 'monitoring'), true);
  assert.equal(supportsTab({ ...bot, node_type: 'relay' }, 'monitoring'), true);
});

test('independent source confirmation is reflected in the node diagnosis and links to history', () => {
  const n = nodeRow({
    id: 'relay', node_type: 'relay', management_mode: 'agentless', agent_status: 'offline', directory: { as_of },
  });
  const xray = { at: ts, ok: 0, total: 1, code: 'tunnel', failed: 1 };
  const entry = {
    id: n.id, management_mode: 'agentless', signal: { status: 'pending' }, incident_sources: [], sources: { xray },
  };
  const health = { now: as_of, scheduler: true, https: true, nodes: [entry] };
  const rows = () => checkRows(n, health, ago(5));
  const result = () => diagnosis(n, rows());
  assert.equal(rows()[0].tone, 'warn');
  assert.equal(rows()[0].age, 0);
  assert.equal(rows()[0].tab, 'monitoring');
  assert.equal(result().title, 'Сбой не подтверждён');
  assert.equal(result().tab, 'monitoring');
  Object.assign(xray, { failed: 3, alarm: true });
  entry.signal.status = 'incident';
  entry.incident_sources = ['xray'];
  assert.equal(result().tone, 'bad');
  assert.equal(result().tab, 'monitoring');
  Object.assign(xray, { ok: 1, code: 'ok', failed: 0, passed: 1 });
  assert.equal(rows()[0].label, 'Восстановление');
  assert.equal(result().tone, 'warn');
  assert.equal(result().title, 'Восстановление не подтверждено');
  assert.equal(result().tab, 'monitoring');
  xray.stale = true;
  assert.equal(rows()[0].tone, 'muted');
  assert.equal(result().tab, 'monitoring');
  Object.assign(xray, { stale: false, alarm: false, passed: 3 });
  entry.signal.status = 'ok';
  entry.incident_sources = [];
  assert.equal(rows()[0].tone, 'good');
  assert.equal(result().title, 'Без агента');
});

test('SelfSteal owner, page identity, external site and fresh Xray paths stay independent', async () => {
  const { siteSignals } = await import('../app/new/nodes/editor/site-diagnostics.mjs');
  const now = Date.parse('2026-01-02T03:04:05Z');
  const sample = { at: new Date(now - 1000), expires: new Date(now + 60000), status: 'ok' };
  const report = {
    watch_until: new Date(now + 30000),
    listeners: sample,
    local: { ...sample, status: 'index' },
    public: { ...sample, status: 'failed' },
    routes: { ...sample, ok: 2, total: 2, failed: 0, retried: 1 },
  };
  const en = (_, v) => v;
  const rows = siteSignals(report, now, en);
  assert.deepEqual(rows.map(x => x.tone), ['good','warn','bad','good']);
  assert.equal(rows[1].result, 'Different page');
  assert.match(rows[3].source, /2\/2.*retry 1/);
  assert.deepEqual(siteSignals(report, now + 31000, en).map(x => x.status), ['stale','stale','stale','ok']);
  assert.ok(siteSignals(report, now + 61000, en).every(r => r.status === 'stale'));
  assert.ok(siteSignals(report, 0, en).every(r => r.tone !== 'good'));
  report.routes.ok = 0;
  report.local.status = 'private-output';
  assert.ok(!JSON.stringify(siteSignals(report, now, en)).includes('private-output'));
  assert.equal(siteSignals(report, now, en)[3].tone,'muted');
  assert.deepEqual(siteSignals(null, now, en), []);
});
