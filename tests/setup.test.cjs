'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const compile = (path) =>
  ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
const code = compile('../app/setup/page.tsx');
const status = {};
new Function('exports', compile('../app/setup/status.ts'))(status);
const open = {
  setup_complete: false,
  admin_created: false,
  has_admin: false,
  needs_setup: true,
  sealed: false,
};
const token = 'Ac3F'.repeat(16);
const pass = ' samplePassword123 ';
const created = { status: 'admin created' };
class APIError extends Error {
  constructor(status) {
    super(token + pass);
    this.status = status;
  }
}
const all = (el) => (Array.isArray(el) ? el.flatMap(all) : el?.props ? [el, ...all(el.props.children)] : []);
const text = (el) =>
  Array.isArray(el)
    ? el.map(text).join('')
    : el?.props
      ? text(el.props.children)
      : typeof el === 'string' || typeof el === 'number'
        ? String(el)
        : '';
const tick = () => new Promise((resolve) => setImmediate(resolve));

function screen(t, language = 'ru') {
  const calls = [],
    locations = [],
    timers = new Map(),
    hooks = [],
    effects = new Map();
  const page = new EventTarget();
  page.location = { replace: (url) => locations.push(url) };
  let index,
    tree,
    dirty,
    stopped = false,
    lang = language;
  const react = {
    useRef(current) {
      return (hooks[index++] ??= { current });
    },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = initial;
      return [
        hooks[i],
        (next) => {
          dirty ||= hooks[i] !== next;
          hooks[i] = next;
        },
      ];
    },
    useEffect(effect, deps) {
      const i = index++,
        last = effects.get(i);
      if (last && last.deps.every((v, j) => v === deps[j])) return;
      last?.stop?.();
      effects.set(i, { deps, stop: effect() });
    },
  };
  const modules = {
    react,
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/app/login/access-scene': { AccessScene: 'scene' },
    '@/components/new/button': { Button: 'button' },
    '@/components/new/input': { Input: 'input' },
    'lucide-react': new Proxy({}, { get: () => 'svg' }),
    '@/lib/state': { useText: () => (r, e) => (lang === 'ru' ? r : e) },
    './status': status,
    './setup.module.css': { default: {} },
    '@/lib/api': {
      APIError,
      request(path, options) {
        const work = Promise.withResolvers();
        calls.push({ path, ...options, ...work });
        options.signal.addEventListener('abort', () => work.reject(options.signal.reason));
        return work.promise;
      },
    },
  };
  const exports = {};
  new Function('require', 'exports', 'window', 'setTimeout', 'clearTimeout', code)(
    (id) => modules[id],
    exports,
    page,
    (fn, delay) => {
      timers.set(fn, delay);
      return fn;
    },
    (id) => timers.delete(id),
  );
  function render() {
    if (stopped) return;
    do {
      index = 0;
      dirty = false;
      tree = exports.default();
      for (const { type, props } of all(tree))
        if (type === 'input' && props.ref) props.ref.current ??= { value: '' };
    } while (dirty);
  }
  function stop() {
    stopped = true;
    for (const effect of effects.values()) effect.stop?.();
    effects.clear();
  }
  t.after(async () => {
    stop();
    await tick();
    assert.equal(timers.size, 0);
  });
  const elements = (type) =>
    all(tree)
      .filter((el) => el.type === type)
      .map((el) => el.props);
  const input = (id) => elements('input').find((props) => props.id === 'setup-' + id);
  const enter = (id, value) => {
    const field = input(id);
    assert.ok(field, id);
    if (id !== 'user') {
      assert.equal(field.type, 'password');
      assert.equal(field.value, undefined);
      assert.equal(field.defaultValue, undefined);
      field.ref.current.value = value;
    }
    field.onChange({ target: { value } });
    render();
  };
  const stage = () => elements('div').find((el) => el['data-setup'])['data-setup'];
  function submit() {
    elements('form')[0].onSubmit({ preventDefault() {} });
    render();
  }
  function review() {
    enter('token', ' ' + token + ' ');
    submit();
    enter('user', '  owner  ');
    submit();
    enter('password', pass);
    enter('repeat', pass);
    submit();
    assert.equal(stage(), 'review');
  }
  const action = () => elements('button').at(-1).onClick;
  function click() {
    action()();
    render();
  }
  render();
  return {
    calls,
    locations,
    elements,
    input,
    enter,
    submit,
    review,
    action,
    click,
    render,
    stage,
    stop,
    back() {
      elements('button')
        .find((el) => ['Назад', 'Back'].includes(el.children))
        .onClick();
      render();
    },
    editUser() {
      elements('button')
        .find((el) => 'data-setup-edit-user' in el)
        .onClick();
      render();
    },
    text: () => text(tree),
    markup: () => JSON.stringify(tree, (k, v) => (k === 'ref' ? undefined : v)),
    language(value) {
      lang = value;
      render();
    },
    async answer(data, call = calls.at(-1)) {
      if (data instanceof Error) call.reject(data);
      else call.resolve(data);
      await tick();
      render();
    },
    async timeout(delay) {
      assert.equal(timers.size, 1);
      const [[expire, ms]] = timers;
      assert.equal(ms, delay);
      expire();
      await tick();
      render();
    },
    leave() {
      page.dispatchEvent(new Event('pagehide'));
    },
    restore() {
      page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      render();
    },
  };
}

