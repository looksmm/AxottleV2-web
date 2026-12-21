import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { recordTime, reportTime } from '../components/new/workspace/node-clock.mjs';
import { nodeRow, agentCounts } from '../components/new/workspace/node-model.mjs';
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
function screen({ list = false, hidden = false } = {}) {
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
  const View = list
    ? load('components/new/workspace/node-directory.jsx', 'NodeDirectory').NodeDirectory
    : load('app/new/nodes/editor/page.jsx', 'NodePage').NodePage;
  function render() {
    index = 0;
    effects = [];
    tree = View({ id: 'one', project: 'p', can: () => true });
    effects.forEach((effect) => effect());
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
