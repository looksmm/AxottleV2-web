import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agentCounts, agentModeTarget, changeAgentMode, nodeRow, selectNodes, percent, ago,
} from '../components/new/workspace/node-model.mjs';
const now = Date.parse('2026-03-01T10:00:00Z');
const at = (s) => new Date(now - s * 1000).toISOString();
const sample = { measured_at: at(15), received_at: at(8), cpu: 0, memory: 30, disk: 50 };
function row(item = {}, directory = {}, permission = true) {
  return nodeRow(
    {
      id: '1',
      project_id: 'p',
      status: 'active',
      name: 'RU-2',
      ip: '192.0.2.1',
      agent_status: 'online',
      traffic_status: 'active',
      management_mode: 'axottle_managed',
      remnawave_node_id: 'rw',
      remnawave_status: 'connected',
      remnawave_status_updated_at: at(30),
      ...item,
      directory: {
        as_of: at(0),
        has_agent: true,
        heartbeat_at: at(5),
        remnanode: { at: at(20), state: 'active' },
        metrics: sample,
        ...directory,
      },
    },
    permission,
  );
}
const choose = (rows, changes = {}) =>
  selectNodes(rows, { order: 'issues', filter: 'all', query: '', ...changes }).display;
test('SUB keeps host metrics without reporting standby or obsolete VPN observations', () => {
  const sub = row({
    node_type: 'subscription',
    traffic_status: 'standby',
    remnawave_status: 'disconnected',
  }, { remnanode: { state: 'failed', at: at(1) } });
  assert.equal(sub.role, 'Сервер подписок (SUB)');
  assert.equal(sub.standby, false);
  assert.equal(sub.expectService, false);
  assert.equal(sub.expectRW, false);
  assert.equal(sub.snapshot, null);
  assert.equal(sub.problem, false);
  assert.equal(sub.metrics[0].value, 0);
  assert.equal(sub.agent.tone, 'good');
  assert.equal(row({ node_type: 'subscription' }, { heartbeat_at: at(200) }).agent.tone, 'bad');
});
test('zero, incomplete and expired observations stay distinct', () => {
  const idle = row();
  assert.equal(idle.missing, false);
  assert.equal(percent(idle.metrics[0].value), '0%');
  for (const m of [
    null,
    { ...sample, measured_at: at(901) },
    { ...sample, received_at: at(901) },
    { ...sample, measured_at: at(-90) },
  ]) {
    const stale = row({ cpu_percent: 75 }, { metrics: m });
    assert(stale.missing);
    assert.equal(stale.metrics[0].value, null);
    assert.equal(stale.problem, false);
    assert.equal(stale.agent.tone, 'good');
    assert.equal(choose([stale, idle], { order: 'cpu' })[0], idle);
  }
  const partial = row({}, { metrics: { ...sample, cpu: 120, memory: null } });
  assert.deepEqual(
    partial.metrics.map((m) => m.value),
    [null, null, 50],
  );
  assert.equal(ago(null), 'Нет замера');
  assert.equal(ago(0), '0 с');
});
test('new heartbeat cannot confirm service, traffic or memory health', () => {
  const down = row({}, { remnanode: { at: at(60), state: 'inactive' } });
  assert.equal(down.agent.tone, 'good');
  assert.equal(down.service.tone, 'bad');
  const expired = row({}, { remnanode: { at: at(361), state: 'inactive' } });
  assert.equal(expired.service.tone, 'muted');
  assert.equal(row({}, { heartbeat_at: at(121) }).agent.tone, 'bad');
  assert.equal(
    row({ remnawave_status: 'disconnected', remnawave_status_updated_at: at(700) }).rw.tone,
    'muted',
  );
  const high = row({}, { metrics: { ...sample, memory: 86 } });
  assert.equal(high.status.tone, 'warn');
  const reserve = row(
    { traffic_status: 'standby', remnawave_node_id: null },
    { remnanode: { state: 'absent', at: at(6) } },
  );
  assert.equal(reserve.problem, false);
  assert.deepEqual(choose([high, reserve, down], { filter: 'issues' }), [down, high]);
  assert.deepEqual(choose([high, reserve, down], { filter: 'standby' }), [reserve]);
});
test('current relay, imported node and managed server use different evidence', () => {
  const machine = { node_type: 'relay', remnawave_status: 'disconnected' };
  const relay = { state: 'verified', backend: 'nginx', target: 'RU-5', checked_at: at(60), verified: true };
  assert.equal(row(machine, { relay }).status.label, 'Мост доступен');
  assert.equal(row(machine, { relay: { ...relay, verified: false } }).problem, true);
  assert.equal(row(machine, { relay: { ...relay, checked_at: at(661) } }).status.tone, 'muted');
  const ext = row(
    { management_mode: 'unmanaged', agent_status: 'unknown' },
    { has_agent: false, heartbeat_at: null, remnanode: null, metrics: null },
  );
  assert.equal(ext.agent.label, 'Не управляется');
  assert.equal(ext.problem, false);
  assert.equal(ext.expectService, false);
  assert(ext.missing);
});
test('only an explicit agentless mode suppresses agent, service, bridge and load observations', () => {
  const item = { management_mode: 'agentless', agent_status: 'offline', remnawave_node_id: '' };
  const relay = { state: 'verified', checked_at: at(15), verified: false, target: 'RU-5' };
  for (const n of [
    row(item, { remnanode: { state: 'failed', at: at(5) }, metrics: { ...sample, cpu: 100 } }),
    row({ ...item, node_type: 'relay' }, { relay, metrics: { ...sample, measured_at: at(901) } }),
    row({ ...item, node_type: 'relay' }, { has_agent: false, metrics: null }),
    row({ ...item, agent_status: 'online' }),
  ]) {
    assert.equal(n.agentless, true);
    assert.equal(n.managed, false);
    assert.equal(n.agent.label, 'Без агента');
    assert.equal(n.agent.reason, 'Без агента по выбору владельца');
    assert.equal(n.problem, false);
    assert.equal(n.missing, false);
    assert.equal(n.fresh, false);
    assert.equal(n.elapsed, null);
    assert.equal(n.heartbeat, null);
    assert.equal(n.checked, null);
    assert(n.metrics.every((m) => m.value === null));
    assert.doesNotMatch(JSON.stringify(n.notices), /агент|замер|мост|Remnanode|CPU/i);
  }
});