test('Engine status and legacy status distinguish closure, existing admin and malformed replies', () => {
  for (const value of [
    null,
    {},
    false,
    { setup_complete: 'false' },
    { ...open, needs_setup: false },
    { ...open, sealed: 'false' },
    { ...open, has_admin: 0 },
  ])
    assert.equal(status.setupStatus(value), 'unknown');
  assert.equal(status.setupStatus(open), 'open');
  assert.equal(status.setupStatus({ setup_complete: false }), 'open');
  assert.equal(status.setupStatus({ ...open, sealed: true }), 'sealed');
  for (const key of ['admin_created', 'has_admin', 'setup_complete'])
    assert.equal(status.setupStatus({ ...open, [key]: true, sealed: true }), 'complete');
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(
    lang + ' · setup is gated, review is explicit and double submission sends one bounded request',
    async (t) => {
      const ui = screen(t, lang);
      assert.equal(ui.stage(), 'loading');
      assert.equal(ui.elements('form').length, 0);
      await ui.answer(open);
      assert.equal(ui.stage(), 'token');
      assert.match(ui.text(), ru ? /Ключ установки/ : /Setup key/);
      ui.review();
      assert.equal(ui.calls.length, 1);
      assert.equal(ui.calls[0].path, 'setup/status');
      assert.equal(ui.calls[0].project, '');
      assert.equal(ui.elements('input').length, 0);
      assert.ok(!ui.markup().includes(pass) && !ui.markup().includes(token));
      assert.match(ui.text(), /owner/);
      assert.match(ui.text(), ru ? /Создать владельца/ : /Create owner/);
      ui.submit();
      assert.equal(ui.calls.length, 1);
      const send = ui.action();
      send();
      send();
      ui.render();
      assert.equal(ui.stage(), 'creating');
      assert.equal(ui.calls.length, 2);
      const req = ui.calls[1];
      assert.equal(req.method, 'POST');
      assert.equal(req.path, 'setup/admin');
      assert.equal(req.project, '');
      assert.equal(req.setupToken, token);
      assert.deepEqual(req.body, { username: 'owner', password: pass });
      await ui.answer(created);
      assert.deepEqual(ui.locations, ['/login/']);
      send();
      assert.equal(ui.calls.length, 2);
    },
  );

  test(
    lang + ' · loss of acknowledgement checks status only, no raw error or repeated credentials',
    async (t) => {
      const ui = screen(t, lang);
      await ui.answer(open);
      ui.review();
      ui.click();
      await ui.timeout(20000);
      assert.equal(ui.stage(), 'checking');
      assert.equal(ui.elements('button').length, 0);
      await ui.answer(new APIError(503));
      assert.equal(ui.stage(), 'unknown');
      assert.match(ui.text(), ru ? /Проверить состояние/ : /Check status/);
      assert.ok(!ui.markup().includes(token) && !ui.markup().includes(pass));
      const retry = ui.action();
      retry();
      retry();
      assert.equal(ui.calls.length, 4);
      await ui.answer({ ...open, has_admin: true });
      assert.deepEqual(ui.locations, ['/login/']);
      for (const call of ui.calls.filter((call) => call.method !== 'POST')) {
        assert.equal(call.path, 'setup/status');
        assert.equal(call.setupToken, undefined);
        assert.equal(call.body, undefined);
      }
      assert.equal(ui.calls.filter((call) => call.method === 'POST').length, 1);
    },
  );
}

test('invalid status and sealed setup never expose creation controls', async (t) => {
  const ui = screen(t);
  await ui.timeout(15000);
  assert.equal(ui.stage(), 'unavailable');
  ui.click();
  await ui.answer({ setup_complete: 'false' });
  assert.equal(ui.elements('form').length, 0);
  ui.click();
  await ui.answer({ ...open, sealed: true });
  assert.equal(ui.stage(), 'sealed');
  assert.equal(ui.elements('input').length, 0);
  assert.equal(ui.locations.length, 0);
  ui.click();
  await ui.answer({ ...open, admin_created: true });
  assert.deepEqual(ui.locations, ['/login/']);
  assert.ok(ui.calls.every((call) => call.path === 'setup/status'));
});

test('step validation uses key format and exact UTF-8 bytes, never normalizing passwords', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  for (const value of ['', token.slice(1), token + 'f', 'z'.repeat(64)]) {
    ui.enter('token', value);
    ui.submit();
    assert.equal(ui.stage(), 'token');
  }
  ui.enter('token', token);
  const field = ui.input('token').ref.current;
  ui.submit();
  assert.equal(field.value, '');
  ui.enter('user', ' ');
  ui.submit();
  assert.equal(ui.stage(), 'username');
  ui.enter('user', 'Ж'.repeat(8400));
  ui.submit();
  assert.equal(ui.stage(), 'username');
  ui.enter('user', 'owner');
  ui.submit();
  ui.enter('password', ' '.repeat(9));
  ui.enter('repeat', ' '.repeat(9));
  ui.submit();
  assert.equal(ui.stage(), 'password');
  assert.match(ui.text(), /кроме пробела/);
  for (const value of ['1234567', 'ю'.repeat(37)]) {
    ui.enter('password', value);
    ui.enter('repeat', value);
    ui.submit();
    assert.match(ui.text(), /8 до 72/);
  }
  ui.enter('password', 'ю'.repeat(36));
  ui.submit();
  assert.match(ui.text(), /не совпадают/);
  ui.enter('repeat', 'ю'.repeat(36));
  ui.language('en');
  assert.equal(ui.input('password').ref.current.value, 'ю'.repeat(36));
  ui.submit();
  assert.equal(ui.stage(), 'review');
  ui.back();
  assert.equal(ui.input('password').ref.current.value, '');
  ui.enter('password', 'ж'.repeat(4));
  ui.enter('repeat', 'ж'.repeat(4));
  ui.submit();
  assert.equal(ui.stage(), 'review');
  assert.equal(ui.calls.length, 1);
});

