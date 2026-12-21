'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { pollVisible } = require('../components/new/operations/poll.cjs');

const hour = 1766160000;
const at = hour + 59;
const ssh = {
  at: at - 60,
  failed: 10,
  accepted: 2,
  sources: 3,
  peak: 6,
  partial: false,
  fail2ban: true,
  crowdsec: null,
};
const settings = {
  revision: 1,
  login_rps: 1,
  api_rps: 60,
  web_rps: 100,
  ssh_threshold: 10,
  login_threshold: 10,
  denied_threshold: 20,
  limited_threshold: 1,
  telegram: true,
  protection_paused: false,
  fail2ban_enabled: false,
};
const report = {
  at,
  ssh,
  settings,
  storage_ok: true,
  notification: 'ready',
  ssh_guard: 'active',
  metrics: { cpu_percent: null, ram_percent: 0, disk_percent: 90, rx_bytes_sec: 1048576, tx_bytes_sec: 1024 },
  events: [],
  history: [],
};
class APIError extends Error {
  constructor(status) {
    super();
    this.status = status;
  }
}
const script = (name) =>
  ts.transpileModule(
    fs.readFileSync(require.resolve('../components/new/operations/' + name + '.tsx'), 'utf8'),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;

const js = script('defense'),
  protection = script('protection');
// Exercise the real poller, JSX and handlers with a manual clock and deferred owner API.
function screen(lang = 'ru', component = 'Defense') {
  const calls = [],
    page = new EventTarget();
  let slots, index, timer, tree;
  const effects = new Map(),
    deadlines = new Map();
  let now = at;
  class ClockDate extends Date {
    static now() {
      return now * 1000;
    }
  }
  const states = new Map();
  const hooks = {
    useState(initial) {
      const current = slots,
        i = index++;
      if (!(i in current)) current[i] = initial;
      return [
        current[i],
        (v) => {
          current[i] = typeof v === 'function' ? v(current[i]) : v;
        },
      ];
    },
    useRef(initial) {
      return (slots[index++] ??= { current: initial });
    },
    useEffect(effect, next) {
      const i = index++;
      const last = effects.get(i);
      if (!last || next.some((v, i) => v !== last.deps[i])) {
        last?.stop?.();
        effects.set(i, { deps: next, stop: effect() });
      }
    },
  };
  const clock = {
    setTimeout(fn, delay) {
      assert.equal(delay, component === 'Defense' ? 30000 : 15000);
      assert.equal(timer, undefined);
      return (timer = fn);
    },
    clearTimeout(id) {
      if (id === timer) timer = undefined;
    },
  };
  const modules = {
    react: hooks,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': {
      Bell: 'svg',
      Gauge: 'svg',
      RefreshCw: 'svg',
      ArrowUpRight: 'svg',
      ShieldCheck: 'svg',
      ShieldAlert: 'svg',
    },
    '@/lib/state': { useText: () => (ru, en) => (lang === 'ru' ? ru : en) },
    '@/lib/api': {
      APIError,
      request(path, options) {
        assert.equal(options.project, '');
        const { promise, resolve, reject } = Promise.withResolvers();
        calls.push({ path, ...options, resolve, reject });
        return promise;
      },
    },
    './poll.cjs': { pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) },
    '../button': { Button: 'button' },
    '../input': { Input: 'input' },
    '../card': { Card: 'section' },
    './protection.module.css': { default: new Proxy({}, { get: (_, k) => k }) },
    './defense.module.css': { default: new Proxy({}, { get: (_, k) => k }) },
  };
  const exports = {};
  function load(src) {
    new Function('require', 'exports', 'Date', 'document', 'setTimeout', 'clearTimeout', src)(
      (name) => modules[name],
      exports,
      ClockDate,
      page,
      (fn, delay) => {
        deadlines.set(fn, now + delay / 1000);
        return fn;
      },
      (id) => deadlines.delete(id),
    );
  }
  load(protection);
  modules['./protection'] = exports;
  load(js);
  function visit(el) {
    if (el == null || typeof el === 'boolean') return [];
    if (Array.isArray(el)) return el.flatMap(visit);
    if (!el.props) return [{ text: String(el) }];
    if (typeof el.type === 'function') {
      const key = el.type.name + (el.key ?? '');
      if (!states.has(key)) states.set(key, []);
      slots = states.get(key);
      index = 0;
      return visit(el.type(el.props));
    }
    const children = visit(el.props.children);
    return [
      {
        ...el,
        text: children
          .filter((c) => !c.props)
          .map((c) => c.text)
          .join(''),
      },
      ...children,
    ];
  }
  function render() {
    tree = visit({ type: exports[component], props: {} });
  }
  render();
  const all = (type) => tree.filter((el) => el.type === type);
  const button = (label) => all('button').find((el) => (el.props['aria-label'] ?? el.text) === label).props;
  return {
    calls,
    render,
    all,
    button,
    text: () => tree[0].text,
    field: () => all('input').find((el) => el.props['aria-label'] === 'Отказы SSH за 5 минут').props,
    submit: () => all('form')[0].props.onSubmit({ preventDefault() {} }),
    tick() {
      now += component === 'Defense' ? 30 : 15;
      const fn = timer;
      timer = undefined;
      fn();
    },
    advance(seconds) {
      now += seconds;
    },
    visible(value) {
      page.hidden = !value;
      page.dispatchEvent(new Event('visibilitychange'));
    },
    expire(seconds) {
      now += seconds;
      assert.ok(
        [...deadlines.values()].some((d) => d <= now),
        'the sample must have a scheduled expiry',
      );
      for (const [fn, deadline] of [...deadlines]) if (deadline <= now && deadlines.delete(fn)) fn();
      render();
    },
    stop() {
      for (const effect of effects.values()) effect.stop?.();
      assert.equal(timer, undefined);
      assert.equal(deadlines.size, 0);
    },
    async answer(v = report, call = calls.at(-1)) {
      if (v instanceof Error) call.reject(v);
      else call.resolve(v);
      await new Promise(setImmediate);
      render();
    },
  };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · при возврате срок замера проверяется до завершения GET', async () => {
    const ui = screen(lang);
    const low = ru ? /Отказы ниже порога/ : /Denials below threshold/;
    await ui.answer({
      ...report,
      at: at - 60,
      ssh: { ...ssh, at: at - 120, failed: 1, sources: 1, peak: 1 },
    });
    assert.match(ui.text(), low);
    ui.tick();
    ui.visible(false);
    ui.advance(15);
    ui.visible(true);
    ui.render();
    assert.equal(ui.calls.length, 2);
    assert.doesNotMatch(ui.text(), low);
    assert.doesNotMatch(ui.text(), ru ? /Fail2Ban · работает/ : /Fail2Ban · running/);
    assert.match(ui.text(), ru ? /Замер Core устарел/ : /Core sample is stale/);
    ui.stop();
  });
  test(lang + ' · ответы 200 со старым временем не продлевают замеры Core и SSH', async () => {
    const ui = screen(lang);
    const low = ru ? /Отказы ниже порога/ : /Denials below threshold/;
    const stale = ru ? /Замер Core устарел/ : /Core sample is stale/;
    const service = ru ? /Fail2Ban · работает/ : /Fail2Ban · running/;
    const sample = { ...report, ssh: { ...ssh, at, failed: 0, sources: 0, peak: 0 } };
    await ui.answer(sample);
    assert.match(ui.text(), low);
    assert.match(ui.text(), service);
    for (let i = 1; i <= 20; i++) {
      ui.tick();
      await ui.answer(sample);
      if (i <= 3) {
        assert.doesNotMatch(ui.text(), stale);
        assert.match(ui.text(), low);
      } else {
        assert.match(ui.text(), stale);
        assert.doesNotMatch(ui.text(), low);
        assert.doesNotMatch(ui.text(), service);
        assert.doesNotMatch(ui.text(), /CrowdSec|MiB\/s|90%|axottle-ssh\.timer/);
      }
    }
    ui.tick();
    const next = at + 630;
    await ui.answer({ ...sample, at: next, ssh: { ...sample.ssh, at: next - 60 } });
    assert.doesNotMatch(ui.text(), stale);
    assert.match(ui.text(), low);
    assert.match(ui.text(), service);
    assert.match(ui.text(), /90%/);
    ui.stop();
  });

  test(lang + ' · порог SSH включителен, неполные данные не подтверждают норму', async () => {
    const ui = screen(lang);
    const warning = ru ? /Частые отказы SSH/ : /Frequent SSH denials/;
    const low = ru ? /Отказы ниже порога/ : /Denials below threshold/;
    const partial = ru ? /Неполная выборка/ : /Partial sample/;
    await ui.answer({ ...report, ssh: { ...ssh, partial: true, at: at - 150 } });
    assert.match(ui.text(), warning);
    assert.match(ui.text(), partial);
    assert.match(ui.text(), ru ? /Fail2Ban · работает/ : /Fail2Ban · running/);
    assert.match(ui.text(), ru ? /CrowdSec · нет данных/ : /CrowdSec · unknown/);
    ui.tick();
    await ui.answer({ ...report, ssh: { ...ssh, partial: true, failed: 9 } });
    assert.match(ui.text(), partial);
    assert.doesNotMatch(ui.text(), low);
    assert.doesNotMatch(ui.text(), warning);
    ui.tick();
    await ui.answer({ ...report, ssh: { ...ssh, failed: 9 } });
    assert.match(ui.text(), low);
    ui.stop();
  });

  test(lang + ' · пауза, отдельное правило, нет замеров и пустая история', async () => {
    const ui = screen(lang);
    await ui.answer({
      ...report,
      at: 0,
      ssh: null,
      ssh_guard: 'optin_on',
      storage_ok: false,
      notification: 'failed',
      settings: { ...settings, protection_paused: true, fail2ban_enabled: true },
      metrics: {
        cpu_percent: null,
        ram_percent: null,
        disk_percent: null,
        rx_bytes_sec: null,
        tx_bytes_sec: null,
      },
    });
    assert.equal(ui.all('a')[0].props.href, '/new/settings?tab=general');
    assert.match(ui.text(), ru ? /Автозащита на паузе/ : /Protection is paused/);
    assert.match(ui.text(), ru ? /Включено отдельно/ : /Enabled separately/);
    assert.match(ui.text(), ru ? /Ждём первый замер/ : /Awaiting first sample/);
    assert.match(ui.text(), ru ? /Нет свежих данных/ : /No fresh data/);
    assert.match(ui.text(), ru ? /Нет данных о нагрузке/ : /No resource or network usage data/);
    assert.doesNotMatch(ui.text(), /Замер Core устарел|Core sample is stale/);
    assert.match(ui.text(), /panel-security/);
    assert.match(ui.text(), ru ? /нет записей HTTP/ : /No HTTP records/);
    assert.doesNotMatch(ui.text(), /1970|NaN|undefined|MiB|Ошибка доставки|Delivery failed/);
    assert.equal(ui.all('dd').length, 4);
    ui.stop();
  });
}

