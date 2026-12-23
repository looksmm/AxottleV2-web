'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
function compile(name, deps = {}) {
  const output = {};
  const js = ts.transpileModule(
    fs.readFileSync(require.resolve('../app/new/franchises/' + name), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const noop = () => {};
  new Function(
    'exports',
    'require',
    'document',
    'setInterval',
    'clearInterval',
    js,
  )(
    output,
    (key) => deps[key] || require(key),
    { hidden: false, addEventListener: noop, removeEventListener: noop },
    noop,
    noop,
  );
  return output;
}
const core = compile('commerce.ts');
const model = compile('model.ts');
const { preview, units, contactLink, parsePayouts, resolvePayout } = core;
const b = { ...model.fresh().Business, Partner: '777', Rate: 5000 };
const p = { Kopecks: 100000 };
const row = {
  ID: 'p1',
  State: 'reserved',
  Contact: '@example_user',
  Beneficiary: '777',
  Reference: 'tg-first',
  Created: '2026-03-21T18:24:30Z',
  Amount: 1,
  Currency: 'RUB',
  Service: 's',
  Revision: 2,
  Name: 'Shop',
  Bot: 'shop_bot',
};
const page = (item = {}) => ({
  Items: [{ ...row, ...item }],
  Pending: 1,
  Total: 1,
});

test('franchise • new draft defaults and full-price split', () => {
  assert.equal(b.Hold, 7);
  assert.equal(b.MaxDiscount, 30);
  assert.deepEqual(preview(b, p, 10), {
    paid: 90000,
    partner: 40000,
    platform: 50000,
    discount: 10000,
  });
  assert.deepEqual(preview(b, { ...p, PartnerRate: 3500 }, 30), {
    paid: 70000,
    partner: 5000,
    platform: 65000,
    discount: 30000,
  });
  assert.deepEqual(
    preview({ ...b, Rate: 0 }, { ...p, PartnerRate: 3500 }, 30),
    { paid: 70000, partner: 5000, platform: 65000, discount: 30000 },
  );
  assert.deepEqual(preview({ ...b, Partner: '' }, p, 10), {
    paid: 90000,
    platform: 90000,
    partner: 0,
    discount: 10000,
  });
});
test('franchise • kopecks, floor division and minimum discount', () => {
  assert.deepEqual(preview(b, { Kopecks: 105 }, 10), {
    paid: 95,
    partner: 42,
    platform: 53,
    discount: 10,
  });
  assert.equal(preview(b, { Kopecks: 9 }, 10).problem, 'rounding');
  assert.deepEqual(preview(b, { Kopecks: 1 }, 0), {
    paid: 1,
    partner: 0,
    platform: 1,
    discount: 0,
  });
  for (const price of [1, 9, 10, 93, 105, 9999, 100003, 100000000])
    for (const rate of [100, 900, 3123, 5000, 10000])
      for (let n = 0; n <= 30; n++) {
        const out = preview({ ...b, Rate: rate }, { Kopecks: price }, n);
        if (out.problem) continue;
        assert.equal(out.platform + out.partner + out.discount, price);
        assert.equal(out.platform, price - Math.floor((price * rate) / 10000));
        assert.ok(out.partner >= 0);
      }
});
test('franchise • limits and malformed business values', () => {
  assert.equal(preview(b, p, 99).problem, 'limit');
  assert.equal(
    preview({ ...b, Partner: '' }, { ...p, PartnerRate: 0 }, 0).problem,
    'invalid',
  );
  assert.equal(preview({ ...b, MaxDiscount: 0 }, p, 1).problem, 'limit');
  assert.equal(preview({ ...b, Floor: 90001 }, p, 10).problem, 'floor');
  assert.equal(preview({ ...b, Budget: 9999 }, p, 10).problem, 'budget');
  assert.equal(preview(b, { ...p, PartnerRate: 999 }, 10).problem, 'share');
  assert.equal(preview({ ...b, Partner: '-42' }, p, 5).problem, 'invalid');
  assert.equal(preview({ ...b, Rate: NaN }, p, 5).problem, 'invalid');
  assert.equal(preview(b, { Kopecks: 100000001 }, 5).problem, 'invalid');
});
test('franchise • units preserve fractional amounts and reject lossy input', () => {
  for (const [value, n] of [
    ['1,00', 100],
    ['0.01', 1],
    [' 0,29 ', 29],
    ['1.', 100],
    ['02.3', 230],
  ])
    assert.equal(units(value, 100), n);
  for (const text of [
    '',
    '1.001',
    '34,555',
    '-1',
    '1e3',
    '1.5.0',
    '12345678901234567',
  ])
    assert.equal(units(text, 100), undefined);
  assert.equal(units('1.5'), undefined);
  assert.equal(units('10'), 10);
  assert.match(model.money(1, 'RUB', 'ru-RU'), /0,01/);
  assert.match(model.money(29, 'RUB', 'en-GB'), /0\.29/);
  assert.match(model.money(29, 'XTR', 'en-GB'), /29 ★/);
});
test('franchise • only a Telegram username yields a contact link', () => {
  for (const input of [
    '@1_bad',
    '@_bad_',
    '@abc',
    '@user/name',
    'https://example.com',
    '@' + 'a'.repeat(33),
    undefined,
  ])
    assert.equal(contactLink(input), '');
  assert.equal(contactLink('@abcd'), 'https://t.me/abcd');
  assert.equal(contactLink(row.Contact), 'https://t.me/example_user');
});
test('franchise • queue rejects a stale or malformed page before enabling actions', () => {
  assert.deepEqual(parsePayouts(page(), 'reserved', 0), page());
  for (const invalid of [
    { Revision: 0 },
    { Amount: 0 },
    { Amount: 1.02 },
    { Created: 'bad' },
    { State: 'paid' },
    { Beneficiary: '' },
    { ID: '../' },
    { Currency: 'EUR' },
  ])
    assert.throws(() => parsePayouts(page(invalid), 'reserved', 0));
  assert.throws(() => parsePayouts({ ...page(), Pending: 0 }, 'reserved', 0));
  assert.throws(() =>
    parsePayouts({ Items: [row, row], Pending: 2, Total: 2 }, 'reserved', 0),
  );
  assert.throws(() => parsePayouts(page(), 'reserved', 1));
  assert.equal(
    parsePayouts({ ...page({ State: 'paid' }), Pending: 3 }, 'paid', 0).Pending,
    3,
  );
});
test('franchise • changed reservations require fresh review and never send a payment', async () => {
  const signal = new AbortController().signal;
  for (const invalid of [
    { ID: 'p2' },
    { Name: 'Different' },
    { Service: 'other' },
    { Revision: 3 },
    { Contact: '@other' },
    { Amount: 2 },
    { Currency: 'XTR' },
    { Beneficiary: '10' },
    { State: 'paid' },
    { Reference: 'other' },
    { Created: '2026-03-21T19:24:30Z' },
  ]) {
    assert.equal(
      await resolvePayout(
        async () => page(invalid),
        assert.fail,
        row,
        'settle',
        0,
        signal,
      ),
      'stale',
    );
  }
});
test('franchise • reservation confirmed with its own service, revision and ID', async () => {
  for (const decision of ['settle', 'cancel']) {
    const signal = new AbortController().signal;
    const calls = [];
    const result = await resolvePayout(
      async (...args) => {
        calls.push(args);
        return page();
      },
      async (...args) => {
        calls.push(args);
        return true;
      },
      row,
      decision,
      3,
      signal,
    );
    assert.deepEqual(calls, [
      ['reserved', 3, signal],
      [decision, { ID: 's', Revision: 2, Payment: 'p1' }, signal],
    ]);
    assert.equal(result, decision);
  }
});
test('franchise • cancelled preflight, read failure or missing acknowledgement cannot report success', async () => {
  const controller = new AbortController();
  const signal = controller.signal;
  assert.equal(
    await resolvePayout(
      async () => page(),
      async () => false,
      row,
      'settle',
      0,
      signal,
    ),
    'unknown',
  );
  await assert.rejects(
    resolvePayout(
      async () => {
        throw Error('offline');
      },
      assert.fail,
      row,
      'settle',
      0,
      signal,
    ),
    /offline/,
  );
  await assert.rejects(
    resolvePayout(
      async () => {
        controller.abort();
        return page();
      },
      assert.fail,
      row,
      'settle',
      0,
      signal,
    ),
    { name: 'AbortError' },
  );
});

function queue() {
  const hooks = [],
    effects = [],
    pending = [],
    calls = [],
    events = [];
  let i = 0,
    all = [];
  const react = {
    useState(initial) {
      const k = i++;
      if (!(k in hooks)) hooks[k] = initial;
      return [
        hooks[k],
        (v) => (hooks[k] = typeof v === 'function' ? v(hooks[k]) : v),
      ];
    },
    useRef(initial) {
      return (hooks[i++] ??= { current: initial });
    },
    useCallback(cb) {
      return (hooks[i++] ??= cb);
    },
    useEffect(cb, deps) {
      const k = i++;
      if (!effects[k] || deps.some((d, j) => !Object.is(d, effects[k].deps[j])))
        pending.push(() => {
          effects[k]?.off?.();
          effects[k] = { deps, off: cb() };
        });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const { Payouts, PayoutRow } = compile('payouts.tsx', {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    './commerce': core,
    './model': {
      ...model,
      api: (pid, path, body, signal) => {
        const waiter = Promise.withResolvers();
        calls.push({ pid, path, body, signal, ...waiter });
        return waiter.promise;
      },
    },
    './commerce.module.css': { default: {} },
    '@/lib/state': { useText: () => (_ru, en) => en },
    '@/components/new/button': { Button: 'button' },
    '@/components/new/section-nav': { StatusLabel: 'span' },
    'lucide-react': {},
  });
  const ctx = Payouts({
    pid: 'project',
    list: {},
    onBusy: (value) => events.push(value),
    onDenied: () => events.push('denied'),
    refresh: async () => events.push('summary'),
  });
  function collect(x) {
    if (Array.isArray(x)) return x.flatMap(collect);
    if (!x?.props) return [];
    if (x.type === PayoutRow) return collect(PayoutRow(x.props));
    return [x.props, ...collect(x.props.children)];
  }
  function render() {
    i = 0;
    all = collect(ctx.type(ctx.props));
    pending.splice(0).forEach((f) => f());
  }
  render();
  return {
    calls,
    events,
    render,
    get: (action) => all.find((p) => p['data-action'] === action),
    find: (label) => all.find((p) => p.children === label),
    async reply(value) {
      const last = calls.at(-1);
      if (value instanceof Error) last.reject(value);
      else last.resolve(value);
      await new Promise((r) => setImmediate(r));
      render();
    },
    open() {
      this.get('settle').onClick();
      render();
      return this.get('confirm').onClick;
    },
  };
}
test('queue • double-clicking confirm writes once and stale reads never re-enable the paid row', async () => {
  const q = queue();
  await q.reply({ payouts: page() });
  const submit = q.open();
  submit();
  submit();
  assert.equal(q.calls.length, 2);
  assert.equal(q.calls[1].path, 'payouts?state=reserved&page=0');
  await q.reply({ payouts: page() });
  submit();
  assert.equal(q.calls.length, 3);
  assert.equal(q.calls[2].path, 'settle');
  assert.deepEqual(q.calls[2].body, { ID: 's', Revision: 2, Payment: 'p1' });
  await q.reply({ accepted: true });
  assert.deepEqual(q.events, [true, 'summary', false]);
  await q.reply({ payouts: page() });
  assert.equal(q.get('settle'), undefined);
  assert.equal(q.calls.filter((c) => c.body).length, 1);
});
test('queue • manual reservations are identified without inventing a Telegram contact', async () => {
  const q = queue();
  await q.reply({ payouts: page({ Contact: '' }) });
  assert.ok(q.find('Manual reservation'));
  assert.ok(q.get('settle'));
});
test('queue • revoked payment access hides the request and suspends reads', async () => {
  const q = queue();
  await q.reply({ payouts: page() });
  q.open()();
  await q.reply(Object.assign(Error('forbidden'), { status: 403 }));
  assert.deepEqual(q.events, [true, 'denied', false]);
  assert.equal(q.get('settle'), undefined);
  assert.equal(q.calls.length, 2);
  assert.ok(q.find('Payout access denied.'));
});
test('queue • superseded requests cannot replace the selected tab, outages remove actions', async () => {
  const q = queue();
  q.find('Paid').onClick();
  q.render();
  assert.ok(q.calls[0].signal.aborted);
  assert.match(q.calls[1].path, /state=paid/);
  await q.reply(Object.assign(Error('outage'), { status: 503 }));
  q.calls[0].resolve({ payouts: page() });
  await new Promise((r) => setImmediate(r));
  q.render();
  assert.equal(q.get('settle'), undefined);
  assert.ok(q.find('Could not load requests. Refresh to retry.'));
});

function cabinetFixture() {
  const jsx = (type, props) => ({ type, props });
  let tabOpen = false;
  const deps = {
    react: {
      useState(initial) {
        return [initial ?? undefined, () => {}];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    './commerce': core,
    './model': model,
    './payouts': {},
    './commerce.module.css': { default: {} },
    '@/lib/state': { useText: () => (_ru, en) => en },
    '@/components/new/button': { Button: 'button' },
    '@/components/new/section-nav': { StatusLabel: 'span' },
    '@/components/new/input': { Input: 'input' },
    'lucide-react': {},
  };
  const { Field } = compile('business.tsx', deps);
  const { CabinetSettings } = compile('cabinet.tsx', {
    ...deps,
    './business': { Field },
    react: {
      useState() {
        return [
          tabOpen,
          (value) => {
            tabOpen = value;
          },
        ];
      },
    },
  });
  const config = {
    ...model.fresh(),
    Plans: [model.plan()],
    Cabinet: {
      Enabled: true,
      SeatPrice: 0,
      MaxDevices: 0,
      Packs: [{ GB: 5, Kopecks: 110 }],
      Methods: {},
    },
  };
  function collect(x) {
    if (Array.isArray(x)) return x.flatMap(collect);
    if (!x?.props) return [];
    if (x.type === Field) return collect(Field(x.props));
    return [x.props, ...collect(x.props.children)];
  }
  function render() {
    return collect(
      CabinetSettings({
        config,
        catalog: { Internal: [] },
        update: (patch) => Object.assign(config, patch),
      }),
    );
  }
  return {
    config,
    toggle(checked) {
      render()
        .find((p) => p.type === 'checkbox')
        .onChange({ target: { checked } });
    },
    click(text) {
      render()
        .find((p) => p.children === text)
        .onClick();
    },
    errors() {
      return render()
        .filter((p) => p.invalid || p['aria-invalid'] === true)
        .map((p) => p.value);
    },
    inputs() {
      return render().filter((p) => p.inputMode && p.onChange);
    },
  };
}
test('cabinet • an unfinished pack remains editable after switching off, keeping existing packs', () => {
  const ui = cabinetFixture();
  ui.click('Add pack');
  assert.deepEqual(ui.errors(), ['0', '0']);
  ui.toggle(false);
  assert.equal(ui.config.Cabinet.Enabled, false);
  assert.deepEqual(ui.errors(), ['0', '0']);
  ui.inputs()
    .at(-2)
    .onChange({ target: { value: '5' } });
  ui.inputs()
    .at(-1)
    .onChange({ target: { value: '1.11' } });
  assert.deepEqual(ui.errors(), ['5', '5']);
  ui.inputs()
    .at(-2)
    .onChange({ target: { value: '6' } });
  assert.deepEqual(ui.errors(), []);
  assert.deepEqual(ui.config.Cabinet.Packs, [
    { GB: 5, Kopecks: 110 },
    { GB: 6, Kopecks: 111 },
  ]);
  assert.equal(ui.config.Cabinet.Enabled, false);
});
test('cabinet • higher minimum price exposes existing hidden prices even when disabled', () => {
  const ui = cabinetFixture();
  Object.assign(ui.config.Cabinet, { SeatPrice: 109, MaxDevices: 1 });
  ui.toggle(false);
  assert.deepEqual(ui.errors(), []);
  ui.config.Business.Floor = 111;
  assert.deepEqual(ui.errors(), ['1.09', '1.1']);
  ui.config.Business.Floor = 109;
  assert.deepEqual(ui.errors(), []);
});

test('cabinet • assigning a main plan squad cannot hide a saved traffic conflict', () => {
  const ui = cabinetFixture();
  ui.config.Cabinet.TrafficSquads = ['sample'];
  ui.toggle(false);
  ui.config.Plans[0].Squads = ['sample'];
  assert.equal(ui.errors().length, 1);
  ui.config.Plans[0].Squads = [];
  assert.deepEqual(ui.errors(), []);
});
