const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

function load(path, imports = {}, signals = AbortSignal) {
  const output = ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const lib = {};
  new Function('require', 'exports', 'AbortSignal', output)((id) => imports[id], lib, signals);
  return lib;
}
const imports = {
  '@/app/setup/status': load('../app/setup/status.ts'),
  '@/components/new/workspace/sign-in-model': load('../components/new/workspace/sign-in-model.ts'),
};
const { loginClient, telegramCallback } = load('../app/login/login-model.ts', imports);
const tick = () => new Promise(setImmediate);
const complete = { setup_complete: true, has_admin: true, sealed: true };
const opened = { setup_complete: false, needs_setup: true, has_admin: false };
const username = 'sample-login',
  password = 'sample-pass',
  code = '012345';
const success = { expires_at: new Date(Date.now() + 3600000).toISOString() };
const path = 'workspace/telegram/';
const fail = (status, code) => () => {
  throw Object.assign(new Error('private-error'), { status, code });
};

function screen(callback = null, handlers = {}, factory = loginClient) {
  const calls = [],
    history = [],
    cleared = [],
    targets = [];
  const replies = {
    'setup/status': complete,
    [path + 'status']: { enabled: true },
    ...handlers,
  };
  const client = factory(
    {
      request: async (route, options) => {
        calls.push({ route, ...options });
        const value = replies[route];
        return typeof value === 'function' ? value() : value;
      },
      publish: (state) => history.push(state),
      clear: (fields) => cleared.push(fields),
      navigate: (url) => targets.push(url),
    },
    callback,
  );
  return {
    ...client,
    calls,
    cleared,
    targets,
    replies,
    state: () => history.at(-1),
    writes: () => calls.filter((c) => c.method !== 'GET').map((c) => [c.route, c.body]),
    async mount(workspace = true) {
      client.configure(workspace);
      await client.check();
      await tick();
    },
    private() {
      for (const value of [password, username, code, 'private-error', 'private-state'])
        assert(!JSON.stringify(history).includes(value));
      for (const call of calls) {
        assert.equal(call.project, '');
        assert(call.signal instanceof AbortSignal);
        if (call.method === 'GET') assert.equal(call.body, undefined);
      }
    },
  };
}

test('open setup redirects once, sealed setup and unreadable status keep credentials out of reach', async () => {
  for (const [status, stage] of [
    [opened, 'leaving'],
    [{ ...opened, sealed: true }, 'sealed'],
    [{}, 'unavailable'],
    [{ setup_complete: 'true' }, 'unavailable'],
    [fail(503), 'unavailable'],
  ]) {
    const ui = screen('finish', { 'setup/status': status });
    await ui.mount();
    assert.equal(ui.state().stage, stage);
    await ui.signIn(username, password, code);
    await ui.begin();
    await ui.telegramCode(code);
    assert.deepEqual(
      ui.calls.map((c) => c.route),
      ['setup/status'],
    );
    assert.deepEqual(ui.targets, stage === 'leaving' ? ['/setup/'] : []);
    ui.private();
  }
});

test('the setup check serializes retries and unlocks password sign-in only after completion', async () => {
  const gate = Promise.withResolvers();
  const ui = screen(null, { 'setup/status': fail(500) });
  await ui.mount(false);
  ui.replies['setup/status'] = () => gate.promise;
  const work = ui.check();
  await ui.check();
  await ui.signIn(username, password, code);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.state().stage, 'checking');
  gate.resolve(complete);
  await work;
  assert.equal(ui.state().stage, 'password');
  assert.equal(ui.state().provider, 'hidden');
  assert.equal(ui.calls.length, 2);
});

test('password sign-in never sends a stale code and locks both methods before the first await', async () => {
  const gate = Promise.withResolvers();
  const ui = screen(null, { 'auth/login': () => gate.promise });
  await ui.mount();
  await ui.signIn(' ', password, '');
  assert.equal(ui.writes().length, 0);
  const work = ui.signIn(username, password, code);
  await ui.signIn(username, password, '');
  await ui.begin();
  ui.back();
  assert.equal(ui.state().busy, 'password');
  gate.resolve(success);
  await work;
  assert.deepEqual(ui.targets, ['/new/']);
  assert.deepEqual(ui.writes(), [['auth/login', { username, password }]]);
  assert.equal(ui.cleared.at(-1), 'all');
  await ui.signIn(username, password, '');
  assert.equal(ui.writes().length, 1);
  ui.private();
});