test('метрики и история отличают ноль от пропуска, часы агрегируются в интервалы', async () => {
  const ui = screen();
  const period = { at: hour, requests: 0, limited: 0, denied: 0, errors: 0 };
  const history = [period, { ...period, at: hour - 3600, requests: 15, limited: 2, denied: 1, errors: 3 }];
  await ui.answer({ ...report, history });
  assert.match(ui.text(), /CPUНет данныхRAM0%Диск Core90%/);
  assert.match(ui.text(), /1 MiB\/s.*1 KiB\/s/);
  assert.match(ui.text(), /свободное место/);
  assert.match(ui.text(), /Запросы15Ограничено2Отказы1Ошибки3/);
  const bars = () => ui.all('button').filter((el) => el.props['data-empty'] != null);
  assert.equal(bars().length, 24);
  assert.match(bars().at(-1).props['aria-label'], /Запросы · 0/);
  assert.match(bars().at(-3).props['aria-label'], /Нет записей/);
  ui.button('30 дней').onClick();
  ui.render();
  assert.equal(ui.calls.at(-1).path, 'panel/security?days=30');
  assert.equal(bars().length, 0);
  await ui.answer({ ...report, history });
  assert.equal(bars().length, 30);
  assert.match(ui.text(), /2 \/ 720/);
  assert.match(bars().at(-1).props['aria-label'], /Запросы · 15 · HTTP 429 · 2 · 2\/24 ч/);
  ui.stop();
});

