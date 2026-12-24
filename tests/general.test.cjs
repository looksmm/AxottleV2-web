'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { jsx, jsxs } = require('react/jsx-runtime');

const compile = path => ts.transpileModule(fs.readFileSync(require.resolve(path), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const modelSource = compile('../app/new/settings/general.ts');
const pageSource = compile('../app/new/settings/page.tsx');
const name = 'panel.name', language = 'panel.language', zone = 'panel.timezone';
const defaults = { [name]: 'AxottleV2', [language]: 'ru', [zone]: 'UTC' };
const report = (settings = {}) => ({ settings });
class APIError extends Error {
  constructor(status) { super('private server detail'); this.status = status; }
}

function fixture(t) {
  const calls = [], timers = new Map(), model = {};
  const request = (path, options) => {
    assert.equal(path, 'settings/general');
    assert.equal(options.project, '');
    const { promise, resolve, reject } = Promise.withResolvers();
    const signal = options.signal;
    signal.addEventListener('abort', () => reject(signal.reason));
    calls.push({ method: options.method ?? 'GET', body: options.body, resolve, reject, signal });
    return promise;
  };
  const modules = {
    '@/lib/brand': { productName: 'AxottleV2' },
    '@/lib/api': { request, APIError },
  };
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', modelSource)(
    id => modules[id], model, (fn, delay) => { timers.set(fn, delay); return fn; }, id => timers.delete(id));
  let presentations = 0;
  let presentationFails = false;
  const refresh = async () => { presentations++; if (presentationFails) throw Error(); };
  t.after(() => assert.equal(timers.size, 0, 'No active request timeouts left'));
  return {
    calls, model, refresh,
    create: (view = true, edit = true) => new model.GeneralEditor(view, edit, refresh),
    presentations: () => presentations,
    failPresentation: () => { presentationFails = true; },
    async answer(data, call = calls.at(-1)) {
      if (data instanceof Error) call.reject(data);
      else call.resolve(data);
      await new Promise(setImmediate);
    },
    async timeout() {
      assert.equal(timers.size, 1);
      const [[fn, delay]] = timers;
      assert.equal(delay, 15000);
      timers.delete(fn);
      fn();
      await new Promise(setImmediate);
    },
  };
}

test('reads only while subscribed, aborts on leave and merges server values without overwriting a draft', async t => {
  const f = fixture(t), ed = f.create();
  assert.equal(f.calls.length, 0);
  const close = ed.subscribe(() => {});
  assert.equal(f.calls[0].method, 'GET');
  await f.answer(report());
  assert.deepEqual(ed.snapshot().form, defaults);
  ed.update(name, 'A');
  ed.refresh();
  close();
  assert.ok(f.calls[1].signal.aborted);
  await f.answer(report({ [name]: 'late' }));
  assert.equal(ed.snapshot().form[name], 'A');
  ed.refresh();
  await ed.save();
  assert.equal(f.calls.length, 2);
  ed.subscribe(() => {});
  await f.answer(report({ [zone]: 'Europe/Moscow' }));
  assert.deepEqual(ed.snapshot().form, { ...defaults, [name]: 'A', [zone]: 'Europe/Moscow' });
  assert.deepEqual(ed.snapshot().conflicts, []);
});

test('PATCH sends changed keys and their exact previous values once, even across a tab switch', async t => {
  const f = fixture(t), ed = f.create();
  const close = ed.subscribe(() => {});
  await f.answer(report({ [language]: 'de', [zone]: 'Europe/Berlin' }));
  ed.update(name, 'Линия');
  ed.update(zone, 'Asia/Yekaterinburg');
  const save = ed.save();
  assert.equal(ed.snapshot().busy, 'saving');
  ed.update(zone, 'UTC');
  ed.reset();
  await ed.save();
  close();
  ed.subscribe(() => {});
  await ed.refresh();
  assert.equal(f.calls.length, 2);
  const patch = f.calls[1];
  assert.equal(patch.method, 'PATCH');
  assert.deepEqual(patch.body, {
    settings: { [name]: 'Линия', [zone]: 'Asia/Yekaterinburg' },
    expected: { [name]: 'AxottleV2', [zone]: 'Europe/Berlin' },
  });
  const reply = { ...patch.body.settings, [language]: 'en' };
  await f.answer(report(reply));
  await save;
  assert.deepEqual(ed.snapshot().saved, reply);
  assert.deepEqual(ed.snapshot().form, reply);
  assert.equal(ed.snapshot().notice, 'saved');
  assert.equal(f.presentations(), 1);
  assert.equal(f.calls.length, 2);
});

test('409 conflicts are resolved field by field with fresh expectations and no silent overwrite', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report());
  ed.update(name, 'Draft');
  ed.update(zone, 'Europe/Moscow');
  const save = ed.save();
  await f.answer(new APIError(409));
  assert.equal(f.calls.at(-1).method, 'GET');
  assert.equal(ed.snapshot().checking, true);
  await ed.save();
  const remote = { [name]: 'Other', [zone]: 'Asia/Yekaterinburg', [language]: 'en' };
  await f.answer(report(remote));
  await save;
  assert.deepEqual(ed.snapshot().conflicts, [name, zone]);
  assert.equal(ed.snapshot().form[language], 'en');
  assert.equal(ed.snapshot().form[name], 'Draft');
  ed.resolve(name, true);
  await ed.save();
  assert.equal(f.calls.length, 3);
  ed.resolve(zone, false);
  assert.equal(ed.snapshot().form[zone], remote[zone]);
  const again = ed.save();
  assert.deepEqual(f.calls.at(-1).body, { settings: { [name]: 'Draft' }, expected: { [name]: 'Other' } });
  await f.answer(report({ ...remote, [name]: 'Draft' }));
  await again;
  assert.deepEqual(f.model.changes(ed.snapshot()), []);
});

