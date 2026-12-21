'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { pollVisible } = require('../components/new/operations/poll.cjs');
const { validChats } = require('../components/new/operations/telegram.cjs');
const source = fs.readFileSync(require.resolve('../components/new/operations/telegram.cjs'), 'utf8');
const path = '/api/v1/notifications/telegram';
const stamp = (sec) => new Date(Date.UTC(2026, 11, 20, 10, 0, sec)).toISOString();
const token = '100:fixture_only';
const recipients = [{ chat: '-10000001', topic: '13' }];
const routes = { enabled: true, health: true, abuse: true, latencylab: false, iwtsy: true };
const watch = { at: stamp(0), fresh: true, applied: true, state: 'configured', abuse: true, probes: true };
const view = (overrides) => ({
  project: 'p',
  revision: 'v1',
  can_manage: true,
  configured: true,
  count: 1,
  now: stamp(0),
  username: 'example_bot',
  verified: stamp(-60),
  recipients,
  watch,
  routes,
  sources: { health: true, abuse: true, latencylab: false, iwtsy: true },
  attempts: [{ recipient: 1, test: false, result: 'ok', at: stamp(0) }],
  ...overrides,
});
const error = (status, message = 'private details') => Object.assign(Error(message), { status });
const h = (tag, props, ...children) => ({
  tag,
  ...props,
  children: children.flat().filter((c) => c != null && c !== false),
});
const all = (tree) => (tree?.tag ? [tree, ...tree.children.flatMap(all), ...all(tree.footer)] : []);
const text = (tree) => (tree?.tag ? tree.children.map(text).join('') : String(tree));

function screen(options = {}) {
  const calls = [],
    timers = new Map(),
    hooks = [],
    effects = new Map();
  const page = new EventTarget();
  let time = 0,
    index,
    tree,
    changed;
  const password = { value: '' };
  class Clock extends Date {
    static now() {
      return Date.parse(stamp(0)) + time;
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
    () => ({ pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) }),
    Clock,
    page,
    clock.setTimeout,
    clock.clearTimeout,
    { now: () => time },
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
      kind: !body ? 'get' : url === path ? 'patch' : url.slice(path.length + 1),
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
    api: { get: (url, opts) => request(url, undefined, opts), patch: request, post: request },
    project: 'p',
    Button: 'button',
    StatusLabel: 'badge',
    Modal: 'dialog',
    Input: 'input',
    Field: 'field',
    canViewNodes: true,
    canViewAbuse: true,
    lang: 'ru',
    ...options,
  };
  function render() {
    do {
      index = 0;
      changed = false;
      tree = shared.exports.TelegramForm(props);
      for (const field of all(tree).filter((el) => el.ref)) field.ref.current = password;
    } while (changed);
  }
  render();
  const button = (name) =>
    all(tree).find((el) => el.tag === 'button' && (text(el) === name || el['aria-label'] === name));
  const fields = () => all(tree).filter((el) => el.tag === 'input');
  return {
    calls,
    button,
    fields,
    password,
    dirty: () => !!tree['data-settings-dirty'],
    result: () =>
      all(tree)
        .filter((el) => el['data-result'])
        .map((el) => el['data-result']),
    recipient: () => all(tree).find((el) => el['data-recipient'] === 1),
    filter: (value) => {
      all(tree)
        .find((el) => el.className === 'tg-history-filter')
        .onChange({ target: { value } });
      render();
    },
    switchProject: (project) => {
      props.project = project;
      render();
    },
    text: () => text(tree),
    snapshot: () => JSON.stringify(tree, (k, v) => (k === 'ref' ? undefined : v)),
    mode: () => tree['data-telegram'],
    summary: () => all(tree).find((el) => el.className === 'tg-card tg-summary')?.['data-state'],
    source: (key) => all(tree).find((el) => el['data-source'] === key)?.['data-state'],
    modal: () => all(tree).find((el) => el.tag === 'dialog'),
    links: () =>
      all(tree)
        .filter((el) => el.tag === 'a')
        .map((el) => el.href),
    requests: (kind) => calls.filter((c) => c.kind === kind),
    click(label) {
      const action = button(label);
      assert.equal(action?.disabled, false, label);
      action.onClick();
      render();
    },
    enter(label, value) {
      const el = fields().find((n) => n['aria-label'] === label);
      assert.equal(el?.disabled, false, label);
      if (el.type === 'password') password.value = value;
      el.onChange({ target: { value } });
      render();
    },
    advance(seconds, frozen = false) {
      time += seconds * 1000;
      if (frozen) return;
      for (const [fn, due] of [...timers]) if (time >= due && timers.delete(fn)) fn();
      render();
    },
    visible(value) {
      page.hidden = !value;
      page.dispatchEvent(new Event('visibilitychange'));
      render();
    },
    async answer(data, call = calls.at(-1)) {
      if (data instanceof Error) call.reject(data);
      else call.resolve(data);
      await new Promise(setImmediate);
      render();
    },
    stop() {
      for (const effect of effects.values()) effect.stop?.();
      assert.equal(timers.size, 0);
    },
  };
}

