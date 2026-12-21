'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AbuseForm } = require('../components/new/operations/abuse.cjs');

const path = '/api/v1/abuse/';
const stamp = (sec) => new Date(Date.UTC(2026, 11, 20, 10, 0, sec)).toISOString();
const monitor = {
  enabled: true,
  telegram_alerts_enabled: false,
  detector_interval_sec: 60,
  evidence_retention_days: 30,
  peak_mbps: 200,
  sustained_mbps: 100,
  connections_enabled: true,
  connection_count: 50000,
  unique_ports: 500,
  udp_dest_fanout: 1000,
  smtp_count: 50,
};
const policy = (fields, extra) => ({
  mode: 'report_only',
  monitor: { ...monitor, ...fields },
  recommended: { ...monitor, telegram_alerts_enabled: true },
  can_manage: true,
  can_review: true,
  revision: 'v1',
  ...extra,
});
const counts = { tcp_udp_count: 12, unique_ports: 5, udp_dest_fanout: 3, smtp_count: 0 };
const node = (fields) => ({
  id: 'a',
  name: 'Edge',
  project: 'p',
  online: true,
  paused: false,
  rates: true,
  window: true,
  peak_mbps: 200,
  mean_mbps: 70,
  snapshot: 'ok',
  counts,
  ...fields,
});
const report = (extra) => ({
  revision: 'v1',
  at: stamp(0),
  now: stamp(0),
  telegram_ready: true,
  nodes: [node()],
  ...extra,
});
const failure = (status) => Object.assign(Error('private'), { status });
const h = (tag, props, ...children) => ({
  tag,
  ...props,
  children: children.flat().filter((c) => c != null && c !== false),
});
const all = (tree) => (tree?.tag ? [tree, ...tree.children.flatMap(all)] : []);
const text = (tree) => (tree?.tag ? tree.children.map(text).join('') : String(tree));

