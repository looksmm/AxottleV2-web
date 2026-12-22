import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { recordTime, reportTime } from '../components/new/workspace/node-clock.mjs';
import { nodeRow, agentCounts, selectNodes } from '../components/new/workspace/node-model.mjs';
import * as workspace from '../components/new/workspace/node-workspace.mjs';
import * as detail from '../app/new/nodes/editor/detail-model.mjs';
import { pollVisible } from '../components/new/operations/poll.cjs';

const origin = Date.parse('2026-03-16T19:00:00Z');
const iso = (seconds = 0) => new Date(origin + seconds * 1000).toISOString();
const local = (tick, wall = tick) => ({ tick: tick * 1000, wall: 1e12 + wall * 1000 });
const report = (seconds = 0) => ({
  id: 'one',
  project_id: 'p',
  name: 'Fixture',
  management_mode: 'axottle_managed',
  status: 'active',
  agent_status: 'online',
  directory: {
    as_of: iso(seconds),
    has_agent: true,
    heartbeat_at: iso(seconds - 115),
    metrics: { measured_at: iso(seconds), received_at: iso(seconds), cpu: 41, memory: 57, disk: 6 },
    remnanode: { at: iso(seconds), state: 'active' },
  },
});

test('server time survives repeat timestamps, late replies and a changed local clock', () => {
  const first = recordTime(null, iso(), local(0), local(0));
  assert.equal(reportTime(first, local(0)), origin);
  assert.throws(() => recordTime(first, iso(-1), local(5), local(6)));
  assert.throws(() => recordTime(first, 'invalid', local(5), local(6)));
  assert.equal(recordTime(first, iso(), local(5), local(6)), first);
  const late = recordTime(first, iso(5), local(5), local(240));
  assert.equal(reportTime(late, local(240)), origin + 240000);
  const sleep = recordTime(first, iso(5), local(5), local(5, 240));
  assert.equal(reportTime(sleep, local(5, 240)), origin + 240000);
  const corrected = recordTime(sleep, iso(10), local(10, 245), local(10, 245));
  assert.equal(reportTime(corrected, local(10, 245)), origin + 10000);
  assert.equal(reportTime(corrected, local(40, 100)), origin + 40000);
});

test('aging a cached directory cannot diagnose an outage or make a future reading valid', () => {
  const row = report();
  const display = (s) => nodeRow(row, true, 'en', origin + s * 1000);
  assert.equal(display(5).agent.label, 'Online');
  assert.equal(display(6).agent.label, 'Outdated data');
  assert.equal(display(6).problem, false);
  assert.deepEqual(agentCounts([display(6)]), { online: 0, total: 1 });
  assert.equal(display(361).service.tone, 'muted');
  assert.equal(display(901).metrics[0].value, null);
  row.directory.metrics.measured_at = iso(90);
  assert.equal(display(90).metrics[0].value, null);
  row.directory.as_of = iso(6);
  assert.equal(display(6).agent.label, 'Offline');
  assert.equal(display(6).problem, true);
});

test('independent Xray errors expire without erasing history or inventing WL-2 agent issues', () => {
  const n = nodeRow(
    { ...report(), node_type: 'relay', management_mode: 'agentless' },
    false,
    'ru',
    origin + 240000,
    true,
  );
  assert.equal(n.agent.label, 'Без агента');
  assert.equal(n.notices.length, 0);
  const source = { at: origin / 1000, ok: 0, total: 1, code: 'failed', alarm: true };
  const entry = {
    id: n.id,
    management_mode: 'agentless',
    updated_at: iso(),
    incident_sources: ['xray'],
    signal: { status: 'incident' },
    sources: { xray: source },
    history: [
      { ...source, source: 'xray' },
      { ...source, source: 'xray', at: source.at - 1, code: 'ok', ok: 1 },
    ],
  };
  const health = { now: iso(), project: 'p', nodes: [entry] };
  const accepts = (view) => detail.validAvailability(view, n.id, n.project, 'agentless');
  assert.equal(accepts(health), true);
  assert.equal(accepts({ ...health, project: 'q' }), false);
  for (const nodes of [
    [],
    [entry, entry],
    [{ ...entry, id: 'other' }],
    [{ ...entry, management_mode: 'axottle_managed' }],
  ])
    assert.equal(accepts({ ...health, nodes }), false);
  const rows = (s) => detail.checkRows(n, health, origin + s * 1000);
  assert.deepEqual(
    rows(180).map((r) => [r.source, r.tone]),
    [['xray', 'bad']],
  );
  assert.equal(rows(181)[0].label, 'Устарело');
  assert.equal(rows(181)[0].tone, 'muted');
  assert.equal(detail.timeline([], health, n.id).length, 1);
  delete entry.incident_sources;
  delete entry.updated_at;
  assert.equal(rows(181)[0].label, 'Устарело');
});

