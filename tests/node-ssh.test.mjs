import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addresses,
  sshAccess,
  sshAdvance,
  sshBody,
  sshEligibility,
  sshManaged,
  sshResult,
} from '../components/new/workspace/node-ssh.mjs';

const host = {
  id: 'a',
  name: 'Edge',
  project_id: 'p',
  node_type: 'relay',
  agent_status: 'online',
  status: 'active',
  management_mode: 'axottle_managed',
  capabilities: { can_guard_ssh: true },
  ssh_port: 2202,
  node_port: 2222,
};
const queued = {
  nodes: [host, { ...host, id: 'b' }],
  index: 0,
  current: null,
  states: ['next', 'next'],
  halted: false,
};
const id = 'a'.repeat(32);
const form = { name: 'Edge', backup: true, ips: '192.0.2.1, 2001:db8::1' };
const guard = { id, phase: 'ready', ssh_port: 2202 };
const pending = { ...guard, phase: 'pending', rollback_at: 1200 };
const approved = { ...guard, phase: 'confirmed' };
const response = (body, guard) => ({
  project: 'p',
  node_id: 'a',
  action: body.action,
  task_id: 'tk_' + 'a'.repeat(24),
  now: 1000,
  guard,
});

test('SSH guard needs all permissions, a current registered agent and explicit support', () => {
  assert.equal(
    sshAccess(() => true),
    true,
  );
  for (const right of ['nodes.edit', 'nodes.view', 'nodes.operate', 'security.manage'])
    assert.equal(
      sshAccess((p) => p !== right),
      false,
    );
  assert.equal(sshEligibility(host, 'p'), 'eligible');
  assert.equal(sshManaged(host, 'q'), false);
  for (const change of [{ management_mode: 'agentless' }, { node_type: 'bot_runner' }, { status: 'removed' }])
    assert.equal(sshManaged({ ...host, ...change }, 'p'), false);
  for (const change of [
    { ssh_port: 0 },
    { node_port: 2202 },
    { agent_status: 'offline' },
    { capabilities: {} },
    { capabilities: { can_guard_ssh: 'true' } },
  ]) {
    assert.throws(() => sshBody({ ...host, ...change }, 'p', null, 'plan', {}));
  }
});
test('SSH requires single IPs including unique normalized IPv6 addresses and a checked backup', () => {
  assert.deepEqual(addresses(form.ips), ['192.0.2.1', '2001:db8::1']);
  for (const v of [
    '',
    '192.0.2.1/24',
    '::1',
    '127.0.0.1',
    '192.0.2.999',
    '0.0.0.0',
    '::ffff:192.0.2.1',
    'fe80::a',
    'ff02::1',
    '2001:db8::1,2001:0DB8::1',
    '192.0.2.1,192.0.2.1',
    Array.from({ length: 17 }, (_, i) => '192.0.2.' + i).join(','),
  ])
    assert.equal(addresses(v), null, v);
  for (const c of [{ name: '' }, { backup: false }, { ips: '::1' }])
    assert.throws(() => sshBody(host, 'p', guard, 'apply', { ...form, ...c }));
  assert.throws(() => sshBody(host, 'p', pending, 'confirm', { second: false }));
  assert.throws(() => sshBody(host, 'p', pending, 'apply', form));
});
test('each node waits for explicit preparation, separate approval and a manual next step', () => {
  const plan = sshBody(host, 'p', null, 'plan', {});
  const ready = sshAdvance(queued, 'plan', sshResult(plan, response(plan, guard)));
  const apply = sshBody(host, 'p', ready.current, 'apply', form);
  assert.deepEqual(apply, {
    action: 'ssh_apply',
    project: 'p',
    node_id: 'a',
    confirm: 'Edge',
    guard_id: id,
    ssh_port: 2202,
    sources: ['192.0.2.1', '2001:db8::1'],
    backup_confirmed: true,
  });
  const waiting = sshAdvance(ready, 'apply', sshResult(apply, response(apply, pending)));
  assert.throws(() => sshAdvance(waiting, 'next'));
  const confirmation = sshBody(host, 'p', waiting.current, 'confirm', { second: true });
  assert.equal(confirmation.sources, undefined);
  const done = sshAdvance(waiting, 'confirm', sshResult(confirmation, response(confirmation, approved)));
  assert.equal(done.index, 0);
  const next = sshAdvance(done, 'next');
  assert.equal(next.index, 1);
  assert.equal(next.current, null);
  assert.deepEqual(next.states, ['confirmed', 'next']);
});
test('rollback, loss of confirmation or a previously pending change halt a batch', () => {
  const apply = sshBody(host, 'p', guard, 'apply', form);
  const good = response(apply, pending);
  for (const change of [
    { project: 'q' },
    { node_id: 'b' },
    { action: 'ssh_status' },
    { task_id: 'x' },
    { success: false },
    { guard: approved },
    { guard: { ...pending, id: 'b'.repeat(32) } },
    { guard: { ...pending, rollback_at: null } },
    { guard: { ...pending, ssh_port: 22 } },
  ])
    assert.throws(() => sshResult(apply, { ...good, ...change }));
  for (const stopped of [
    sshAdvance(queued, 'plan', pending),
    sshAdvance(queued, 'confirm', { ...pending, phase: 'restored' }),
    sshAdvance({ ...queued, current: guard }, 'apply', null),
  ]) {
    assert.equal(stopped.halted, true);
    assert.throws(() => sshAdvance(stopped, 'next'));
    assert.throws(() => sshAdvance(stopped, 'apply', pending));
    assert.throws(() => sshAdvance(sshAdvance(stopped, 'status', approved), 'next'));
  }
});

