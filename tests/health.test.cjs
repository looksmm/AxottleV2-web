'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { pollVisible } = require('../components/new/operations/poll.cjs');
const source = fs.readFileSync(require.resolve('../components/new/operations/health.cjs'), 'utf8');
const path = '/api/v1/health/settings';
const stamp = (sec) => new Date(Date.UTC(2026, 11, 20, 10, 0, sec)).toISOString();
const policy = (overrides) => ({
  can_manage: true,
  revision: 'initial',
  scheduler_enabled: true,
  node_reachability_interval: 60,
  node_service_interval: 120,
  unit_synthetic_interval: 300,
  notification_channels: ['audit_log', 'panel'],
  metrics_retention_days: 7,
  https_enabled: false,
  peer_checks_enabled: false,
  socket_check_enabled: false,
  https_interval: 120,
  peer_interval: 300,
  path_failures: 3,
  path_recoveries: 3,
  path_repeat_enabled: false,
  path_delta: 13,
  path_history_days: 33,
  ...overrides,
});
const worker = (status, at = 0) => ({
  at: stamp(at),
  fresh: true,
  status: { scheduler_enabled: true, count: 4, ok: 4, failed: 0, pending: 0, ...status },
});
const report = (options = {}) => ({
  now: stamp(0),
  watch: worker({ at_reach: stamp(0), at_service: stamp(0), telegram: 'configured' }),
  tunnels: worker({ at_tunnel: stamp(0) }),
  ...options,
});
const error = (status) => Object.assign(Error('internal error details'), { status });
const h = (tag, props, ...children) => ({
  tag,
  ...props,
  children: children.flat().filter((c) => c != null && c !== false),
});
const all = (tree) => (tree?.tag ? [tree, ...tree.children.flatMap(all)] : []);
const text = (tree) => (tree?.tag ? tree.children.map(text).join('') : String(tree));