test('only username is trimmed, preserving significant whitespace in passwords', async () => {
  const ui = screen(null, { 'auth/login': success });
  await ui.mount();
  await ui.signIn('  ' + username + ' ', ' ' + password + ' ', '');
  assert.deepEqual(ui.writes(), [['auth/login', { username, password: ' ' + password + ' ' }]]);
});

test('password challenge validates six digits, supports retry after 401 and never starts Telegram', async () => {
  const ui = screen(null, { 'auth/login': fail(401, 'TOTP_REQUIRED') });
  await ui.mount();
  await ui.signIn(username, password, '');
  assert.equal(ui.state().stage, 'code');
  await ui.begin();
  for (const invalid of ['', '123', '1 2345', '1234567']) await ui.signIn(username, password, invalid);
  assert.equal(ui.writes().length, 1);
  ui.replies['auth/login'] = fail(401);
  await ui.signIn(username, password, code);
  assert.equal(ui.state().issue, 'code');
  assert.equal(ui.cleared.at(-1), 'code');
  assert.deepEqual(ui.writes()[1], ['auth/login', { username, password, totp_code: code }]);
  ui.replies['auth/login'] = success;
  await ui.signIn(username, password, '654321');
  assert.deepEqual(ui.targets, ['/new/']);
  ui.private();
});

test('back clears all fields and permits a fresh sign-in without the old code', async () => {
  const ui = screen(null, { 'auth/login': fail(401, 'TOTP_REQUIRED') });
  await ui.mount();
  await ui.signIn(username, password, '');
  ui.back();
  assert.equal(ui.cleared.at(-1), 'all');
  assert.equal(ui.state().stage, 'password');
  ui.replies['auth/login'] = fail(401);
  await ui.signIn(username, password, code);
  assert.equal(ui.cleared.at(-1), 'password');
  assert.equal(ui.state().issue, 'credentials');
  assert.equal(ui.writes()[1][1].totp_code, undefined);
});

test('unexpected success bodies, rate limits and connection errors cannot mark the user signed in', async () => {
  for (const [reply, issue] of [
    [{}, 'unconfirmed'],
    [{ expires_at: 'invalid' }, 'unconfirmed'],
    [{ expires_at: '2000-01-01T10:00:00Z' }, 'unconfirmed'],
    [fail(403), 'denied'],
    [fail(429), 'limited'],
    [fail(503), 'network'],
    [fail(504), 'unconfirmed'],
    [fail(), 'unconfirmed'],
    [fail(400, 'TOTP_REQUIRED'), 'credentials'],
  ]) {
    const ui = screen(null, { 'auth/login': reply });
    await ui.mount();
    await ui.signIn(username, password, '');
    assert.equal(ui.state().stage, 'password');
    assert.equal(ui.state().issue, issue);
    assert.equal(ui.cleared.at(-1), 'password');
    assert.equal(ui.writes().length, 1);
    assert.deepEqual(ui.targets, []);
    ui.private();
  }
});

test('provider lookup is optional and retriable, and cannot block password login', async () => {
  const ui = screen(null, { [path + 'status']: fail(500), 'auth/login': success });
  await ui.mount();
  assert.equal(ui.state().provider, 'unavailable');
  const gate = Promise.withResolvers();
  ui.replies[path + 'status'] = () => gate.promise;
  const refresh = ui.provider();
  await ui.provider();
  assert.equal(ui.calls.length, 3);
  assert.equal(ui.state().provider, 'checking');
  await ui.signIn(username, password, '');
  gate.resolve({ enabled: true });
  await refresh;
  assert.equal(ui.state().stage, 'leaving');
  assert.equal(ui.state().provider, 'hidden');
  assert.deepEqual(ui.targets, ['/new/']);
  assert(ui.calls[2].signal.aborted);
});

test('only one explicit finish flag can continue Telegram authorization', () => {
  assert.equal(telegramCallback('?telegram=finish'), 'finish');
  assert.equal(telegramCallback('?telegram=finish&telegram=error'), 'error');
  assert.equal(telegramCallback('?telegram=error'), 'error');
  assert.equal(telegramCallback('?telegram=other'), 'error');
  assert.equal(telegramCallback('?foo=bar'), null);
});