test('a failed health request prevents a false all-clear and an outdated node cannot confirm a live source', () => {
  const n = nodeRow(report(), false);
  assert.equal(n.status.tone, 'good');
  assert.equal(detail.diagnosis(n, [], undefined, true).tone, 'muted');
  const core = { at: origin / 1000, ok: 1, total: 1, code: 'ok' };
  const view = { now: iso(), nodes: [{ id: n.id, updated_at: iso(-170), sources: { core } }] };
  const check = (s) => detail.checkRows(n, view, iso(s)).find((r) => r.source === 'core');
  assert.equal(check(0).tone, 'good');
  assert.equal(check(11).label, 'Устарело');
});

// Exercise the actual directory and detail effects in memory. Only the JSX
// shell is stubbed so delayed reads and visibility changes are deterministic.
function screen({ list = false, hidden = false, health = false } = {}) {
  const page = Object.assign(new EventTarget(), { hidden });
  const calls = [],
    slots = [],
    timers = new Map();
  let time = 0,
    index = 0,
    effects,
    tree;
  const get = (path) => {
    const call = { ...Promise.withResolvers(), path };
    calls.push(call);
    return call.promise;
  };
  const api = { get };
  const clock = {
    setTimeout: (callback, delay) => timers.set(callback, time + delay) && callback,
    clearTimeout: (callback) => timers.delete(callback),
  };
  const hooks = {
    useRef: (initial) => (slots[index++] ??= { current: initial }),
    useState(initial) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (value) => (slots[i] = typeof value === 'function' ? value(slots[i]) : value)];
    },
    useCallback: (callback) => (slots[index++] ??= callback),
    useEffect(effect, deps) {
      const old = slots[index++];
      if (old && deps.every((item, i) => item === old.deps[i])) return;
      const slot = (slots[index - 1] = { deps });
      effects.push(() => {
        old?.cleanup?.();
        slot.cleanup = effect();
      });
    },
  };
  const jsx = (type, props) => ({ type, ...props });
  const imports = {
    react: hooks,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/lib/state': { useText: () => (s) => s, useSession: () => ({ can: () => true }) },
    '@/lib/i18n': { useI18n: () => ({ lang: 'ru' }) },
    '@/lib/api': { readResource: get },
    '@/components/new/operations/host': { useProjectAPI: () => api },
    '@/components/new/operations/poll.cjs': {
      pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock),
    },
    '@/components/new/operations/availability.cjs': { canReadAvailability: () => true },
    '@/components/new/relay-service': { createRelayService: () => null },
    '@/components/new/workspace/node-model.mjs': { nodeRow },
    '@/components/new/workspace/node-workspace.mjs': workspace,
    './node-workspace.mjs': workspace,
    '../operations/install': { useInstallation: () => ({ enabled: false, subscription: false }) },
    './detail-model.mjs': detail,
    './detail.module.css': { default: {} },
    './node-header': { sections: () => [['overview'], ['metrics'], ['events']] },
  };
  const history = { pushState() {}, replaceState() {} };
  const environment = {
    exports: null,
    require: (id) => imports[id] || {},
    document: page,
    window: Object.assign(new EventTarget(), { history }),
    history,
    location: { href: 'https://fixture.invalid/new/nodes/one', search: '' },
    ...clock,
    Date: { parse: Date.parse, now: () => time },
    performance: { now: () => time },
  };
  function load(path, component = '') {
    const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source + (component ? '\nexport { ' + component + ' };' : ''), {
      fileName: 'component.jsx',
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
      },
    });
    environment.exports = {};
    new Function(...Object.keys(environment), outputText)(...Object.values(environment));
    return environment.exports;
  }
  imports['./node-clock.mjs'] = imports['@/components/new/workspace/node-clock.mjs'] = load(
    'components/new/workspace/node-clock.mjs',
  );
  const View = health
    ? load('app/new/nodes/editor/overview.jsx', 'useReport').useReport
    : list
      ? load('components/new/workspace/node-directory.jsx', 'NodeDirectory').NodeDirectory
      : load('app/new/nodes/editor/page.jsx', 'NodePage').NodePage;
  function render() {
    index = 0;
    effects = [];
    tree = health
      ? View(api, '/health/availability?node_id=one', 0, { id: 'one', project: 'p', mode: 'axottle_managed' })
      : View({ id: 'one', project: 'p', can: () => true });
    effects.forEach((effect) => effect());
    if (health) return tree;
    return list ? tree.children[0].listing : tree.children?.children?.[0];
  }
  render();
  return {
    calls,
    render,
    advance(seconds) {
      time += seconds * 1000;
    },
    visible(visible) {
      page.hidden = !visible;
      page.dispatchEvent(new Event('visibilitychange'));
      return render();
    },
    async answer(data) {
      if (data.status >= 400) calls.at(-1).reject(data);
      else calls.at(-1).resolve(data);
      await new Promise(setImmediate);
      return render();
    },
  };
}

