'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { pollVisible } = require('../components/new/operations/poll.cjs');

const hour = 1766160000;
const at = hour + 59;
const ssh = { at: at - 60, failed: 10, accepted: 2, sources: 3, peak: 6, partial: false, fail2ban: true, crowdsec: null };
const settings = {
  revision: 1, login_rps: 1, api_rps: 60, web_rps: 100, ssh_threshold: 10,
  login_threshold: 10, denied_threshold: 20, limited_threshold: 1,
  telegram: true, protection_paused: false, fail2ban_enabled: false,
};
const report = {
  at, ssh, settings, storage_ok: true, notification: 'ready', ssh_guard: 'active',
  metrics: { cpu_percent: null, ram_percent: 0, disk_percent: 90, rx_bytes_sec: 1048576, tx_bytes_sec: 1024 },
  events: [], history: [],
};
class APIError extends Error {
  constructor(status) { super(); this.status = status; }
}
const js = ts.transpileModule(fs.readFileSync(require.resolve('../components/new/operations/defense.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Exercise the real poller, JSX and handlers with a manual clock and deferred owner API.
function screen(lang = 'ru') {
  const calls = [], page = new EventTarget();
  let slots, index, clean, deps, timer, tree;
  let now = at;
  class ClockDate extends Date {
    static now() { return now * 1000; }
  }
  const states = new Map();
  const hooks = {
    useState(initial) {
      const current = slots, i = index++;
      if (!(i in current)) current[i] = initial;
      return [current[i], (v) => { current[i] = typeof v === 'function' ? v(current[i]) : v; }];
    },
    useRef(initial) { return slots[index++] ??= { current: initial }; },
    useEffect(effect, next) {
      if (!deps || next.some((v, i) => v !== deps[i])) {
        clean?.();
        deps = next;
        clean = effect();
      }
    },
  };
  const clock = {
    setTimeout(fn, delay) {
      assert.equal(delay, 30000);
      assert.equal(timer, undefined);
      return timer = fn;
    },
    clearTimeout(id) { if (id === timer) timer = undefined; },
  };
  const modules = {
    react: hooks, 'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { RefreshCw: 'svg' },
    '@/lib/state': { useText: () => (ru, en) => lang === 'ru' ? ru : en },
    '@/lib/api': { APIError, request(path, options) {
      assert.equal(options.project, '');
      const { promise, resolve, reject } = Promise.withResolvers();
      calls.push({ path, ...options, resolve, reject });
      return promise;
    } },
    './poll.cjs': { pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) },
    '../button': { Button: 'button' }, '../input': { Input: 'input' }, '../card': { Card: 'section' },
    './defense.module.css': { default: new Proxy({}, { get: (_, k) => k }) },
  };
  const exports = {};
  new Function('require', 'exports', 'Date', 'document', js)((name) => modules[name], exports, ClockDate, page);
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
    return [{ ...el, text: children.filter((c) => !c.props).map((c) => c.text).join('') }, ...children];
  }
  function render() { tree = visit({ type: exports.Defense, props: {} }); }
  render();
  const all = (type) => tree.filter((el) => el.type === type);
  const button = (label) => all('button').find((el) => (el.props['aria-label'] ?? el.text) === label).props;
  return {
    calls, render, all, button,
    text: () => tree[0].text,
    field: () => all('input').find((el) => el.props['aria-label'] === 'Отказы SSH за 5 минут').props,
    submit: () => all('form')[0].props.onSubmit({ preventDefault() {} }),
    tick() { now += 30; const fn = timer; timer = undefined; fn(); },
    advance(seconds) { now += seconds; },
    visible(value) { page.hidden = !value; page.dispatchEvent(new Event('visibilitychange')); },
    stop() { clean(); assert.equal(timer, undefined); },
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
    await ui.answer({ ...report, at: at - 60, ssh: { ...ssh, at: at - 120, failed: 1, peak: 1 } });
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
    await ui.answer({ ...report, at: 0, ssh: null, ssh_guard: 'optin_on', storage_ok: false,
      notification: 'failed', settings: { ...settings, protection_paused: true, fail2ban_enabled: true },
      metrics: { cpu_percent: null, ram_percent: null, disk_percent: null, rx_bytes_sec: null, tx_bytes_sec: null },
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
  const events = ['login', 'ssh'].map((kind) => ({ kind, start: hour, last: at, peak: 12, delivered: false, active: true }));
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
  const events = [...Array.from({ length: 7 }, (_, i) => ({ ...event, kind: 'login', start: hour + i, active: false })), event];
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
    ['optin_error', 'Ошибка службы'], ['optin_off', 'Выключено'], ['external', 'Управляет сервер'],
    ['unavailable', 'Недоступно'], ['unknown', 'Нет подтверждения'],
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
  ui.all('input').at(-1).props.onChange({ target: { checked: false } });
  ui.render();
  assert.equal(ui.button('Сохранить').disabled, false);
  ui.stop();
});