test('recipient validation matches Core integer formats and max five unique pairs', () => {
  const r = (chat, topic = '') => ({ chat, topic });
  assert.equal(validChats([]), true);
  assert.equal(validChats([r('-1234567890123456', '2147483647'), r('1'), r('1', '2')]), true);
  for (const list of [
    null,
    {},
    [null],
    [r(1)],
    [r('1', 42)],
    [r('0')],
    [r('-0')],
    [r('01')],
    [r('1', '0')],
    [r('1', '01')],
    [r('1', '2147483648')],
    [r('1'), r('1')],
    [r('12345678901234567')],
    Array.from({ length: 6 }, (_, i) => r(String(i + 1))),
  ])
    assert.equal(validChats(list), false);
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const save = ru ? 'Сохранить' : 'Save';
  const tokenLabel = ru ? 'Токен бота' : 'Bot token';
  const verify = ru ? 'Проверить подключение' : 'Check connection';
  const send = ru ? 'Отправить тест' : 'Send test';
  const disconnect = ru ? 'Отключить бота' : 'Disconnect bot';
  test(lang + ': no credential in rendered markup, errors, or polling updates', async () => {
    const ui = screen({ lang });
    assert.equal(ui.mode(), 'loading');
    assert.deepEqual(ui.calls[0].options, { timeout: 15000 });
    await ui.answer(
      view({ token, username: token, attempts: [{ result: token, recipient: token, at: token }] }),
    );
    ui.enter(tokenLabel, token);
    assert.equal(ui.fields()[0].type, 'password');
    assert.equal(ui.fields()[0].value, undefined);
    assert.ok(!ui.snapshot().includes(token));
    ui.click(verify);
    assert.equal(ui.calls.at(-1).url, path + '/verify');
    assert.deepEqual(ui.calls.at(-1).body, { project: 'p', revision: 'v1', recipients, token });
    assert.deepEqual(ui.calls.at(-1).options, { timeout: 25000 });
    await ui.answer(error(422, 'private ' + token));
    assert.ok(!ui.snapshot().includes(token));
    ui.advance(20);
    assert.equal(ui.calls.at(-1).body, undefined);
    await ui.answer(view());
    assert.equal(ui.mode(), 'draft');
    ui.click(verify);
    await ui.answer({ username: token });
    assert.ok(!ui.snapshot().includes(token));
    ui.click(verify);
    await ui.answer({ username: 'test_bot' });
    assert.match(ui.text(), ru ? /без отправки сообщений/ : /without sending messages/);
    assert.equal(ui.requests('test').length, 0);
    ui.click(save);
    assert.deepEqual(ui.calls.at(-1).body, { project: 'p', revision: 'v1', recipients, routes, token });
    await ui.answer(view({ revision: 'v2', username: 'test_bot', watch: { ...watch, applied: false } }));
    assert.equal(ui.summary(), 'pending');
    assert.equal(ui.mode(), 'ready');
    assert.equal(ui.password.value, '');
    ui.stop();
  });

  test(
    lang + ': saved status stays separate from edits and tests only address saved recipients',
    async () => {
      const ui = screen({ lang });
      await ui.answer(view({ watch: { ...watch, probes: false } }));
      assert.equal(ui.summary(), 'partial');
      assert.equal(ui.source('iwtsy'), 'adapter');
      assert.equal(ui.source('latencylab'), 'disabled');
      ui.click('IWTSY');
      assert.equal(ui.source('iwtsy'), 'adapter');
      assert.equal(ui.button(send).disabled, true);
      assert.equal(ui.button(disconnect).disabled, true);
      ui.click('IWTSY');
      assert.equal(ui.mode(), 'ready');
      const old = ui.button(send);
      ui.click(send);
      old.onClick();
      assert.equal(ui.requests('test').length, 1);
      assert.deepEqual(ui.calls.at(-1).body, { project: 'p', revision: 'v1', index: 0 });
      assert.equal(ui.calls.at(-1).url, path + '/test');
      await ui.answer({ ok: true });
      assert.match(ui.text(), ru ? /Тест доставлен/ : /Test delivered/);
      assert.equal(ui.button(send).disabled, true);
      await ui.answer(view());
      ui.advance(10);
      assert.equal(ui.button(send).disabled, false);
      ui.stop();
    },
  );

  test(lang + ': removing the bot needs current confirmation and explicit empty recipients', async () => {
    const ui = screen({ lang });
    await ui.answer(view());
    ui.click(disconnect);
    assert.ok(ui.modal());
    ui.click(ru ? 'Отмена' : 'Cancel');
    assert.equal(ui.requests('patch').length, 0);
    ui.click(disconnect);
    ui.advance(20);
    await ui.answer(view({ revision: 'v2' }));
    assert.equal(ui.modal(), undefined);
    ui.click(disconnect);
    ui.click(ru ? 'Отключить' : 'Disconnect');
    assert.deepEqual(ui.calls.at(-1).body, {
      project: 'p',
      revision: 'v2',
      remove: true,
      recipients: [],
      routes: { ...routes, enabled: false },
    });
    await ui.answer(
      view({
        revision: 'v3',
        configured: false,
        count: 0,
        recipients: [],
        routes: { ...routes, enabled: false },
      }),
    );
    assert.equal(ui.summary(), 'disconnected');
    assert.equal(ui.button(disconnect), undefined);
    ui.stop();
  });

  test(
    lang + ': revoked management removes privileged details and controls even if a reply includes extras',
    async () => {
      const ui = screen({ lang, canViewNodes: false, canViewAbuse: false });
      await ui.answer(view());
      ui.enter(tokenLabel, token);
      ui.advance(20);
      await ui.answer(view({ can_manage: false }));
      assert.equal(ui.mode(), 'readonly');
      assert.deepEqual(ui.links(), ['/new/settings?tab=health']);
      assert.equal(ui.password.value, '');
      assert.equal(ui.fields().length, 0);
      assert.equal(ui.button(save), undefined);
      assert.equal(ui.button('IWTSY').disabled, true);
      assert.doesNotMatch(ui.snapshot(), /example_bot|-10000001|data-result/);
      ui.advance(20);
      await ui.answer(error(403));
      assert.equal(ui.mode(), 'denied');
      assert.equal(ui.summary(), undefined);
      ui.stop();
    },
  );
}

test('invalid input blocks saving, duplicate pairs and length mistakes never change the request', async () => {
  const ui = screen();
  await ui.answer(view({ configured: false, recipients: [], count: 0 }));
  ui.enter('Токен бота', 'wrong');
  ui.click('Добавить чат');
  ui.enter('ID чата №1', '012');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.enter('ID чата №1', '-100');
  ui.enter('ID темы №1', '2');
  ui.enter('Токен бота', token);
  assert.equal(ui.button('Сохранить').disabled, false);
  ui.click('Добавить чат');
  ui.enter('ID чата №2', '-100');
  ui.enter('ID темы №2', '2');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.enter('ID темы №2', '2147483647');
  assert.equal(ui.button('Сохранить').disabled, false);
  ui.enter('ID чата №2', token);
  assert.ok(!ui.snapshot().includes(token));
  ui.click('Сбросить');
  assert.equal(ui.password.value, '');
  assert.equal(ui.requests('patch').length, 0);
  ui.stop();
});

test('stale or foreign project replies cannot accept a pending edit', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.enter('Токен бота', token);
  ui.advance(20);
  await ui.answer(error(503));
  assert.equal(ui.mode(), 'stale');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.click('Обновить');
  await ui.answer(view({ revision: 'v2' }));
  assert.equal(ui.mode(), 'conflict');
  assert.equal(ui.password.value, '');
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.click('Сбросить');
  ui.click('Обновить');
  await ui.answer(view({ project: 'other' }));
  assert.equal(ui.mode(), 'denied');
  assert.doesNotMatch(ui.snapshot(), /example_bot|-10000001/);
  ui.stop();
});

