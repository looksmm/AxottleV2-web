'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const source = ts.transpileModule(
  fs.readFileSync(require.resolve('../components/new/operations/update-state.ts'), 'utf8'),
  {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  },
).outputText;
class APIError extends Error {
  constructor(status) {
    super('fixture-private');
    this.status = status;
  }
}
const release = (installed = '1.0.0', latest = '1.1.0') => ({
  current: {
    current_version: installed,
    latest_version: latest,
    stamped: true,
    update_available: installed !== latest,
    can_apply: installed !== latest,
  },
  build: { dist: 'linux-arm64' },
});
const available = { status: '', target_version: '1.1.0', can_trigger: true };
const queued = { status: 'running', phase: 'queued', target_version: '1.1.0', can_trigger: false };
const installed = { ...queued, status: 'succeeded', phase: 'done' };
const accepted = { status: 'running', target_version: '1.1.0' };
const tick = () => new Promise(setImmediate);

function fixture(t, owner = true) {
  const calls = [],
    timers = new Map(),
    api = {};
  let now = Date.parse('2026-03-01T10:00:00Z');
  function request(path, options) {
    assert.equal(options.project, '');
    assert.ok(options.signal instanceof AbortSignal);
    const wait = Promise.withResolvers();
    const { method = 'GET', body, signal } = options;
    const call = { path, method, body, signal, resolve: wait.resolve, reject: wait.reject };
    calls.push(call);
    signal.addEventListener('abort', () => wait.reject(signal.reason), { once: true });
    return wait.promise;
  }
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'Date', source)(
    () => ({ request, APIError }),
    api,
    (run, ms) => {
      timers.set(run, ms);
      return run;
    },
    (key) => timers.delete(key),
    { now: () => now },
  );
  const monitor = new api.UpdateMonitor(owner);
  let stop = monitor.subscribe(() => {});
  t.after(() => {
    stop();
    assert.equal(timers.size, 0);
  });
  async function reply(path, value) {
    const call = calls.at(-1);
    assert.equal(call.path, 'panel/' + path);
    assert.equal(call.method, ['upgrade', 'check'].includes(path) ? 'POST' : 'GET');
    if (value instanceof Error) call.reject(value);
    else call.resolve(value);
    await tick();
  }
  function advance(ms) {
    const timer = [...timers].find(([, delay]) => ms === delay);
    assert.ok(timer, `Expected a ${ms} ms timer`);
    const [run] = timer;
    timers.delete(run);
    now += ms;
    run();
  }
  return {
    calls,
    reply,
    monitor,
    advance,
    state: monitor.snapshot,
    allowed: () => api.canInstall(monitor.snapshot()),
    installs: () => calls.filter((c) => c.path === 'panel/upgrade'),
    polls: () => [...timers.values()].filter((delay) => delay === 5000).length,
    async read(status = available, version = release()) {
      await reply('version', version);
      await reply('upgrade/status', status);
    },
    stop: () => stop(),
    resume: () => {
      stop = monitor.subscribe(() => {});
    },
    pause: (ms) => {
      now += ms;
    },
  };
}

test('the installation queue is polled until the running binary reports the accepted target', async (t) => {
  const ui = fixture(t);
  await ui.read();
  assert.ok(ui.allowed());
  ui.monitor.install('1.1.0');
  ui.monitor.install('1.1.0');
  ui.monitor.check();
  ui.monitor.refresh();
  assert.equal(ui.installs().length, 1);
  assert.deepEqual(ui.installs()[0].body, { target_version: '1.1.0' });
  await ui.reply('upgrade', accepted);
  assert.equal(ui.state().tracking.target, '1.1.0');
  assert.equal(ui.state().version.current.current_version, '1.0.0');
  assert.equal(ui.allowed(), false);
  for (const phase of ['queued', 'running']) {
    assert.equal(ui.polls(), 1);
    ui.advance(5000);
    await ui.read({ ...queued, phase });
    assert.equal(ui.state().status.phase, phase);
    ui.monitor.install('1.1.0');
    ui.monitor.check();
    assert.equal(ui.installs().length, 1);
    assert.equal(ui.calls.at(-1).path, 'panel/upgrade/status');
  }
  ui.advance(5000);
  await ui.read(installed, release('1.1.0'));
  assert.equal(ui.state().version.current.current_version, '1.1.0');
  assert.equal(ui.state().tracking, undefined);
  assert.equal(ui.state().error, undefined);
  assert.equal(ui.polls(), 0);
  assert.equal(ui.allowed(), false);
  assert.equal(ui.installs().length, 1);
});