test('возраст SSH учитывает задержку ответа, даже когда замер Core ещё свежий', async () => {
  const ui = screen();
  const sample = { ...report, ssh: { ...ssh, at: at - 120, failed: 9 } };
  await ui.answer(sample);
  ui.tick();
  await ui.answer(sample);
  assert.match(ui.text(), /Отказы ниже порога/);
  ui.button('Обновить сервер').onClick();
  ui.render();
  ui.advance(1);
  await ui.answer(sample);
  assert.match(ui.text(), /Нет свежих данных.*axottle-ssh\.timer/);
  assert.doesNotMatch(ui.text(), /Замер Core устарел|Отказы ниже порога|Fail2Ban · работает/);
  assert.match(ui.text(), /Диск Core90%/);
  ui.stop();
});

test('уже первый ответ может устареть, история сохраняет состояние на момент замера', async () => {
  const ui = screen();
  const events = ['login', 'ssh'].map((kind) => ({
    kind,
    start: hour,
    last: at,
    peak: 12,
    delivered: false,
    active: true,
  }));
  const history = [{ at: hour, requests: 42, limited: 1, denied: 15, errors: 0 }];
  ui.advance(91);
  await ui.answer({ ...report, events, history });
  assert.match(ui.text(), /Замер Core устарел/);
  assert.match(ui.text(), /Активные события при замере2/);
  assert.match(ui.text(), /остаётся открытым/);
  assert.match(ui.text(), /Запросы42/);
  assert.match(ui.text(), /Активно при замере/);
  assert.doesNotMatch(ui.text(), /Частые отказы при входе|Частые отказы SSH|Fail2Ban · работает/);
  ui.stop();
});

test('замер из будущего указывает на расхождение часов', async () => {
  const ui = screen();
  const future = at + 3600;
  await ui.answer({ ...report, at: future, ssh: { ...ssh, at: future, failed: 9 } });
  assert.match(ui.text(), /опережает часы устройства/);
  assert.doesNotMatch(ui.text(), /Замер Core устарел|Отказы ниже порога|Fail2Ban · работает/);
  ui.stop();
});

test('после скрытия вкладки прежний замер не подтверждает норму даже при смене периода и сохранении', async () => {
  const ui = screen();
  const sample = { ...report, ssh: { ...ssh, failed: 9 } };
  await ui.answer(sample);
  assert.match(ui.text(), /Отказы ниже порога/);
  ui.field().onChange({ target: { value: '12' } });
  ui.visible(false);
  ui.advance(300);
  ui.visible(true);
  ui.render();
  assert.match(ui.text(), /Замер Core устарел/);
  assert.doesNotMatch(ui.text(), /Отказы ниже порога/);
  await ui.answer(sample);
  assert.match(ui.text(), /Замер Core устарел/);
  assert.doesNotMatch(ui.text(), /Отказы ниже порога|Fail2Ban · работает/);
  assert.equal(ui.field().value, 12);
  ui.button('7 дней').onClick();
  ui.render();
  await ui.answer(sample);
  assert.match(ui.text(), /Замер Core устарел/);
  const saving = ui.submit();
  const updated = { ...settings, revision: 2, ssh_threshold: 12 };
  await ui.answer({ ...sample, settings: updated, ssh_guard: 'external' });
  await saving;
  assert.match(ui.text(), /Настройки сохранены/);
  assert.match(ui.text(), /Замер Core устарел/);
  assert.match(ui.text(), /Правило SSH в Fail2Ban · Управляет сервер/);
  assert.doesNotMatch(ui.text(), /Отказы ниже порога|Fail2Ban · работает/);
  ui.stop();
});

test('после ошибки загрузки периода можно вернуться к суткам без потери черновика', async () => {
  const ui = screen();
  await ui.answer();
  ui.field().onChange({ target: { value: '12' } });
  ui.button('30 дней').onClick();
  ui.render();
  await ui.answer(new APIError(503));
  assert.match(ui.text(), /Не удалось получить историю/);
  ui.button('24 часа').onClick();
  ui.render();
  assert.equal(ui.calls.at(-1).path, 'panel/security?days=1');
  await ui.answer({ ...report, settings: { ...settings, revision: 2, ssh_threshold: 16 } });
  assert.match(ui.text(), /Настройки изменились/);
  assert.equal(ui.field().value, 12);
  assert.ok(ui.button('Сохранить').disabled);
  ui.button('Сбросить правки').onClick();
  ui.render();
  assert.equal(ui.field().value, 16);
  ui.stop();
});

