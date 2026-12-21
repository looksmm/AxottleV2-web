'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ServiceRepair, reportClock } = require('../components/new/operations/repair.cjs');

const props = () => ({
  canAuthorize: true, busy: false, clock: () => Date.parse('2026-12-20T09:00:20Z'),
  schedule: { minutes: 30, revision: 's1' },
  n: {
    node_id: 'edge', online: true, check_status: 'ok', checked_at: '2026-12-20T09:00:00Z', fail2ban_unit: 'healthy', crowdsec_unit: 'healthy',
    recovery: { state: 'off', revision: 'initial', supported: true, eligible: ['fail2ban', 'crowdsec'] },
  },
});

function screen(input = props(), { en = false, save = async () => true } = {}) {
  const calls = [];
  let key, slots = [], next, tree;
  const React = {
    createElement(type, args, ...children) {
      return { type, args: args ?? {}, children: children.flat() };
    },
    useState(initial) {
      const current = slots, i = next++;
      if (!(i in current)) current[i] = initial;
      return [current[i], value => { current[i] = value; }];
    },
    useRef(initial) { return slots[next++] ??= { current: initial }; },
  };
  function visit(el) {
    if (el == null || typeof el === 'boolean') return [];
    if (!el.type) return [{ text: String(el) }];
    if (typeof el.type === 'function') {
      if (el.args.key !== key) { key = el.args.key; slots = []; }
      next = 0;
      return visit(el.type(el.args));
    }
    const children = el.children.flatMap(visit);
    return [{ ...el, text: children.filter(v => !v.type).map(v => v.text).join(' ') }, ...children];
  }
  function render() {
    tree = visit(ServiceRepair({
      ...input, React, Button: 'button', t: (ru, english) => en ? english : ru,
      save: body => { calls.push(body); return save(body); },
    }));
    if (!tree.some(el => el.type === 'button')) key = undefined;
  }
  const all = type => tree.filter(el => el.type === type);
  const radios = () => all('input').filter(el => el.args.type === 'radio');
  function choose(name) { radios().find(v => v.args.value === name).args.onChange(); render(); }
  function confirm() {
    const checkbox = all('input').find(v => v.args.type === 'checkbox').args;
    assert.equal(checkbox.disabled, false);
    checkbox.onChange({ target: { checked: true } });
    render();
  }
  render();
  return { calls, render, all, radios, choose, confirm, button: () => all('button')[0]?.args,
    text: () => tree[0]?.text ?? '' };
}

test('старый Core без состояния восстановления не добавляет управление', () => {
  const p = props();
  delete p.n.recovery;
  assert.equal(screen(p).text(), '');
});

for (const en of [false, true]) {
  const lang = en ? 'en' : 'ru';
  test(lang + ' · одна служба, резервный вход, предупреждение и явное согласие', async () => {
    const ui = screen(props(), { en });
    assert.match(ui.text(), en ? /24 hours/ : /24 часа/);
    assert.match(ui.text(), en ? /backup access/ : /резервный вход/);
    assert.match(ui.text(), en ? /lock me out/ : /заблокировать мой доступ/);
    assert.equal(ui.button().disabled, true);
    await ui.button().onClick();
    assert.deepEqual(ui.calls, []);
    ui.choose('fail2ban');
    assert.equal(ui.button().disabled, true);
    ui.confirm();
    assert.equal(ui.button().disabled, false);
    ui.choose('crowdsec');
    assert.equal(ui.button().disabled, true);
    ui.confirm();
    await ui.button().onClick();
    assert.deepEqual(ui.calls, [{ node_id: 'edge', service: 'crowdsec', revision: 'initial', confirmed: true }]);
  });

  test(lang + ' · устаревший агент и ноды «Только боты» остаются без кнопки запуска', () => {
    const p = props();
    p.n.recovery.supported = false;
    const ui = screen(p, { en });
    assert.match(ui.text(), en ? /updated agent/ : /обновлённый агент/);
    assert.match(ui.text(), en ? /Bots-only/ : /Только боты/);
    assert.equal(ui.button(), undefined);
  });

  test(lang + ' · для отключения не требуется ни агент, ни расписание', async () => {
    for (const state of ['armed', 'queued', 'recovered', 'blocked']) {
      const p = props();
      p.n.online = false;
      p.n.recovery = { state, reason: 'failed', revision: 'r2', service: 'fail2ban', supported: false, eligible: [] };
      p.schedule.minutes = 0;
      const ui = screen(p, { en });
      assert.match(ui.text(), en ? /already sent/ : /уже переданное агенту/);
      assert.equal(ui.all('input').length, 0);
      assert.equal(ui.button().disabled, false);
      await ui.button().onClick();
      assert.deepEqual(ui.calls, [{ node_id: 'edge', service: '', revision: 'r2', confirmed: true }]);
    }
  });
}