// Run the real visibility poller against deferred API calls and a manual clock.
// Keep the action portal separate so queries cannot rely on its DOM location.
function screen(opts = {}) {
  const calls = [],
    timers = new Map(),
    hooks = [],
    effects = new Map();
  const page = new EventTarget();
  page.hidden = !!opts.hidden;
  let time = Date.parse(stamp(0)),
    shift = 0,
    index,
    tree,
    actions,
    changed;
  class Clock extends Date {
    static now() {
      return time + shift;
    }
  }
  const clock = {
    setTimeout(fn, delay) {
      timers.set(fn, time + delay);
      return fn;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const shared = { exports: {} };
  new Function('module', 'require', 'Date', 'document', 'setTimeout', 'clearTimeout', 'performance', source)(
    shared,
    (name) =>
      name === './settings-response.cjs'
        ? require('../components/new/operations/settings-response.cjs')
        : { pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) },
    Clock,
    page,
    clock.setTimeout,
    clock.clearTimeout,
    { now: () => time - Date.parse(stamp(0)) },
  );
  const React = {
    createElement: h,
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks[i],
        (next) => {
          const previous = hooks[i];
          hooks[i] = typeof next === 'function' ? next(previous) : next;
          if (!Object.is(previous, hooks[i])) changed = true;
        },
      ];
    },
    useRef(current) {
      return React.useState({ current })[0];
    },
    useEffect(effect, deps) {
      const i = index++,
        last = effects.get(i);
      if (last && deps.every((v, j) => v === last.deps[j])) return;
      last?.stop?.();
      effects.set(i, { deps, stop: effect() });
    },
  };
  function request(url, body, options) {
    const { promise, resolve, reject } = Promise.withResolvers();
    calls.push({
      kind: body ? 'patch' : url.endsWith('/runtime') ? 'runtime' : 'policy',
      url,
      body,
      options,
      resolve,
      reject,
    });
    return promise;
  }
  const props = {
    React,
    api: { get: (url, options) => request(url, undefined, options), patch: request },
    Button: 'button',
    StatusLabel: 'label',
    Interval: 'select',
    Toggle: 'switch',
    canViewNodes: true,
    canViewTelegram: true,
    initial: policy(),
    lang: 'ru',
    renderActions(v) {
      actions = v;
      return null;
    },
    ...opts,
  };
  function render() {
    do {
      index = 0;
      actions = null;
      changed = false;
      tree = shared.exports.HealthForm(props);
    } while (changed);
  }
  render();
  const field = (key) => all(tree).find((el) => el['data-field'] === key);
  const control = (key) => field(key)?.children[0];
  const button = (name) =>
    [...all(actions), ...all(tree)].find((el) => el.tag === 'button' && text(el) === name);
  return {
    calls,
    button,
    control,
    field,
    change: (key) => all(tree).find((el) => el['data-change'] === key),
    dirty: () => tree['data-settings-dirty'],
    state: () => tree['data-health'],
    text: () => text(tree),
    worker: (kind) => all(tree).find((el) => el['data-worker'] === kind),
    links: () =>
      all(tree)
        .filter((el) => el.tag === 'a')
        .map((el) => el.href),
    portal: () => text(actions),
    requests: (kind) => calls.filter((c) => c.kind === kind),
    click(label) {
      const action = button(label);
      assert.equal(action?.disabled, false, label);
      action.onClick();
      render();
    },
    edit(key, v) {
      assert.equal(control(key).disabled, false);
      control(key).onChange(v);
      render();
    },
    advance(seconds, frozen = false) {
      time += seconds * 1000;
      if (frozen) return;
      for (const [fn, due] of [...timers]) if (time >= due && timers.delete(fn)) fn();
      render();
    },
    shiftClock(seconds) {
      shift += seconds * 1000;
    },
    visible(value) {
      page.hidden = !value;
      page.dispatchEvent(new Event('visibilitychange'));
      render();
    },
    async answer(kind, v, call = calls.findLast((c) => c.kind === kind)) {
      assert.equal(call?.url, path + (kind === 'runtime' ? '/runtime' : ''));
      if (v instanceof Error) call.reject(v);
      else call.resolve(v);
      await new Promise(setImmediate);
      render();
    },
    stop() {
      for (const effect of effects.values()) effect.stop?.();
      assert.equal(timers.size, 0);
    },
  };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const save = ru ? 'Сохранить' : 'Save';
  const discard = ru ? 'Отменить' : 'Discard';
  test(
    lang + ': portal controls, initial policy, preserved custom ranges and reversible changes',
    async () => {
      const ui = screen({ lang });
      assert.equal(ui.calls.length, 1);
      assert.equal(ui.worker('watch')['data-state'], 'loading');
      await ui.answer('runtime', report());
      assert.match(ui.portal(), new RegExp(save));
      assert.equal(ui.button(save).disabled, true);
      assert.equal(ui.worker('watch')['data-state'], 'active');
      assert.equal(ui.worker('tunnels')['data-state'], 'active');
      assert.equal(ui.control('path_history_days').value, 33);
      assert.equal(ui.control('path_history_days').options.length, 90);
      assert.equal(ui.field('path_delta'), undefined);
      ui.edit('path_repeat_enabled', true);
      assert.equal(ui.control('path_delta').value, 13);
      assert.equal(ui.control('path_delta').options.length, 100);
      ui.edit('path_delta', '17');
      ui.edit('metrics_retention_days', '1');
      ui.edit('scheduler_enabled', false);
      assert.match(
        ui.text(),
        ru
          ? /Расписание включено.*Черновик.*без возможности восстановления/
          : /Schedule on.*Draft.*permanently deletes/,
      );
      assert.equal(ui.state(), 'draft');
      assert.equal(ui.worker('watch')['data-state'], 'active');
      ui.click(discard);
      assert.equal(ui.control('scheduler_enabled').checked, true);
      assert.equal(ui.control('metrics_retention_days').value, 7);
      assert.equal(ui.field('path_delta'), undefined);
      assert.equal(ui.state(), 'ready');
      ui.stop();
    },
  );

  test(
    lang + ': PATCH sends only edited fields with revision and preserves audit and Telegram channels',
    async () => {
      const initial = policy({ notification_channels: ['audit_log', 'panel', 'telegram'] });
      const ui = screen({ lang, initial });
      ui.edit('panel', false);
      ui.edit('node_service_interval', '600');
      const old = ui.button(save);
      ui.click(save);
      old.onClick();
      assert.equal(ui.requests('patch').length, 1);
      assert.equal(ui.state(), 'saving');
      assert.deepEqual(ui.calls.at(-1).body, {
        revision: 'initial',
        notification_channels: ['audit_log', 'telegram'],
        node_service_interval: 600,
      });
      await ui.answer('patch', error(500));
      assert.equal(ui.control('node_service_interval').value, 600);
      assert.match(ui.text(), ru ? /Сохранить не удалось/ : /Save failed/);
      ui.click(save);
      await ui.answer('patch', { ...initial, ...ui.calls.at(-1).body, revision: 'r2' });
      assert.equal(ui.state(), 'ready');
      assert.match(ui.text(), ru ? /Сохранено/ : /Saved/);
      assert.equal(ui.button(save).disabled, true);
      assert.equal(ui.requests('runtime').length, 2);
      ui.stop();
    },
  );

  test(
    lang + ': conflict leaves the draft intact and rebase changes only explicitly edited fields',
    async () => {
      const ui = screen({ lang });
      ui.edit('panel', false);
      ui.edit('path_recoveries', '5');
      ui.click(save);
      await ui.answer('patch', error(409));
      assert.equal(ui.state(), 'conflict');
      assert.equal(ui.button(save).disabled, true);
      const latest = policy({
        revision: 'r2',
        path_recoveries: 7,
        https_interval: 900,
        notification_channels: ['audit_log', 'panel', 'telegram'],
      });
      await ui.answer('policy', latest);
      assert.equal(ui.control('path_recoveries').value, 5);
      assert.match(text(ui.field('path_recoveries')), ru ? /Сохранено 7/ : /Saved 7/);
      ui.click(ru ? 'Перенести правки' : 'Reapply edits');
      assert.equal(ui.control('https_interval').value, 900);
      assert.equal(ui.requests('patch').length, 1);
      ui.click(save);
      assert.deepEqual(ui.calls.at(-1).body, {
        revision: 'r2',
        path_recoveries: 5,
        notification_channels: ['audit_log', 'telegram'],
      });
      ui.stop();
    },
  );

  test(
    lang + ': read only keeps reports visible and disables fields without deactivating allowed links',
    async () => {
      const ui = screen({ lang, initial: policy({ can_manage: false }), canViewNodes: false });
      await ui.answer('runtime', report({ watch: null }));
      assert.equal(ui.worker('watch')['data-state'], 'missing');
      assert.equal(ui.state(), 'readonly');
      assert.equal(ui.control('scheduler_enabled').disabled, true);
      assert.equal(ui.button(save), undefined);
      assert.deepEqual(ui.links(), ['/new/settings?tab=telegram']);
      assert.match(ui.portal(), ru ? /Только просмотр/ : /Read only/);
      ui.stop();
    },
  );
}