test('пропавшая сводка сохраняет открытое предупреждение выше завершённых событий', async () => {
  const ui = screen();
  const event = { kind: 'ssh', start: hour, last: at, peak: 19, delivered: true, active: true };
  const events = [
    ...Array.from({ length: 7 }, (_, i) => ({ ...event, kind: 'login', start: hour + i, active: false })),
    event,
  ];
  await ui.answer({ ...report, ssh: { ...ssh, at: at - 151 }, events });
  assert.match(ui.text(), /остаётся открытым/);
  assert.doesNotMatch(ui.text(), /Частые отказы SSH/);
  const rows = ui.all('div').filter((e) => e.props.className === 'event');
  assert.equal(rows.length, 6);
  assert.match(rows[0].text, /Отказы SSH.*Активно.*Пик · 19/);
  ui.stop();
});

test('возврат во время PUT сохраняет ввод и скрывает просроченную сводку без лишнего GET', async () => {
  const ui = screen();
  await ui.answer({ ...report, at: at - 80, ssh: { ...ssh, at: at - 145, failed: 9 } });
  assert.match(ui.text(), /Отказы ниже порога/);
  ui.field().onChange({ target: { value: '17' } });
  ui.render();
  const saving = ui.submit();
  const put = ui.calls.at(-1);
  assert.equal(put.method, 'PUT');
  ui.visible(false);
  ui.advance(20);
  ui.visible(true);
  ui.render();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.field().value, 17);
  assert.match(ui.text(), /Замер Core устарел/);
  assert.doesNotMatch(ui.text(), /Отказы ниже порога|Fail2Ban · работает/);
  await ui.answer({ ...report, settings: { ...put.body, revision: 2 } });
  await saving;
  ui.stop();
});

test('опрос видимой вкладки не перекрывается, поздние ответы не подменяют период или PUT', async () => {
  const ui = screen();
  assert.equal(ui.calls[0].path, 'panel/security?days=1');
  ui.visible(false);
  ui.visible(true);
  assert.equal(ui.calls.length, 1);
  await ui.answer();
  ui.visible(false);
  ui.visible(true);
  const old = ui.calls.at(-1);
  ui.button('7 дней').onClick();
  ui.render();
  assert.ok(old.signal.aborted);
  await ui.answer({ ...report, ssh: null });
  await ui.answer(report, old);
  assert.match(ui.text(), /Нет свежих данных/);

  ui.field().onChange({ target: { value: '12' } });
  ui.render();
  ui.tick();
  const late = ui.calls.at(-1);
  const saving = ui.submit();
  const put = ui.calls.at(-1);
  assert.equal(put.path, 'panel/security?days=7');
  assert.equal(put.method, 'PUT');
  assert.deepEqual(put.body, { ...settings, ssh_threshold: 12 });
  await ui.answer({ ...report, settings: { ...put.body, revision: 2 } });
  await saving;
  await ui.answer(report, late);
  assert.match(ui.text(), /Настройки сохранены/);
  assert.equal(ui.field().value, 12);
  assert.equal(ui.calls.length, 5);
  ui.stop();
});

test('черновик переживает сбой опроса, но очищается при потере доступа', async () => {
  const ui = screen();
  await ui.answer();
  ui.field().onChange({ target: { value: '18' } });
  ui.render();
  assert.match(ui.text(), /Частые отказы SSH/);
  ui.tick();
  await ui.answer(new APIError(503));
  assert.equal(ui.field().value, 18);
  assert.ok(ui.button('Сохранить').disabled);
  assert.doesNotMatch(ui.text(), /Частые отказы SSH/);
  ui.button('Обновить сервер').onClick();
  ui.render();
  await ui.answer();
  assert.equal(ui.field().value, 18);
  assert.equal(ui.button('Сохранить').disabled, false);
  ui.tick();
  await ui.answer(new APIError(403));
  assert.equal(ui.all('form').length, 0);
  assert.match(ui.text(), /сессия владельца/);
  ui.stop();
});

test('409 блокирует повторную запись до получения текущей версии и сброса', async () => {
  const ui = screen();
  await ui.answer();
  ui.field().onChange({ target: { value: '12' } });
  ui.render();
  const saving = ui.submit();
  await ui.answer(new APIError(409));
  await saving;
  assert.ok(ui.button('Сохранить').disabled);
  assert.ok(ui.button('Сбросить правки').disabled);
  assert.equal(ui.calls.length, 3);
  assert.equal(ui.calls.at(-1).method, undefined);
  await ui.answer({ ...report, settings: { ...settings, revision: 2, ssh_threshold: 15 } });
  assert.equal(ui.field().value, 12);
  assert.equal(ui.all('div').filter((el) => el.props.role === 'alert').length, 1);
  assert.ok(ui.button('Сохранить').disabled);
  assert.equal(ui.button('Сбросить правки').disabled, false);
  ui.button('Сбросить правки').onClick();
  ui.render();
  assert.equal(ui.field().value, 15);
  assert.equal(ui.all('div').filter((el) => el.props.role === 'alert').length, 0);
  ui.stop();
});

test('некорректный ответ не подтверждает сохранение или загрузку', async () => {
  const ui = screen();
  await ui.answer({ ...report, settings: {} });
  assert.equal(ui.all('form').length, 0);
  assert.match(ui.text(), /Сводка недоступна/);
  ui.tick();
  await ui.answer();
  ui.field().onChange({ target: { value: '18' } });
  ui.render();
  const saving = ui.submit();
  await ui.answer({});
  await saving;
  assert.match(ui.text(), /Сохранение не подтверждено/);
  assert.equal(ui.field().value, 18);
  ui.stop();
});