test('offline, absent agent, missing metrics and imported rows stay distinct from owner choice', () => {
  const item = { name: 'WL-2', node_type: 'relay', agent_status: 'offline' };
  const offline = row(item, { metrics: null });
  const absent = row({}, { has_agent: false, heartbeat_at: null });
  const stale = row({}, { metrics: { ...sample, measured_at: at(901) } });
  const imported = row({ management_mode: 'unmanaged', status: 'imported' }, { has_agent: false });
  const without = row({ ...item, management_mode: 'agentless' }, { metrics: null });
  for (const n of [offline, absent, stale, imported, row({ management_mode: undefined })])
    assert.equal(n.agentless, false);
  assert.equal(offline.problem, true);
  assert.match(offline.status.reason, /Нет связи с агентом/);
  assert(offline.notices.some((r) => /проверки моста/.test(r.reason)));
  assert.equal(absent.agent.label, 'Не установлен');
  assert.equal(stale.agent.tone, 'good');
  assert.equal(stale.status.label, 'Замер устарел');
  assert.equal(imported.managed, false);
  assert.equal(imported.agent.label, 'Не управляется');
  assert.deepEqual(agentCounts([without, offline, absent, stale, imported]), { online: 1, total: 3 });
  assert.deepEqual(agentCounts([without, row({ status: 'disabled' }), row({ management_mode: 'unmanaged' })]),
    { online: 0, total: 0 });
  assert.deepEqual(choose([without, offline, stale], { filter: 'missing' }), [offline, stale]);
  assert.deepEqual(choose([without, offline, stale], { filter: 'issues' }), [offline]);
});

test('agentless nodes retain independent Remnawave and traffic states', () => {
  const item = { management_mode: 'agentless', remnawave_status: 'disconnected' };
  const failed = row(item);
  assert.equal(failed.problem, true);
  assert.deepEqual(failed.notices.map((r) => r.label), ['Сбой Remnawave']);
  assert.equal(row({ ...item, traffic_status: 'disabled' }).status.label, 'Отключена');
  assert.equal(row({ ...item, remnawave_status_updated_at: at(181) }).status.label, 'Нет проверки');
});