test('permission loss takes effect even while a runtime request is in flight', async () => {
  const ui = screen({ canViewTelegram: false });
  await ui.answer('runtime', report());
  assert.deepEqual(ui.links(), ['/new/nodes']);
  ui.edit('scheduler_enabled', false);
  ui.advance(30);
  await ui.answer('policy', policy({ can_manage: false }));
  assert.equal(ui.state(), 'readonly');
  assert.equal(ui.control('scheduler_enabled').checked, true);
  await ui.answer('runtime', error(403));
  assert.equal(ui.state(), 'denied');
  assert.equal(ui.worker('watch'), undefined);
  assert.equal(ui.portal(), 'null');
  ui.click('Повторить');
  await ui.answer('policy', policy());
  assert.equal(ui.state(), 'ready');
  ui.edit('scheduler_enabled', false);
  ui.click('Сохранить');
  await ui.answer('patch', error(401));
  assert.equal(ui.state(), 'denied');
  assert.doesNotMatch(ui.text(), /internal error/);
  ui.stop();
});

test('bad settings never yield a writable policy and recover on retry', async () => {
  for (const initial of [
    null,
    {},
    policy({ revision: '' }),
    policy({ can_manage: 'true' }),
    policy({ notification_channels: [] }),
    policy({ notification_channels: ['audit_log', 'unknown'] }),
    policy({ scheduler_enabled: null }),
    policy({ metrics_retention_days: 91 }),
    policy({ path_delta: -1 }),
  ]) {
    const ui = screen({ initial });
    assert.equal(ui.state(), 'loading');
    await ui.answer('policy', initial);
    await ui.answer('runtime', report());
    assert.equal(ui.state(), 'error');
    assert.equal(ui.button('Сохранить'), undefined);
    ui.click('Повторить');
    await ui.answer('policy', policy());
    assert.equal(ui.state(), 'ready');
    ui.stop();
  }
});