test('directory waits for visibility, expires under a slow request, and stops after denial', async () => {
  const ui = screen({ list: true, hidden: true });
  assert.equal(ui.calls.length, 0);
  ui.visible(true);
  assert.equal(ui.calls.length, 1);
  const items = [report()];
  const state = await ui.answer({ items });
  assert.equal(state.now, origin);
  state.refresh();
  assert.equal(ui.render().loading, true, 'the board must stop polling in the render that starts the GET');
  ui.visible(false);
  ui.advance(240);
  const pending = ui.visible(true);
  assert.equal(ui.calls.length, 2);
  assert.equal(nodeRow(pending.data.items[0], true, 'ru', pending.now).agent.tone, 'muted');
  const denied = await ui.answer({ status: 403 });
  assert.equal(denied.denied, true);
  assert.equal(denied.data, undefined);
});

test('a slow retry after a list failure clears the error and cannot trigger another GET', async () => {
  for (const status of [503, 403]) {
    const ui = screen({ list: true });
    const failed = await ui.answer({ status });
    assert.ok(failed.error);
    failed.refresh();
    const pending = ui.render();
    assert.equal(pending.loading, true);
    assert.equal(pending.denied, status === 403);
    assert.equal(pending.error, null);
    failed.refresh();
    ui.render();
    assert.equal(ui.calls.length, 2);
    const unavailable = await ui.answer({ status: 503 });
    assert.equal(unavailable.denied, status === 403);
    unavailable.refresh();
    ui.render();
    assert.equal(ui.calls.length, 3);
    const result = await ui.answer({ items: [report()] });
    assert.equal(result.loading, false);
    assert.ok(!result.denied);
    assert.equal(result.data.items.length, 1);
  }
});

test('one shared dashboard request survives section changes, errors, a late reply and recovery', async () => {
  const ui = screen();
  let header = await ui.answer(report());
  assert.equal(header.node.agent.tone, 'good');
  for (const section of ['metrics', 'events', 'overview']) {
    header.navigate(section);
    header = ui.render();
    assert.equal(header.active, section);
  }
  assert.equal(ui.calls.length, 1);
  ui.visible(false);
  ui.visible(true);
  ui.visible(false);
  ui.advance(240);
  header = ui.visible(true);
  assert.equal(ui.calls.length, 2);
  assert.equal(header.node.agent.label, 'Данные устарели');
  header = await ui.answer(report(1));
  assert.equal(header.node.agent.tone, 'muted');
  ui.visible(false);
  ui.visible(true);
  header = await ui.answer(report(240));
  assert.equal(header.node.agent.tone, 'good');
  ui.visible(false);
  ui.visible(true);
  header = await ui.answer({ status: 503 });
  assert.equal(header.node.agent.tone, 'muted');
  assert.equal(header.node.fresh, false);
  ui.visible(false);
  ui.visible(true);
  header = await ui.answer({ status: 403 });
  assert.equal(header, undefined);
});