test('отказы входа в панель, состояние службы и правило SSH независимы', async () => {
  const ui = screen();
  const events = [{ kind: 'login', start: hour, last: at, peak: 12, delivered: false, active: true }];
  const sample = { ...report, ssh: { ...ssh, failed: 7 }, events };
  await ui.answer({ ...sample, ssh_guard: 'optin_off', settings: { ...settings, fail2ban_enabled: true } });
  assert.match(ui.text(), /Активные события1/);
  assert.match(ui.text(), /Частые отказы при входе в панель/);
  assert.doesNotMatch(ui.text(), /Частые отказы SSH/);
  assert.match(ui.text(), /Ожидаем подтверждения изменения/);
  let time = at;
  for (const [ssh_guard, label] of [
    ['optin_error', 'Ошибка службы'],
    ['optin_off', 'Выключено'],
    ['external', 'Управляет сервер'],
    ['unavailable', 'Недоступно'],
    ['unknown', 'Нет подтверждения'],
  ]) {
    ui.tick();
    time += 30;
    await ui.answer({ ...sample, ssh_guard, at: time, ssh: { ...sample.ssh, at: time - 60 } });
    assert.ok(ui.text().includes('Правило SSH в Fail2Ban · ' + label));
    assert.match(ui.text(), /Fail2Ban · работает/);
  }
  ui.stop();
});

test('состояние Telegram учитывает паузу, настройку канала и выбор владельца', async () => {
  const ui = screen();
  await ui.answer({ ...report, notification: 'failed' });
  assert.match(ui.text(), /Оповещения TelegramОшибка доставки/);
  ui.tick();
  await ui.answer({ ...report, notification: 'sent', settings: { ...settings, telegram: false } });
  assert.match(ui.text(), /Оповещения TelegramВыключены/);
  ui.tick();
  await ui.answer({ ...report, notification: 'unconfigured' });
  ui.field().onChange({ target: { value: '12' } });
  ui.render();
  assert.match(ui.text(), /Нет канала/);
  assert.ok(ui.button('Сохранить').disabled);
  ui.all('input')
    .find((el) => el.props.type === 'checkbox')
    .props.onChange({ target: { checked: false } });
  ui.render();
  assert.equal(ui.button('Сохранить').disabled, false);
  ui.stop();
});