test('lost PATCH and failed verification block retries until a GET confirms the write', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report());
  ed.update(language, 'en');
  const save = ed.save();
  await f.timeout();
  assert.ok(f.calls[1].signal.aborted);
  assert.equal(f.calls[2].method, 'GET');
  await f.answer(new APIError(503));
  await save;
  assert.equal(ed.snapshot().checking, true);
  assert.equal(ed.snapshot().error, 'load');
  assert.equal(ed.snapshot().form[language], 'en');
  await ed.save();
  assert.equal(f.calls.length, 3);
  ed.refresh();
  await f.answer(report({ [language]: 'en' }));
  assert.equal(ed.snapshot().notice, 'matched');
  assert.equal(ed.snapshot().checking, false);
  assert.equal(f.presentations(), 1);
  assert.equal(f.calls.filter(c => c.method === 'PATCH').length, 1);
});

test('an uncertain write on a hidden tab defers verification, preserving edits when the server is unchanged', async t => {
  const f = fixture(t), ed = f.create();
  const close = ed.subscribe(() => {});
  await f.answer(report({ [zone]: 'Europe/Berlin' }));
  ed.update(zone, 'UTC');
  const save = ed.save();
  close();
  // Even a default-valued change needs an explicit acknowledgement.
  await f.answer(report());
  await save;
  assert.equal(f.calls.length, 2);
  assert.equal(ed.snapshot().checking, true);
  ed.subscribe(() => {});
  assert.equal(f.calls[2].method, 'GET');
  await f.answer(report({ [zone]: 'Europe/Berlin' }));
  assert.equal(ed.snapshot().notice, 'unconfirmed');
  assert.equal(ed.snapshot().form[zone], 'UTC');
  assert.deepEqual(f.model.changes(ed.snapshot()), [zone]);
  assert.equal(f.presentations(), 0);
});