test('a source build cannot poll the installer or send any action', async (t) => {
  const ui = fixture(t);
  await ui.reply('version', { current: { current_version: 'dev', stamped: false } });
  ui.monitor.install('1.1.0');
  ui.monitor.check();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.allowed(), false);
  assert.equal(ui.polls(), 0);
});

test('non-owners only read public version data, even for an available release', async (t) => {
  const ui = fixture(t, false);
  await ui.reply('version', release());
  ui.monitor.install('1.1.0');
  ui.monitor.check();
  assert.equal(ui.calls.length, 1);
  assert.equal(ui.allowed(), false);
});

test('mismatched and stale targets are rejected without an installation', async (t) => {
  const ui = fixture(t);
  await ui.read({ ...available, target_version: '1.2.0' });
  assert.equal(ui.state().error, 'changed');
  assert.equal(ui.allowed(), false);
  ui.monitor.install('1.1.0');
  ui.monitor.refresh();
  await ui.read();
  assert.ok(ui.allowed());
  ui.monitor.install('1.2.0');
  assert.equal(ui.installs().length, 0);
  ui.monitor.install('1.1.0');
  await ui.reply('upgrade', new APIError(409));
  assert.equal(ui.state().error, 'changed');
  assert.equal(ui.polls(), 0);
  ui.monitor.install('1.1.0');
  assert.equal(ui.installs().length, 1);
});

test('a different queue entry does not acknowledge the requested version', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  await ui.reply('upgrade', { status: 'running', target_version: '1.2.0' });
  assert.equal(ui.state().error, 'uncertain');
  ui.advance(5000);
  await ui.read({ ...queued, target_version: '1.2.0' });
  assert.equal(ui.state().error, 'changed');
  assert.equal(ui.allowed(), false);
  assert.equal(ui.installs().length, 1);
});

test('a successful status alone cannot confirm the installation of an older binary', async (t) => {
  const ui = fixture(t);
  await ui.read(queued);
  ui.advance(5000);
  await ui.read(installed);
  assert.equal(ui.state().error, 'uncertain');
  assert.equal(ui.allowed(), false);
  assert.equal(ui.polls(), 0);
});

test('a timeout and an idle queue keep the installation unconfirmed, without retrying POST', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  ui.advance(15000);
  await tick();
  assert.equal(ui.state().error, 'uncertain');
  assert.equal(ui.installs()[0].signal.aborted, true);
  for (let i = 0; i < 2; i++) {
    ui.advance(5000);
    await ui.read();
    assert.equal(ui.state().error, 'uncertain');
    assert.equal(ui.allowed(), false);
    ui.monitor.install('1.1.0');
  }
  assert.equal(ui.installs().length, 1);
  assert.equal(ui.polls(), 0);
});

test('after a lost POST reply, a matching live queue can restore tracking', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  await ui.reply('upgrade', new APIError(504));
  assert.equal(ui.state().error, 'uncertain');
  ui.advance(5000);
  await ui.read(queued);
  assert.equal(ui.state().error, undefined);
  assert.equal(ui.polls(), 1);
  ui.advance(5000);
  await ui.read({ ...queued, status: 'failed', phase: 'failed' });
  assert.equal(ui.state().status.status, 'failed');
  assert.equal(ui.allowed(), false);
  assert.equal(ui.polls(), 0);
  assert.equal(ui.installs().length, 1);
});