test('mode changes require an active project node, all three rights and an explicit supported mode', async () => {
  const can = () => true;
  const managed = row();
  const agentless = row({ management_mode: 'agentless' });
  assert.equal(agentModeTarget(managed, 'p', can), 'agentless');
  assert.equal(agentModeTarget(agentless, 'p', can), 'axottle_managed');
  assert.equal(agentModeTarget(managed, 'other', can), null);
  for (const right of ['nodes.view', 'nodes.edit', 'nodes.operate'])
    assert.equal(agentModeTarget(managed, 'p', (p) => p !== right), null);
  for (const n of [
    row({ status: 'disabled' }), row({ status: 'removed', management_mode: 'agentless' }),
    row({ management_mode: 'unmanaged' }), row({ management_mode: 'managed' }),
    row({ management_mode: undefined, node_type: 'relay' }),
  ]) assert.equal(agentModeTarget(n, 'p', can), null);
  const unexpected = () => assert.fail('must not send a stale or unauthorized confirmation');
  await assert.rejects(changeAgentMode(unexpected, managed, 'p', can, 'axottle_managed'), /недоступна/);
  await assert.rejects(changeAgentMode(unexpected, managed, 'other', can, 'agentless'), /недоступна/);
  await assert.rejects(changeAgentMode(unexpected, agentless, 'p', () => false, 'axottle_managed'), /недоступна/);
});

test('each mode change posts only the target and requires the server to confirm that mode', async () => {
  const can = () => true;
  for (const [current, target] of [['axottle_managed', 'agentless'], ['agentless', 'axottle_managed']]) {
    const n = row({ id: 'n-1', management_mode: current });
    const calls = [];
    await changeAgentMode(async (path, options) => {
      calls.push({ path, ...options });
      return { ok: true, management_mode: target };
    }, n, 'p', can, target);
    assert.deepEqual(calls, [{
      path: 'nodes/n-1/agent-mode', method: 'POST', project: 'p', body: { management_mode: target },
    }]);
    for (const response of [null, {}, { ok: false, management_mode: target }, { ok: true, management_mode: current }])
      await assert.rejects(changeAgentMode(async () => response, n, 'p', can, target), /не подтвердила/);
    await assert.rejects(changeAgentMode(async () => { throw Error('HTTP 403'); }, n, 'p', can, target), /403/);
  }
});
test('routes are filtered by ID, deduplicated and hidden without permission', () => {
  const flow = { id: 'a', name: 'Турция', role: 'entry' };
  const item = {
    city: 'Москва',
    location: { provider: 'Beget' },
    flows: [flow, { ...flow, role: 'transit' }],
  };
  const a = row(item),
    b = row({ ...item, id: '2', flows: [{ ...flow, id: 'b' }] });
  assert.equal(a.flows.length, 1);
  assert.equal(a.role, 'Вход / Выход');
  assert.deepEqual(choose([a, b], { flow: 'b', query: 'Турция' }), [b]);
  for (const query of ['МОСКВА', 'beget', 'ТУРЦИЯ', '192.0.2.1'])
    assert.equal(choose([a], { query }).length, 1);
  assert.deepEqual(choose([row(item, {}, false)], { query: 'Турция' }), []);
});

test('node countries follow the panel locale without losing search terms or unknown labels', () => {
  const node = row({ country_code: 'de', country_name: 'Germany' });
  assert.equal(node.geo, 'Германия');
  assert.ok(node.search.includes('германия') && node.search.includes('germany'));
  assert.equal(row({ location: { country_code: 'SE', country_name: 'Sweden' } }).geo, 'Швеция');
  assert.equal(nodeRow({ id: '2', country_code: 'SE' }, false, 'en').geo, 'Sweden');
  assert.equal(row({ country_code: 'ZZ', country_name: 'Офис' }).geo, 'Офис');
  assert.equal(row({ country_code: '---', country_name: 'Офис' }).geo, 'Офис');
});