test('no view, read-only, malformed data and revoked write permissions never allow blind changes', async t => {
  const f = fixture(t);
  const denied = f.create(false, true);
  denied.subscribe(() => {});
  assert.equal(denied.snapshot().error, 'denied');
  assert.equal(f.calls.length, 0);
  const user = f.create(true, false);
  user.subscribe(() => {});
  await f.answer(report());
  user.update(name, 'ignored');
  await user.save();
  assert.equal(user.snapshot().form[name], defaults[name]);
  assert.equal(f.calls.length, 1);
  const ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report({ [name]: 1 }));
  assert.equal(ed.snapshot().error, 'load');
  ed.refresh();
  await f.answer(report());
  ed.update(name, 'Draft');
  const save = ed.save();
  await f.answer(new APIError(403));
  await save;
  assert.equal(ed.snapshot().saved, null);
  assert.equal(ed.snapshot().error, 'denied');
  assert.deepEqual(ed.snapshot().form, defaults);
  ed.refresh();
  await f.answer(report());
  assert.equal(ed.snapshot().canEdit, false);
  ed.update(name, 'blocked');
  await ed.save();
  assert.equal(f.calls.filter(c => c.method === 'PATCH').length, 1);
});

test('Go name length counts UTF-8 bytes and invalid values never reach Core', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report());
  for (const [key, value] of [[name, ' '], [name, 'м'.repeat(61)], [zone, 'Not/A_Timezone'], [language, 'fr']]) {
    ed.update(key, value);
    assert.equal(f.model.invalidField(ed.snapshot()), key);
    await ed.save();
    ed.reset();
  }
  assert.equal(f.calls.length, 1);
  ed.update(name, 'м'.repeat(60));
  assert.equal(f.model.invalidField(ed.snapshot()), undefined);
  const save = ed.save();
  await f.answer(new APIError(400));
  await save;
  assert.equal(ed.snapshot().form[name], 'м'.repeat(60));
  assert.equal(ed.snapshot().error, 'invalid');
});

test('presentation refresh failing after a confirmed write preserves saved values and never repeats PATCH', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report());
  f.failPresentation();
  ed.update(name, 'Updated');
  const save = ed.save();
  await f.answer(report({ [name]: 'Updated' }));
  await save;
  assert.equal(ed.snapshot().presentationError, true);
  assert.equal(ed.snapshot().notice, 'saved');
  assert.equal(ed.snapshot().saved[name], 'Updated');
  await ed.save();
  assert.equal(f.calls.length, 2);
});

test('a remote change refreshes the shared header, an unchanged read does not', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report({ [name]: 'One' }));
  ed.refresh();
  await f.answer(report({ [name]: 'Two' }));
  assert.equal(f.presentations(), 1);
  ed.refresh();
  await f.answer(report({ [name]: 'Two' }));
  assert.equal(f.presentations(), 1);
});

function presentation(t) {
  const calls = [], timers = new Map(), exports = {}, state = [], document = {}, languages = [];
  let mount;
  const modules = {
    'react/jsx-runtime': { jsx, jsxs },
    react: {
      createContext: () => ({ Provider: 'context' }), useCallback: fn => fn,
      useEffect: fn => { mount = fn; }, useRef: current => ({ current }),
      useState(value) {
        const i = state.length;
        state.push(typeof value === 'function' ? value() : value);
        return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
      },
    },
    '@/lib/brand': { productName: 'AxottleV2' },
    '@/lib/i18n': { I18nProvider: 'i18n', useI18n: () => ({ setLang: v => languages.push(v) }) },
    './api': { request(path, options) {
      assert.equal(path, 'core/presentation');
      assert.equal(options.project, '');
      const request = Promise.withResolvers();
      calls.push({ ...request, signal: options.signal });
      return request.promise;
    } },
  };
  new Function('require', 'exports', 'document', 'setTimeout', 'clearTimeout', compile('../lib/presentation.tsx'))(
    id => modules[id], exports, document, (fn, delay) => { timers.set(fn, delay); return fn; }, fn => timers.delete(fn));
  const provider = exports.Providers({}).props.children.type({});
  const stop = mount();
  t.after(() => { stop(); assert.equal(timers.size, 0); });
  return {
    calls, state, document, languages, timers, stop, refresh: provider.props.value.refresh,
    async answer(index, title) {
      calls[index].resolve({ name: title, language: 'ru', timezone: 'UTC', workspace_tools: 'enabled' });
      await new Promise(setImmediate);
    },
  };
}