test('a late GET cannot replace the saved version', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.click('Health');
  ui.advance(20);
  const old = ui.calls.at(-1);
  ui.click('Сохранить');
  assert.equal(ui.calls.at(-1).body.token, '');
  await ui.answer(view({ revision: 'v2', routes: { ...routes, health: false } }));
  await ui.answer(view(), old);
  assert.equal(ui.source('health'), 'disabled');
  assert.equal(ui.mode(), 'ready');
  ui.stop();
});

test('lost PATCH response forces a separate read, never automatically resends a credential', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.enter('Токен бота', token);
  ui.click('Сохранить');
  await ui.answer(new DOMException('timeout', 'TimeoutError'));
  assert.equal(ui.password.value, '');
  assert.equal(ui.mode(), 'stale');
  assert.equal(ui.calls.at(-1).kind, 'get');
  await ui.answer(view());
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.enter('Токен бота', token);
  ui.click('Сохранить');
  await ui.answer(error(409));
  await ui.answer(view({ revision: 'v2' }));
  assert.equal(ui.mode(), 'conflict');
  assert.equal(ui.requests('patch').length, 2);
  assert.equal(ui.password.value, '');
  ui.stop();
});

test('the same Watch report expires during a stalled refresh and resumes with a new sample', async () => {
  for (const now of [undefined, stamp(0)]) {
    const ui = screen();
    await ui.answer(view({ now }));
    ui.advance(20);
    await ui.answer(view({ now }));
    ui.advance(20);
    ui.visible(false);
    ui.advance(90, true);
    ui.visible(true);
    assert.equal(ui.summary(), 'stale');
    assert.equal(ui.requests('get').length, 3);
    await ui.answer(view({ now: stamp(130), watch: { ...watch, at: stamp(130) } }));
    assert.equal(ui.summary(), 'ready');
    ui.stop();
  }
});

