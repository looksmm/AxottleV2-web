'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ServiceRepair } = require('../components/new/operations/repair.cjs');

const props = () => ({
  canAuthorize: true, busy: false,
  schedule: { minutes: 30, revision: 's1' },
  n: {
    node_id: 'edge', online: true, fail2ban_unit: 'healthy', crowdsec_unit: 'healthy',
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
    for (const state of ['armed', 'queued', 'verifying', 'recovered', 'blocked']) {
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
    assert.match(ui.text(), /Дождитесь результата задания и повторите отзыв/);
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
    assert.equal(ui.all('time').length, 1);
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
    assert.equal(ui.button().disabled, false);
  }
});