for (const failure of [403, 409, 429, 400, 503, 200])
  test(failure + ' · verify status before permitting a fresh attempt', async (t) => {
    const ui = screen(t);
    await ui.answer(open);
    ui.review();
    ui.click();
    await ui.answer(failure === 200 ? { status: 'other' } : new APIError(failure));
    assert.equal(ui.calls.at(-1).path, 'setup/status');
    assert.equal(ui.stage(), 'checking');
    assert.equal(ui.locations.length, 0);
    await ui.answer(open);
    assert.equal(ui.stage(), 'token');
    assert.equal(ui.input('token').ref.current.value, '');
    assert.ok(!ui.markup().includes(pass) && !ui.markup().includes(token));
    assert.equal(ui.calls.length, 3);
  });

test('a concurrent owner closes setup after a conflicting write', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  ui.review();
  ui.click();
  await ui.answer(new APIError(409));
  await ui.answer({ ...open, has_admin: true, sealed: true });
  assert.deepEqual(ui.locations, ['/login/']);
  assert.equal(ui.elements('form').length, 0);
});

test('page restoration checks current status and drops incomplete credentials', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  ui.enter('token', token);
  ui.submit();
  ui.enter('user', 'owner');
  ui.submit();
  ui.enter('password', pass);
  const field = ui.input('password').ref.current;
  ui.leave();
  assert.equal(field.value, '');
  ui.restore();
  assert.equal(ui.stage(), 'loading');
  await ui.answer(open);
  assert.equal(ui.stage(), 'token');
  ui.stop();
});

test('closing the page aborts a pending write and suppresses late redirects and requests', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  ui.review();
  ui.click();
  ui.stop();
  assert.ok(ui.calls.at(-1).signal.aborted);
  await ui.answer(created);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.locations.length, 0);
});