// Exercise the actual visibility poller with deferred GETs, distinct render
// cycles and a separate action portal. Tests never contact a live API.
function screen(t, input = {}) {
  const timers = new Map(),
    hooks = [],
    effects = new Map(),
    calls = [];
  let elapsed = 0,
    index,
    changed,
    tree,
    actions;
  global.document = new EventTarget();
  document.hidden = !!input.hidden;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.method(global, 'setTimeout', (fn, delay) => {
    timers.set(fn, elapsed + delay);
    return fn;
  });
  t.mock.method(global, 'clearTimeout', (fn) => timers.delete(fn));
  const React = {
    createElement: h,
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks[i],
        (next) => {
          const old = hooks[i];
          hooks[i] = typeof next === 'function' ? next(old) : next;
          if (!Object.is(old, hooks[i])) changed = true;
        },
      ];
    },
    useRef(current) {
      return React.useState({ current })[0];
    },
    useEffect(effect, deps) {
      const i = index++,
        old = effects.get(i);
      if (old && deps.every((v, j) => v === old.deps[j])) return;
      old?.stop?.();
      effects.set(i, { deps, stop: effect() });
    },
  };
  function request(url, body, options) {
    const op = Promise.withResolvers();
    calls.push({ kind: body ? 'patch' : url.split('/').at(-1), url, body, options, ...op });
    return op.promise;
  }
  const props = {
    React,
    api: { get: (url, opts) => request(url, undefined, opts), patch: request },
    lang: 'ru',
    project: 'p',
    initial: policy(),
    canViewTelegram: true,
    Button: 'button',
    StatusLabel: 'badge',
    Input: 'input',
    Toggle: 'switch',
    Interval: 'select',
    renderActions(child) {
      actions = child;
      return null;
    },
    ...input,
  };
  function render() {
    do {
      index = 0;
      actions = null;
      changed = false;
      tree = AbuseForm(props);
    } while (changed);
  }
  t.after(() => {
    for (const effect of effects.values()) effect.stop?.();
    delete global.document;
    assert.equal(timers.size, 0);
  });
  render();
  const select = (name, value) => all(tree).find((el) => el[name] === value);
  const control = (key) => all(select('data-field', key)).find((el) => el.onChange);
  const button = (name) =>
    [...all(actions), ...all(tree)].find((el) => el.tag === 'button' && text(el) === name);
  return {
    calls,
    button,
    control,
    select,
    filter(key) {
      select('data-filter', key).onClick();
      render();
    },
    more() {
      select('className', 'aa-more').onClick();
      render();
    },
    dirty: () => tree['data-settings-dirty'],
    status: () => tree['data-abuse'],
    state: () => select('className', 'aa-card aa-report')?.['data-state'],
    node: (id) => select('data-node-id', id),
    text: () => text(tree),
    actions: () => text(actions),
    links: () =>
      all(tree)
        .filter((el) => el.tag === 'a')
        .map((el) => el.href),
    submit() {
      tree.onSubmit({ preventDefault() {} });
      render();
    },
    click(name) {
      const btn = button(name);
      assert.equal(btn?.disabled, false, name);
      btn.onClick();
      render();
    },
    edit(key, v) {
      const input = control(key);
      assert.equal(input.disabled, false);
      input.onChange(input.tag === 'input' ? { target: { value: String(v) } } : v);
      render();
    },
    advance(seconds, frozen = false) {
      elapsed += 1000 * seconds;
      if (!frozen) for (const [fn, at] of [...timers]) if (at <= elapsed && timers.delete(fn)) fn();
      render();
    },
    hide(hidden) {
      document.hidden = hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      render();
    },
    async answer(kind, result, call = calls.findLast((c) => c.kind === kind)) {
      assert.equal(call?.url, path + (kind === 'patch' ? 'policy' : kind));
      assert.equal(call.options?.timeout, 15000);
      if (result instanceof Error) call.reject(result);
      else call.resolve(result);
      await new Promise(setImmediate);
      render();
    },
  };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const save = ru ? 'Сохранить' : 'Save';
  const discard = ru ? 'Отменить' : 'Discard';
  const refresh = ru ? 'Обновить' : 'Refresh';
  const retry = ru ? 'Повторить' : 'Retry';
  test(
    lang + ' project observations use saved thresholds, not the draft. PATCH merges changed fields only',
    async (t) => {
      const ui = screen(t, { lang });
      assert.equal(ui.calls.length, 1);
      await ui.answer('runtime', report());
      assert.equal(ui.state(), 'fresh');
      assert.equal(ui.node('a')['data-state'], 'hit');
      assert.deepEqual(ui.links(), ['/new/security?tab=cases', '/new/settings?tab=telegram']);
      assert.equal(ui.button(save).disabled, true);
      ui.edit('peak_mbps', 300);
      assert.equal(ui.status(), 'draft');
      assert.match(ui.text(), ru ? /Действует · 200Черновик · 300/ : /Current · 200Draft · 300/);
      assert.equal(ui.node('a')['data-state'], 'hit');
      const old = ui.button(save);
      ui.click(save);
      old.onClick();
      assert.equal(ui.calls.length, 2);
      assert.deepEqual(ui.calls.at(-1).body, { revision: 'v1', monitor: { peak_mbps: 300 } });
      assert.equal(ui.status(), 'saving');
      await ui.answer('patch', policy({ peak_mbps: 300 }, { revision: 'v2' }));
      assert.equal(ui.status(), 'ready');
      assert.equal(ui.state(), 'waiting');
      await ui.answer('runtime', report({ revision: 'v2' }));
      assert.equal(ui.node('a')['data-state'], 'ok');
      ui.edit('enabled', false);
      assert.equal(ui.state(), 'fresh');
      ui.click(discard);
      assert.equal(ui.control('enabled').checked, true);
    },
  );
  test(
    lang + ' permissions and links update immediately, including while a node report is still loading',
    async (t) => {
      const ui = screen(t, { lang, canViewTelegram: false });
      await ui.answer('runtime', report());
      ui.edit('peak_mbps', 260);
      ui.click(refresh);
      await ui.answer('policy', policy({}, { can_review: false, can_manage: false }));
      assert.equal(ui.status(), 'readonly');
      assert.equal(ui.button(save), undefined);
      assert.equal(ui.control('peak_mbps').value, 200);
      assert.equal(ui.control('enabled').disabled, true);
      assert.deepEqual(ui.links(), []);
      await ui.answer('runtime', failure(403));
      assert.equal(ui.status(), 'denied');
      assert.equal(ui.control('enabled'), undefined);
      assert.doesNotMatch(ui.text(), /private|Edge/);
      ui.click(retry);
      await ui.answer('policy', policy());
      await ui.answer('runtime', report());
      assert.equal(ui.status(), 'ready');
    },
  );
  test(
    lang + ' conflict retains draft, updates permissions and rebases without overwriting Telegram',
    async (t) => {
      const ui = screen(t, { lang });
      await ui.answer('runtime', report());
      ui.edit('smtp_count', 11);
      ui.click(save);
      await ui.answer('patch', failure(409));
      assert.equal(ui.status(), 'conflict');
      assert.equal(ui.button(save).disabled, true);
      await ui.answer(
        'policy',
        policy({ peak_mbps: 450, telegram_alerts_enabled: true }, { revision: 'v2', can_review: false }),
      );
      assert.deepEqual(ui.links(), ['/new/settings?tab=telegram']);
      await ui.answer('runtime', report({ revision: 'v2' }));
      ui.click(ru ? 'Применить к новой версии' : 'Apply to latest version');
      assert.equal(ui.control('peak_mbps').value, 450);
      assert.equal(ui.control('smtp_count').value, 11);
      assert.equal(ui.status(), 'draft');
      ui.click(save);
      assert.deepEqual(ui.calls.at(-1).body, { revision: 'v2', monitor: { smtp_count: 11 } });
      await ui.answer('patch', failure(403));
      assert.equal(ui.status(), 'denied');
    },
  );
  test(
    lang + ' a failed refresh locks the draft until retry. A runtime error does not invalidate the policy',
    async (t) => {
      const ui = screen(t, { lang });
      await ui.answer('runtime', report());
      ui.edit('evidence_retention_days', '14');
      assert.match(ui.text(), ru ? /могут быть удалены/ : /permanently delete/);
      ui.advance(30);
      await ui.answer('policy', failure(503));
      await ui.answer('runtime', report());
      assert.equal(ui.button(save).disabled, true);
      assert.equal(ui.status(), 'stale');
      assert.equal(ui.state(), 'unknown');
      ui.click(retry);
      await ui.answer('runtime', failure(503));
      await ui.answer('policy', policy());
      assert.equal(ui.control('evidence_retention_days').value, 14);
      assert.equal(ui.state(), 'error');
      ui.click(save);
      await ui.answer('patch', failure(500));
      assert.equal(ui.button(save).disabled, false);
      assert.doesNotMatch(ui.text(), /private/);
    },
  );
}