test('a suspended initial GET cannot advertise a live node before the first prompt refresh', async () => {
  const ui = screen();
  ui.visible(false);
  ui.advance(240);
  ui.visible(true);
  assert.equal(ui.calls.length, 1);
  const late = await ui.answer(report());
  assert.equal(late.node.agent.tone, 'muted');
  ui.visible(false);
  ui.visible(true);
  const fresh = await ui.answer(report(240));
  assert.equal(fresh.node.agent.tone, 'good');
});

test('optional absent services and traffic intentionally disabled do not contradict the directory', () => {
  const reserve = report();
  reserve.traffic_status = 'standby';
  reserve.directory.remnanode.state = 'absent';
  const disabled = {
    ...report(),
    traffic_status: 'disabled',
    remnawave_status: 'disconnected',
    remnawave_status_updated_at: iso(),
  };
  for (const row of [reserve, disabled]) {
    const n = nodeRow(row, true);
    const rows = detail.checkRows(n, null, iso());
    assert.equal(
      rows.some((r) => r.tone === 'bad'),
      false,
    );
    assert.equal(detail.diagnosis(n, rows).title, n.status.label);
  }
  reserve.remnawave_node_id = 'rw';
  const required = nodeRow(reserve, true);
  assert.equal(detail.diagnosis(required, detail.checkRows(required, null, iso())).tone, 'bad');
});

test('the card distinguishes pending, expired and absent bridge observations without treating them as a failure', () => {
  const item = { ...report(), node_type: 'relay' };
  const display = (observation, seconds = 0) => {
    item.directory.relay = { state: 'verified', observation, checked_at: iso(seconds), verified: false };
    const n = nodeRow(item, true);
    return detail.checkRows(n, null, iso())[1];
  };
  assert.equal(display('pending').label, 'Ожидаем ответ');
  assert.equal(display('stale').label, 'Устарело');
  assert.equal(display('fresh', -661).label, 'Устарело');
  assert.equal(display('unknown').tone, 'muted');
  assert.equal(display('fresh').tone, 'bad');
});

test('detail respects source expiry, relay transport and the last confirmed state while recovering', () => {
  const n = nodeRow({ ...report(), node_type: 'relay' }, true);
  const source = { at: origin / 1000 - 20, ok: 1, total: 1, code: 'ok' };
  const row = {
    id: n.id,
    management_mode: 'axottle_managed',
    relay: { port: 8443 },
    supported: true,
    incident_sources: [],
    signal: { status: 'ok' },
    updated_at: iso(),
    sources: { core: source },
  };
  const view = {
    now: iso(),
    project: 'p',
    scheduler: true,
    https: true,
    peers: true,
    source_ttl: { core: 60, xray: 300, peers: 60 },
    nodes: [row],
  };
  const core = (s = 0) => detail.checkRows(n, view, iso(s)).find((r) => r.source === 'core');
  assert.equal(core().name, 'HTTPS через мост');
  assert.equal(core(40).tone, 'good');
  assert.equal(core(41).label, 'Устарело');
  assert.equal(core(41).tone, 'muted');
  row.relay = {};
  row.supported = false;
  row.sources = {};
  assert.equal(core().label, 'Мост не подтверждён');
  assert.equal(core().tone, 'muted');
});

test('peer confirmations affect the overview without overriding an independent check or implying an agent task', () => {
  const n = nodeRow(report(), true);
  const pass = { at: origin / 1000, ok: 1, total: 1, code: 'ok' };
  const probe = { ...pass, ok: 0, failed: 3, alarm: true, code: 'tcp' };
  const row = {
    id: n.id,
    management_mode: 'axottle_managed',
    supported: true,
    updated_at: iso(),
    signal: { status: 'incident' },
    incident_sources: ['other'],
    peer_ids: ['other'],
    sources: { core: pass, other: probe },
  };
  const view = { now: iso(), scheduler: true, https: true, peers: true, nodes: [row] };
  const rows = () => detail.checkRows(n, view, iso());
  const peer = () => rows().find((r) => r.source === 'peers');
  assert.equal(peer().tone, 'bad');
  assert.equal(detail.diagnosis(n, rows()).tab, 'monitoring');
  Object.assign(probe, pass, { failed: 0, passed: 1 });
  row.recovering_sources = ['other'];
  assert.equal(peer().progress, 'recovering');
  assert.equal(detail.diagnosis(n, rows()).tone, 'warn');
  row.signal.status = 'pending';
  row.incident_sources = [];
  row.recovering_sources = [];
  Object.assign(probe, { code: 'tcp', ok: 0, alarm: false, failed: 1 });
  assert.equal(peer().progress, 'pending');
  Object.assign(probe, { stale: true });
  assert.equal(peer().tone, 'muted');
  view.peers = false;
  assert.equal(peer(), undefined);
  view.peers = true;
  for (const item of [
    { ...n, agentless: true },
    { ...n, isRelay: true },
  ])
    assert.equal(
      detail.checkRows(item, view, iso()).some((r) => r.source === 'peers'),
      false,
    );
});