for (const language of ['ru', 'en']) {
  test(language + ' · timer expires SSH and Core independently, even during a slow request', async () => {
    for (const mode of ['Defense', 'Protection']) {
      const ui = screen(language, mode);
      const sample = () =>
        ui
          .all('section')
          .map((el) => el.props['data-ssh-sample'] ?? el.props['data-protection-sample'])
          .find(Boolean);
      await ui.answer({ ...report, at: at - 79, ssh: { ...ssh, at: at - 146, failed: 9 } });
      assert.equal(sample(), 'fresh');
      ui.visible(false);
      ui.visible(true);
      ui.expire(5);
      assert.equal(sample(), 'stale');
      assert.doesNotMatch(ui.text(), /ниже порога|below threshold|Поступает|Reporting/);
      if (mode === 'Defense') {
        assert.match(ui.text(), /90%/);
        ui.expire(7);
        assert.doesNotMatch(ui.text(), /90%/);
      }
      assert.equal(ui.calls.length, 2);
      await ui.answer({ ...report, ssh: { ...ssh, partial: true } });
      assert.equal(sample(), 'partial');
      assert.doesNotMatch(ui.text(), /ниже порога|below threshold|Поступает|Reporting/);
      ui.stop();
    }
  });
  test(
    language + ' · malformed counters and missing partial flag cannot confirm normal SSH activity',
    async () => {
      for (const changes of [
        { failed: 2, peak: 3 },
        { accepted: 4999 },
        { at: at + 1 },
        { partial: undefined, failed: 8 },
      ]) {
        const ui = screen(language);
        await ui.answer({ ...report, ssh: { ...ssh, ...changes } });
        assert.doesNotMatch(ui.text(), /ниже порога|below threshold/);
        assert.match(ui.text(), /Неполная выборка|Partial sample|Нет свежих данных|No fresh data/);
        ui.stop();
      }
    },
  );
}
test('threshold editor • mismatched PUT values retain the draft and require a fresh read before retry', async () => {
  const ui = screen();
  await ui.answer();
  ui.field().onChange({ target: { value: '16' } });
  ui.render();
  assert.equal(ui.all('form')[0].props['data-defense-draft'], true);
  assert.match(ui.text(), /Действует · 10/);
  const put = ui.submit();
  const previous = { ...report, settings: { ...settings, revision: 2 } };
  await ui.answer(previous);
  await put;
  assert.equal(ui.field().value, 16);
  assert.match(ui.text(), /Сохранение не подтверждено/);
  assert.equal(ui.button('Сохранить').disabled, true);
  assert.equal(ui.calls.at(-1).method, undefined);
  await ui.answer(previous);
  assert.match(ui.text(), /Настройки изменились/);
  assert.equal(ui.field().value, 16);
  assert.equal(ui.calls.length, 3);
  ui.stop();
});
test('threshold editor • out-of-range values are visibly invalid and cannot be submitted', async () => {
  const ui = screen();
  await ui.answer();
  for (const value of ['2', '1001', '5.2', '']) {
    ui.field().onChange({ target: { value } });
    ui.render();
    assert.equal(ui.field()['aria-invalid'], true);
    assert.equal(ui.button('Сохранить').disabled, true);
    await ui.submit();
  }
  assert.equal(ui.calls.length, 1);
  ui.stop();
});
test('automatic protection • confirmations close on changed revision or guard availability', async () => {
  const ui = screen('ru', 'Protection');
  const optin = { ...report, ssh_guard: 'optin_off' };
  await ui.answer(optin);
  ui.button('Автоматическая защита').onClick();
  ui.render();
  assert.ok(ui.button('Приостановить'));
  ui.tick();
  const v2 = { ...optin, settings: { ...settings, revision: 2 } };
  await ui.answer(v2);
  ui.render();
  assert.doesNotMatch(ui.text(), /Приостановить защиту/);
  assert.match(ui.text(), /Настройки изменились/);
  ui.button('Fail2Ban · SSH').onClick();
  ui.render();
  assert.ok(ui.button('Включить Fail2Ban'));
  ui.tick();
  await ui.answer({ ...v2, ssh_guard: 'optin_error' });
  ui.render();
  assert.doesNotMatch(ui.text(), /Включить Fail2Ban/);
  assert.match(ui.text(), /axottlev2-fail2ban.service/);
  assert.ok(ui.button('Fail2Ban · SSH').disabled);
  ui.tick();
  await ui.answer({ ...v2, ssh_guard: 'external' });
  assert.equal(ui.all('button').filter((el) => el.props.role === 'switch').length, 1);
  assert.match(ui.text(), /Управляет сервер/);
  ui.tick();
  await ui.answer({ ...v2, ssh_guard: 'unknown' });
  assert.match(ui.text(), /axottlev2-guard.timer/);
  assert.ok(ui.calls.every((c) => !c.method));
  ui.stop();
});
test('automatic protection • owner switch PATCH is single-shot, exact and independent of SSH', async () => {
  const ui = screen('en', 'Protection');
  const v = { ...report, ssh_guard: 'optin_off' };
  await ui.answer(v);
  ui.button('Automatic protection').onClick();
  ui.render();
  const pause = ui.button('Pause').onClick;
  pause();
  pause();
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.calls[1].method, 'PATCH');
  assert.deepEqual(ui.calls[1].body, { revision: 1, enabled: false });
  const paused = { ...v, settings: { ...settings, revision: 2, protection_paused: true } };
  await ui.answer(paused);
  assert.match(ui.text(), /Preference saved/);
  ui.button('Fail2Ban · SSH').onClick();
  ui.render();
  ui.button('Enable Fail2Ban').onClick();
  assert.deepEqual(ui.calls[2].body, { revision: 2, fail2ban_enabled: true });
  await ui.answer({ ...paused, settings: { ...paused.settings, revision: 3, fail2ban_enabled: true } });
  assert.match(ui.text(), /Applying/);
  assert.equal(ui.button('Automatic protection')['aria-checked'], false);
  ui.tick();
  await ui.answer({
    ...paused,
    ssh_guard: 'optin_on',
    settings: { ...paused.settings, revision: 3, fail2ban_enabled: true },
  });
  assert.match(ui.text(), /Rule enabled/);
  ui.stop();
});
test('automatic protection • ambiguous writes clear controls until re-read, access denials clear all details', async () => {
  for (const bad of [
    report,
    { ...report, settings: { ...settings, revision: 2 } },
    new APIError(409),
    new APIError(504),
    new APIError(401),
    new APIError(403),
  ]) {
    const ui = screen('ru', 'Protection');
    await ui.answer(report);
    ui.button('Автоматическая защита').onClick();
    ui.render();
    ui.button('Приостановить').onClick();
    await ui.answer(bad);
    assert.equal(ui.all('button').filter((el) => el.props.role === 'switch').length, 0);
    assert.doesNotMatch(ui.text(), /Выбор сохранён|Правило включено/);
    if ([401, 403].includes(bad.status)) {
      assert.equal(ui.calls.length, 2);
      assert.match(ui.text(), /доступ владельца/);
    } else {
      assert.equal(ui.calls.length, 3);
      assert.equal(ui.calls[2].method, undefined);
      await ui.answer(report);
      assert.match(ui.text(), bad.status === 409 ? /Настройки изменились/ : /Изменение не подтверждено/);
      assert.equal(ui.button('Автоматическая защита')['aria-checked'], true);
    }
    ui.stop();
  }
});

test('owner access denied by a pending GET cannot be restored by a late mutation response', async () => {
  for (const mode of ['Defense', 'Protection']) {
    const ui = screen('ru', mode);
    await ui.answer();
    if (mode === 'Defense') ui.field().onChange({ target: { value: '17' } });
    else ui.button('Автоматическая защита').onClick();
    ui.render();
    ui.tick();
    const reading = ui.calls.at(-1);
    if (mode === 'Defense') void ui.submit();
    else ui.button('Приостановить').onClick();
    assert.equal(ui.calls.length, 3);
    await ui.answer(new APIError(403), reading);
    assert.match(ui.text(), /владельца/);
    assert.equal(ui.all('form').length, 0);
    assert.equal(ui.all('button').filter((el) => el.props.role === 'switch').length, 0);
    await ui.answer({
      ...report,
      settings: {
        ...settings,
        revision: 2,
        ...(mode === 'Defense' ? { ssh_threshold: 17 } : { protection_paused: true }),
      },
    });
    assert.doesNotMatch(ui.text(), /Настройки сохранены|Выбор сохранён|Fail2Ban/);
    assert.equal(ui.calls.length, 3);
    ui.stop();
  }
});