test('monitor ranges include both Core endpoints and reject invalid hidden and visible values', async (t) => {
  const ui = screen(t);
  await ui.answer('runtime', report());
  for (const [k, min, max] of [
    ['connection_count', 100, 10000000],
    ['udp_dest_fanout', 10, 1000000],
    ['unique_ports', 10, 65535],
    ['smtp_count', 1, 100000],
  ]) {
    for (const v of ['', 0, min - 1, min + 0.1, max + 1, '1e1000']) {
      ui.edit(k, v);
      ui.submit();
      assert.equal(ui.button('Сохранить').disabled, true, k);
      assert.equal(ui.calls.length, 1);
    }
    for (const v of [min, max]) {
      ui.edit(k, v);
      assert.equal(ui.button('Сохранить').disabled, false, k);
    }
  }
  ui.edit('smtp_count', '');
  ui.edit('connections_enabled', false);
  assert.equal(ui.control('smtp_count').invalid, true);
  ui.click('Отменить');
  ui.edit('connections_enabled', false);
  assert.equal(ui.control('smtp_count'), undefined);
  ui.edit('peak_mbps', 100);
  assert.match(ui.text(), /Пик должен быть выше/);
  ui.edit('sustained_mbps', 99);
  ui.edit('detector_interval_sec', '90');
  assert.equal(ui.control('detector_interval_sec').value, 60);
  ui.edit('detector_interval_sec', '300');
  ui.submit();
  assert.deepEqual(ui.calls.at(-1).body.monitor, {
    connections_enabled: false,
    peak_mbps: 100,
    sustained_mbps: 99,
    detector_interval_sec: 300,
  });
});

test('applying recommendations never turns Telegram on or changes a paused report before saving', async (t) => {
  const ui = screen(t, {
    initial: policy({ enabled: false, connections_enabled: false, detector_interval_sec: 120 }),
  });
  await ui.answer('runtime', report());
  assert.equal(ui.state(), 'paused');
  assert.equal(ui.node('a'), undefined);
  ui.click('Рекомендуемые');
  assert.equal(ui.state(), 'paused');
  assert.equal(ui.control('enabled').checked, true);
  ui.click('Сохранить');
  assert.deepEqual(ui.calls.at(-1).body.monitor, {
    enabled: true,
    connections_enabled: true,
    detector_interval_sec: 60,
  });
});

