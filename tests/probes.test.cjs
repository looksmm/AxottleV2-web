'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ProbeSettings, ProbeEditor, parseSelection } = require('../components/new/operations/probes.cjs');
const { Availability } = require('../components/new/operations/availability.cjs');

const endpoint = '/api/v1/health/external-providers';
const now = 1766160000;
const node = { id: 'a', name: 'Edge', address: 'edge.example' };
const target = { node_id: 'a', address: node.address, port: 443 };
const key = 'll_example_fixture';
const sample = {
  at: now - 20,
  fresh: now - 20,
  next: now + 60,
  status: 'partial',
  ok: 1,
  total: 2,
  alert: true,
  failures: 2,
  sites: [
    { name: 'Carrier', ok: true },
    { name: 'Test', ok: false },
  ],
};
function response(can_manage = true) {
  function item(lab) {
    return {
      key_set: lab,
      used: lab ? 2 : 0,
      state: {
        revision: 'r1',
        blocked_until: 0,
        policy: {
          enabled: true,
          consent: true,
          interval: 120,
          daily: lab ? 20 : 0,
          telegram: true,
          targets: [target],
        },
        readings: { 'a:443': { ...sample } },
      },
    };
  }
  return {
    project: 'p',
    scheduler: true,
    telegram: true,
    can_manage,
    now,
    nodes: [node, { id: 'b', address: 'second.example', name: 'Backup', imported: true }],
    probes: { latencylab: item(true), iwtsy: item(false) },
  };
}
const all = (n, check) =>
  !n?.children ? [] : [...(check(n) ? [n] : []), ...n.children.flatMap((c) => all(c, check))];
const text = (n) =>
  n?.children
    ? n.children.map(text).filter(Boolean).join(' ')
    : ['number', 'string'].includes(typeof n)
      ? String(n)
      : '';
const elements = (n, type) => all(n, (e) => e.type === type);
const area = (n, name) => all(n, (e) => e.props.className?.split(' ').includes('pr-' + name));
const editor = (n, kind = 'latencylab') => area(n, 'editor').find((e) => e.props['data-kind'] === kind);
const input = (n, label) => elements(n, 'input').find((e) => e.props['aria-label'] === label);
const change = (el, value) => {
  if (el.props.ref) el.props.ref.current.value = value;
  el.props.onChange({ target: { value } });
};
const toggle = (n, label) => elements(n, 'Toggle').find((e) => e.props.label === label);
const button = (n, label) => elements(n, 'button').find((e) => text(e) === label);
const flush = () => new Promise((resolve) => setImmediate(resolve));