test('missing installation, scope and key are distinct from invalid and unauthorized responses', async () => {
  for (const missing of ['installed', 'scoped', 'key_ready']) {
    const ui = screen();
    await ui.answer({ installed: true, scoped: true, key_ready: true, [missing]: false });
    assert.equal(ui.mode(), 'unavailable');
    assert.equal(ui.button('Сохранить'), undefined);
    ui.stop();
  }
  for (const reply of [{}, view({ count: 3 }), view({ recipients: null }), error(401)]) {
    const ui = screen();
    await ui.answer(reply);
    assert.equal(ui.mode(), reply.status === 401 ? 'denied' : 'error');
    ui.stop();
  }
});

test('subscription readiness depends on the saved schedule, Watch health and individual adapters', async () => {
  for (const [changes, summary] of [
    [{ routes: { ...routes, enabled: false } }, 'off'],
    [{ routes: { enabled: true, health: false, abuse: false, latencylab: false, iwtsy: false } }, 'none'],
    [{ sources: { ...view().sources, health: false } }, 'paused'],
    [{ watch: { ...watch, fresh: false } }, 'stale'],
    [{ watch: { ...watch, at: stamp(61) } }, 'stale'],
    [{ watch: { ...watch, state: 'retry' } }, 'retry'],
    [{ watch: { ...watch, state: 'unknown' } }, 'unconfirmed'],
    [{ watch: { ...watch, applied: false } }, 'pending'],
    [{ watch: { ...watch, abuse: false } }, 'partial'],
    [{ sources: { ...view().sources, iwtsy: false } }, 'partial'],
    [{ watch: null }, 'missing'],
    [{ count: 0, recipients: [] }, 'empty'],
  ]) {
    const ui = screen();
    await ui.answer(view(changes));
    assert.equal(ui.summary(), summary);
    ui.stop();
  }
});

test('a lost test response requests delivery history exactly once and never resends', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.click('Отправить тест');
  await ui.answer(new TypeError('fetch failed'));
  assert.match(ui.text(), /Доставка теста не подтверждена/);
  assert.equal(ui.calls.at(-1).kind, 'get');
  await ui.answer(view());
  ui.advance(30);
  assert.equal(ui.requests('test').length, 1);
  assert.equal(ui.requests('patch').length, 0);
  ui.stop();
});