test('overlapping saves cannot apply a stale presentation after a newer one', async t => {
  const f = fixture(t), ui = presentation(t);
  await ui.answer(0, 'One');
  const ed = new f.model.GeneralEditor(true, true, ui.refresh);
  ed.subscribe(() => {});
  await f.answer(report({ [name]: 'One' }));
  for (const value of ['Three', 'Four']) {
    ed.update(name, value);
    const save = ed.save();
    await f.answer(report({ [name]: value }));
    await save;
  }
  assert.equal(ui.calls.length, 3);
  assert.ok(ui.calls[1].signal.aborted);
  await ui.answer(2, 'Four');
  await ui.answer(1, 'Three');
  assert.equal(ui.document.title, 'Four · AxottleV2');
  assert.equal(ui.state[1].name, ed.snapshot().saved[name]);
  assert.deepEqual(ui.languages, ['ru']);
  assert.equal(ed.snapshot().presentationError, false);
});

test('presentation timeout keeps the previous shell and unmount prevents a late title change', async t => {
  const ui = presentation(t);
  await ui.answer(0, 'One');
  const slow = ui.refresh();
  const [[expire, delay]] = ui.timers;
  assert.equal(delay, 15000);
  expire();
  assert.equal(ui.calls[1].signal.aborted, true);
  ui.calls[1].reject(ui.calls[1].signal.reason);
  await assert.rejects(slow);
  assert.equal(ui.state[0], 'ready');
  assert.equal(ui.state[1].name, 'One');
  const late = ui.refresh();
  ui.stop();
  assert.ok(ui.calls[2].signal.aborted);
  await ui.answer(2, 'Late');
  await late;
  assert.equal(ui.document.title, 'One · AxottleV2');
});

test('presentation failure at startup is retryable', async t => {
  const ui = presentation(t);
  ui.calls[0].reject(new Error());
  await new Promise(setImmediate);
  assert.equal(ui.state[0], 'error');
  const retry = ui.refresh();
  await ui.answer(1, 'AxottleV2');
  await retry;
  assert.equal(ui.state[0], 'ready');
  assert.equal(ui.document.title, 'AxottleV2');
});