test('отзыв прав и неподтверждённое состояние исключают управление', () => {
  for (const mutate of [
    p => { p.canAuthorize = false; },
    p => { p.canAuthorize = 1; },
    p => { p.n.online = false; },
    p => { p.schedule.minutes = 0; },
    p => { p.schedule = undefined; },
    p => { p.n.recovery.revision = ''; },
    p => { p.n.recovery.state = 'unsupported'; },
    p => { p.n.recovery.eligible = ['other']; },
    p => { delete p.n.recovery.eligible; },
    p => { p.n.fail2ban_unit = 'stopped'; p.n.crowdsec_unit = 'disabled'; },
    p => { p.n.recovery.service = 'fail2ban'; p.canAuthorize = false; },
  ]) {
    const p = props();
    mutate(p);
    const ui = screen(p);
    assert.equal(ui.all('input').length, 0, String(mutate));
    assert.equal(ui.button(), undefined);
  }
});

test('без healthy и eligible службу нельзя выбрать. Запрет запуска отличается от отсутствия службы', () => {
  const p = props();
  p.n.recovery.eligible = ['crowdsec'];
  assert.deepEqual(screen(p).radios().map(v => v.args.value), ['crowdsec']);
  p.n.crowdsec_unit = 'forbidden';
  p.n.fail2ban_unit = 'absent';
  const ui = screen(p);
  assert.match(ui.text(), /Запуск запрещён локальной политикой/);
  assert.match(ui.text(), /Служба может работать/);
  assert.match(ui.text(), /Служба не найдена/);
  assert.equal(ui.button(), undefined);
});

test('смена ревизии, ноды, расписания или доступных служб сбрасывает согласие', () => {
  for (const mutate of [
    p => { p.n.recovery.revision = 'r2'; },
    p => { p.n.node_id = 'other'; },
    p => { p.schedule.revision = 's2'; },
    p => { p.n.recovery.eligible = ['crowdsec']; },
    p => { p.canAuthorize = false; },
  ]) {
    const p = props();
    const ui = screen(p);
    ui.choose('crowdsec');
    ui.confirm();
    mutate(p);
    ui.render();
    p.canAuthorize = true;
    ui.render();
    assert.equal(ui.button().disabled, true, String(mutate));
  }
});

test('защита от двойной отправки и повторного согласия после ошибки', async () => {
  const pending = Promise.withResolvers();
  const p = props();
  const ui = screen(p, { save: () => pending.promise });
  ui.choose('fail2ban');
  ui.confirm();
  p.busy = true;
  ui.render();
  await ui.button().onClick();
  assert.equal(ui.calls.length, 0);
  p.busy = false;
  ui.render();
  const saving = ui.button().onClick();
  await ui.button().onClick();
  assert.equal(ui.calls.length, 1);
  pending.resolve(false);
  await saving;
  ui.render();
  assert.equal(ui.button().disabled, true);
  assert.match(ui.text(), /Изменение не подтверждено/);
});