const pausable = { ...host, capabilities: { can_pause_new_ssh: true } };
test('Timed SSH requires independent support, an approved duration and the same plan', () => {
  assert.equal(sshEligibility(host, 'p', true), 'noTimer');
  assert.equal(sshEligibility({ ...host, capabilities: { can_pause_ssh: true } }, 'p', true), 'noTimer');
  assert.equal(sshEligibility(pausable, 'p'), 'unsupported');
  assert.equal(sshEligibility(pausable, 'p', true), 'eligible');
  const plan = (seconds) => sshBody(pausable, 'p', null, 'lock_plan', { seconds });
  for (const n of [undefined, '300', 0, 60, 301, 86400]) assert.throws(() => plan(n));
  for (const seconds of [300, 900, 3600]) {
    const body = plan(seconds);
    assert.equal(body.action, 'ssh_lock_plan');
    const ready = sshResult(body, response(body, guard));
    const apply = (values) => sshBody(pausable, 'p', ready, 'lock_apply', { ...form, seconds, ...values });
    for (const values of [{ name: '' }, { backup: false }, { seconds: seconds === 300 ? 900 : 300 }])
      assert.throws(() => apply(values));
    assert.throws(() => sshBody(pausable, 'p', ready, 'apply', form));
    const change = apply({});
    assert.equal(change.guard_id, id);
    assert.equal(change.seconds, seconds);
    assert.equal('sources' in change, false);
    const locked = { ...guard, phase: 'locked', rollback_at: 1000 + seconds };
    for (const rollback_at of [undefined, 1000, 1031 + seconds])
      assert.throws(() => sshResult(change, response(change, { ...locked, rollback_at })));
    const result = sshResult(change, response(change, locked));
    const active = sshAdvance(queued, 'lock_apply', result);
    assert.equal(sshAdvance(active, 'next').index, 1);
    const inspect = sshBody(pausable, 'p', result, 'lock_status', {});
    assert.equal(inspect.guard_id, id);
    assert.equal('seconds' in inspect, false);
    assert.throws(() => sshBody(pausable, 'p', result, 'lock_cancel', {}));
    const cancel = sshBody(pausable, 'p', result, 'lock_cancel', form);
    const done = sshResult(cancel, response(cancel, { ...guard, phase: 'restored' }));
    assert.equal(sshAdvance(active, 'lock_cancel', done).halted, true);
  }
});

test('A rediscovered SSH pause allows status and early release but stops batch progression', () => {
  const plan = sshBody(pausable, 'p', null, 'lock_plan', { seconds: 300 });
  const result = sshResult(plan, response(plan, { ...guard, phase: 'locked', rollback_at: 4470 }));
  const stopped = sshAdvance(queued, 'lock_plan', result);
  assert.throws(() => sshAdvance(stopped, 'next'));
  assert.equal(sshAdvance(stopped, 'lock_status', result).halted, true);
  assert.equal(sshAdvance(stopped, 'lock_cancel', { ...result, phase: 'restored' }).halted, true);
  assert.throws(() => sshBody(pausable, 'p', result, 'lock_apply', { ...form, seconds: 300 }));
});