// Run the actual page and event handlers. Operations chooses the workspace tab,
// so a Telegram callback must not cause the page to override the selected view.
function screen(t, { workspace = true, search = '', lang = 'ru', admin = true, allowed = true } = {}) {
  const f = fixture(t);
  const local = { lang, mode: 'dark', palette: 'coral' };
  const page = new EventTarget(), location = new URL('https://panel.example/new/settings' + search);
  let tab = 'auth', dirty = true, hooks, index, tree, mounted;
  const states = new Map(), exports = {};
  const react = {
    useState(initial) {
      const owner = hooks, i = index++;
      if (!(i in owner)) owner[i] = typeof initial === 'function' ? initial() : initial;
      return [owner[i], next => { dirty ||= owner[i] !== next; owner[i] = next; }];
    },
    useEffect(effect) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = { dispose: effect() };
    },
    useSyncExternalStore(subscribe, snapshot) {
      const i = index++;
      hooks[i] ??= { dispose: subscribe(() => { dirty = true; }) };
      return snapshot();
    },
  };
  const modules = {
    react, 'react/jsx-runtime': { jsx, jsxs, Fragment: 'fragment' },
    'lucide-react': new Proxy({}, { get: () => 'svg' }),
    '@/lib/state': {
      useSession: () => ({ me: { id: 'one', is_bootstrap_superuser: admin }, can: () => allowed }),
      useText: () => (r, e) => local.lang === 'ru' ? r : e,
    },
    '@/lib/presentation': { usePresentation: () => ({ state: 'ready', workspace_tools: workspace ? 'enabled' : undefined, refresh: f.refresh }) },
    '@/lib/i18n': { useI18n: () => ({ lang: local.lang, setLang: v => { local.lang = v; } }) },
    '../theme': { useAxoTheme: () => ({ ...local, setMode: v => { local.mode = v; }, setPalette: v => { local.palette = v; } }) },
    '@/components/new/operations/host': { Operations: ({ general, auth }) => tab === 'general' ? general : auth, Tabs: 'tabs' },
    '@/components/new/operations/updates': { Updates: 'updates' },
    '@/components/new/operations/protection': { Protection: 'protection' },
    '@/components/new/workspace/embedded': { SignInMethods: 'auth' },
    '@/components/new/section-intro': { SectionIntro: 'intro' },
    '@/components/new/button': { Button: 'button' }, '@/components/new/input': { Input: 'input' },
    '@/components/new/select': { Select: 'select' }, '@/components/new/feedback': { PageHeader: 'header' },
    '@/components/new/state': { InlineLoader: 'loading' }, './general': f.model, './general.module.css': { default: {} },
  };
  new Function('require', 'exports', 'location', 'window', 'history', pageSource)(
    id => modules[id], exports, location, page, { replaceState: (_, __, url) => { location.href = url.href; } });
  function visit(el) {
    if (Array.isArray(el)) return el.flatMap(visit);
    if (!el?.props) return [];
    if (typeof el.type !== 'function') return [el, ...visit(el.props.children)];
    const id = el.type.name + (el.key || '');
    mounted.add(id);
    if (!states.has(id)) states.set(id, []);
    hooks = states.get(id);
    index = 0;
    return visit(el.type(el.props));
  }
  function clean() {
    for (const [id, list] of states) if (!mounted.has(id)) {
      for (const value of list) value?.dispose?.();
      states.delete(id);
    }
  }
  function render(next = tab) {
    tab = next;
    do {
      dirty = false;
      mounted = new Set();
      tree = visit(jsx(exports.default, {}));
      clean();
    } while (dirty);
  }
  render();
  t.after(() => { mounted.clear(); clean(); });
  const all = type => tree.filter(v => v.type === type).map(v => v.props);
  return { ...f, local, location, render, all,
    button: text => all('button').find(v => v.children?.includes?.(text)),
    state: () => all('section').find(v => v['data-general-panel'] === '')?.['data-state'],
    async reply(data) { await f.answer(data); render(); },
  };
}

for (const lang of ['ru', 'en']) test(lang + ' · only mounted panel loads, appearance stays local and draft survives a tab change', async t => {
  const ui = screen(t, { lang, search: '?telegram=linked' });
  assert.equal(ui.calls.length, 0);
  assert.equal(ui.all('auth').length, 1);
  assert.equal(ui.all('protection').length, 0);
  ui.render('general');
  assert.equal(ui.all('protection').length, 1);
  await ui.reply(report());
  assert.equal(ui.state(), 'ready');
  ui.all('input')[0].onChange({ target: { value: 'Draft name' } });
  ui.render();
  assert.equal(ui.state(), 'draft');
  ui.button(lang === 'ru' ? 'Светлая' : 'Light').onClick();
  ui.button(lang === 'ru' ? 'Мятный' : 'Mint').onClick();
  ui.button(lang === 'ru' ? 'English' : 'Русский').onClick();
  assert.deepEqual(ui.local, { lang: lang === 'ru' ? 'en' : 'ru', mode: 'light', palette: 'mint' });
  assert.equal(ui.calls.length, 1);
  ui.render('auth');
  assert.equal(ui.all('protection').length, 0);
  ui.render('general');
  await ui.reply(report({ [name]: 'Changed remotely' }));
  assert.equal(ui.state(), 'conflict');
  assert.equal(ui.all('input')[0].value, 'Draft name');
  ui.button(lang === 'ru' ? 'Keep mine' : 'Оставить моё').onClick();
  ui.render();
  ui.all('form')[0].onSubmit({ preventDefault() {} });
  ui.render();
  assert.equal(ui.state(), 'saving');
  assert.deepEqual(ui.calls.at(-1).body.expected, { [name]: 'Changed remotely' });
  await ui.reply(report({ [name]: 'Draft name' }));
  assert.equal(ui.state(), 'saved');
});