test('занятое задание не даёт показать успешный отзыв разрешения', async () => {
  for (const state of ['queued', 'verifying']) {
    const p = props();
    Object.assign(p.n.recovery, { state, service: 'fail2ban', eligible: [] });
    const ui = screen(p, { save: async () => false });
    await ui.button().onClick();
    ui.render();
    if (state === 'verifying') {
      assert(ui.button().disabled);
      assert.deepEqual(ui.calls, []);
      assert.match(ui.text(), /после контрольной проверки/);
    } else assert.match(ui.text(), /Дождитесь результата задания и повторите отзыв/);
  }
});

test('при остановке, отзыве или ошибке видна точная причина и требуется новое разрешение', () => {
  for (const [reason, message] of [
    ['stopped', /остановлена/], ['disabled', /Автозапуск службы отключён/],
    ['cooldown', /последние 24 часа/], ['revoked', /больше не действует/],
    ['unconfirmed', /Нет подтверждения/], ['failed', /Восстановить службу не удалось/],
    ['forbidden', /Локальная политика запрещает запуск/], ['absent', /Служба отсутствует/],
  ]) {
    const p = props();
    Object.assign(p.n.recovery, { state: 'blocked', reason, service: 'crowdsec', changed_at: '2026-12-20T09:00:00Z' });
    const ui = screen(p);
    assert.match(ui.text(), message);
    assert.match(ui.text(), /выдайте разрешение заново/);
    assert.deepEqual(ui.all('time').map(el => el.args.dateTime), [p.n.recovery.changed_at, p.n.checked_at]);
    assert.equal(ui.radios().length, 0);
  }
});

test('остановка расписания отличает порученный запуск от проверки результата', () => {
  const p = props();
  p.schedule.minutes = 0;
  for (const [state, message] of [
    ['queued', /Задание на запуск создано/],
    ['verifying', /Ждём повторный отчёт/],
  ]) {
    Object.assign(p.n.recovery, { state, service: 'fail2ban' });
    const ui = screen(p);
    assert.match(ui.text(), message);
    assert.match(ui.text(), /Результат уже начатого действия появится в журнале/);
    assert.equal(ui.radios().length, 0);
    assert.equal(ui.button().disabled, state === 'verifying');
  }
});

for (const en of [false, true]) {
  test((en ? 'EN' : 'RU') + ' · the last recovery is distinct from current service evidence', () => {
    const p = props();
    Object.assign(p.n.recovery, {
      state: 'recovered', service: 'fail2ban', last_attempt_at: '2026-12-20T09:00:00Z',
      cooldown_until: '2026-12-21T09:00:00Z',
    });
    const text = () => screen(p, { en }).text();
    assert.match(text(), en ? /No fresh service/ : /нет свежего подтверждения/);
    assert.match(text(), en ? /Last attempt/ : /Последняя попытка/);
    assert.match(text(), en ? /blocked until/ : /запуск запрещён до/);
    p.n.recovery.unit_state = 'healthy';
    assert.match(text(), en ? /No start needed/ : /Запуск не требуется/);
    delete p.n.recovery.cooldown_until;
    p.n.recovery.unit_state = 'failed';
    assert.match(text(), en ? /scheduled check/ : /плановой проверки/);
    assert.doesNotMatch(text(), en ? /blocked until/ : /запуск запрещён до/);
  });
}

test('the two minute boundary invalidates consent and a delayed response cannot restore it', async () => {
  const p = props();
  let elapsed = 119000;
  p.clock = () => Date.parse(p.n.checked_at) + elapsed;
  const ui = screen(p);
  ui.choose('fail2ban');
  ui.confirm();
  const submit = ui.button().onClick;
  elapsed = 120000;
  await submit();
  assert.deepEqual(ui.calls, []);
  ui.render();
  assert.equal(ui.button(), undefined);
  assert.match(ui.text(), /Состояние при проверке/);
  const old = reportClock(p.n.checked_at, Date.now() - 150000, performance.now());
  assert(old() - Date.parse(p.n.checked_at) >= 150000);
  p.clock = old;
  ui.render();
  assert.equal(ui.button(), undefined);
  p.clock = () => Date.parse(p.n.checked_at) + 1;
  ui.render();
  assert(ui.button().disabled);
  assert.equal(reportClock(null, 0, 0), null);
});