test('editor · only plain integers may be saved, including after a rejected exponent', async () => {
  const ui = screen();
  await ui.answer();
  for (const value of ['3e1', '3.0000000000000001', '0']) {
    ui.field().onChange({ target: { value } });
    ui.render();
    assert.equal(ui.field()['aria-invalid'], true);
    assert.equal(String(ui.field().value), value);
    await ui.submit();
  }
  assert.equal(ui.calls.length, 1);
  ui.field().onChange({ target: { value: '19' } });
  ui.render();
  assert.equal(ui.button('Сохранить').disabled, false);
  const saving = ui.submit();
  await ui.submit();
  ui.render();
  assert.equal(ui.calls.length, 2);
  assert.doesNotMatch(ui.text(), /Сохранение не подтверждено/);
  assert.equal(ui.calls.at(-1).body.ssh_threshold, 19);
  await ui.answer({ ...report, settings: { ...settings, revision: 2, ssh_threshold: 19 } });
  await saving;
  ui.stop();
});

test('editor · a negative acknowledgment with matching fields never confirms a save', async () => {
  for (const negative of [
    { ok: false },
    { success: false },
    { error: 'denied' },
    { error_message: 'unavailable' },
  ]) {
    const ui = screen();
    await ui.answer();
    ui.field().onChange({ target: { value: '23' } });
    ui.render();
    const saving = ui.submit();
    await ui.answer({ ...report, ...negative, settings: { ...settings, revision: 2, ssh_threshold: 23 } });
    await saving;
    assert.doesNotMatch(ui.text(), /Настройки сохранены/);
    assert.match(ui.text(), /Сохранение не подтверждено/);
    assert.equal(ui.all('form')[0].props['data-defense-draft'], true);
    ui.stop();
  }
});

test('alerts · event delivery cannot be inferred from a non-boolean flag', async () => {
  const ui = screen();
  await ui.answer({
    ...report,
    events: [{ kind: 'ssh', start: hour, last: at, active: true, peak: 7, delivered: 'false' }],
  });
  assert.doesNotMatch(ui.text(), /Telegram ✓|Telegram принял/);
  assert.match(ui.text(), /Сводка недоступна/);
  ui.stop();
});

test('editor · a delayed lower revision cannot replace the last confirmed settings', async () => {
  const ui = screen();
  await ui.answer({ ...report, settings: { ...settings, revision: 2, ssh_threshold: 37 } });
  ui.tick();
  await ui.answer();
  assert.equal(ui.field().value, 37);
  assert.match(ui.text(), /Сводка недоступна/);
  ui.tick();
  await ui.answer({ ...report, settings: { ...settings, revision: 3, ssh_threshold: 38 } });
  assert.equal(ui.field().value, 38);
  assert.doesNotMatch(ui.text(), /Сводка недоступна/);
  ui.stop();
});

for (const language of ['ru', 'en']) {
  const ru = language === 'ru';
  test(language + ' · channel status follows saved settings, even when the owner edits a draft', async () => {
    const ui = screen(language);
    const alerts = () => ui.all('div').find((el) => el.props['data-defense-alerts']);
    const channel = () => alerts()?.props['data-channel'];
    const checkbox = () => ui.all('input').find((el) => el.props.type === 'checkbox').props;
    const saved = { ...report, notification: 'sent', settings: { ...settings, telegram: false } };
    await ui.answer(saved);
    assert.equal(channel(), 'disabled');
    assert.doesNotMatch(alerts().text, /Telegram принял|Telegram accepted/);
    checkbox().onChange({ target: { checked: true } });
    ui.render();
    assert.equal(channel(), 'disabled');
    assert.match(alerts().text, ru ? /не сохранено/ : /unsaved/);
    assert.match(alerts().text, ru ? /активной автозащите/ : /automatic protection are on/);
    assert.match(
      alerts().text,
      ru
        ? /приостановок разрешённого автовосстановления защиты нод/
        : /suspensions of automatic protection recovery/,
    );
    ui.tick();
    await ui.answer(new APIError(503));
    assert.equal(channel(), 'offline');
    assert.equal(checkbox().checked, true);
    ui.tick();
    await ui.answer(saved);
    assert.equal(channel(), 'disabled');
    const saving = ui.submit();
    assert.equal(ui.calls.at(-1).body.telegram, true);
    await ui.answer({ ...report, notification: 'sent', settings: { ...settings, revision: 2 } });
    await saving;
    assert.equal(channel(), 'sent');
    assert.match(alerts().text, ru ? /Прочтение не отслеживается/ : /Read receipts are unavailable/);
    ui.tick();
    await ui.answer({
      ...report,
      notification: 'sent',
      settings: { ...settings, revision: 3, protection_paused: true },
    });
    assert.equal(channel(), 'paused');
    assert.doesNotMatch(alerts().text, /Telegram принял|Telegram accepted/);
    assert.match(alerts().text, ru ? /не отправляет/ : /does not send/);
    ui.stop();
  });

  test(language + ' · stale service samples do not imply that a requested SSH rule is active', async () => {
    const ui = screen(language);
    const rule = () => ui.all('div').find((el) => el.props['data-ssh-guard']);
    const pending = { ...report, ssh_guard: 'optin_off', settings: { ...settings, fail2ban_enabled: true } };
    await ui.answer(pending);
    assert.equal(rule().props['data-rule-state'], 'pending');
    assert.match(
      rule().text,
      ru ? /Сейчас · Выключено.*Запрошено · Включить/ : /Current · Off.*Requested · Enable/,
    );
    ui.tick();
    await ui.answer({ ...pending, ssh: { ...ssh, at: at - 180 } });
    assert.doesNotMatch(rule().text, /Fail2Ban · работает|Fail2Ban · running/);
    assert.equal(rule().props['data-rule-state'], 'pending');
    for (const [ssh_guard, state] of [
      ['optin_on', 'enabled'],
      ['external', 'external'],
      ['optin_error', 'warning'],
    ]) {
      ui.tick();
      await ui.answer({ ...pending, ssh_guard });
      assert.equal(rule().props['data-rule-state'], state);
      assert.doesNotMatch(rule().text, /Запрошено ·|Requested ·/);
    }
    ui.stop();
  });
}