test('waiting placeholder, partial counts, stale rates and suppressed nodes cannot show false threshold alarms', async (t) => {
  const ui = screen(t);
  await ui.answer(
    'runtime',
    report({
      nodes: [
        node({ id: 'new', project: '', snapshot: 'waiting', online: false }),
        node({ id: 'paused', paused: true }),
        node({ id: 'offline', online: false }),
        node({ id: 'bad', snapshot: 'failed', rates: false }),
        node({ id: 'full', peak_mbps: 0, mean_mbps: 100 }),
        node({ id: 'udp', snapshot: 'udp_only', counts: { udp_dest_fanout: 1000 }, rates: false }),
        node({
          id: 'incomplete',
          window: false,
          peak_mbps: 0,
          mean_mbps: 130,
          counts: { ...counts, partial: true, smtp_count: 70 },
        }),
        node({ id: 'malformed', rates: false, counts: { udp_dest_fanout: -10 } }),
        node({ id: 'unsupported', snapshot: 'unsupported', rates: false }),
      ],
    }),
  );
  ui.more();
  for (const [id, state] of Object.entries({
    new: 'waiting',
    paused: 'paused',
    offline: 'offline',
    bad: 'partial',
    full: 'hit',
    udp: 'hit',
    incomplete: 'partial',
    malformed: 'partial',
    unsupported: 'partial',
  }))
    assert.equal(ui.node(id)['data-state'], state);
  assert.match(text(ui.node('udp')), /Только UDP/);
  assert.match(text(ui.node('unsupported')), /conntrack/);
  assert.match(text(ui.node('bad')), /Ошибка агента/);
  assert.doesNotMatch(ui.text(), /undefined|NaN/);
});

test('reports must match project, revision, shape and server time', async (t) => {
  const ui = screen(t);
  for (const [data, result] of [
    [report({ revision: '', at: '0001-01-01T00:00:00Z' }), 'waiting'],
    [report({ revision: 'v0' }), 'waiting'],
    [report({ nodes: [node({ project: 'q' })] }), 'error'],
    [report({ nodes: [node(), node()] }), 'error'],
    [report({ at: stamp(61) }), 'error'],
    [report({ nodes: undefined }), 'error'],
    [report({ at: stamp(-120) }), 'stale'],
    [report({ nodes: [] }), 'fresh'],
  ]) {
    await ui.answer('runtime', data);
    assert.equal(ui.state(), result);
    assert.equal(ui.node('a'), undefined);
    ui.click('Обновить');
    await ui.answer('policy', policy());
  }
});

test('stale measurements disappear on resume while saving. A replay after a failed GET stays stale', async (t) => {
  const ui = screen(t);
  await ui.answer('runtime', report());
  ui.edit('peak_mbps', 400);
  ui.click('Сохранить');
  ui.hide(true);
  ui.advance(120, true);
  ui.hide(false);
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.node('a'), undefined);
  await ui.answer('patch', Object.assign(Error(), { name: 'TimeoutError' }));
  assert.equal(ui.status(), 'stale');
  ui.click('Повторить');
  await ui.answer('runtime', failure(503));
  await ui.answer('policy', policy());
  assert.equal(ui.status(), 'draft');
  assert.equal(ui.state(), 'error');
  ui.click('Обновить');
  await ui.answer('runtime', report());
  await ui.answer('policy', policy());
  assert.equal(ui.state(), 'stale');
  ui.advance(30);
  await ui.answer('runtime', report({ now: stamp(150), at: stamp(150) }));
  assert.equal(ui.state(), 'fresh');
});

test('suspended polls, permission loss and late responses cannot resurrect a report', async (t) => {
  const ui = screen(t, { hidden: true });
  assert.equal(ui.calls.length, 0);
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
  ui.hide(true);
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
  await ui.answer('policy', failure(401));
  await ui.answer('runtime', report());
  ui.advance(180);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.status(), 'denied');
  assert.doesNotMatch(ui.text(), /Edge/);
});