test('failed actions cannot disclose details or leave a token after access is denied', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.enter('Токен бота', token);
  ui.click('Проверить подключение');
  await ui.answer(error(422, 'invalid_token'));
  assert.match(ui.text(), /Telegram отклонил токен/);
  ui.click('Сохранить');
  await ui.answer(error(403, token));
  assert.equal(ui.mode(), 'denied');
  assert.equal(ui.password.value, '');
  assert.equal(ui.fields().length, 0);
  assert.ok(!ui.snapshot().includes(token));
  ui.stop();
});

test('older or repeated server snapshots cannot restore access after management was revoked', async () => {
  const ui = screen();
  await ui.answer(view({ now: stamp(12), can_manage: false }));
  for (const now of [stamp(0), stamp(12), undefined]) {
    ui.advance(20);
    await ui.answer(view({ now }));
    assert.equal(ui.mode(), 'readonly');
    assert.doesNotMatch(ui.snapshot(), /example_bot|-10000001|data-result/);
    assert.equal(ui.button('Сохранить'), undefined);
  }
  ui.advance(20);
  await ui.answer(view({ now: stamp(92) }));
  assert.equal(ui.mode(), 'ready');
  ui.stop();
});

test('a concurrent GET revokes controls immediately during verification, even if the POST times out', async () => {
  for (const response of [
    error(503),
    new DOMException('timeout', 'TimeoutError'),
    { username: 'other_bot' },
  ]) {
    const ui = screen();
    await ui.answer(view());
    ui.enter('Токен бота', token);
    ui.advance(20);
    const poll = ui.calls.at(-1);
    ui.click('Проверить подключение');
    const verify = ui.calls.at(-1);
    await ui.answer(view({ now: stamp(20), can_manage: false }), poll);
    assert.equal(ui.mode(), 'readonly');
    assert.equal(ui.password.value, '');
    assert.equal(ui.fields().length, 0);
    await ui.answer(response, verify);
    assert.equal(ui.mode(), 'readonly');
    assert.doesNotMatch(ui.snapshot(), /example_bot|other_bot|-10000001|data-result/);
    assert.equal(ui.requests('verify').length, 1);
    ui.stop();
  }
});

test('delayed denial supersedes a save or its retry GET without reviving privileged data', async () => {
  for (const result of [error(401), error(403), view({ can_manage: false, now: stamp(21) })]) {
    const ui = screen();
    await ui.answer(view());
    ui.click('Health');
    ui.advance(20);
    const poll = ui.calls.at(-1);
    ui.click('Сохранить');
    await ui.answer(new DOMException('timeout', 'TimeoutError'));
    const retry = ui.calls.at(-1);
    await ui.answer(result, poll);
    await ui.answer(view({ now: stamp(2) }), retry);
    assert.equal(ui.mode(), result.status ? 'denied' : 'readonly');
    assert.equal(ui.fields().length, 0);
    assert.equal(ui.requests('patch').length, 1);
    ui.stop();
  }
});

test('discard unsafe pasted values and block sends to the previous recipient until corrected', async () => {
  const ui = screen();
  await ui.answer(view());
  assert.equal(ui.dirty(), false);
  for (const label of ['ID чата №1', 'ID темы №1']) {
    ui.enter(label, token);
    assert.equal(ui.dirty(), true);
    assert.equal(ui.recipient()['data-valid'], false);
    assert.doesNotMatch(ui.snapshot(), /fixture_only/);
    for (const action of ['Сохранить', 'Проверить подключение', 'Отправить тест'])
      assert.equal(ui.button(action).disabled, true, action);
    if (label === 'ID темы №1') {
      ui.click('Без темы');
      assert.equal(ui.recipient()['data-valid'], true);
    }
    ui.click('Сбросить');
    assert.equal(ui.dirty(), false);
    assert.equal(ui.recipient()['data-valid'], true);
  }
  assert.equal(ui.calls.length, 1);
  ui.stop();
});