test('node history skips invalid, future and former bridge samples', () => {
  const item = { id: 'one', management_mode: 'agentless', history: [] };
  const pass = { source: 'core', at: origin / 1000, code: 'ok', ok: 1, total: 1 };
  const failed = { ...pass, code: 'tcp', ok: 0 };
  item.history = [
    pass,
    { ...failed, at: pass.at + 1, revision: 'relay:1' },
    { ...failed, code: 'unknown', at: pass.at + 2 },
    { ...pass, at: pass.at + 3 },
    { ...failed, at: pass.at + 90 },
  ];
  const timeline = () => detail.timeline([], { nodes: [item], now: iso(5) }, item.id);
  assert.deepEqual(timeline(), []);
  item.history.push({ ...failed, at: pass.at + 4 });
  assert.equal(timeline().length, 1);
});

test('directory issues include availability once, respect scope and expire by the first deadline', () => {
  const availability = { status: 'incident', updated_at: iso(-10), expires_at: iso(5) };
  const display = (row = {}, delay = 0, allowed = true) =>
    nodeRow({ ...report(), availability, ...row }, false, 'ru', origin + delay * 1000, false, allowed);
  const issue = display();
  assert.equal(issue.status.label, 'Сбой доступности');
  assert.equal(issue.problem, true);
  assert.equal(issue.agent.tone, 'good');
  assert.equal(display({}, 4.999).status.tone, 'bad');
  assert.equal(display({}, 5).availability.availability, 'stale');
  assert.equal(display({}, 6).problem, false);
  assert.equal(display({ availability: { ...availability, expires_at: iso(999) } }, 171).problem, false);
  for (const status of ['recovering', 'pending']) {
    assert.equal(display({ availability: { ...availability, status } }).status.tone, 'warn');
  }
  for (const row of [
    { management_mode: 'agentless' },
    { node_type: 'bot_runner' },
    { status: 'disabled' },
    { availability: { ...availability, status: 'paused' } },
  ]) {
    assert.equal(display(row).availability, null);
  }
  assert.equal(display({}, 0, false).availability, null);
  const alsoOffline = display({ agent_status: 'offline' });
  assert.equal(alsoOffline.agent.tone, 'bad');
  assert.equal(alsoOffline.notices.filter((r) => r.availability).length, 1);
  const healthy = display({ availability: null });
  const expired = display({}, 5);
  const filtered = selectNodes([issue, healthy, expired], { filter: 'issues', query: '', order: 'issues' });
  assert.deepEqual(filtered.display, [issue]);
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const t = (r, e) => (ru ? r : e);
  test(lang + ' · isolated peer routes do not change the directory or its issue count', () => {
    const data = (status) => ({ status, updated_at: iso(), expires_at: iso(30) });
    const display = (fields) => nodeRow({ ...report(), ...fields }, false, lang, origin, false, true);
    // Core omits availability when other HTTPS origins still confirm access.
    const normal = display({});
    const partial = display({ availability: data('partial') });
    assert.equal(partial.availability, null);
    assert.equal(partial.problem, false);
    assert.deepEqual(normal.status, partial.status);
    const lost = display({ agent_status: 'offline' });
    assert.equal(lost.agent.tone, 'bad');
    assert.equal(lost.problem, true);
    const incident = display({ availability: data('incident') });
    const pending = display({ availability: data('pending') });
    assert.equal(incident.status.label, ru ? 'Сбой доступности' : 'Availability incident');
    const rows = selectNodes([normal, partial, incident, pending, lost], {
      filter: 'issues', query: '', order: 'issues',
    });
    assert.deepEqual(rows.display, [incident, lost, pending]);
  });

  test(lang + ' · a partial peer result stays neutral in the card, independent alarms remain actionable', () => {
    const n = nodeRow(report(), false, lang, origin);
    const pass = { at: origin / 1000, ok: 1, total: 1, code: 'ok' };
    const failed = { ...pass, ok: 0, code: 'tcp', alarm: true, failed: 3 };
    const row = {
      id: n.id, management_mode: 'axottle_managed', supported: true, updated_at: iso(),
      signal: { status: 'partial' }, partial_sources: ['other'], incident_sources: [],
      peer_ids: ['other'], sources: { core: pass, other: failed }, expires_at: iso(9),
    };
    const view = { now: iso(), scheduler: true, https: true, peers: true, nodes: [row] };
    const rows = (delay = 0) => detail.checkRows(n, view, iso(delay), t);
    const peer = (delay) => rows(delay).find((r) => r.source === 'peers');
    assert.equal(peer().label, ru ? 'Часть маршрутов' : 'Some routes');
    assert.equal(peer().tone, 'muted');
    assert.equal(peer().incomplete, false);
    assert.equal(detail.nextCheckExpiry(view, origin), origin + 9000);
    assert.equal(peer(9).state, 'stale');
    row.signal.status = 'incident';
    row.incident_sources = ['xray'];
    row.sources.xray = failed;
    assert.equal(detail.diagnosis(n, rows(), t).tone, 'bad');
    assert.match(detail.diagnosis(n, rows(), t).title, /Xray/);
    assert.equal(peer().state, 'pending');
    row.incident_sources = ['core'];
    row.sources = { core: failed, other: pass };
    assert.equal(detail.diagnosis(n, rows(), t).tone, 'bad');
    assert.match(detail.diagnosis(n, rows(), t).title, /HTTPS/);
  });
}

test('wrongly shaped availability data never confirms a successful result', () => {
  const accept = (data) =>
    detail.validAvailability(
      { project: 'p', now: iso(), nodes: [{ id: 'one' }], ...data },
      'one',
      'p',
      'axottle_managed',
    );
  for (const value of [
    { now: null },
    { ok: false },
    { error: 'invalid' },
    { scheduler: 'false' },
    { nodes: [{ id: 'one', peer_ids: 32 }] },
    { nodes: [{ id: 'one', sources: [] }] },
  ])
    assert.equal(accept(value), false);
});

test('a late availability report cannot reverse time or restore a result after denial', async () => {
  const ui = screen({ health: true });
  const reading = (s) => ({ now: iso(s), project: 'p', nodes: [{ id: 'one', updated_at: iso(s) }] });
  const reread = async (reply) => {
    ui.visible(false);
    ui.visible(true);
    return ui.answer(reply);
  };
  assert.equal((await ui.answer(reading(0))).data.now, iso(0));
  assert.equal((await reread(reading(-1))).data, undefined);
  assert.equal((await reread(reading(1))).data.now, iso(1));
  assert.equal((await reread({ status: 403 })).data, undefined);
  assert.equal((await reread(reading(1))).data, undefined);
  assert.equal((await reread(reading(2))).data.now, iso(2));
  assert.equal(ui.calls.length, 6);
});

test('one card deadline considers each source, including the independent three-minute cap', () => {
  const entry = {
    id: 'one',
    updated_at: iso(),
    sources: { core: { at: origin / 1000 - 60 }, xray: { at: origin / 1000 - 99 } },
  };
  const view = { now: iso(), nodes: [entry], source_ttl: { core: 60, xray: 300 } };
  assert.equal(detail.nextCheckExpiry(view, origin), origin + 1000);
  assert.equal(detail.nextCheckExpiry(view, origin + 1000), origin + 180001);
  entry.management_mode = 'agentless';
  assert.equal(detail.nextCheckExpiry(view, origin + 1000), origin + 81001);
  entry.stale = true;
  assert.equal(detail.nextCheckExpiry(view, origin), Infinity);
});