test('select and toggle guards reject malformed values before saving', async () => {
  const ui = screen();
  ui.edit('https_enabled', true);
  for (const invalid of ['1e2', '1x', '0', 11, [], true, null, '', ' 1']) {
    ui.edit('path_failures', invalid);
    assert.equal(ui.control('path_failures').value, 3);
    assert.equal(ui.button('Сохранить').disabled, true);
  }
  ui.edit('panel', 1);
  assert.equal(ui.control('panel').checked, true);
  ui.edit('panel', true);
  ui.click('Сохранить');
  assert.deepEqual(ui.calls.at(-1).body, { https_enabled: true, revision: 'initial' });
  await ui.answer('patch', {});
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.control('https_enabled').checked, true);
  assert.equal(ui.button('Сохранить').disabled, true);
  assert.match(ui.text(), /не подтвердил/);
  ui.stop();
});

test('a late poll cannot replace the saved policy or republish outdated results', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  ui.advance(30);
  const reads = ui.calls.slice(-2);
  ui.edit('https_enabled', true);
  ui.click('Сохранить');
  await ui.answer('patch', policy({ https_enabled: true, revision: 'r2' }));
  for (const call of reads)
    await ui.answer(call.kind, call.kind === 'runtime' ? report({ watch: null }) : policy(), call);
  assert.equal(ui.control('https_enabled').checked, true);
  assert.equal(ui.worker('watch')['data-state'], 'active');
  assert.equal(ui.state(), 'ready');
  ui.stop();
});

test('temporary errors preserve edits and a changed version offers explicit discard', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  ui.advance(30);
  ui.edit('peer_interval', '900');
  await ui.answer('policy', error(503));
  await ui.answer('runtime', error(503));
  assert.equal(ui.worker('watch')['data-state'], 'error');
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.click('Повторить');
  await ui.answer('policy', policy({ revision: 'r4', peer_interval: 1800 }));
  assert.equal(ui.control('peer_interval').value, 900);
  assert.equal(ui.state(), 'conflict');
  ui.click('Отменить');
  assert.equal(ui.control('peer_interval').value, 1800);
  ui.stop();
});

test('frozen HTTP 200 responses and a delayed request on return cannot extend the heartbeat', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  for (let i = 1; i < 4; i++) {
    ui.advance(30);
    await ui.answer('runtime', report());
    await ui.answer('policy', policy());
  }
  ui.advance(30);
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  assert.equal(ui.worker('tunnels')['data-state'], 'stale');
  assert.doesNotMatch(ui.text(), /У Watch настроен бот/);
  await ui.answer('runtime', report({ now: stamp(120), watch: worker({ running: true }, 120) }));
  assert.equal(ui.worker('watch')['data-state'], 'running');
  ui.visible(false);
  ui.advance(180, true);
  ui.visible(true);
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  assert.equal(ui.requests('runtime').length, 5);
  ui.stop();
});