test('invalid initial policy or save confirmation cannot grant write access or claim success', async (t) => {
  const ui = screen(t, { initial: policy({}, { can_manage: 'false' }) });
  assert.equal(ui.button('Сохранить'), undefined);
  await ui.answer('runtime', report());
  await ui.answer('policy', policy({ peak_mbps: 2 }));
  assert.equal(ui.status(), 'stale');
  ui.click('Повторить');
  await ui.answer('runtime', report());
  await ui.answer('policy', policy());
  ui.edit('peak_mbps', 230);
  ui.click('Сохранить');
  await ui.answer('patch', policy({ peak_mbps: 230 }));
  assert.equal(ui.status(), 'stale');
  assert.doesNotMatch(ui.text(), /Настройки сохранены/);
  ui.click('Повторить');
  await ui.answer('policy', policy({ peak_mbps: 230 }, { revision: 'v2' }));
  assert.equal(ui.status(), 'ready');
  assert.match(ui.text(), /Изменения подтверждены/);
});

test('an older read cannot overwrite a successful save', async (t) => {
  const ui = screen(t);
  const old = ui.calls[0];
  ui.edit('smtp_count', 20);
  ui.click('Сохранить');
  await ui.answer('patch', policy({ smtp_count: 20 }, { revision: 'v2' }));
  await ui.answer('runtime', report({ revision: 'v2' }));
  await ui.answer('runtime', failure(403), old);
  assert.equal(ui.control('smtp_count').value, 20);
  assert.equal(ui.state(), 'fresh');
});

test('udp_only from Core can contain individual counters that still trigger a case', async (t) => {
  const ui = screen(t, { lang: 'en' });
  await ui.answer(
    'runtime',
    report({
      nodes: [
        node({
          peak_mbps: 30,
          snapshot: 'udp_only',
          counts: { udp_dest_fanout: 11, tcp_udp_count: 100000, smtp_count: 550 },
        }),
      ],
    }),
  );
  assert.equal(ui.node('a')['data-state'], 'hit');
  assert.match(text(ui.node('a')), /Some counters available/);
  assert.equal(all(ui.node('a')).filter((r) => r['data-hit']).length, 2);
});

for (const status of [408, 502, 504])
  test('uncertain PATCH ' + status + ' requires verification before retry', async (t) => {
    const ui = screen(t);
    await ui.answer('runtime', report());
    ui.edit('peak_mbps', 300);
    ui.click('Сохранить');
    await ui.answer('patch', failure(status));
    assert.equal(ui.status(), 'stale');
    assert.equal(ui.button('Сохранить').disabled, true);
    assert.match(ui.text(), /Результат сохранения неизвестен/);
    ui.click('Повторить');
    await ui.answer('policy', policy({ peak_mbps: 300 }, { revision: 'v2' }));
    assert.equal(ui.status(), 'ready');
    assert.match(ui.text(), /Изменения подтверждены/);
  });

for (const lang of ['ru', 'en'])
  test(lang + ' saved limits, paging and filters survive polling and draft edits', async (t) => {
    const ui = screen(t, { lang });
    const nodes = [
      node(),
      node({ id: 'paused', paused: true }),
      node({ id: 'offline', online: false }),
      node({ id: 'partial', rates: false }),
      ...Array.from({ length: 6 }, (_, i) => node({ id: 's' + i, peak_mbps: 100 })),
    ];
    await ui.answer('runtime', report({ nodes }));
    assert.equal(ui.dirty(), false);
    assert.equal(ui.node('s5'), undefined);
    ui.more();
    assert.equal(ui.node('s5')['data-state'], 'ok');
    ui.filter('offline');
    assert.equal(ui.node('a'), undefined);
    assert.equal(ui.node('offline')['data-state'], 'offline');
    ui.filter('partial');
    assert.equal(ui.node('offline'), undefined);
    assert.equal(ui.node('partial')['data-state'], 'partial');
    ui.filter('hit');
    ui.edit('peak_mbps', 321);
    assert.equal(ui.dirty(), true);
    assert.equal(ui.select('data-threshold', 200)['data-threshold'], 200);
    assert.ok(!ui.node('s5'));
    ui.advance(30);
    await ui.answer('runtime', report({ nodes: nodes.slice(1), now: stamp(30), at: stamp(30) }));
    await ui.answer('policy', policy());
    assert.equal(ui.select('data-filter', 'hit')['aria-pressed'], true);
    assert.match(ui.text(), lang === 'ru' ? /По этому фильтру нод нет/ : /No nodes match/);
    ui.filter('all');
    assert.equal(ui.node('offline')['data-state'], 'offline');
    ui.click(lang === 'ru' ? 'Отменить' : 'Discard');
    assert.equal(ui.dirty(), false);
  });