test('old provider reads and writes cannot apply after a workspace change', async () => {
  for (const route of ['status', 'login', 'finish']) {
    const gate = Promise.withResolvers();
    const ui = screen(route === 'finish' ? 'finish' : null, { [path + route]: () => gate.promise });
    await ui.mount();
    if (route === 'login') void ui.begin();
    const stale = ui.calls.at(-1);
    ui.configure(false);
    ui.replies[path + 'status'] = { enabled: false };
    ui.configure(true);
    await tick();
    assert.equal(ui.state().provider, 'hidden');
    assert(stale.signal.aborted);
    gate.resolve({ enabled: true, ok: true, url: 'https://oauth.telegram.org/auth?state=test' });
    await tick();
    assert.equal(ui.state().provider, 'hidden');
    assert.equal(ui.state().busy, undefined);
    assert.deepEqual(ui.targets, []);
  }
});

test('Telegram callback waits for workspace support and consumes its ticket only once', async () => {
  const gate = Promise.withResolvers();
  const ui = screen('finish', { [path + 'finish']: () => gate.promise });
  await ui.check();
  assert.equal(ui.state().stage, 'telegram');
  assert.deepEqual(ui.writes(), []);
  ui.configure(true);
  ui.configure(true);
  await ui.telegramCode(code);
  await ui.signIn(username, password, '');
  await ui.begin();
  await ui.check();
  gate.resolve({ ok: true });
  await tick();
  assert.deepEqual(ui.writes(), [[path + 'finish', { totp_code: '' }]]);
  assert.deepEqual(ui.targets, ['/new/']);
  ui.private();
});

test('disabled workspace and error callbacks never submit Telegram finish', async () => {
  for (const [flag, workspace] of [
    ['finish', false],
    ['error', true],
    ['error', false],
  ]) {
    const ui = screen(flag);
    await ui.mount(workspace);
    assert.equal(ui.state().stage, 'password');
    assert.equal(ui.state().issue, 'telegram');
    assert.equal(ui.writes().length, 0);
    if (!workspace) assert.equal(ui.calls.length, 1);
  }
});

test('Telegram challenge is separate from credentials and sends no other fields', async () => {
  const ui = screen('finish', { [path + 'finish']: { totp_required: true } });
  await ui.mount();
  assert.equal(ui.state().stage, 'telegram-code');
  await ui.begin();
  await ui.signIn(username, password, code);
  await ui.telegramCode('bad');
  assert.equal(ui.state().issue, 'code');
  ui.replies[path + 'finish'] = { ok: true };
  const work = ui.telegramCode(code);
  await ui.telegramCode(code);
  ui.back();
  await work;
  assert.deepEqual(ui.writes(), [
    [path + 'finish', { totp_code: '' }],
    [path + 'finish', { totp_code: code }],
  ]);
  assert.deepEqual(ui.targets, ['/new/']);
  ui.private();
});

test('a failed Telegram challenge consumes the ticket and requires a new login', async () => {
  const ui = screen('finish', { [path + 'finish']: { totp_required: true } });
  await ui.mount();
  ui.replies[path + 'finish'] = fail(401);
  await ui.telegramCode(code);
  await ui.telegramCode(code);
  await tick();
  assert.equal(ui.state().stage, 'password');
  assert.equal(ui.state().provider, 'available');
  assert.equal(ui.state().issue, 'telegram');
  assert.equal(ui.writes().length, 2);
  assert.equal(ui.cleared.at(-1), 'all');
  ui.private();
});

test('invalid Telegram completion cannot redirect to the panel', async () => {
  for (const [value, expected = 'unconfirmed'] of [
    [{}],
    [{ ok: 'true' }],
    [{ ok: true, totp_required: true }],
    [{ ok: true, totp_required: 0 }],
    [fail(429), 'limited'],
    [fail(503)],
  ]) {
    const ui = screen('finish', { [path + 'finish']: value });
    await ui.mount();
    assert.equal(ui.state().stage, 'password');
    assert.equal(ui.state().issue, expected);
    assert.deepEqual(ui.targets, []);
  }
});