test('opening a background tab checks current rights before reusing the initial settings', async () => {
  const ui = screen({ hidden: true });
  assert.equal(ui.calls.length, 0);
  ui.advance(180, true);
  ui.visible(true);
  assert.equal(ui.requests('policy').length, 1);
  await ui.answer('policy', error(403));
  await ui.answer('runtime', report());
  assert.equal(ui.state(), 'denied');
  assert.equal(ui.worker('watch'), undefined);
  ui.stop();
});

test('a failed runtime request cannot make a subsequent cached response current', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  ui.advance(30);
  await ui.answer('runtime', error(503));
  await ui.answer('policy', policy());
  ui.advance(95);
  await ui.answer('runtime', report());
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  ui.stop();
});

test('new server timestamps recover from a local clock jump, replayed and older timestamps stay stale', async () => {
  const ui = screen();
  const sample = (t) =>
    report({
      now: stamp(t),
      watch: worker({ at_reach: stamp(t), at_service: stamp(t) }, t),
      tunnels: worker({ at_tunnel: stamp(t) }, t),
    });
  const expectBoth = (state) => {
    for (const kind of ['watch', 'tunnels']) assert.equal(ui.worker(kind)['data-state'], state);
  };
  await ui.answer('runtime', sample(0));
  ui.advance(3600);
  expectBoth('stale');
  for (const t of [30, 60]) {
    await ui.answer('policy', policy());
    await ui.answer('runtime', sample(t));
    expectBoth('active');
    ui.advance(30);
  }
  for (const t of [60, 60, 60, 60, 30, 60]) {
    await ui.answer('runtime', sample(t));
    await ui.answer('policy', policy());
    if (ui.requests('runtime').length >= 7) expectBoth('stale');
    ui.advance(30);
  }
  ui.stop();
});

test('wall clock changes during a GET do not affect age or the expiry timer', async () => {
  const ui = screen();
  ui.shiftClock(3600);
  await ui.answer('runtime', report());
  assert.equal(ui.worker('watch')['data-state'], 'active');
  ui.shiftClock(-7200);
  ui.advance(120);
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  ui.stop();
});

test('a malformed success reply requires a new read before retrying a write', async () => {
  const ui = screen();
  ui.edit('scheduler_enabled', false);
  ui.click('Сохранить');
  await ui.answer('patch', Object.assign(error(200), { code: 'api.invalid_response' }));
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.click('Сверить настройки');
  await ui.answer('policy', policy());
  assert.equal(ui.state(), 'draft');
  assert.equal(ui.control('scheduler_enabled').checked, false);
  assert.match(ui.text(), /Правки пока не появились/);
  ui.stop();
});

test('a PATCH timeout or connection loss blocks writes until a separate GET verifies the policy', async () => {
  for (const reason of [
    new DOMException('timeout', 'TimeoutError'),
    new DOMException('aborted', 'AbortError'),
    new TypeError('fetch failed'),
    error(0),
    error(408),
    error(502),
    error(504),
  ]) {
    const ui = screen();
    await ui.answer('runtime', report());
    ui.edit('node_service_interval', '600');
    ui.click('Сохранить');
    assert.deepEqual(ui.calls.at(-1).options, { timeout: 15000 });
    ui.advance(15);
    await ui.answer('patch', reason);
    assert.equal(ui.state(), 'stale');
    assert.match(ui.text(), /не подтвердил/);
    assert.equal(ui.control('node_service_interval').value, 600);
    assert.equal(ui.button('Сохранить').disabled, true);
    ui.click('Сверить настройки');
    assert.deepEqual(ui.calls.at(-1).options, { timeout: 15000 });
    await ui.answer('policy', error(503));
    await ui.answer('runtime', report());
    assert.equal(ui.button('Сохранить').disabled, true);
    ui.advance(30);
    await ui.answer(
      'policy',
      policy({ revision: stamp(15), node_service_interval: 600, https_interval: 900 }),
    );
    assert.equal(ui.state(), 'ready');
    assert.equal(ui.control('https_interval').value, 900);
    assert.match(ui.text(), /Повторное сохранение не требуется/);
    assert.equal(ui.requests('patch').length, 1);
    ui.stop();
  }
});