test('project switch while saving clears the edit, ignores late writes, and respects the new write lock', async () => {
  const ui = screen();
  await ui.answer(view({ now: stamp(80) }));
  ui.enter('ID чата №1', '-70007');
  ui.enter('Токен бота', token);
  ui.click('Сохранить');
  const old = ui.calls.at(-1);
  ui.switchProject('q');
  assert.equal(ui.mode(), 'loading');
  assert.equal(ui.calls.at(-1).kind, 'get');
  const next = view({ project: 'q', username: 'next_bot', recipients: [{ chat: '-90000', topic: '' }] });
  await ui.answer(next);
  assert.equal(ui.mode(), 'ready');
  assert.equal(ui.password.value, '');
  assert.equal(ui.dirty(), false);
  assert.doesNotMatch(ui.snapshot(), /example_bot|-70007/);
  ui.click('Health');
  ui.click('Сохранить');
  const current = ui.calls.at(-1);
  assert.equal(current.body.project, 'q');
  await ui.answer(error(403), old);
  assert.equal(ui.mode(), 'busy');
  assert.equal(ui.button('IWTSY').disabled, true);
  await ui.answer({ ...next, revision: 'v2', routes: current.body.routes }, current);
  assert.equal(ui.mode(), 'ready');
  assert.equal(ui.dirty(), false);
  assert.equal(ui.requests('patch').length, 2);
  ui.stop();
});

test('an incomplete poll locks the draft until recovery, whereas explicit revocation discards it immediately', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.enter('ID чата №1', '-70007');
  ui.enter('Токен бота', token);
  ui.advance(20);
  await ui.answer(view({ recipients: null }));
  assert.equal(ui.dirty(), true);
  assert.equal(ui.password.value, '');
  assert.equal(ui.mode(), 'stale');
  ui.click('Обновить');
  await ui.answer(view({ now: stamp(21) }));
  assert.equal(ui.mode(), 'draft');
  assert.match(ui.snapshot(), /-70007/);
  assert.equal(ui.button('Сохранить').disabled, true);
  ui.enter('Токен бота', token);
  ui.click('Сохранить');
  await ui.answer({ can_manage: false, project: 'p' });
  assert.equal(ui.mode(), 'denied');
  assert.equal(ui.dirty(), false);
  assert.doesNotMatch(ui.snapshot(), /example_bot|-70007/);
  assert.equal(ui.password.value, '');
  ui.switchProject('q');
  assert.equal(ui.calls.at(-1).kind, 'get');
  await ui.answer(view({ project: 'q' }));
  assert.equal(ui.mode(), 'ready');
  ui.stop();
});

test('a late sample with a slightly newer server timestamp cannot revive a stale Watch report', async () => {
  const ui = screen();
  await ui.answer(view());
  ui.visible(false);
  ui.advance(150, true);
  ui.visible(true);
  assert.equal(ui.summary(), 'stale');
  await ui.answer(view({ now: stamp(1) }));
  assert.equal(ui.summary(), 'stale');
  ui.click('Обновить');
  await ui.answer(view({ now: stamp(151), watch: { ...watch, at: stamp(150) } }));
  assert.equal(ui.summary(), 'ready');
  ui.stop();
});

for (const lang of ['ru', 'en'])
  test(lang + ' · delivery filters are local and never alter plan or cooldown', async () => {
    const ui = screen({ lang });
    const send = lang === 'ru' ? 'Отправить тест' : 'Send test';
    const attempts = [
      { at: stamp(-1), recipient: 1, test: false, result: 'ok' },
      { at: stamp(-4), recipient: 1, test: true, result: 'chat_rejected' },
      { at: stamp(-10), recipient: 1, test: true, result: 'ok' },
    ];
    await ui.answer(view({ attempts }));
    assert.equal(ui.button(send).disabled, true);
    ui.filter('issues');
    assert.deepEqual(ui.result(), ['chat_rejected']);
    ui.filter('test');
    assert.deepEqual(ui.result(), ['chat_rejected', 'ok']);
    ui.filter('watch');
    assert.deepEqual(ui.result(), ['ok']);
    assert.equal(ui.dirty(), false);
    ui.advance(6);
    assert.equal(ui.button(send).disabled, false);
    ui.click('Health');
    ui.filter('all');
    assert.equal(ui.dirty(), true);
    assert.match(ui.snapshot(), /tg-plan/);
    assert.equal(ui.button(send).disabled, true);
    ui.click('Health');
    assert.equal(ui.dirty(), false);
    assert.doesNotMatch(ui.snapshot(), /tg-plan/);
    assert.equal(ui.calls.length, 1);
    ui.stop();
  });