test('a different report invalidates consent without a policy revision change', async () => {
  const p = props();
  const ui = screen(p);
  ui.choose('crowdsec');
  ui.confirm();
  p.n.checked_at = '2026-12-20T09:00:10Z';
  ui.render();
  assert.equal(ui.button().disabled, true);
  assert(ui.radios().every((e) => !e.args.checked));
  await ui.button().onClick();
  assert.deepEqual(ui.calls, []);
});

test('a delayed overview after a long outage cannot make the previous healthy report current again', () => {
  const p = props();
  const original = reportClock(p.n.checked_at, Date.now() - 3_600_000, performance.now());
  p.clock = reportClock('2026-12-20T09:00:30Z', Date.now(), performance.now(), original);
  const ui = screen(p);
  assert.equal(ui.button(), undefined);
  assert.match(ui.text(), /Текущее состояние служб неизвестно/);
  assert.doesNotMatch(ui.text(), /Работает, автозапуск включён/);
  p.n.checked_at = '2026-12-20T10:01:00Z';
  p.clock = reportClock(p.n.checked_at, Date.now(), performance.now(), p.clock);
  ui.render();
  assert.equal(ui.button().disabled, true);
});

test('an active grant is revocable even without current evidence for the selected service', () => {
  for (const en of [false, true]) {
    const p = props();
    p.n.crowdsec_unit = 'absent';
    Object.assign(p.n.recovery, { state: 'armed', service: 'fail2ban', unit_state: 'healthy', eligible: [] });
    const ui = screen(p, { en });
    assert.match(ui.text(), en ? /No fresh service/ : /нет свежего подтверждения/);
    assert.doesNotMatch(
      ui.text(),
      en ? /Running and enabled|No start needed/ : /Работает, автозапуск|Запуск не требуется/,
    );
    assert.equal(ui.button().disabled, false);
    p.n.check_status = 'failed';
    ui.render();
    assert.match(ui.text(), en ? /Check completed/ : /Завершение проверки/);
    assert.equal(ui.button().disabled, false);
  }
});

test('with no current evidence there is no affirmative service state or new grant', () => {
  for (const patch of [
    { check_status: 'pending' },
    { check_status: 'failed' },
    { online: false },
    { checked_at: '2026-12-20T08:58:20Z' },
    { checked_at: '2026-12-20T09:01:00Z' },
    { checked_at: null },
    { checked_at: 0 },
  ]) {
    const p = props();
    Object.assign(p.n, patch);
    const ui = screen(p);
    assert.equal(ui.button(), undefined);
    assert(ui.all('div').every((element) => element.args['data-state'] !== 'healthy'));
    assert.equal(ui.all('details')[0].args['data-fresh'], false);
  }
  const p = props();
  Object.assign(p.n, { fail2ban: false, crowdsec_present: false });
  assert.equal(screen(p).button(), undefined);
});

test('ambiguous grants, invalid identifiers and intentionally agentless nodes offer no controls', () => {
  for (const patch of [
    { state: 'unknown', service: 'crowdsec' },
    { state: 'armed', service: '' },
    { state: 'off', service: 'fail2ban' },
    { state: 'blocked', service: 'unknown' },
    { revision: ' ' },
  ]) {
    const p = props();
    Object.assign(p.n.recovery, patch);
    const ui = screen(p);
    assert.equal(ui.button(), undefined);
    assert.equal(ui.all('details')[0].args['data-recovery'], 'unknown');
  }
  const p = props();
  p.n.management_mode = 'agentless';
  assert.equal(screen(p).text(), '');
  delete p.n.management_mode;
  p.schedule.revision = ' ';
  assert.equal(screen(p).button(), undefined);
  assert.match(screen(p).text(), /Расписание неизвестно/);
  assert.doesNotMatch(screen(p).text(), /Расписание отключено/);
});