function screen(t, initial = response(), options = {}) {
  const timers = new Map(),
    calls = [],
    slots = [],
    editors = new Map();
  global.document = new EventTarget();
  if (options.search) document.location = { search: options.search };
  t.mock.method(global, 'setTimeout', (fn, delay) => {
    timers.set(fn, delay);
    return fn;
  });
  t.mock.method(global, 'clearTimeout', (fn) => timers.delete(fn));
  let base = initial;
  const loader = {
    get: () => base,
    patch: (req) => {
      base = structuredClone(base);
      const item = base.probes[req.kind];
      item.state.revision += 'x';
      item.state.policy = req.policy;
      if (req.remove_key) item.key_set = false;
      if (req.api_key) item.key_set = true;
      return base;
    },
  };
  const api = {
    async get(path) {
      calls.push(['GET', path]);
      return loader.get();
    },
    async patch(path, req, options) {
      assert.equal(options?.timeout, 15000);
      calls.push(['PATCH', path, req]);
      return loader.patch(req);
    },
  };
  let props = { project: 'p', lang: 'ru', canViewTelegram: true, ...options };
  let root, used, hooks, cursor, deps, cleanup;
  const React = {
    createElement(type, attrs, ...children) {
      if (type === ProbeEditor) {
        const key = attrs.view.project + attrs.kind + attrs.view.can_manage;
        if (!editors.has(key)) editors.set(key, []);
        used.add(key);
        const pos = cursor;
        hooks = editors.get(key);
        cursor = 0;
        const el = ProbeEditor(attrs);
        hooks = slots;
        cursor = pos;
        return el;
      }
      if (type === 'input' && attrs.ref) attrs.ref.current ??= { value: '' };
      return { type, props: attrs || {}, children: children.flat() };
    },
    useState(initial) {
      const current = hooks;
      const i = cursor++;
      if (!(i in current)) current[i] = typeof initial === 'function' ? initial() : initial;
      return [
        current[i],
        (v) => {
          current[i] = typeof v === 'function' ? v(current[i]) : v;
        },
      ];
    },
    useRef(current) {
      return (hooks[cursor++] ??= { current });
    },
    useEffect(effect, next) {
      if (!deps || next.some((v, j) => v !== deps[j])) {
        cleanup?.();
        deps = next;
        cleanup = effect();
      }
    },
  };
  t.after(() => {
    cleanup();
    delete global.document;
  });
  function render(next = {}) {
    used = new Set();
    props = { ...props, ...next };
    hooks = slots;
    cursor = 0;
    root = ProbeSettings({ React, api, Button: 'button', Toggle: 'Toggle', ...props });
    for (const key of editors.keys()) if (!used.has(key)) editors.delete(key);
    return root;
  }
  async function settle() {
    await flush();
    return render();
  }
  async function click(label, node = root) {
    const b = button(node, label);
    assert.ok(b, label);
    assert.ok(!b.props.disabled, label + ' disabled');
    await b.props.onClick();
    return settle();
  }
  async function tick() {
    const poll = [...timers].filter(([, delay]) => delay === 20000);
    assert.equal(poll.length, 1);
    const [[fn]] = poll;
    timers.delete(fn);
    await fn();
    return settle();
  }
  function hide(hidden) {
    document.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  render();
  return { render, settle, click, tick, hide, calls, timers, loader, stop: () => cleanup() };
}

test('ports remain bound to the exact selected address, with original limits', () => {
  for (const ports of [
    '',
    '0',
    '-1',
    '+1',
    '22.5',
    '022',
    '22-',
    '443,443',
    '443,',
    '65536',
    '1,2,3,4,5,6,7,8,9',
  ])
    assert.equal(parseSelection([{ node, ports }]), null, ports);
  assert.deepEqual(parseSelection([{ node, ports: '443, 65535' }]), [target, { ...target, port: 65535 }]);
  assert.equal(
    parseSelection([
      { node, ports: '1' },
      { node, ports: '2' },
    ]),
    null,
  );
  const rows = Array.from({ length: 32 }, (_, i) => ({
    node: { ...node, id: String(i) },
    ports: '1,2,3,4,5,6,7,8',
  }));
  assert.equal(parseSelection(rows).length, 256);
  assert.equal(parseSelection([...rows, { node, ports: '443' }]), null);
  assert.deepEqual(parseSelection([]), []);
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(
    lang + ' · read-only operator sees the saved schedule, quota, carriers and alert without a key field',
    async (t) => {
      const data = response(false);
      data.probes.latencylab.state.account = { used: 15, limit: 30 };
      data.probes.latencylab.state.account_at = now - 60;
      const ui = screen(t, data, { lang, canViewTelegram: false });
      const root = await ui.settle();
      const card = editor(root);
      assert.match(text(card), ru ? /Только просмотр/ : /Read only/);
      assert.match(text(card), /2 \/ 20.*15 \/ 30/);
      assert.match(text(card), ru ? /Подтверждённое отклонение/ : /Confirmed incident/);
      assert.match(text(card), /Carrier.*Test/);
      assert.equal(area(card, 'actions').length, 0);
      assert.equal(input(card, ru ? 'Ключ API' : 'API key'), undefined);
      assert.ok(elements(card, 'Toggle').every((e) => e.props.disabled));
      assert.ok(elements(card, 'a').every((a) => a.props.rel === 'noopener noreferrer'));
      assert.equal(
        elements(await ui.click(ru ? 'Агенты Axottle' : 'Axottle agents'), Availability).length,
        1,
      );
      assert.deepEqual(ui.calls, [['GET', endpoint]]);
    },
  );

  test(
    lang + ' · cached and incomplete results never assert a fresh incident, even with a retained alarm',
    async (t) => {
      const data = response();
      const iw = data.probes.iwtsy.state;
      iw.readings['a:443'] = { ...sample, status: 'cached', last: 'partial' };
      const ui = screen(t, data, { lang });
      await ui.settle();
      const cached = editor(await ui.click('IWTSY'), 'iwtsy');
      const card = area(cached, 'result')[0];
      assert.equal(card.props['data-state'], 'cached');
      assert.match(text(card), /50%/);
      assert.match(text(card), ru ? /Ранее подтверждено/ : /Previously confirmed/);
      assert.doesNotMatch(text(card), /Подтверждённое отклонение|Confirmed incident/);
      iw.readings['a:443'].status = 'incomplete';
      const incomplete = editor(await ui.tick(), 'iwtsy');
      assert.equal(area(incomplete, 'result')[0].props['data-state'], 'incomplete');
      assert.equal(input(incomplete, ru ? 'Ключ API' : 'API key'), undefined);
    },
  );
}

test('scheduled changes require explicit consent, preserve Telegram choice and include only current targets', async (t) => {
  const data = response();
  Object.assign(data.probes.iwtsy.state.policy, {
    enabled: false,
    consent: false,
    telegram: false,
    targets: [],
  });
  const ui = screen(t, data);
  await ui.settle();
  const iw = () => editor(ui.render(), 'iwtsy');
  await ui.click('IWTSY');
  assert.match(toggle(iw(), 'Разрешаю передачу IP и порта').props.hint, /полный IP 7 дней/);
  toggle(iw(), 'Проверять по расписанию').props.onChange(true);
  assert.ok(button(iw(), 'Сохранить').props.disabled);
  toggle(iw(), 'Backup').props.onChange(true);
  change(input(iw(), 'TCP · Backup'), '443, 443');
  assert.match(text(iw()), /До 8 разных/);
  change(input(iw(), 'TCP · Backup'), '443, 8443');
  assert.match(text(iw()), /Подтвердите передачу/);
  assert.match(text(iw()), /Проверок за цикл в черновике ·\s+2/);
  toggle(iw(), 'Разрешаю передачу IP и порта').props.onChange(true);
  await ui.click('Сохранить', iw());
  assert.deepEqual(ui.calls, [
    ['GET', endpoint],
    [
      'PATCH',
      endpoint,
      {
        project: 'p',
        kind: 'iwtsy',
        revision: 'r1',
        api_key: '',
        remove_key: false,
        policy: {
          enabled: true,
          interval: 120,
          consent: true,
          daily: 0,
          telegram: false,
          targets: [
            { node_id: 'b', address: 'second.example', port: 443 },
            { node_id: 'b', address: 'second.example', port: 8443 },
          ],
        },
      },
    ],
  ]);
  assert.match(text(iw()), /Сохранено/);
});

test('changed address cannot inherit a green result or be submitted without reselecting', async (t) => {
  const data = response();
  data.nodes[0] = { ...node, address: 'new.example' };
  const ui = screen(t, data);
  const old = editor(await ui.settle());
  assert.equal(area(old, 'result')[0].props['data-state'], 'node_changed');
  assert.doesNotMatch(text(area(old, 'result')[0]), /Carrier|Подтверждённое отклонение/);
  change(input(old, 'Интервал, мин'), '15');
  assert.ok(button(editor(ui.render()), 'Сохранить').props.disabled);
  toggle(editor(ui.render()), 'Edge').props.onChange(true);
  await ui.click('Сохранить', editor(ui.render()));
  assert.equal(ui.calls[1][2].policy.targets[0].address, 'new.example');
});

test('secret stays masked, a key deletion disables scheduling, and keeping it restores the prior selection', async (t) => {
  const ui = screen(t);
  const card = editor(await ui.settle());
  const field = input(card, 'Ключ API');
  assert.equal(field.props.type, 'password');
  assert.equal(field.props.value, undefined);
  change(field, 'wrong');
  assert.ok(button(editor(ui.render()), 'Сохранить').props.disabled);
  change(input(editor(ui.render()), 'Ключ API'), key);
  assert.ok(!text(editor(ui.render())).includes(key));
  const remove = async () => editor(await ui.click('Удалить ключ', editor(ui.render())));
  assert.equal(toggle(await remove(), 'Проверять по расписанию').props.checked, false);
  assert.equal(
    toggle(editor(await ui.click('Оставить ключ')), 'Проверять по расписанию').props.checked,
    true,
  );
  await remove();
  await ui.click('Сохранить', editor(ui.render()));
  const saved = ui.calls.at(-1)[2];
  assert.equal(saved.api_key, '');
  assert.equal(saved.remove_key, true);
  assert.equal(saved.policy.enabled, false);
});

test('polling preserves typed values and conflict handling never submits an outdated revision', async (t) => {
  const ui = screen(t);
  const first = editor(await ui.settle());
  change(input(first, 'Интервал, мин'), '30');
  await ui.tick();
  assert.equal(input(editor(ui.render()), 'Интервал, мин').props.value, 30);
  const current = response();
  current.probes.latencylab.state.revision = 'r2';
  ui.loader.get = () => current;
  ui.loader.patch = () => {
    throw { status: 409 };
  };
  const conflict = editor(await ui.click('Сохранить', editor(ui.render())));
  assert.match(text(conflict), /Настройки изменились/);
  assert.equal(input(conflict, 'Интервал, мин').props.value, 30);
  assert.ok(button(conflict, 'Сохранить').props.disabled);
  const reset = editor(await ui.click('Отменить', conflict));
  assert.equal(input(reset, 'Интервал, мин').props.value, 120);
  assert.equal(ui.calls.length, 4);
});

test('temporary errors permit retry while permission loss clears all sensitive edits', async (t) => {
  const ui = screen(t);
  change(input(editor(await ui.settle()), 'Ключ API'), key);
  ui.loader.get = () => {
    throw Object.assign(Error(key), { status: 503 });
  };
  const failed = await ui.tick();
  assert.doesNotMatch(text(failed), /ll_example_fixture/);
  assert.ok(button(editor(failed), 'Сохранить').props.disabled);
  ui.loader.get = () => response();
  const restored = await ui.click('Повторить');
  assert.equal(input(editor(restored), 'Ключ API').props.ref.current.value, key);
  ui.loader.get = () => response(false);
  assert.equal(input(editor(await ui.tick()), 'Ключ API'), undefined);
  ui.loader.get = () => response(true);
  assert.equal(input(editor(await ui.tick()), 'Ключ API'), undefined);
  ui.loader.get = () => ({ ...response(), now: now + 20 });
  assert.equal(input(editor(await ui.tick()), 'Ключ API').props.ref.current.value, '');
  change(input(editor(ui.render()), 'Ключ API'), key);
  ui.loader.patch = () => {
    throw { status: 403 };
  };
  const denied = await ui.click('Сохранить', editor(ui.render()));
  assert.equal(editor(denied), undefined);
  assert.match(text(denied), /Нет доступа/);
  assert.equal(editor(await ui.click('Повторить')), undefined);
  ui.loader.get = () => ({ ...response(), now: now + 40 });
  assert.equal(input(editor(await ui.click('Повторить')), 'Ключ API').props.ref.current.value, '');
});

test('failed initial GET is retryable, and a reply for another project hides all editors', async (t) => {
  const ui = screen(t, null);
  ui.loader.get = () => {
    throw { status: 503 };
  };
  const failed = await ui.settle();
  assert.ok(button(failed, 'Повторить'));
  ui.loader.get = () => response();
  const recovered = await ui.click('Повторить');
  assert.ok(editor(recovered));
  ui.loader.get = () => ({ ...response(), project: 'other' });
  assert.equal(editor(await ui.tick()), undefined);
  ui.loader.get = () => {
    throw { status: 403 };
  };
  assert.match(text(await ui.tick()), /Нет доступа/);
});

test('return from background, same clock sample and a stalled write expire a previous result', async (t) => {
  let ms = 100;
  t.mock.method(performance, 'now', () => ms);
  const ui = screen(t);
  const original = editor(await ui.settle());
  change(input(original, 'Интервал, мин'), '55');
  const stalled = Promise.withResolvers();
  ui.loader.patch = () => stalled.promise;
  const submit = button(editor(ui.render()), 'Сохранить').props.onClick;
  const first = submit();
  await submit();
  ms += 61000;
  const [expire] = [...ui.timers].find(([, delay]) => delay === 61000);
  expire();
  assert.match(text(editor(ui.render())), /Данные устарели/);
  ui.hide(true);
  ui.hide(false);
  assert.equal(ui.calls.length, 2);
  stalled.reject(new Error('Timeout'));
  await first;
  assert.equal(ui.calls.filter(([method]) => method === 'PATCH').length, 1);
  assert.equal(ui.calls.at(-1)[0], 'GET');
  assert.match(text(editor(ui.render())), /Сохранение не подтверждено/);
  assert.equal(area(editor(ui.render()), 'result')[0].props['data-state'], 'stale');
  ui.loader.get = () => ({ ...response(), now: now + 61 });
  const fresh = editor(await ui.click('Повторить'));
  assert.equal(input(fresh, 'Интервал, мин').props.value, 55);
  assert.equal(button(fresh, 'Сохранить').props.disabled, false);
  ui.stop();
  assert.equal(ui.timers.size, 0);
});

test('a clock regression cannot replace newer results or restore revoked access', async (t) => {
  const ui = screen(t);
  change(input(editor(await ui.settle()), 'Интервал, мин'), '55');
  const old = response();
  old.now -= 3600;
  old.probes.latencylab.state.readings['a:443'] = {
    status: 'ok',
    at: old.now - 10,
    ok: 1,
    total: 1,
    next: old.now + 60,
  };
  ui.loader.get = () => old;
  const stale = editor(await ui.tick());
  assert.equal(area(stale, 'result')[0].props['data-state'], 'stale');
  assert.equal(button(stale, 'Сохранить').props.disabled, true);
  assert.equal(input(stale, 'Интервал, мин').props.value, 55);
  old.can_manage = false;
  assert.equal(input(editor(await ui.tick()), 'Ключ API'), undefined);
  old.can_manage = true;
  assert.equal(input(editor(await ui.tick()), 'Ключ API'), undefined);
  ui.loader.get = () => ({ ...response(), now: now + 60 });
  assert.equal(input(editor(await ui.tick()), 'Интервал, мин').props.value, 120);
});

for (const lang of ['ru', 'en'])
  test(lang + ' · node suppression differs from a paused scheduler', async (t) => {
    const data = response();
    data.probes.iwtsy.state.readings['a:443'] = { status: 'paused', at: now - 10, next: now + 60 };
    const ui = screen(t, data, { lang });
    const result = (root) => area(editor(root, 'iwtsy'), 'result')[0];
    const paused = result(await ui.settle());
    assert.equal(paused.props['data-state'], 'paused');
    assert.match(text(paused), lang === 'ru' ? /Пауза ноды/ : /Node paused/);
    assert.doesNotMatch(text(paused), /Health/);
    data.scheduler = false;
    const scheduler = result(await ui.tick());
    assert.equal(scheduler.props['data-state'], 'health_paused');
    assert.match(text(scheduler), lang === 'ru' ? /Пауза Health/ : /Health paused/);
  });

test('a fresh revision with a different policy cannot confirm a save, and writes never cross a project switch', async (t) => {
  const ui = screen(t);
  change(input(editor(await ui.settle()), 'Интервал, мин'), '40');
  const mismatched = response();
  mismatched.probes.latencylab.state.revision = 'r2';
  ui.loader.patch = ui.loader.get = () => mismatched;
  const conflict = editor(await ui.click('Сохранить', editor(ui.render())));
  assert.match(text(conflict), /Настройки изменились/);
  assert.doesNotMatch(text(conflict), /Сохранено/);
  const loaded = editor(await ui.click('Отменить', conflict));
  const pending = Promise.withResolvers();
  ui.loader.patch = () => pending.promise;
  change(input(loaded, 'Ключ API'), key);
  const old = button(editor(ui.render()), 'Сохранить').props.onClick();
  const next = response();
  next.project = 'q';
  ui.loader.get = () => next;
  ui.render({ project: 'q' });
  await ui.settle();
  pending.resolve(response());
  await old;
  const current = editor(ui.render());
  assert.equal(input(current, 'Ключ API').props.ref.current.value, '');
  assert.doesNotMatch(text(current), /Сохранено|Настройки изменились/);
});

test('blocked, stale and provider-error readings are different from failed checks', async (t) => {
  const data = response();
  const state = data.probes.latencylab.state;
  state.blocked_until = now + 300;
  state.reason = 'daily_limit';
  state.readings['a:443'] = { ...sample, at: now - 9000 };
  const ui = screen(t, data);
  const stale = editor(await ui.settle());
  assert.match(text(stale), /Дневной лимит панели исчерпан/);
  assert.equal(area(stale, 'result')[0].props['data-state'], 'stale');
  assert.doesNotMatch(text(stale), /Подтверждённое отклонение/);
  state.readings['a:443'] = { ...sample, status: 'provider_error', last: 'partial' };
  const provider = area(editor(await ui.tick()), 'result')[0];
  assert.match(text(provider), /Сервис недоступен/);
  assert.doesNotMatch(text(provider), /Подтверждённое отклонение/);
  state.readings['a:443'] = { ...sample, status: 'should-not-be-forwarded', ok: 999 };
  const unknown = area(editor(await ui.tick()), 'result')[0];
  assert.doesNotMatch(text(unknown), /should-not-be-forwarded|999|Подтверждённое отклонение/);
});

for (const key of ['latencylab', 'iwtsy', 'agents', 'wrong']) {
  test('direct link to ' + key + ' and carrier label boundaries', async (t) => {
    const ui = screen(t, response(), { search: '?tab=probes&provider=' + key });
    const root = await ui.settle();
    const active = elements(root, 'button').filter((n) => n.props['aria-pressed']);
    assert.equal(active.length, 1);
    assert.equal(
      text(active[0]),
      key === 'iwtsy' ? 'IWTSY' : key === 'agents' ? 'Агенты Axottle' : 'LatencyLab',
    );
    const sites = area(root, 'site');
    assert(sites.length > 0);
    for (const site of sites) {
      assert.equal(site.children.length, 2);
      assert(site.children.every((child) => child.type === 'span'));
    }
  });
}

for (const lang of ['ru', 'en'])
  test(lang + ' · selection filter keeps targets, plan and unsaved provider choices explicit', async (t) => {
    const ui = screen(t, response(), { lang });
    const selected = lang === 'ru' ? 'Выбранные' : 'Selected';
    const reset = lang === 'ru' ? 'Сбросить фильтр' : 'Clear filter';
    const cancel = lang === 'ru' ? 'Отменить' : 'Cancel';
    const active = (kind) => editor(ui.render(), kind);
    const dirty = () => ui.render().props['data-settings-dirty'];
    await ui.settle();
    const search = elements(active(), 'input').find((n) => n.props.type === 'search');
    change(search, 'Backup');
    assert.match(text(active()), lang === 'ru' ? /выбрано вне списка · 1/ : /selected outside filter · 1/);
    assert.equal(dirty(), false);
    toggle(active(), 'Backup').props.onChange(true);
    assert.equal(dirty(), true);
    assert.ok(area(active(), 'plan').length);
    assert.equal(area(active(), 'node')[0].props['data-selected'], true);
    assert.equal(elements(active(), 'meter')[0].props.value, 2);
    assert.equal(elements(active(), 'meter')[0].props.max, 20);
    assert.match(text(area(active(), 'budget')[0]), lang === 'ru' ? /до 24/ : /up to 24/);
    await ui.click(selected, active());
    await ui.click(reset, active());
    assert.equal(area(active(), 'node').length, 2);
    toggle(active(), 'Backup').props.onChange(false);
    assert.equal(dirty(), false);
    await ui.click(selected, active());
    assert.equal(area(active(), 'node').length, 1);
    change(input(active(), 'TCP · Edge'), '443,8443');
    await ui.click('IWTSY', ui.render());
    assert.equal(button(ui.render(), 'LatencyLab').props['data-draft'], true);
    change(input(active('iwtsy'), 'TCP · Edge'), '443,8443');
    await ui.click(cancel, active('iwtsy'));
    assert.equal(dirty(), true);
    await ui.click('LatencyLab', ui.render());
    assert.equal(input(active(), 'TCP · Edge').props.value, '443,8443');
    await ui.click(cancel, active());
    assert.equal(dirty(), false);
    assert.equal(ui.calls.length, 1);
  });

test('a truncated PATCH cannot discard either draft or confirm a secret, and revoked rights override a malformed response', async (t) => {
  const ui = screen(t);
  const current = (kind) => editor(ui.render(), kind);
  await ui.settle();
  change(input(current('iwtsy'), 'Интервал, мин'), '55');
  change(input(current(), 'Интервал, мин'), '56');
  change(input(current(), 'Ключ API'), key);
  ui.loader.patch = () => null;
  await ui.click('Сохранить', current());
  assert.deepEqual(
    ui.calls.map((c) => c[0]),
    ['GET', 'PATCH', 'GET'],
  );
  assert.match(text(current()), /Сохранение не подтверждено/);
  assert.match(text(current()), /Введите ключ ещё раз/);
  assert.equal(input(current(), 'Ключ API').props.ref.current.value, '');
  assert.equal(input(current(), 'Интервал, мин').props.value, 56);
  assert.equal(input(current('iwtsy'), 'Интервал, мин').props.value, 55);
  assert.equal(button(current(), 'Сохранить').props.disabled, true);
  ui.loader.get = () => ({ ...response(), nodes: null });
  await ui.tick();
  assert.equal(ui.render().props['data-settings-dirty'], true);
  assert.equal(button(current('iwtsy'), 'Сохранить').props.disabled, true);
  ui.loader.get = () => ({ ...response(false), nodes: null });
  await ui.tick();
  assert.equal(ui.render().props['data-settings-dirty'], false);
  assert.equal(current(), undefined);
  ui.loader.get = () => ({ ...response(), now: now + 60 });
  await ui.tick();
  assert.equal(input(current('iwtsy'), 'Интервал, мин').props.value, 120);
});

test('a slowly progressing server sample cannot restore old readings after a suspended tab wakes up', async (t) => {
  let ms = 100;
  t.mock.method(performance, 'now', () => ms);
  const ui = screen(t);
  await ui.settle();
  ui.hide(true);
  ms += 90000;
  ui.loader.get = () => ({ ...response(), now: now + 1 });
  ui.hide(false);
  assert.equal(area(editor(await ui.settle()), 'result')[0].props['data-state'], 'stale');
  ui.loader.get = () => ({ ...response(), now: now + 90 });
  assert.equal(area(editor(await ui.click('Повторить')), 'result')[0].props['data-state'], 'partial');
});

test('reject duplicate targets, mismatched addresses and inconsistent availability ratios', async (t) => {
  const data = response();
  data.probes.latencylab.state.policy.targets = [target, target];
  const ui = screen(t, data);
  assert.equal(editor(await ui.settle()), undefined);
  data.probes.latencylab.state.policy.targets = [target, { ...target, port: 444, address: 'other.example' }];
  assert.equal(editor(await ui.tick()), undefined);
  data.probes.latencylab.state.policy.targets = [target];
  for (const kind of ['latencylab', 'iwtsy']) {
    const readings = data.probes[kind].state.readings;
    readings['a:443'] = { ...sample, status: 'ok', ok: 0 };
    assert.equal(area(editor(await ui.tick(), kind), 'result')[0].props['data-state'], 'invalid_reply');
    readings['a:443'] = { ...sample, status: 'ok', ok: 4, total: 5 };
    assert.equal(
      area(editor(await ui.tick(), kind), 'result')[0].props['data-state'],
      kind === 'iwtsy' ? 'ok' : 'invalid_reply',
    );
    readings['a:443'] = { ...sample, status: 'paused', next: undefined };
    assert.doesNotMatch(text(area(editor(await ui.tick(), kind), 'result')[0]), /В очереди/);
  }
});

test('wall clock adjustments never lock editors with fresh server samples', async (t) => {
  let ms = 100,
    wall = 100;
  t.mock.method(performance, 'now', () => ms);
  t.mock.method(Date, 'now', () => wall);
  const ui = screen(t);
  change(input(editor(await ui.settle()), 'Интервал, мин'), '55');
  for (const delta of [20, 40, 60, 80, 100, 120]) {
    ms = delta * 1000 + 100;
    wall = ms + (delta === 20 ? 3600000 : 0);
    ui.loader.get = () => ({ ...response(), now: now + delta });
    const panel = editor(await ui.tick());
    assert.equal(area(panel, 'result')[0].props['data-state'], 'partial');
    assert.equal(button(panel, 'Сохранить').props.disabled, false);
  }
});

test('a provider cannot confirm a running schedule without its required key, consent and targets', async (t) => {
  const ui = screen(t);
  const completed = editor(await ui.settle());
  change(input(completed, 'Интервал, мин'), '65');
  ui.loader.patch = (req) => {
    const data = response();
    const item = data.probes.latencylab;
    item.key_set = false;
    item.state.revision = 'r2';
    item.state.policy = req.policy;
    return data;
  };
  const page = await ui.click('Сохранить', editor(ui.render()));
  assert.deepEqual(
    ui.calls.map((c) => c[0]),
    ['GET', 'PATCH', 'GET'],
  );
  assert.equal(page.props['data-settings-dirty'], true);
  assert.match(text(editor(page)), /Сохранение не подтверждено/);
  assert.equal(input(editor(page), 'Интервал, мин').props.value, 65);
  for (const kind of ['latencylab', 'iwtsy']) {
    for (const disabled of [{ consent: false }, { targets: [] }]) {
      const data = response();
      Object.assign(data.probes[kind].state.policy, disabled);
      ui.loader.get = () => data;
      const invalid = await ui.tick();
      assert.equal(invalid.props['data-settings-dirty'], true);
      assert.equal(button(editor(invalid), 'Сохранить').props.disabled, true);
    }
  }
});