for (const outcome of ['readonly', 'denied'])
  test('Anti Abuse ' + outcome + ' wins over a concurrent save', async (t) => {
    const ui = screen(t);
    await ui.answer('runtime', report());
    ui.advance(30);
    ui.edit('peak_mbps', 244);
    ui.click('Сохранить');
    assert.equal(ui.dirty(), true);
    const old = ui.calls.at(-1);
    await ui.answer(
      'policy',
      outcome === 'readonly' ? policy({}, { can_manage: false, can_review: false }) : failure(403),
    );
    assert.equal(ui.status(), outcome);
    assert.ok(!ui.dirty());
    await ui.answer('patch', policy({ peak_mbps: 244 }, { revision: 'v2' }), old);
    assert.equal(ui.status(), outcome);
    assert.equal(ui.button('Сохранить'), undefined);
    assert.ok(!ui.links().includes('/new/security?tab=cases'));
    if (outcome === 'readonly') {
      await ui.answer('runtime', failure(403));
      assert.equal(ui.status(), 'denied');
    }
  });

test('Anti Abuse rejects regressed data, ignores corrupt timestamps and uses only confirmed measurements', async (t) => {
  const ui = screen(t);
  await ui.answer('runtime', report({ now: stamp(1800), at: stamp(1900) }));
  assert.equal(ui.state(), 'error');
  ui.click('Обновить');
  await ui.answer('runtime', report({ now: stamp(30), nodes: [node({ rates: 'false' })] }));
  await ui.answer('policy', policy());
  assert.equal(ui.state(), 'fresh');
  assert.equal(ui.node('a')['data-state'], 'partial');
  ui.click('Обновить');
  await ui.answer('runtime', report());
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.node('a'), undefined);
});

test('Anti Abuse refuses phantom drafts and rechecks incomplete success bodies before accepting settings', async (t) => {
  const ui = screen(t);
  await ui.answer('runtime', report());
  ui.advance(30);
  await ui.answer('policy', policy({ smtp_count: 1 }));
  await ui.answer('runtime', report());
  assert.equal(ui.status(), 'stale');
  assert.equal(ui.dirty(), false);
  ui.click('Повторить');
  await ui.answer('policy', policy());
  await ui.answer('runtime', report());
  ui.edit('smtp_count', 5);
  ui.click('Сохранить');
  await ui.answer('patch', failure(204));
  assert.equal(ui.status(), 'stale');
  assert.equal(ui.dirty(), true);
  ui.click('Повторить');
  await ui.answer('policy', policy({ smtp_count: 5 }, { revision: 'v2' }));
  assert.equal(ui.status(), 'ready');
  assert.equal(ui.dirty(), false);
});

test('advancing Core time alone cannot revive an earlier Anti Abuse measurement', async (t) => {
  const ui = screen(t);
  await ui.answer('runtime', report());
  ui.hide(true);
  ui.advance(150, true);
  ui.hide(false);
  assert.equal(ui.state(), 'stale');
  await ui.answer('runtime', report({ now: stamp(1) }));
  await ui.answer('policy', policy());
  assert.equal(ui.state(), 'stale');
  assert.equal(ui.node('a'), undefined);
  ui.advance(30);
  await ui.answer('runtime', report({ now: stamp(31), at: stamp(31) }));
  assert.equal(ui.state(), 'fresh');
});

for (const status of [500, 504])
  test('Anti Abuse delayed denial remains authoritative after a failed PATCH ' + status, async (t) => {
    const ui = screen(t);
    await ui.answer('runtime', report());
    ui.advance(30);
    ui.edit('peak_mbps', 244);
    ui.click('Сохранить');
    await ui.answer('patch', failure(status));
    await ui.answer('policy', failure(403));
    assert.equal(ui.status(), 'denied');
    assert.equal(ui.button('Сохранить'), undefined);
    assert.ok(!ui.dirty());
  });

test('node monitoring links require node visibility and open separately from a dirty editor', async (t) => {
  const ui = screen(t, { canViewNodes: true });
  await ui.answer('runtime', report({ nodes: [node({ id: 'group/sub', online: false })] }));
  ui.edit('peak_mbps', 235);
  const link = ui.select('className', 'aa-node-link');
  assert.equal(link.target, '_blank');
  assert.equal(link.href, '/new/nodes/group%2Fsub?tab=monitoring');
  ui.click('Обновить');
  await ui.answer('runtime', failure(403));
  assert.equal(ui.select('className', 'aa-node-link'), undefined);
});