test('Telegram start clears fields, validates the authorization URL and serializes attempts', async () => {
  const gate = Promise.withResolvers();
  const ui = screen(null, { [path + 'login']: () => gate.promise });
  await ui.mount();
  const work = ui.begin();
  await ui.begin();
  await ui.signIn(username, password, code);
  assert.equal(ui.cleared.at(-1), 'all');
  const url = 'https://oauth.telegram.org/auth?state=private-state';
  gate.resolve({ url });
  await work;
  assert.deepEqual(ui.writes(), [[path + 'login', {}]]);
  assert.deepEqual(ui.targets, [url]);
  ui.private();
  for (const bad of ['https://example.invalid/', 'https://oauth.telegram.org/auth', 'not a URL']) {
    const invalid = screen(null, { [path + 'login']: { url: bad } });
    await invalid.mount();
    await invalid.begin();
    assert.deepEqual(invalid.targets, []);
    assert.equal(invalid.state().issue, 'provider');
  }
});

test('an aborted page ignores late setup, password and Telegram replies', async () => {
  for (const route of ['setup/status', 'auth/login', path + 'finish', path + 'login']) {
    const gate = Promise.withResolvers();
    const ui = screen(route.endsWith('finish') ? 'finish' : null, { [route]: () => gate.promise });
    if (route === 'setup/status') void ui.check();
    else await ui.mount();
    if (route === 'auth/login') void ui.signIn(username, password, '');
    if (route === path + 'login') void ui.begin();
    const before = ui.state();
    ui.dispose();
    assert(ui.calls.at(-1).signal.aborted);
    gate.resolve({ ...complete, ...success, ok: true, url: 'https://oauth.telegram.org/auth?state=test' });
    await tick();
    assert.equal(ui.state(), before);
    assert.deepEqual(ui.targets, []);
    assert.equal(ui.cleared.at(-1), 'all');
  }
});

test('timeout clears the password, leaves login unconfirmed, and does not retry the POST', async () => {
  const deadlines = [];
  const signals = {
    any: AbortSignal.any,
    timeout(ms) {
      assert.equal(ms, 15000);
      const controller = new AbortController();
      deadlines.push(controller);
      return controller.signal;
    },
  };
  const factory = load('../app/login/login-model.ts', imports, signals).loginClient;
  const pending = Promise.withResolvers();
  const ui = screen(null, { 'auth/login': () => pending.promise }, factory);
  await ui.mount(false);
  const work = ui.signIn(username, password, '');
  deadlines.at(-1).abort();
  pending.resolve(success);
  await work;
  assert.equal(ui.state().issue, 'unconfirmed');
  assert.equal(ui.writes().length, 1);
  assert.equal(ui.cleared.at(-1), 'password');
  assert.deepEqual(ui.targets, []);
});

test('conflicting or calendar-invalid session acknowledgements never enable the authenticated panel', async () => {
  for (const data of [
    { ...success, error: 'private-error' },
    { ...success, ok: false },
    { ...success, ok: 'true' },
    { ...success, authenticated: false },
    { ...success, totp_required: 'true' },
    { ...success, success: false },
    { ...success, error_message: 'private-error' },
    { ...success, totp_required: true },
    { expires_at: '2099-02-29T12:00:00Z' },
    { expires_at: '2099-04-31T12:00:00.123456789+03:00' },
    { expires_at: '2099-05-01T24:00:00Z' },
  ]) {
    const ui = screen(null, { 'auth/login': data });
    await ui.mount();
    await ui.signIn(username, password, '');
    assert.equal(ui.state().issue, 'unconfirmed');
    assert.equal(ui.cleared.at(-1), 'password');
    assert.deepEqual(ui.targets, []);
    ui.private();
  }
  const ui = screen(null, { 'auth/login': { expires_at: '2096-02-29T12:00:00.123456789+03:00' } });
  await ui.mount(false);
  await ui.signIn(username, password, '');
  assert.deepEqual(ui.targets, ['/new/']);
});

test('only a complete six-digit authenticator code can be sent, even after a grouped paste', async () => {
  for (const telegram of [false, true]) {
    const route = telegram ? path + 'finish' : 'auth/login';
    const ui = screen(telegram ? 'finish' : null, {
      [route]: telegram ? { totp_required: true } : fail(401, 'TOTP_REQUIRED'),
    });
    await ui.mount();
    if (!telegram) await ui.signIn(username, password, '');
    const verify = (text) => (telegram ? ui.telegramCode(text) : ui.signIn(username, password, text));
    for (const invalid of ['012-3456', '012 3456', '012+345', '012 three', '0123 45']) {
      await verify(invalid);
      assert.equal(ui.state().issue, 'code');
      ui.edited();
      assert.equal(ui.state().issue, undefined);
    }
    assert.equal(ui.writes().length, 1);
    ui.replies[route] = telegram ? { ok: true } : success;
    await verify(telegram ? '012-345' : ' 012 345 ');
    assert.equal(ui.writes().length, 2);
    assert.equal(ui.writes().at(-1)[1].totp_code, '012345');
    assert.deepEqual(ui.targets, ['/new/']);
    ui.private();
  }
});