test('a lost response followed by different saved values still requires an explicit merge', async () => {
  const ui = screen({ lang: 'en' });
  ui.edit('node_service_interval', '600');
  ui.click('Save');
  await ui.answer('patch', new TypeError('fetch failed'));
  ui.click('Verify settings');
  await ui.answer('policy', policy({ revision: stamp(5), node_service_interval: 300 }));
  assert.equal(ui.state(), 'conflict');
  assert.equal(ui.control('node_service_interval').value, 600);
  assert.equal(ui.button('Save').disabled, true);
  assert.equal(ui.requests('patch').length, 1);
  ui.stop();
});

test('runtime distinguishes disabled, pending, partial, missing and stale samples', async () => {
  for (const [watch, tunnels, state, other] of [
    [worker({ scheduler_enabled: false }), null, 'pending', 'missing'],
    [undefined, worker({ running: true }), 'invalid', 'running'],
    [worker({ error: true }), worker({ at_tunnel: stamp(-900) }), 'failed', 'expired'],
    [
      worker({ ok: 3, at_reach: stamp(0), at_service: stamp(0) }),
      worker({ count: 0, ok: 0 }),
      'attention',
      'empty',
    ],
    [worker({ count: -1 }), worker({ count: 1, ok: 0 }), 'invalid', 'invalid'],
    [worker({ running: true }, 65), { ...worker({ running: true }), fresh: false }, 'stale', 'stale'],
  ]) {
    const ui = screen();
    await ui.answer('runtime', report({ watch, tunnels }));
    assert.equal(ui.worker('watch')['data-state'], state);
    assert.equal(ui.worker('tunnels')['data-state'], other);
    ui.stop();
  }
  const paused = screen({ initial: policy({ scheduler_enabled: false }) });
  await paused.answer('runtime', report({ watch: worker({ scheduler_enabled: false }) }));
  assert.equal(paused.worker('watch')['data-state'], 'paused');
  paused.stop();
});

test('draft summary uses the latest server value and can focus the edited control', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  assert.equal(ui.dirty(), false);
  ui.edit('node_service_interval', '600');
  assert.equal(ui.dirty(), true);
  assert.match(text(ui.change('node_service_interval')), /2 мин\. → 10 мин\./);
  const events = [];
  const field = {
    querySelector: () => ({ focus: () => events.push('focused') }),
    scrollIntoView: () => events.push('visible'),
  };
  ui.change('node_service_interval').onClick({
    currentTarget: {
      closest: () => ({
        querySelector: (selector) => (selector === '[data-field="node_service_interval"]' ? field : null),
      }),
    },
  });
  assert.deepEqual(events, ['focused', 'visible']);
  ui.click('Сохранить');
  assert.equal(ui.dirty(), true);
  await ui.answer('patch', error(409));
  await ui.answer('policy', policy({ revision: 'next', node_service_interval: 300 }));
  assert.match(text(ui.change('node_service_interval')), /5 мин\. → 10 мин\./);
  assert.equal(ui.dirty(), true);
  ui.click('Отменить');
  assert.equal(ui.dirty(), false);
  assert.equal(ui.change('node_service_interval'), undefined);
  ui.stop();
});