for (const language of ['ru', 'en'])
  test(
    language +
      ' · validation feedback never publishes the key or password, direct username edits invalidate prior confirmation',
    async (t) => {
      const ui = screen(t, language);
      const marker = (name) => ui.elements('div').find((el) => Object.hasOwn(el, name))?.[name];
      await ui.answer(open);
      for (const [value, expected] of [
        ['', 'empty'],
        [token.slice(0, 40), 'partial'],
        [token + 'x', 'invalid'],
        [token, 'valid'],
      ]) {
        ui.enter('token', value);
        assert.equal(marker('data-setup-key-state'), expected);
        assert.ok(!ui.markup().includes(token));
      }
      ui.submit();
      ui.enter('user', token);
      ui.submit();
      assert.equal(ui.stage(), 'username');
      assert.ok(!ui.markup().includes(token));
      assert.equal(ui.input('user').value, '');
      ui.enter('user', 'owner');
      ui.submit();
      for (const [value, expected] of [
        ['', 'empty'],
        [' '.repeat(9), 'blank'],
        ['я'.repeat(3), 'short'],
        ['я'.repeat(37), 'long'],
        ['я'.repeat(36), 'valid'],
        [pass, 'valid'],
      ]) {
        ui.enter('password', value);
        assert.equal(marker('data-setup-password-state'), expected);
        assert.ok(!ui.markup().includes(pass));
      }
      ui.enter('repeat', pass + 'x');
      assert.equal(marker('data-setup-match'), 'mismatch');
      ui.enter('repeat', pass);
      assert.equal(marker('data-setup-match'), 'match');
      ui.submit();
      assert.equal(ui.elements('input').length, 0);
      ui.editUser();
      assert.equal(ui.stage(), 'username');
      assert.equal(ui.input('user').value, 'owner');
      ui.enter('user', 'second-owner');
      ui.submit();
      assert.equal(marker('data-setup-match'), 'empty');
      assert.equal(marker('data-setup-password-state'), 'empty');
      assert.equal(ui.input('password').ref.current.value, '');
      assert.equal(ui.input('repeat').ref.current.value, '');
      ui.enter('password', pass);
      ui.enter('repeat', pass);
      ui.submit();
      assert.equal(ui.calls.length, 1);
      ui.click();
      const post = ui.calls.at(-1);
      assert.equal(post.path, 'setup/admin');
      assert.deepEqual(post.body, { username: 'second-owner', password: pass });
      assert.equal(post.setupToken, token);
      await ui.answer(created);
      assert.deepEqual(ui.locations, ['/login/']);
    },
  );

test('malformed success is verified with a separate status read before entering login', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  ui.review();
  ui.click();
  await ui.answer({ ...created, error: 'private-error' });
  assert.equal(ui.stage(), 'checking');
  assert.equal(ui.calls.at(-1).path, 'setup/status');
  assert.equal(ui.locations.length, 0);
  await ui.answer({ setup_complete: true, has_admin: 1 });
  assert.equal(ui.stage(), 'unknown');
  assert.ok(!ui.markup().includes('private-error'));
  ui.click();
  await ui.answer({ ...open, has_admin: true, setup_complete: true, needs_setup: false });
  assert.deepEqual(ui.locations, ['/login/']);
  assert.equal(ui.calls.filter((call) => call.method === 'POST').length, 1);
});

test('an old retry control cannot restart a partly filled form', async (t) => {
  const ui = screen(t);
  await ui.answer({ ...open, error: 'private-error' });
  assert.equal(ui.stage(), 'unavailable');
  const retry = ui.action();
  ui.click();
  await ui.answer(open);
  ui.enter('token', token);
  ui.submit();
  ui.enter('user', 'owner');
  ui.submit();
  ui.enter('password', pass);
  retry();
  ui.render();
  assert.equal(ui.stage(), 'password');
  assert.equal(ui.input('password').ref.current.value, pass);
  assert.equal(ui.calls.length, 2);
});

test('a different key on retry is never carried into the username field from a prior attempt', async (t) => {
  const ui = screen(t);
  await ui.answer(open);
  ui.enter('token', '0'.repeat(64));
  ui.submit();
  ui.enter('user', token);
  ui.submit();
  ui.enter('password', pass);
  ui.enter('repeat', pass);
  ui.submit();
  ui.click();
  await ui.answer(new APIError(403));
  await ui.answer(open);
  ui.enter('token', token);
  ui.submit();
  assert.equal(ui.stage(), 'username');
  assert.equal(ui.input('user').value, '');
  assert.equal(ui.markup().includes(token), false);
  assert.equal(ui.calls.filter((call) => call.method === 'POST').length, 1);
});