test('a repeated overview cannot renew an expired report after visibility or a clock adjustment', (t) => {
  const p = props();
  const started = Date.now(),
    tick = performance.now(),
    stamp = p.n.checked_at;
  let wall = started;
  t.mock.method(Date, 'now', () => wall);
  const old = reportClock(stamp, started, tick);
  p.clock = old;
  const ui = screen(p);
  ui.choose('fail2ban');
  ui.confirm();
  wall += 180000;
  ui.render();
  assert.equal(ui.button(), undefined);
  p.clock = reportClock(stamp, wall, performance.now(), old);
  wall = started;
  ui.render();
  assert.equal(ui.button(), undefined);
  p.n.checked_at = '2026-12-20T09:03:00Z';
  p.clock = reportClock(p.n.checked_at, wall, performance.now(), old);
  ui.render();
  assert.equal(ui.button().disabled, true);
});

test('after a forward device clock jump and correction only a new server timestamp resets the estimate', (t) => {
  const p = props();
  const start = Date.now();
  let wall = start;
  t.mock.method(Date, 'now', () => wall);
  const stamp = p.n.checked_at;
  p.clock = reportClock(stamp, start, performance.now());
  const ui = screen(p);
  ui.choose('fail2ban');
  ui.confirm();
  wall += 86_400_000;
  ui.render();
  assert.equal(ui.button(), undefined);
  wall = start;
  p.clock = reportClock(stamp, wall, performance.now(), p.clock);
  ui.render();
  assert.equal(ui.button(), undefined);
  p.n.checked_at = '2026-12-20T09:00:15Z';
  p.clock = reportClock('2026-12-20T09:00:16Z', wall, performance.now(), p.clock);
  ui.render();
  assert.equal(ui.button().disabled, true);
  assert(ui.radios().every((e) => !e.args.checked));
});

test('confirmed changes cannot be resubmitted before the new revision arrives', async () => {
  const p = props();
  Object.assign(p.n.recovery, { state: 'armed', service: 'crowdsec' });
  const ui = screen(p);
  await ui.button().onClick();
  ui.render();
  assert.equal(ui.button().disabled, true);
  await ui.button().onClick();
  assert.equal(ui.calls.length, 1);
  p.n.recovery.revision = 'updated';
  ui.render();
  assert.equal(ui.button().disabled, false);
});

test('a rejected write clears consent without announcing an authorization', async () => {
  const ui = screen(props(), {
    save: async () => {
      throw Error('private text');
    },
  });
  ui.choose('fail2ban');
  ui.confirm();
  await ui.button().onClick();
  ui.render();
  assert.equal(ui.button().disabled, true);
  assert.match(ui.text(), /Изменение не подтверждено/);
  assert.doesNotMatch(ui.text(), /private text/);
});

for (const en of [false, true]) {
  test(
    (en ? 'EN' : 'RU') +
      ' · blocked recovery stays suspended after cooldown, without suggesting actions to read-only operators',
    () => {
      const p = props();
      p.canAuthorize = false;
      Object.assign(p.n.recovery, {
        state: 'blocked',
        service: 'fail2ban',
        reason: 'cooldown',
        cooldown_until: '2026-12-20T09:00:24Z',
      });
      const ui = screen(p, { en });
      assert.match(ui.text(), en ? /blocked until/ : /запуск запрещён до/);
      p.clock = () => Date.parse('2026-12-20T09:00:24Z');
      ui.render();
      assert.doesNotMatch(ui.text(), en ? /blocked until/ : /запуск запрещён до/);
      assert.match(ui.text(), en ? /will not resume automatically/ : /автоматически не возобновится/);
      assert.doesNotMatch(ui.text(), en ? /revoke authorization/i : /отзовите разрешение/);
      assert.equal(ui.button(), undefined);
      p.n.recovery.reason = 'revoked';
      ui.render();
      assert.match(ui.text(), en ? /no longer valid/ : /больше не действует/);
      assert.equal(ui.button(), undefined);
    },
  );
}