test('local validation accounts for the complete 16 KiB sign-in payload without trimming password bytes', async () => {
  const ui = screen(null, { 'auth/login': success });
  await ui.mount(false);
  await ui.signIn('Я'.repeat(8192), password, '');
  assert.deepEqual(ui.writes(), []);
  assert.equal(ui.state().issue, 'length');
  assert.equal(ui.cleared.at(-1), 'password');
  await ui.signIn(username, password, '');
  assert.deepEqual(ui.targets, ['/new/']);
  ui.private();
});

test('a late 401 after an expired sign-in must not display a challenge or repeat the POST', async () => {
  const deadlines = [];
  const signals = {
    any: AbortSignal.any,
    timeout() {
      const timer = new AbortController();
      deadlines.push(timer);
      return timer.signal;
    },
  };
  const factory = load('../app/login/login-model.ts', imports, signals).loginClient;
  const gate = Promise.withResolvers();
  const ui = screen(null, { 'auth/login': () => gate.promise }, factory);
  await ui.mount(false);
  const pending = ui.signIn(username, password, '');
  deadlines.at(-1).abort();
  gate.reject(Object.assign(Error('private-error'), { status: 401, code: 'TOTP_REQUIRED' }));
  await pending;
  assert.equal(ui.state().stage, 'password');
  assert.equal(ui.state().issue, 'unconfirmed');
  assert.equal(ui.cleared.at(-1), 'password');
  assert.equal(ui.writes().length, 1);
  ui.private();
});

test('mobile clients without AbortSignal.any still cancel in-flight reads and writes', async () => {
  const factory = load('../app/login/login-model.ts', imports, {}).loginClient;
  const gate = Promise.withResolvers();
  const ui = screen(null, { 'auth/login': () => gate.promise }, factory);
  await ui.mount();
  const pending = ui.signIn(username, password, '');
  assert.equal(ui.state().busy, 'password');
  ui.dispose();
  assert.equal(ui.calls.at(-1).signal.aborted, true);
  gate.resolve(success);
  await pending;
  assert.equal(ui.cleared.at(-1), 'all');
  assert.deepEqual(ui.targets, []);
  ui.private();
});

test('provider errors take precedence over contradictory flags, names and redirect URLs', async () => {
  const ui = screen('finish', { [path + 'finish']: { ok: true, error: 'private-error' } });
  await ui.mount();
  assert.equal(ui.state().stage, 'password');
  assert.equal(ui.state().issue, 'unconfirmed');
  ui.replies[path + 'login'] = {
    url: 'https://oauth.telegram.org/auth?state=private-state',
    error: 'private-error',
  };
  await ui.begin();
  assert.equal(ui.state().issue, 'provider');
  assert.equal(ui.targets.length, 0);
  ui.private();
});

test('an explicit provider refusal must not open login or grant a session, while a pending challenge still works', async () => {
  const ui = screen(null, {
    [path + 'status']: { enabled: true, ok: false },
    [path + 'login']: { ok: false, url: 'https://oauth.telegram.org/auth?state=private-state' },
  });
  await ui.mount();
  assert.equal(ui.state().provider, 'unavailable');
  await ui.begin();
  assert.equal(ui.writes().length, 0);
  ui.replies[path + 'status'] = { enabled: true };
  await ui.provider();
  await ui.begin();
  assert.equal(ui.state().issue, 'provider');
  assert.deepEqual(ui.targets, []);
  const pending = screen('finish', {
    [path + 'finish']: { ok: false, authenticated: false, totp_required: true },
  });
  await pending.mount();
  assert.equal(pending.state().stage, 'telegram-code');
  pending.replies[path + 'finish'] = { ok: true, authenticated: false };
  await pending.telegramCode(code);
  assert.deepEqual(pending.targets, []);
  assert.equal(pending.state().issue, 'unconfirmed');
  ui.private();
  pending.private();
});