for (const outcome of ['readonly', 'denied']) {
  test('Health consumes ' + outcome + ' while writing and ignores the superseded PATCH', async () => {
    const ui = screen();
    await ui.answer('runtime', report());
    ui.advance(30);
    ui.edit('https_enabled', true);
    ui.click('Сохранить');
    const old = ui.calls.at(-1);
    await ui.answer('policy', outcome === 'readonly' ? policy({ can_manage: false }) : error(403));
    assert.equal(ui.state(), outcome);
    assert.ok(!ui.dirty());
    await ui.answer('patch', policy({ revision: 'new', https_enabled: true }), old);
    assert.equal(ui.state(), outcome);
    assert.equal(ui.button('Сохранить'), undefined);
    assert.doesNotMatch(ui.text(), /Сохранено/);
    if (outcome === 'readonly') {
      await ui.answer('runtime', error(401));
      assert.equal(ui.state(), 'denied');
    }
    ui.stop();
  });
}

test('Health does not treat an inconsistent revision as a new draft or allow a replayed PATCH', async () => {
  const rev = '2026-12-20T10:00:00.000005Z';
  const ui = screen({ initial: policy({ revision: rev }) });
  await ui.answer('runtime', report());
  ui.advance(30);
  await ui.answer('policy', policy({ revision: rev, peer_interval: 900 }));
  await ui.answer('runtime', report());
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.dirty(), false);
  assert.equal(ui.control('peer_interval').value, 300);
  ui.click('Повторить');
  await ui.answer('policy', policy({ revision: rev }));
  await ui.answer('runtime', report());
  ui.edit('https_enabled', true);
  ui.click('Сохранить');
  await ui.answer('patch', policy({ revision: '2026-12-20T10:00:00.000004Z', https_enabled: true }));
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.dirty(), true);
  assert.match(ui.text(), /не подтвердил/);
  ui.click('Сверить настройки');
  await ui.answer('policy', policy({ revision: '2026-12-20T10:00:00.000006Z', https_enabled: true }));
  assert.equal(ui.state(), 'ready');
  assert.equal(ui.dirty(), false);
  ui.stop();
});

test('Health masks regressed samples and expired Watch cycles despite a current heartbeat', async () => {
  const ui = screen();
  const recent = report({ now: stamp(1) });
  await ui.answer('runtime', recent);
  ui.advance(30);
  await ui.answer('runtime', report());
  await ui.answer('policy', policy());
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  for (const key of ['at_reach', 'at_service']) {
    ui.advance(30);
    await ui.answer(
      'runtime',
      report({
        now: stamp(5),
        watch: worker({ at_reach: stamp(5), at_service: stamp(5), [key]: stamp(-600) }, 5),
      }),
    );
    await ui.answer('policy', policy());
    assert.equal(ui.worker('watch')['data-state'], 'expired');
    assert.doesNotMatch(text(ui.worker('watch')), /4 \/ 4/);
  }
  ui.stop();
});

test('advancing Core time by one second cannot revive a previous worker during a visibility change', async () => {
  const ui = screen();
  await ui.answer('runtime', report());
  ui.visible(false);
  ui.advance(150, true);
  ui.visible(true);
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  await ui.answer('runtime', report({ now: stamp(1), tunnels: worker({ at_tunnel: stamp(1) }, 1) }));
  assert.equal(ui.worker('watch')['data-state'], 'stale');
  assert.equal(ui.worker('tunnels')['data-state'], 'active');
  await ui.answer('policy', policy());
  ui.advance(30);
  await ui.answer(
    'runtime',
    report({ now: stamp(31), watch: worker({ at_service: stamp(31), at_reach: stamp(31) }, 31) }),
  );
  assert.equal(ui.worker('watch')['data-state'], 'active');
  ui.stop();
});

for (const status of [500, 504])
  test('Health delayed denial remains authoritative after a failed PATCH ' + status, async (t) => {
    const ui = screen();
    await ui.answer('runtime', report());
    ui.advance(30);
    ui.edit('https_enabled', true);
    ui.click('Сохранить');
    await ui.answer('patch', error(status));
    await ui.answer('policy', error(403));
    assert.equal(ui.state(), 'denied');
    assert.equal(ui.button('Сохранить'), undefined);
    assert.ok(!ui.dirty());
    ui.stop();
  });