test('alerts · absent and unknown owner channels cannot be switched on', async () => {
  for (const notification of ['unconfigured', 'other', null]) {
    const ui = screen();
    await ui.answer({ ...report, notification, settings: { ...settings, telegram: false } });
    const checkbox = ui.all('input').find((el) => el.props.type === 'checkbox').props;
    assert.ok(checkbox.disabled);
    checkbox.onChange({ target: { checked: true } });
    ui.render();
    await ui.submit();
    assert.equal(ui.calls.length, 1);
    ui.stop();
  }
});

const backupStamp = (seconds) => new Date(seconds * 1000).toISOString();
const backup = {
  checked_at: at,
  state: 'fresh',
  backup_at: backupStamp(at - 7200),
  restore_at: backupStamp(at - 3600),
  restore_ok: true,
  offsite: true,
  encrypted: true,
  interval_hours: 24,
  duration_seconds: 12,
};
const backupPart = (ui, part) => ui.all('div').find((el) => el.props[part] !== undefined);
const backupState = (ui) => backupPart(ui, 'data-backup-state')?.props['data-backup-state'];
const restoreState = (ui) => backupPart(ui, 'data-restore-state')?.props['data-restore-state'];

for (const lang of ['ru', 'en']) {
  test(lang + ' · разделяет возраст копии, пробное восстановление и диск Core', async () => {
    const ui = screen(lang);
    await ui.answer({ ...report, backup });
    assert.equal(backupState(ui), 'fresh');
    assert.equal(restoreState(ui), 'passed');
    assert.match(ui.text(), lang === 'ru' ? /2 часа назад/ : /2 hours ago/);
    assert.match(backupPart(ui, 'data-core-space').text, /10%/);
    assert.deepEqual(
      ui
        .all('time')
        .map((el) => el.props.dateTime)
        .filter((v) => v === backup.backup_at || v === backup.restore_at),
      [backup.backup_at, backup.restore_at],
    );
    ui.tick();
    await ui.answer({
      ...report,
      at: 0,
      backup: { ...backup, restore_at: backupStamp(at - 7201), offsite: false, encrypted: false },
    });
    assert.equal(restoreState(ui), 'previous');
    assert.match(ui.text(), lang === 'ru' ? /Без шифрования/ : /Unencrypted/);
    assert.equal(backupPart(ui, 'data-core-space').props['data-core-space'], 'unknown');
    ui.tick();
    await ui.answer({ ...report, backup: { ...backup, restore_ok: false } });
    assert.equal(restoreState(ui), 'failed');
    ui.tick();
    await ui.answer({ ...report, backup: { ...backup, restore_at: undefined, restore_ok: undefined } });
    assert.equal(restoreState(ui), 'missing');
    ui.tick();
    await ui.answer(new APIError(403));
    assert.equal(backupState(ui), undefined);
    assert.equal(restoreState(ui), undefined);
    assert.equal(backupPart(ui, 'data-core-space'), undefined);
    ui.stop();
  });
}

test('Срок копии и возраст отчёта истекают независимо от замера Core и задержанного GET', async () => {
  const ui = screen();
  await ui.answer({ ...report, at: at - 5, backup: { ...backup, backup_at: backupStamp(at - 86400 + 30) } });
  ui.tick();
  ui.render();
  assert.equal(backupState(ui), 'fresh');
  ui.expire(1);
  assert.equal(backupState(ui), 'stale');
  ui.expire(55);
  assert.equal(backupPart(ui, 'data-core-space').props['data-core-space'], 'unknown');
  assert.equal(restoreState(ui), 'passed');
  ui.expire(5);
  assert.equal(backupState(ui), 'outdated');
  assert.equal(restoreState(ui), undefined);
  await ui.answer({ ...report, at: at + 91, backup });
  assert.equal(backupState(ui), 'outdated');
  assert.equal(backupPart(ui, 'data-core-space').props['data-core-space'], 'measured');
  ui.tick();
  await ui.answer({ ...report, at: at + 121, backup: { ...backup, checked_at: at + 121 } });
  assert.equal(backupState(ui), 'fresh');
  ui.stop();
});

test('Ошибки отчёта не скрывают другие данные и не выводят содержимое файла', async () => {
  for (const [expected, patch] of [
    ['empty', { state: 'empty' }],
    ['missing', { state: 'missing' }],
    ['unavailable', { state: 'unavailable' }],
    ['invalid', { state: 'invalid' }],
    ['invalid', { state: 'not_known' }],
    ['invalid', { restore_ok: undefined }],
    ['invalid', { restore_at: null }],
    ['invalid', { backup_at: backupStamp(at + 1) }],
    ['invalid', { interval_hours: 0 }],
    ['invalid', { encrypted: 'true' }],
    ['invalid', { duration_seconds: -1 }],
    ['invalid', { checked_at: null }],
    ['invalid', { restore_at: 'private-name' }],
  ]) {
    const ui = screen();
    await ui.answer({ ...report, backup: { ...backup, ...patch, location: 'private-name' } });
    assert.equal(backupState(ui), expected, JSON.stringify(patch));
    assert.equal(restoreState(ui), undefined);
    assert.doesNotMatch(ui.text(), /private-name/);
    assert.match(backupPart(ui, 'data-core-space').text, /10%/);
    ui.stop();
  }
});