test('without workspace tools the Updates link skips both GETs and a user without panel access can choose local preferences', t => {
  const ui = screen(t, { workspace: false, admin: false, search: '?tab=updates', allowed: false });
  assert.equal(ui.all('updates').length, 1);
  assert.equal(ui.calls.length, 0);
  ui.all('tabs')[0].onChange('general');
  ui.render();
  assert.equal(ui.location.searchParams.get('tab'), 'general');
  assert.equal(ui.all('protection').length, 0);
  assert.equal(ui.state(), 'denied');
  assert.equal(ui.all('input').length, 0);
  ui.button('Светлая').onClick();
  assert.equal(ui.local.mode, 'light');
  assert.equal(ui.calls.length, 0);
});

test('fresh read access replaces dirty values when management is revoked, explicit grants respect session permissions', async t => {
  const f = fixture(t);
  for (const edit of [true, false]) {
    const ed = f.create(true, edit);
    const close = ed.subscribe(() => {});
    await f.answer(report());
    ed.update(name, 'local');
    ed.refresh();
    await f.answer({ ...report({ [name]: 'current' }), can_manage: false });
    assert.equal(ed.snapshot().form[name], 'current');
    assert.equal(ed.snapshot().canEdit, false);
    assert.deepEqual(ed.snapshot().conflicts, []);
    ed.refresh();
    await f.answer(report());
    assert.equal(ed.snapshot().canEdit, false);
    ed.refresh();
    await f.answer({ ...report(), can_manage: true });
    assert.equal(ed.snapshot().canEdit, edit);
    close();
  }
});

test('rejects host-dependent zones and multiline names before submitting', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer(report());
  for (const [field, value] of [[zone, 'Local'], [zone, ''], [name, 'a\nb']]) {
    ed.update(field, value);
    assert.equal(f.model.invalidField(ed.snapshot()), field);
    await ed.save();
    ed.reset();
  }
  assert.equal(f.calls.length, 1);
});

test('an incomplete save response cannot undo revocation through a legacy refresh', async t => {
  const f = fixture(t), ed = f.create();
  ed.subscribe(() => {});
  await f.answer({ ...report(), can_manage: true });
  ed.update(name, 'draft');
  const done = ed.save();
  await f.answer({ can_manage: false });
  await f.answer(report());
  await done;
  assert.equal(ed.snapshot().canEdit, false);
  assert.deepEqual(ed.snapshot().form, defaults);
  assert.equal(ed.snapshot().notice, '');
});

test('language defaults stay ephemeral and a late presentation respects the user', () => {
  for (const saved of [null, 'ru', 'en']) {
    const writes = [], effects = [], exports = {};
    let lang;
    const mocks = {
      react: { createContext: () => ({ Provider: 'context' }), useCallback: fn => fn,
        useEffect: fn => { effects.push(fn); }, useRef: current => ({current}),
        useState: initial => [lang = initial, next => {lang = next;}],
      },
      'react/jsx-runtime': { jsx, jsxs },
    };
    new Function('require','exports','localStorage','document',compile('../lib/i18n.tsx'))(
      name => mocks[name] || {},exports,{getItem:()=>saved,setItem:(k,v)=>writes.push([k,v])},{documentElement:{}});
    const {setLang} = exports.I18nProvider({}).props.value;
    for(const run of effects) run();
    setLang('en','panel');
    assert.equal(lang,saved || 'en');
    assert.deepEqual(writes,[]);
    setLang('ru');
    setLang('en','panel');
    assert.equal(lang,'ru');
    assert.deepEqual(writes,[['axottle-lang','ru']]);
  }
});