test('polling stops after a prolonged installation or a suspended tab', async (t) => {
  const ui = fixture(t);
  await ui.read(queued);
  ui.pause(900000);
  ui.advance(5000);
  await ui.read(queued);
  assert.equal(ui.state().error, 'uncertain');
  assert.equal(ui.polls(), 0);
  assert.equal(ui.allowed(), false);
});

test('losing access cancels tracking and a subsequent service error cannot restore owner actions', async (t) => {
  const ui = fixture(t);
  await ui.read(queued);
  ui.advance(5000);
  await ui.read(new APIError(403));
  assert.equal(ui.state().error, 'access');
  assert.equal(ui.polls(), 0);
  ui.monitor.refresh();
  await ui.read(new APIError(503));
  const count = ui.calls.length;
  ui.monitor.check();
  ui.monitor.install('1.1.0');
  assert.equal(ui.calls.length, count);
  assert.equal(ui.state().error, 'access');
  ui.monitor.refresh();
  await ui.read();
  assert.ok(ui.allowed());
});

test('a pending installation reply after unmount never schedules another poll', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  ui.stop();
  assert.ok(ui.installs()[0].signal.aborted);
  ui.resume();
  await ui.read(new APIError(403));
  ui.installs()[0].resolve(accepted);
  await tick();
  assert.equal(ui.state().error, 'access');
  assert.equal(ui.polls(), 0);
  assert.equal(ui.allowed(), false);
});

test('a failed manual release check disables installation until a new reading', async (t) => {
  const ui = fixture(t);
  await ui.read();
  for (const [status, error] of [
    [422, 'manifest'],
    [502, 'channel'],
  ]) {
    ui.monitor.check();
    await ui.reply('check', new APIError(status));
    assert.equal(ui.state().error, error);
    assert.equal(ui.allowed(), false);
  }
  ui.monitor.refresh();
  await ui.read();
  assert.equal(ui.allowed(), true);
});

test('owner-only POST refusal clears tracking and prevents a repeat while permission is unknown', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  await ui.reply('upgrade', new APIError(403));
  assert.equal(ui.state().error, 'access');
  assert.equal(ui.polls(), 0);
  ui.monitor.refresh();
  await ui.reply('version', new APIError(503));
  assert.equal(ui.state().error, 'access');
  ui.monitor.install('1.1.0');
  ui.monitor.check();
  assert.equal(ui.installs().length, 1);
  assert.equal(ui.calls.at(-1).path, 'panel/version');
});

test('missing queue details or malformed permissions never authorize an installation', async (t) => {
  const ui = fixture(t);
  await ui.read();
  for (const status of [
    {},
    { ...available, can_trigger: 'true' },
    { ...queued, target_version: '' },
    { ...available, status: 'unexpected' },
    { status: 'unavailable', can_trigger: false },
  ]) {
    ui.monitor.refresh();
    await ui.read(status);
    assert.equal(ui.allowed(), false);
    ui.monitor.install('1.1.0');
  }
  assert.equal(ui.installs().length, 0);
  assert.equal(ui.polls(), 0);
});

test('service interruption during tracking stops at three misses and never resends the write', async (t) => {
  const ui = fixture(t);
  await ui.read();
  ui.monitor.install('1.1.0');
  await ui.reply('upgrade', accepted);
  for (let i = 0; i < 3; i++) {
    ui.advance(5000);
    if (i === 1) await ui.reply('version', new APIError(503));
    else await ui.read(new APIError(503));
    assert.equal(ui.state().error, 'uncertain');
    assert.equal(ui.allowed(), false);
    assert.equal(ui.polls(), i === 2 ? 0 : 1);
  }
  assert.equal(ui.installs().length, 1);
});

test('manual packages cannot be queued even when older updater flags allow it', async (t) => {
  const ui = fixture(t);
  const pkg = release();
  pkg.current.install_mode = 'manual';
  await ui.read(available, pkg);
  assert.equal(ui.allowed(), false);
  ui.monitor.install('1.1.0');
  assert.equal(ui.installs().length, 0);
});
