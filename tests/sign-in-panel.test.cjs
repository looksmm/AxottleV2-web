const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const path = '../components/new/workspace/';
const source = fs.readFileSync(require.resolve(path + 'sign-in.tsx'), 'utf8');
const body = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;
const panel = new Function(
  'require',
  'exports',
  'location',
  'history',
  'document',
  'setInterval',
  'clearInterval',
  'FormData',
  body,
);
const provider = {
  enabled: true,
  configured: true,
  client_id: '12345',
  can_manage: true,
  linked: false,
  callback: 'https://panel.example.test/api/v1/workspace/telegram/callback',
};
const account = {
  id: 'a',
  permissions: ['global.admin'],
  status: 'active',
  has_password: true,
  totp_enabled: false,
};
const key = 'local-key-fixture';
class Failure extends Error {
  constructor(status) {
    super('fixture-private');
    this.status = status;
  }
}
const jsx = (type, props, key) => ({ type, props, key });
const tick = () => new Promise(setImmediate);

// Minimal renderer for the methods panel. Inputs, network replies, history
// and redirects are all in memory. Focus and layout are covered in Chromium.
async function screen({ lang = 'ru', query = '', me = account, settings = provider } = {}) {
  let index,
    slots = [],
    tree,
    items,
    previous,
    effects;
  const hooks = {
    useState(initial) {
      const i = index++;
      const current = slots;
      if (!(i in current)) current[i] = initial;
      return [
        current[i],
        (value) => {
          current[i] = value;
        },
      ];
    },
    useRef(initial) {
      return (slots[index++] ??= { current: initial });
    },
    useEffect(effect, deps) {
      const i = index++,
        prior = slots[i];
      if (prior && prior.deps.every((v, n) => Object.is(v, deps[n]))) return;
      effects.push(() => {
        prior?.cleanup?.();
        slots[i] = { deps, cleanup: effect() };
      });
    },
  };
  const writes = [],
    redirects = [],
    handlers = {},
    api = {},
    listeners = new Map();
  const state = { settings: { ...settings }, me: { ...me }, session: { ...me } };
  const location = {
    href: 'https://panel.example.test/new/settings' + query,
    assign: (url) => redirects.push(url),
  };
  const document = {
    hidden: false,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  const modules = {
    react: hooks,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': new Proxy({}, { get: () => 'svg' }),
    '@/lib/api': {
      APIError: Failure,
      request: async (endpoint, options) => {
        assert.equal(options.project, '');
        assert.ok(options.signal instanceof AbortSignal);
        if (options.method === 'POST') {
          writes.push({ endpoint, body: options.body });
          return handlers.write?.(options.body);
        }
        const field = endpoint === 'auth/me' ? 'me' : 'settings';
        return handlers[field] ? handlers[field]() : { ...state[field] };
      },
    },
    '@/lib/state': {
      useText: () => (ru, en) => (lang === 'en' ? en : ru),
      useSession: () => ({ me: state.session, can: () => true }),
    },
    '../section-intro': { SectionIntro: 'header' },
    '../button': { Button: 'button' },
    '../input': { FormField: 'label', Input: 'input' },
    '../dialog': { Dialog: 'dialog' },
    '../state': { InlineLoader: 'loader' },
    '../operations/access.cjs': require('../components/new/operations/access.cjs'),
    './sign-in-model': require(path + 'sign-in-model.ts'),
    './sign-in.module.css': { default: {} },
  };
  panel(
    (name) => modules[name],
    api,
    location,
    {
      replaceState: (_, __, url) => {
        location.href = url.href;
      },
    },
    document,
    () => 0,
    () => {},
    class {
      constructor(form) {
        this.values = { ...form };
      }
      get(key) {
        return this.values[key];
      }
    },
  );
  function visit(item) {
    if (Array.isArray(item)) return item.forEach(visit);
    if (!item?.props) return;
    if (typeof item.type === 'function') {
      if (item.type.name !== 'Address') visit(item.type(item.props));
      return;
    }
    items.push(item);
    visit(item.props.children);
    visit(item.props.actions);
  }
  function render() {
    tree = api.SignInPanel();
    if (previous !== tree.key) {
      slots.forEach((v) => v?.cleanup?.());
      slots = [];
      previous = tree.key;
    }
    items = [];
    index = 0;
    effects = [];
    visit(tree);
    effects.forEach((run) => run());
  }
  const flush = async () => {
    await tick();
    render();
  };
  const find = (attr, value) =>
    items.find((e) => e.props[attr] !== undefined && (value === undefined || e.props[attr] === value))?.props;
  const button = (label) => items.find((e) => e.type === 'button' && e.props.children === label)?.props;
  function click(label) {
    const target = button(label);
    assert.ok(target && !target.disabled, label);
    target.onClick();
    render();
  }
  function edit(name, value) {
    const input = find('id', 'signin-' + name);
    assert.ok(input && !input.disabled);
    input.onChange({ target: { value } });
    render();
  }
  function submit(totp = '', times = 1) {
    const form = find('data-signin-confirm');
    assert.ok(form);
    let resets = 0;
    for (let i = 0; i < times; i++)
      form.onSubmit({
        preventDefault() {},
        currentTarget: {
          password: 'fixture',
          totp,
          reset() {
            resets++;
          },
        },
      });
    assert.equal(resets, times);
    render();
  }
  render();
  await flush();
  return {
    state,
    handlers,
    writes,
    location,
    redirects,
    find,
    button,
    edit,
    click,
    submit,
    flush,
    render,
    focus: () => listeners.get('visibilitychange')?.(),
    notice: () => find('data-sign-in-notice')?.['data-sign-in-notice'],
  };
}

test('a different client requires a new key and discarding restores the saved settings', async () => {
  const ui = await screen();
  assert.ok(ui.find('data-provider-draft', 'clean'));
  ui.edit('client', '12346');
  assert.equal(ui.find('data-settings-dirty')['data-settings-dirty'], true);
  assert.ok(ui.button('Сохранить настройки').disabled);
  assert.ok(ui.button('Привязать Telegram').disabled);
  assert.equal(ui.button('Отключить вход'), undefined);
  ui.edit('secret', key);
  assert.equal(ui.button('Сохранить настройки').disabled, false);
  ui.click('Сбросить');
  assert.equal(ui.find('id', 'signin-client').value, provider.client_id);
  assert.equal(ui.find('id', 'signin-secret').value, '');
  assert.equal(ui.find('data-settings-dirty')['data-settings-dirty'], false);
});

test('confirmation checks current 2FA and writes once even for a duplicate submit', async () => {
  const ui = await screen({
    lang: 'en',
    me: { ...account, totp_enabled: undefined, auth_methods: { totp: true } },
  });
  ui.edit('client', '112233');
  ui.edit('secret', key);
  ui.click('Save changes');
  assert.ok(ui.find('id', 'signin-code').required);
  ui.submit('123');
  await ui.flush();
  assert.deepEqual(ui.writes, []);
  ui.handlers.write = (body) => {
    ui.state.settings.client_id = body.client_id;
    return { ...ui.state.settings };
  };
  ui.submit('012345', 2);
  await ui.flush();
  assert.deepEqual(ui.writes, [
    {
      endpoint: 'workspace/telegram',
      body: {
        enabled: true,
        client_id: '112233',
        client_secret: key,
        password: 'fixture',
        totp_code: '012345',
      },
    },
  ]);
  assert.equal(ui.notice(), 'saved');
  assert.equal(ui.find('id', 'signin-secret').value, '');
  assert.equal(ui.find('data-signin-confirm'), undefined);
});

test('a new provider state blocks saving a pending edit until it is reviewed', async () => {
  const ui = await screen();
  ui.edit('secret', key);
  ui.click('Сохранить настройки');
  ui.state.settings.client_id = '7777';
  ui.submit();
  await ui.flush();
  assert.ok(ui.find('data-provider-draft', 'conflict'));
  assert.ok(ui.button('Сохранить настройки').disabled);
  assert.equal(ui.notice(), 'changed');
  assert.equal(ui.writes.length, 0);
  ui.click('Сбросить');
  assert.equal(ui.find('id', 'signin-client').value, '7777');
});

test('a different identity or a changed second factor cancels the confirmation', async () => {
  for (const [field, value, reason] of [
    ['id', 'changed', 'account'],
    ['totp_enabled', true, 'changed'],
    ['has_password', false, 'changed'],
  ]) {
    const ui = await screen();
    ui.click('Отключить вход');
    ui.state.me[field] = value;
    ui.submit();
    await ui.flush();
    assert.equal(ui.notice(), reason);
    assert.equal(ui.find('id', 'signin-password'), undefined);
    assert.deepEqual(ui.writes, []);
  }
});

for (const delayed of ['me', 'settings'])
  test(
    'a lost permission immediately removes the key and dialog before the ' + delayed + ' response',
    async () => {
      const ui = await screen();
      ui.edit('secret', key);
      ui.click('Сохранить настройки');
      const pending = Promise.withResolvers();
      ui.handlers[delayed] = () => pending.promise;
      if (delayed === 'me') ui.state.settings.can_manage = false;
      else ui.state.me.permissions = ['settings.manage'];
      ui.submit();
      await ui.flush();
      assert.equal(ui.find('id', 'signin-secret'), undefined);
      assert.equal(ui.find('id', 'signin-password'), undefined);
      pending.resolve(ui.state[delayed]);
      await ui.flush();
      assert.equal(ui.find('data-settings-dirty')['data-settings-dirty'], false);
      assert.ok(ui.find('data-binding', 'unlinked'));
      assert.deepEqual(ui.writes, []);
    },
  );

test('an unverified save or a failed postflight never claims success or repeats the request', async () => {
  for (const kind of ['stale', 'malformed', 'timeout', 'postflightDenied', 'forbidden']) {
    const ui = await screen();
    ui.click('Отключить вход');
    ui.handlers.write = () => {
      if (kind === 'forbidden') throw new Failure(403);
      if (kind === 'malformed') return { enabled: false };
      if (kind === 'timeout' || kind === 'postflightDenied')
        ui.handlers.me = () => {
          throw new Failure(kind === 'timeout' ? 504 : 403);
        };
      return { ...provider, enabled: false };
    };
    ui.submit();
    await ui.flush();
    assert.equal(ui.notice(), kind === 'forbidden' ? 'rejected' : 'unconfirmed');
    assert.equal(ui.find('data-provider-login'), undefined);
    delete ui.handlers.me;
    ui.click('Обновить');
    await ui.flush();
    assert.deepEqual(ui.writes, [
      { endpoint: 'workspace/telegram', body: { enabled: false, password: 'fixture', totp_code: '' } },
    ]);
  }
});

test('personal links work for a non-owner, including unlink while panel sign-in is disabled', async () => {
  const ui = await screen({
    me: { ...account, permissions: ['settings.manage'] },
    settings: { ...provider, enabled: false, linked: true },
  });
  assert.equal(ui.find('data-provider-login'), undefined);
  ui.click('Отвязать Telegram');
  assert.equal(ui.find('id', 'signin-code'), undefined);
  ui.handlers.write = () => {
    ui.state.settings.linked = false;
    return { linked: false };
  };
  ui.submit();
  await ui.flush();
  assert.equal(ui.notice(), 'unlinked');
  assert.deepEqual(ui.writes, [
    { endpoint: 'workspace/telegram/unlink', body: { password: 'fixture', totp_code: '' } },
  ]);
});

test('the callback message is confirmed against the returned account and removed from the URL', async () => {
  for (const linked of [true, false]) {
    const ui = await screen({ query: '?telegram=linked', settings: { ...provider, linked } });
    assert.equal(ui.notice(), linked ? 'linked' : 'linkFailed');
    assert.equal(new URL(ui.location.href).search, '?tab=auth');
  }
});

test('the authorization URL must use the current client, callback and a single state value', async () => {
  const href =
    'https://oauth.telegram.org/auth?' +
    new URLSearchParams({
      response_type: 'code',
      client_id: provider.client_id,
      state: 'fixture',
      redirect_uri: provider.callback,
    });
  for (const url of [
    href,
    href.replace('12345', '4567'),
    href.replace('panel.example', 'other.example'),
    href + '&state=invalid',
  ]) {
    const ui = await screen();
    ui.click('Привязать Telegram');
    ui.handlers.write = () => ({ url });
    ui.submit();
    await ui.flush();
    assert.deepEqual(ui.redirects, url === href ? [url] : []);
    if (url !== href) assert.equal(ui.notice(), 'unconfirmed');
  }
});

test('resuming a hidden tab never preserves a provider key after an access error or changed identity', async () => {
  for (const status of [401, 403, 503]) {
    const ui = await screen();
    ui.edit('secret', key);
    ui.click('Сохранить настройки');
    ui.handlers.me = () => {
      throw new Failure(status);
    };
    ui.focus();
    await ui.flush();
    assert.equal(ui.notice(), status === 503 ? 'unavailable' : 'access');
    assert.equal(ui.find('id', 'signin-secret'), undefined);
    assert.equal(ui.find('data-signin-confirm'), undefined);
    assert.deepEqual(ui.writes, []);
    delete ui.handlers.me;
    ui.click('Обновить');
    await ui.flush();
    assert.equal(ui.find('id', 'signin-secret').value, '');
  }
});

test('a late successful read cannot write settings after a session change', async () => {
  const ui = await screen();
  ui.edit('secret', key);
  ui.click('Сохранить настройки');
  const pending = Promise.withResolvers();
  ui.handlers.me = () => pending.promise;
  ui.submit();
  ui.state.session = ui.state.me = { ...account, id: 'other', permissions: [] };
  delete ui.handlers.me;
  ui.render();
  await ui.flush();
  pending.resolve(account);
  await ui.flush();
  assert.ok(ui.find('data-binding', 'unlinked'));
  assert.equal(ui.find('id', 'signin-secret'), undefined);
  assert.deepEqual(ui.writes, []);
});
