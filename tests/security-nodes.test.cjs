'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SecurityEvents } = require('../components/new/operations/events.cjs');
const { Infrastructure } = require('../components/new/operations/infrastructure.cjs');
const { Guard } = require('../components/new/operations/guard.cjs');
const { ServiceRepair } = require('../components/new/operations/repair.cjs');
const { currentRuntime, SecurityCenter } = require('../components/new/operations/security.cjs');

const checked = '2026-12-19T13:40:00Z';
const compared = '2026-12-19T13:42:00Z';
const schedule = { minutes: 30, revision: 'r1' };
const node = (id, fields = {}) => ({
  node_id: id, node_name: 'Node ' + id, online: true,
  check_status: 'ok', checked_at: checked, issues: [],
  password_auth: 'no', permit_root_login: 'prohibit-password', ufw: 'active',
  fail2ban: true, crowdsec: false, egress: 'applied', egress_at: compared,
  ...fields,
});

// Re-render after handlers with the same hook state. Only polling tests start
// the visibility effect and load their first overview through the fake API.
function screen(nodes, options = {}, lang = 'ru', poll = false) {
  const data = { project: 'p', can_view: true, can_check: true, schedule, nodes, ...options };
  const calls = [];
  const api = {
    async post(path, body) { calls.push(['POST', path, body]); return { queued: 1, schedule: data.schedule }; },
    async patch(path, body) {
      calls.push(['PATCH', path, body]);
      data.schedule = { minutes: body.minutes, revision: 'r2' };
      return { schedule: data.schedule, queued: 0 };
    },
    async get(path) {
      calls.push(['GET', path]);
      return path.endsWith('/overview') ? { ...data } : {};
    },
  };
  const state = [];
  let cursor, effect;
  const effects = [];
  const React = {
    useState(initial) {
      const i = cursor++;
      if (!(i in state)) state[i] = i === 0 && !poll ? { ...data } : typeof initial === 'function' ? initial() : initial;
      return [state[i], (next) => { state[i] = typeof next === 'function' ? next(state[i]) : next; }];
    },
    useRef(current) { return React.useState({ current })[0]; },
    useEffect(setup, next) {
      if (!poll) return;
      const slot = effect++;
      const previous = effects[slot];
      if (previous && next.every((value, i) => value === previous.deps[i])) return;
      previous?.cleanup?.();
      effects[slot] = { deps: next, cleanup: setup() };
    },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat().filter((c) => c != null && c !== false) };
    },
  };
  function render(components) {
    cursor = effect = 0;
    return SecurityCenter({
      React, lang, api, project: 'p', sessionCanCheck: true, sessionOwner: true, Card: 'Card', Button: 'button', Badge: 'Badge', StatusLabel: 'StatusLabel',
      Tabs: 'Tabs', SectionIntro: 'SectionIntro', Title: 'Title', ...components,
    });
  }
  const root = render();
  const area = byClass(root, 'sc-nodes')[0];
  return { root, area, cards: byClass(area, 'sc-node'), calls, data, api, render, stop: () => effects.forEach(item => item.cleanup?.()) };
}
function all(tree) {
  return tree?.children ? [tree, ...tree.children.flatMap(all)] : [];
}
const byClass = (tree, cls) => all(tree).filter((el) => el.props.className === cls);
const byType = (tree, type) => all(tree).filter((el) => el.type === type);
const text = (tree) => tree?.children ? tree.children.map(text).join(' ') : String(tree);
const stats = (root) => byClass(byClass(root, 'sc-stats')[0], 'sc-stat');
const check = (card) => byType(byType(card, 'header')[0], 'button')[0];
const actions = (root) => byType(root, 'SectionIntro')[0].props.actions;
const button = (tree, label) => byType(tree, 'button').find((el) => text(el) === label);
const editor = (root) => byClass(root, 'sc-schedule-editor')[0];
const selected = (tree) => byType(tree, 'button').filter((el) => el.props['aria-pressed']).map(text);

test.beforeEach(() => {
  global.location = new URL('https://panel.invalid/new/security?tab=nodes');
  global.history = { replaceState: (_, __, url) => { global.location = url; } };
});
test.afterEach(() => {
  delete global.location;
  delete global.history;
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const clean = ru ? 'Без замечаний' : 'No findings';
  const review = ru ? 'Замечания' : 'Review';
  const missing = ru ? 'Без отчёта' : 'No report';
  const stale = ru ? 'Отчёт устарел' : 'Stale report';
  const failed = ru ? 'Ошибка проверки' : 'Check failed';
  const guardStates = {
    no_reference: ru ? 'Нет эталона' : 'No reference',
    unsupported: ru ? 'Агент не поддерживает проверку' : 'Unsupported by agent',
    missing: ru ? 'Нет отчёта' : 'No report',
    stale,
    failed,
    drift: ru ? 'Правила расходятся' : 'Rules differ',
  };
  for (const [egress, label] of Object.entries(guardStates)) {
    test(`${lang}: a clean node report stays clean with Egress Guard ${egress}`, () => {
      const egress_at = ['stale', 'failed', 'drift'].includes(egress) ? compared : undefined;
      const { root, cards: [card] } = screen([node('A', { egress, egress_at })], {}, lang);
      const [, checks, guard] = stats(root);
      const [report, comparison] = byClass(byClass(card, 'sc-results')[0], 'sc-result');
      assert.equal(text(byType(report, 'StatusLabel')[0]), clean);
      assert.equal(byType(report, 'time')[0].props.dateTime, checked);
      assert.equal(text(byType(comparison, 'StatusLabel')[0]), label);
      assert.ok(text(checks).includes(clean + ' 1 / 1'), text(checks));
      assert.ok(text(checks).includes(review + ' · 0'), text(checks));
      assert.ok(text(checks).includes(missing + ' · 0'), text(checks));
      assert.ok(text(guard).includes('0 / 1'), text(guard));
      assert.ok(text(guard).includes(label + ' · 1'), text(guard));
    });
  }

  test(`${lang}: stale reports, missing reports, findings and failed comparisons are counted separately`, () => {
    const { root, cards } = screen([
      node('A', { check_status: 'stale', egress: 'failed' }),
      node('B', {
        check_status: 'review', issues: ['password', 'root'], password_auth: 'yes', permit_root_login: 'yes',
        egress: 'drift',
      }),
      node('C', { check_status: 'missing', checked_at: undefined }),
      node('D', { management_mode: 'agentless' }),
    ], {}, lang);
    const [, checks, guard] = stats(root);
    assert.equal(cards.length, 3);
    assert.deepEqual(byClass(cards[0], 'sc-result').map((el) => el.props['data-state']), ['stale', 'failed']);
    for (const value of [clean + ' 0 / 3', review + ' · 1', missing + ' · 1', stale + ' · 1'])
      assert.ok(text(checks).includes(value), text(checks));
    assert.ok(!text(checks).includes(failed));
    assert.ok(text(guard).includes('1 / 3'), text(guard));
    assert.ok(text(guard).includes(failed + ' · 1'), text(guard));
    assert.ok(text(guard).includes(guardStates.drift + ' · 1'), text(guard));
  });
}

test('three findings, one finding, missing report and clean report stay in separate cards', () => {
  const { root, area, cards } = screen([
    node('a', {
      check_status: 'review', issues: ['password', 'root', 'ids_inactive'],
      password_auth: 'yes', permit_root_login: 'yes', fail2ban: false,
      egress: 'no_reference', egress_at: undefined,
    }),
    node('b', { check_status: 'review', issues: ['password'], password_auth: 'yes' }),
    { node_id: 'c', node_name: 'C'.repeat(160), online: true, check_status: 'missing', egress: 'missing' },
    node('d'),
  ]);
  assert.deepEqual(cards.map((c) => c.props['data-node-id']), ['a', 'b', 'c', 'd']);
  assert.deepEqual(cards.map((c) => byClass(c, 'sc-finding').length), [3, 1, 0, 0]);
  assert.equal(text(stats(root)[1]), 'Без замечаний 1 / 4 Замечания · 2 Без отчёта · 1');
  const [three, one, missing, clean] = cards;
  const findings = byClass(three, 'sc-finding');
  assert.deepEqual(findings.map((item) => item.props['data-issue']), ['password', 'root', 'ids_inactive']);
  assert.deepEqual(findings.map((item) => byType(item, 'StatusLabel')[0].props.tone), ['crit', 'crit', 'warn']);
  for (const item of findings) {
    assert.match(text(item), /приоритет/);
    assert.ok(text(byClass(item, 'sc-note')[0]).length > 20);
    assert.equal(byType(item, 'button').length, 0);
  }
  assert.match(text(three), /Замечания · 3/);
  assert.match(text(three), /Нет эталона/);
  assert.match(text(one), /Замечания · 1/);
  assert.equal(byType(three, 'time').length, 1);
  assert.equal(byType(missing, 'details').length, 0);
  assert.match(text(missing), /Нет отчёта/);
  assert.doesNotMatch(text(missing), /Без замечаний/);
  assert.match(text(clean), /Без замечаний/);
  assert.match(text(clean), /Правила совпадают/);
  assert.deepEqual(byType(clean, 'time').map((el) => el.props.dateTime), [checked, compared]);
  const details = byType(clean, 'details')[0];
  assert.match(text(details), /Пароль SSH Запрещён PermitRootLogin prohibit-password/);
  assert.match(text(details), /Fail2ban Активна CrowdSec Неактивна/);
  assert.doesNotMatch(text(area), /—|Invalid Date|undefined/);
});

test('English partial reports distinguish false, absent and unrecognized values', () => {
  const issues = ['ssh_unknown', 'root_unknown', 'ids_unknown', 'incomplete', 'smtp', 'udp', 'dns', 'future_code'];
  const { cards: [card] } = screen([{
    node_id: 'a', online: true, check_status: 'review', issues, fail2ban: false, ufw: 'inactive',
    egress: 'no_reference', checked_at: 'invalid',
  }], {}, 'en');
  const items = byClass(card, 'sc-finding');
  assert.deepEqual(items.map((item) => item.props['data-issue']), issues);
  for (const item of items) {
    assert.match(text(item), /priority/);
    assert.equal(byClass(item, 'sc-note').length, 1);
  }
  assert.match(text(items[2]), /Fail2ban · Inactive .*CrowdSec · No data/);
  assert.match(text(card), /SMTP.*25.*UDP Echo.*DNS.*53/);
  assert.match(text(card), /future_code/);
  assert.match(text(card), /SSH password No data PermitRootLogin No data UFW Inactive/);
  assert.match(text(card), /No reference/);
  assert.match(text(card), /Check time unavailable/);
  assert.doesNotMatch(text(card), /—|Invalid Date|[а-яё]/i);
});

test('stale, invalid, failed, offline, timeout and pending checks never reuse fresh details', () => {
  const states = ['stale', 'invalid', 'failed', 'offline', 'timeout', 'pending'];
  const { root, cards } = screen(states.map((state) => node(state, {
    online: state !== 'offline', check_status: state, egress: state, issues: ['password'],
  })));
  const [, checks, guard] = stats(root);
  assert.match(text(checks), /Без отчёта · 0/);
  assert.deepEqual(cards.map((c) => check(c).props.disabled), [false, false, false, true, false, true]);
  assert.match(text(cards[0]), /Отчёт устарел/);
  assert.match(text(cards[3]), /Нет связи с агентом/);
  assert.match(text(cards[5]), /Ожидаем ответ/);
  for (const [i, card] of cards.entries()) {
    assert.deepEqual(byClass(card, 'sc-result').map((el) => el.props['data-state']), [states[i], states[i]]);
    const label = text(byType(byClass(card, 'sc-results')[0], 'StatusLabel')[0]);
    for (const metric of [checks, guard]) assert.ok(text(metric).includes(label + ' · 1'), text(metric));
    assert.equal(byType(card, 'details').length, 0);
    assert.equal(byClass(card, 'sc-finding').length, 0);
    assert.doesNotMatch(text(card), /Без замечаний|—/);
  }
});

test('offline managed nodes stay visible, explicit agentless nodes are excluded', () => {
  const { cards, root } = screen([
    node('skip', { management_mode: 'agentless' }),
    node('keep', { node_name: 'WL-2', online: false, check_status: 'offline', egress: 'offline' }),
  ]);
  assert.deepEqual(cards.map((c) => c.props['aria-label']), ['WL-2']);
  assert.equal(byType(actions(root), 'button')[1].props.disabled, true);
  assert.match(text(screen([]).area), /нет активных управляемых нод/);
});

test('check submits only the selected node, project and schedule revision, then refreshes', async () => {
  const { cards, calls, area } = screen([node('a'), node('b', { egress: 'no_reference' })]);
  const button = check(cards[1]);
  assert.equal(button.props.disabled, false);
  assert.equal(button.props['aria-label'], 'Проверить ноду Node b');
  await button.props.onClick();
  assert.deepEqual(calls, [
    ['POST', '/api/v1/security/check', { project: 'p', revision: 'r1', node_id: 'b' }],
    ['GET', '/api/v1/security/overview'],
  ]);
  const group = byClass(area, 'sc-schedule')[0];
  assert.match(text(group), /Каждые 30 мин Настроить/);
  byType(group, 'button')[0].props.onClick();
  assert.equal(location.searchParams.get('tab'), 'policy');
});

test('read-only view keeps details, manual schedule and comparison without check controls', () => {
  const { area, root, calls, cards: [card] } = screen(
    [node('drift', { egress: 'drift' })],
    { can_check: false, schedule: { ...schedule, minutes: 0 } }, 'en',
  );
  assert.match(text(area), /Read only/);
  assert.match(text(area), /Manual View schedule/);
  assert.equal(check(card), undefined);
  assert.equal(byType(actions(root), 'button').length, 1);
  assert.equal(byType(card, 'details').length, 1);
  const compare = byType(card, 'button')[0];
  assert.equal(text(compare), 'Compare rules');
  compare.props.onClick();
  assert.equal(location.searchParams.get('tab'), 'egress');
  assert.deepEqual(calls, []);
});

test('an agent without security.check can still compare rules if supported', () => {
  const { cards } = screen(['unsupported', 'no_reference', 'pending', 'drift'].map((egress) =>
    node(egress, { check_status: 'unsupported', egress }),
  ));
  assert.deepEqual(cards.map((card) => check(card).props.disabled), [true, true, true, false]);
  assert.match(text(cards[0]), /Агент не поддерживает/);
  const reason = byClass(cards[0], 'sc-check-reason')[0];
  assert.equal(check(cards[0]).props['aria-describedby'], reason.props.id);
  assert.match(text(reason), /Нет доступных проверок/);
});

test('missing schedule revision blocks checks, missing agent data does not imply an outage', () => {
  const { root, area, cards: [unknown, online] } = screen(
    [{ node_id: 'a', issues: null }, node('b')], { schedule: null },
  );
  assert.match(text(area), /Не удалось получить расписание/);
  assert.match(text(unknown), /Нет данных о связи/);
  assert.doesNotMatch(text(unknown), /Нет связи с агентом|Без замечаний|—/);
  assert.match(text(stats(root)[1]), /Без отчёта · 0 Нет данных · 1/);
  assert.equal(check(online).props.disabled, true);
  assert.equal(byType(actions(root), 'button')[1].props.disabled, true);
  assert.equal(byType(byClass(area, 'sc-schedule')[0], 'button')[0].props.disabled, true);
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  const last_report = { checked_at: checked, issues: ['password', 'root', 'password', 'future_code'] };
  test(`${lang}: previous findings are dated, deduplicated and separate from both current checks`, () => {
    const states = ['pending', 'failed', 'timeout', 'invalid', 'stale', 'offline'];
    const { cards, root } = screen(states.map((state) => node(state, {
      check_status: state, online: state !== 'offline', issues: ['dns'], last_report,
      checked_at: state === 'failed' ? compared : state === 'stale' ? checked : undefined,
      egress: 'no_reference', egress_at: undefined,
    })), {}, lang);
    for (const [i, card] of cards.entries()) {
      const [previous] = byClass(card, 'sc-last-report');
      assert.equal(text(byType(previous, 'strong')[0]), ru ? 'Предыдущие замечания' : 'Previous findings');
      assert.equal(byType(previous, 'time')[0].props.dateTime, checked);
      assert.equal(byType(card, 'time').filter((el) => el.props.dateTime === checked).length, 1);
      assert.equal(byType(previous, 'li').length, 3);
      assert.match(text(previous), ru ? /Вход по паролю SSH.*root.*future_code/ : /SSH password.*root.*future_code/);
      assert.doesNotMatch(text(card), /DNS|приоритет|priority|Нет данных о прошлой проверке|No previous check data/);
      assert.equal(byClass(card, 'sc-finding').length, 0);
      assert.equal(byType(card, 'details').length, 0);
      assert.equal(byType(previous, 'StatusLabel').length, 0);
      assert.equal(byClass(card, 'sc-result')[0].props['data-state'], states[i]);
      assert.doesNotMatch(text(byClass(card, 'sc-results')[0]), /future_code/);
      if (!ru) assert.doesNotMatch(text(card), /[а-яё]/i);
    }
    assert.equal(byType(byClass(cards[1], 'sc-result')[0], 'time')[0].props.dateTime, compared);
    assert.match(text(stats(root)[1]), ru ? /Замечания · 0/ : /Review · 0/);
  });

  test(`${lang}: retry state applies only to the node check and does not create a second warning`, () => {
    const { cards: [pending, exhausted, plain] } = screen([
      node('a', { check_status: 'pending', retry_status: 'queued', last_report }),
      node('b', { check_status: 'timeout', retry_status: 'exhausted', last_report }),
      node('c', { check_status: 'failed', retry_status: 'unexpected' }),
    ], {}, lang);
    const [queued, stopped] = [pending, exhausted].map((card) => {
      const [report, guard] = byClass(card, 'sc-result');
      assert.equal(byClass(guard, 'sc-retry').length, 0);
      assert.equal(byClass(card, 'sc-last-report').length, 1);
      return byClass(report, 'sc-retry')[0];
    });
    assert.equal(queued.props['data-retry-status'], 'queued');
    assert.equal(byType(queued, 'StatusLabel')[0].props.tone, 'muted');
    assert.match(text(queued), ru ? /Автоматический повтор в очереди/ : /Automatic retry queued/);
    assert.doesNotMatch(text(pending), /Задание уже отправлено|A task has already/);
    assert.equal(check(pending).props.disabled, true);
    assert.equal(stopped.props['data-retry-status'], 'exhausted');
    assert.equal(byType(stopped, 'StatusLabel')[0].props.tone, 'warn');
    assert.match(text(stopped), ru ? /не удался.*до следующего планового запуска/ : /failed.*until the next scheduled check/);
    assert.equal(check(exhausted).props.disabled, false);
    assert.equal(byClass(plain, 'sc-retry').length, 0);
  });

  test(`${lang}: a fresh result, unsupported check or Egress Guard failure never revives old issues`, () => {
    const { cards } = screen(['ok', 'review', 'missing', 'unsupported', 'unknown'].map((state) =>
      node(state, { check_status: state, egress: 'failed', issues: ['dns', 'dns'], last_report, retry_status: 'exhausted' }),
    ), {}, lang);
    for (const card of cards) {
      assert.equal(byClass(card, 'sc-last-report').length, 0);
      assert.equal(byClass(card, 'sc-retry').length, 0);
      assert.doesNotMatch(text(card), /future_code/);
    }
    assert.deepEqual(cards.map((card) => byClass(card, 'sc-finding').length), [0, 1, 0, 0, 0]);
  });
}

test('absent, empty or partial history does not invent a successful report or a date', () => {
  const { cards, area } = screen([undefined, null, {}, { issues: [] }, { issues: [null, 1, ' '] },
    { checked_at: 'invalid', issues: ['ids_inactive'] },
  ].map((last_report, i) => node(String(i), { check_status: 'failed', last_report })));
  assert.equal(byClass(area, 'sc-last-report').length, 1);
  assert.match(text(cards.at(-1)), /Время отчёта неизвестно.*Fail2ban/);
  assert.doesNotMatch(text(area), /Invalid Date|undefined|Без замечаний|—/);
});

test('every unavailable check links to its visible reason, including a busy comparison and missing node data', () => {
  const { root, cards } = screen([
    node('a', { online: false }), node('b', { online: undefined }), node('c', { check_status: 'pending' }),
    node('d', { egress: 'pending' }), node('e', { node_id: undefined }), { node_id: 'f', online: true },
  ]);
  const reasons = [/подключения/, /не подтверждена/, /результата проверки/, /сверки Egress Guard/, /идентификатора/, /Нет доступных/];
  for (const [i, card] of cards.entries()) {
    const reason = byClass(card, 'sc-check-reason')[0];
    assert.equal(check(card).props.disabled, true);
    assert.equal(check(card).props['aria-describedby'], reason.props.id);
    assert.match(text(reason), reasons[i]);
  }
  assert.equal(button(actions(root), 'Проверить все').props.disabled, true);
  assert.match(text(screen(null).area), /Список нод недоступен/);
  assert.doesNotMatch(text(screen(null).area), /нет активных управляемых нод/);
  assert.equal(stats(screen(null).root).length, 0);
  assert.match(text(screen([node('a')], { schedule: null }, 'en').cards[0]), /Check unavailable.*schedule/);
});

test('Egress Guard links to the same check restriction without showing node history or a retry', () => {
  location.searchParams.set('tab', 'egress');
  const { root } = screen([node('a', {
    check_status: 'pending', retry_status: 'queued', last_report: { checked_at: checked, issues: ['root'] },
  })]);
  const guard = Guard(byType(root, Guard)[0].props);
  const reason = byClass(guard, 'sc-check-reason')[0];
  assert.equal(button(guard, 'Проверить').props['aria-describedby'], reason.props.id);
  assert.match(text(reason), /Дождитесь результата проверки ноды/);
  assert.equal(byClass(guard, 'sc-last-report').length, 0);
  assert.equal(byClass(guard, 'sc-retry').length, 0);
});

test('schedule shows the active interval, supports reset and saves only the chosen revision', async () => {
  const { area, render, calls } = screen([node('a')]);
  button(area, 'Настроить').props.onClick();
  const form = editor(render());
  assert.equal(form.props['aria-labelledby'], byType(form, 'h2')[0].props.id);
  assert.equal(text(byType(form, 'h2')[0]), 'Расписание проверок');
  assert.deepEqual(byType(form, 'button').map(text), ['Вручную', '15 мин', '30 мин', '60 мин', '180 мин', '360 мин']);
  assert.deepEqual(selected(form), ['30 мин']);
  assert.match(text(form), /не меняют SSH, службы и сетевые правила/);
  assert.match(text(form), /один раз повторить.*Автоповтора сверки Egress Guard нет/);
  assert.match(text(form), /раз в минуту.*5 минут.*35 минут/);
  button(form, '60 мин').props.onClick();
  const changed = editor(render());
  assert.deepEqual(selected(changed), ['60 мин']);
  assert.equal(text(byClass(changed, 'sc-schedule-current')[0]), 'Действует Каждые 30 мин');
  assert.equal(text(byClass(changed, 'sc-schedule-draft')[0]), 'Не сохранено Каждые 60 мин');
  button(changed, 'Сбросить').props.onClick();
  assert.deepEqual(selected(editor(render())), ['30 мин']);
  button(editor(render()), '30 мин').props.onClick();
  assert.equal(button(editor(render()), 'Сохранить'), undefined);
  button(editor(render()), 'Вручную').props.onClick();
  assert.deepEqual(calls, []);
  await button(editor(render()), 'Сохранить').props.onClick();
  assert.deepEqual(calls, [
    ['PATCH', '/api/v1/security/schedule', { project: 'p', revision: 'r1', minutes: 0 }],
    ['GET', '/api/v1/security/overview'],
  ]);
  const saved = render();
  assert.match(text(saved), /Расписание сохранено/);
  assert.deepEqual(selected(editor(saved)), ['Вручную']);
  assert.match(text(editor(saved)), /Действует Вручную/);
  assert.equal(byClass(saved, 'sc-schedule-draft').length, 0);
});

test('read-only access and unavailable revisions hide schedule controls', () => {
  location.searchParams.set('tab', 'policy');
  const { root } = screen([], { can_check: false }, 'en');
  assert.equal(byType(editor(root), 'button').length, 0);
  assert.match(text(editor(root)), /Check schedule.*Read only.*security management.*node operations.*Active Every 30 min/);
  assert.match(text(editor(root)), /retry.*once.*once a minute.*5 minutes.*35 minutes/);
  assert.doesNotMatch(text(editor(root)), /[а-яё]/i);
  const denied = screen([], { can_view: false, can_check: false }).root;
  assert.equal(editor(denied), undefined);
  assert.match(text(denied), /Для просмотра расписания нужен доступ/);
  for (const invalid of [null, {}, { minutes: 30 }, { minutes: -1, revision: 'r1' }]) {
    const view = screen([node('a')], { schedule: invalid }).root;
    assert.equal(byType(editor(view), 'button').length, 0);
    assert.match(text(editor(view)), /Не удалось получить расписание/);
    assert.equal(button(actions(view), 'Проверить все'), undefined);
    location.searchParams.set('tab', 'nodes');
    const nodes = screen([node('a')], { schedule: invalid }).root;
    assert.equal(button(actions(nodes), 'Проверить все').props.disabled, true);
    location.searchParams.set('tab', 'policy');
  }
});

test('409 keeps the selection locked until reset, then uses the new revision', async () => {
  location.searchParams.set('tab', 'policy');
  const { api, data, render, calls } = screen([], {}, 'en');
  const patch = api.patch;
  api.patch = async () => {
    data.schedule = { minutes: 15, revision: 'new' };
    throw Object.assign(Error(), { status: 409 });
  };
  button(editor(render()), '60 min').props.onClick();
  await button(editor(render()), 'Save').props.onClick();
  const conflict = editor(render());
  assert.match(text(conflict), /Active Every 15 min Unsaved Every 60 min/);
  assert.equal(byClass(conflict, 'sc-schedule-conflict')[0].props.role, 'alert');
  assert.equal(button(conflict, 'Save').props.disabled, true);
  assert.equal(button(conflict, '30 min').props.disabled, true);
  assert.equal(button(conflict, 'Reset').props.disabled, false);
  button(conflict, 'Reset').props.onClick();
  assert.deepEqual(selected(editor(render())), ['15 min']);
  assert.equal(byClass(render(), 'sc-schedule-conflict').length, 0);
  api.patch = patch;
  button(editor(render()), '60 min').props.onClick();
  await button(editor(render()), 'Save').props.onClick();
  assert.deepEqual(calls.at(-2), ['PATCH', '/api/v1/security/schedule', { project: 'p', revision: 'new', minutes: 60 }]);
});

test('permission loss while editing hides the draft and prevents saving', async () => {
  location.searchParams.set('tab', 'policy');
  const { root, data, render } = screen([]);
  button(editor(root), '15 мин').props.onClick();
  data.can_check = false;
  button(actions(render()), 'Обновить').props.onClick();
  await new Promise(setImmediate);
  const form = editor(render());
  assert.match(text(form), /Только просмотр/);
  assert.equal(byClass(form, 'sc-schedule-draft').length, 0);
  assert.equal(byType(form, 'button').length, 0);
});

function pollingScreen(t, nodes, options, components) {
  const timers = new Map();
  global.document = new EventTarget();
  t.mock.method(global, 'setTimeout', (fn, delay) => { timers.set(fn, delay); return fn; });
  t.mock.method(global, 'clearTimeout', (fn) => timers.delete(fn));
  const page = screen(nodes, options, 'ru', true);
  t.after(() => { page.stop(); delete global.document; });
  async function render() {
    await new Promise(setImmediate);
    const root = page.render(components);
    await new Promise(setImmediate);
    return root;
  }
  async function tick(delay) {
    assert.deepEqual([...timers.values()], [delay]);
    const [run] = timers.keys();
    timers.delete(run);
    await run();
    return render();
  }
  return { ...page, render, tick };
}

for (const [tab, type] of [['server', 'Defense'], ['traffic', 'Traffic']]) {
  test(`${tab}: a failed overview and recovery preserve the mounted owner tab`, async (t) => {
    location.searchParams.set('tab', tab);
    const { api, calls, render, tick } = pollingScreen(t, [node('a', { check_status: 'pending' })], {}, {
      Defense: 'Defense', Traffic: 'Traffic',
    });
    // React matches children under the same parent by type and key (or sibling index).
    function identity(root) {
      const owner = root.children.find((child) => child.type === type);
      assert.ok(owner);
      return [root.type, root.props.key, owner.props.key ?? root.children.indexOf(owner)];
    }
    const before = identity(await render());
    const get = api.get;
    api.get = async (path) => {
      await get(path);
      throw Object.assign(Error(), { status: 503 });
    };
    const failed = await tick(3500);
    assert.ok(button(failed, 'К нодам'));
    api.get = get;
    const recovered = await tick(30000);
    assert.deepEqual(calls, Array(3).fill(['GET', '/api/v1/security/overview']));
    assert.equal(byType(recovered, 'Tabs')[0].props.value, tab);
    assert.deepEqual(identity(failed), before);
    assert.deepEqual(identity(recovered), before);
  });
}

test('manual refresh during a pending poll loads fresh Anti-abuse data once and keeps the draft', async (t) => {
  location.searchParams.set('tab', 'policy');
  const { calls, render, tick, api } = pollingScreen(t, [node('a', { check_status: 'pending' })], { abuse: true });
  const { promise, resolve } = Promise.withResolvers();
  const get = api.get;
  const items = [{ id: 'a', title: 'Первый инцидент' }];
  api.get = async (path) => {
    const result = await get(path);
    if (path.endsWith('/overview')) await promise;
    if (path.endsWith('/summary')) return { open_incidents: items.length, signals_24h: 3 };
    if (path.endsWith('/incidents?view=items')) return { total: items.length, items: [...items] };
    return result;
  };
  const initial = await render();
  assert.match(text(stats(initial).at(-1)), /Открытые инциденты 1 /);
  button(editor(initial), '60 мин').props.onClick();
  const pending = tick(3500);
  items.push({ id: 'b', title: 'Новый инцидент' });
  const refresh = button(actions(await render()), 'Обновить');
  assert.equal(refresh.props.disabled, false);
  refresh.props.onClick();
  assert.equal(calls.length, 5);
  resolve();
  const refreshed = await pending;
  assert.match(text(stats(refreshed).at(-1)), /Открытые инциденты 2 /);
  assert.deepEqual(calls.slice(4), calls.slice(0, 4));
  assert.deepEqual(selected(editor(refreshed)), ['60 мин']);
  byType(refreshed, 'Tabs')[0].props.onChange('cases');
  const cases = await tick(3500);
  assert.deepEqual(byType(cases, SecurityEvents)[0].props.group.items, items);
  assert.equal(calls.length, 10);
});

test('a cadence change in a hidden tab refreshes permissions immediately on return', async (t) => {
  const { calls, render, tick, api, data } = pollingScreen(t, [node('a', { check_status: 'pending' })]);
  await render();
  const get = api.get;
  const slow = Promise.withResolvers();
  api.get = async path => { await get(path); return slow.promise; };
  const pending = tick(3500);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  slow.resolve({ ...data, nodes: [node('a')] });
  await pending;
  api.get = get;
  assert.equal(calls.length, 2);
  data.nodes = [node('a', { check_status: 'review', issues: ['password'] })];
  data.can_check = false;
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  const current = await render();
  assert.equal(calls.length, 3);
  assert.equal(byClass(current, 'sc-finding').length, 1);
  assert.equal(button(actions(current), 'Проверить все'), undefined);
});

for (const tab of ['nodes', 'policy']) {
  test(tab + ': revoked node access takes effect before a slow summary response', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    location.searchParams.set('tab', tab);
    const last_report = { checked_at: checked, issues: ['password'] };
    const { api, data, render, tick } = pollingScreen(t, [
      node('a', { check_status: 'pending', last_report }),
    ], { abuse: true });
    const initial = await render();
    if (tab === 'nodes') assert.equal(byClass(initial, 'sc-last-report').length, 1);
    else button(editor(initial), '60 мин').props.onClick();
    const slow = Promise.withResolvers();
    const get = api.get;
    api.get = path => path.endsWith('/summary') ? slow.promise : get(path);
    data.can_view = data.can_check = false;
    delete data.nodes;
    delete data.schedule;
    now += 31000;
    const loading = tick(3500);
    const hidden = root => {
      assert.equal(byClass(root, 'sc-node').length, 0);
      assert.equal(byClass(root, 'sc-last-report').length, 0);
      assert.equal(editor(root), undefined);
      assert.equal(button(actions(root), 'Проверить все'), undefined);
    };
    const restricted = await render();
    hidden(restricted);
    button(actions(restricted), 'Обновить').props.onClick();
    hidden(await render());
    slow.resolve({ items: [] });
    hidden(await loading);
  });
}

test('the last fast poll refreshes incidents before switching to a 30 second delay', async (t) => {
  location.searchParams.set('tab', 'cases');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { calls, render, tick, data } = pollingScreen(t, [node('a', { check_status: 'pending' })], { abuse: true });
  await render();
  for (let i = 1; i <= 8; i++) {
    now += 3500;
    if (i === 8) data.nodes = [node('a')];
    await tick(3500);
    assert.equal(calls.filter(([, path]) => path.endsWith('/incidents?view=items')).length, i === 8 ? 2 : 1);
  }
});

test('a long node check keeps incident updates on the regular cadence', async (t) => {
  location.searchParams.set('tab', 'cases');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { calls, render, tick } = pollingScreen(t, [node('a', { check_status: 'pending' })], { abuse: true });
  const incidents = () => calls.filter(([, path]) => path.endsWith('/incidents?view=items')).length;
  await render();
  assert.equal(incidents(), 1);
  for (let i = 0; i < 10; i++) {
    now += 3500;
    await tick(3500);
    assert.equal(incidents(), i < 8 ? 1 : 2);
  }
  assert.equal(calls.length, 11 + 2 * 2); // 11 overviews and two full Anti-abuse updates.
});

test('polling changes cadence without duplicate overview or abuse requests and keeps drafts across retries', async (t) => {
  location.searchParams.set('tab', 'policy');
  const { calls, render, tick, data } = pollingScreen(t, [node('a')], { abuse: true });
  const overview = () => calls.filter(([, path]) => path.endsWith('/overview')).length;
  const initial = await render();
  assert.equal(overview(), 1);
  assert.equal(calls.length, 4);
  button(editor(initial), '60 мин').props.onClick();
  data.nodes = [node('a', { check_status: 'pending', retry_status: 'queued' })];
  const pending = await tick(30000);
  assert.deepEqual(selected(editor(pending)), ['60 мин']);
  assert.equal(overview(), 2);
  assert.equal(calls.length, 8);
  const retry = await tick(3500);
  assert.equal(button(editor(retry), 'Сохранить').props.disabled, false);
  assert.equal(calls.length, 9);
  data.nodes = [node('a', { check_status: 'timeout', retry_status: 'exhausted' })];
  const done = await tick(3500);
  assert.deepEqual(selected(editor(done)), ['60 мин']);
  assert.equal(overview(), 4);
  assert.equal(calls.length, 13); // Refresh incidents when the last fast check finishes.
  data.schedule = { minutes: 180, revision: 'r3' };
  const changed = await tick(30000);
  assert.match(text(editor(changed)), /Действует Каждые 180 мин Не сохранено Каждые 60 мин/);
  assert.equal(button(editor(changed), 'Сохранить').props.disabled, true);
  assert.equal(byClass(changed, 'sc-schedule-conflict').length, 1);
  assert.equal(overview(), 5);
  assert.equal(calls.length, 17);
  assert.ok(calls.every(([method]) => method === 'GET'));
});

test('pending on mount polls once per tick, then replaces history with the fresh result', async (t) => {
  const last_report = { checked_at: checked, issues: ['password'] };
  const { calls, render, tick, data } = pollingScreen(t, [node('a', {
    check_status: 'pending', retry_status: 'queued', last_report,
  })]);
  const initial = await render();
  assert.equal(calls.length, 1);
  assert.equal(byClass(initial, 'sc-last-report').length, 1);
  data.nodes = [node('a', { check_status: 'review', issues: ['root'], egress: 'pending' })];
  const fresh = await tick(3500);
  assert.equal(byClass(fresh, 'sc-last-report').length, 0);
  assert.equal(byClass(fresh, 'sc-retry').length, 0);
  assert.equal(byClass(fresh, 'sc-finding').length, 1);
  assert.equal(calls.length, 2);
  data.nodes = [node('a')];
  const clean = await tick(3500);
  assert.equal(byClass(clean, 'sc-finding').length, 0);
  assert.equal(check(byClass(clean, 'sc-node')[0]).props.disabled, false);
  assert.equal(calls.length, 3);
  await tick(30000);
  assert.equal(calls.length, 4);
});

test('a pending poll cannot race a schedule write or duplicate its refresh', async (t) => {
  location.searchParams.set('tab', 'policy');
  const { calls, api, render, tick } = pollingScreen(t, [node('a', { check_status: 'pending' })]);
  const { promise, resolve } = Promise.withResolvers();
  const patch = api.patch;
  api.patch = async (...args) => { await promise; return patch(...args); };
  button(editor(await render()), '15 мин').props.onClick();
  const save = button(editor(await render()), 'Сохранить').props.onClick();
  const saving = await tick(3500);
  assert.ok(byType(editor(saving), 'button').every((el) => el.props.disabled));
  assert.equal(calls.length, 1);
  resolve();
  await save;
  const saved = await render();
  assert.match(text(editor(saved)), /Действует Каждые 15 мин/);
  assert.deepEqual(calls.map(([method]) => method), ['GET', 'PATCH', 'GET']);
});

test('a late poll response cannot overwrite a saved schedule', async (t) => {
  location.searchParams.set('tab', 'policy');
  const { api, render, tick, data } = pollingScreen(t, [node('a', { check_status: 'pending' })]);
  button(editor(await render()), '60 мин').props.onClick();
  const draft = editor(await render());
  const old = { ...data };
  const { promise, resolve } = Promise.withResolvers();
  const get = api.get;
  api.get = () => promise;
  const late = tick(3500);
  api.get = get;
  await button(draft, 'Сохранить').props.onClick();
  resolve(old);
  const current = editor(await late);
  assert.deepEqual(selected(current), ['60 мин']);
  assert.equal(byClass(current, 'sc-schedule-draft').length, 0);
});

test('a failed poll and manual retry restore the unsaved selection without an immediate extra read', async (t) => {
  location.searchParams.set('tab', 'policy');
  const { api, render, tick, calls } = pollingScreen(t, [node('a', { egress: 'pending' })]);
  button(editor(await render()), 'Вручную').props.onClick();
  const get = api.get;
  let failures = 0;
  api.get = async () => { failures++; throw Error('network'); };
  const error = await tick(3500);
  assert.equal(failures, 1);
  api.get = get;
  await button(error, 'Повторить').props.onClick();
  const recovered = editor(await render());
  assert.deepEqual(selected(recovered), ['Вручную']);
  assert.match(text(recovered), /Действует Каждые 30 мин Не сохранено Вручную/);
  assert.equal(calls.length, 2);
});

test('node service state distinguishes a missing tool, an inactive service, and legacy reports', () => {
  const caution = { check_status: 'review', issues: ['ids_inactive'], fail2ban: false, crowdsec: false };
  const { cards } = screen([
    node('current', { ...caution, fail2ban_present: true, crowdsec_present: false }),
    node('older', caution),
  ]);
  assert.match(text(cards[0]), /Fail2ban · Неактивна · утилита найдена/);
  assert.match(text(cards[0]), /CrowdSec · Неактивна · утилита не найдена/);
  assert.doesNotMatch(text(cards[1]), /утилита/);
  const english = screen([node('en', { ...caution, fail2ban_present: false })], {}, 'en');
  assert.match(text(english.cards[0]), /Inactive · tool not found/);
});

test('the overview clock can invalidate a previously fresh runtime while the next response is pending', () => {
  const policy = { revision: 'r', monitor: { enabled: true, detector_interval_sec: 60 } };
  const runtime = { revision: 'r', now: checked, at: checked };
  assert.equal(currentRuntime(policy, runtime, compared), 'current');
  assert.equal(currentRuntime(policy, runtime, '2026-12-19T13:42:01Z'), 'stale');
  assert.equal(currentRuntime(policy, { ...runtime, now: '2026-12-19T13:38:00Z' }, checked), 'stale');
  assert.equal(currentRuntime(policy, { ...runtime, now: null }, checked), 'stale');
});

const eventProps = (tree) => byType(tree, SecurityEvents)[0]?.props;
const casesPage = (project = 'p', can_manage = true) => ({
  project, items: [{ id: 'case-1', status: 'open' }], can_manage, total: 1,
});

test('read only the selected Anti-abuse section and discard a response for a previous tab', async (t) => {
  const { calls, render, api } = pollingScreen(t, [node('n')], { abuse: true });
  const slow = Promise.withResolvers();
  let view = await render();
  assert.deepEqual(calls.map(c => c[1]), ['/api/v1/security/overview', '/api/v1/abuse/summary']);
  const get = api.get;
  api.get = async path => {
    await get(path);
    if (path.endsWith('/incidents?view=items')) return slow.promise;
    if (path.endsWith('/signals?view=items')) return { project: 'p', items: [], total: 0 };
    return {};
  };
  const change = name => byType(view, 'Tabs')[0].props.onChange(name);
  change('cases');
  view = await render();
  assert.equal(eventProps(view).group, undefined);
  change('signals');
  view = await render();
  slow.resolve(casesPage());
  view = await render();
  assert.ok(eventProps(view).signal);
  assert.deepEqual(eventProps(view).group.items, []);
  assert.equal(calls.length, 4);
  change('infra');
  await render();
  assert.deepEqual(calls.slice(4).map(c => c[1].split('/').at(-1)),
    ['policy', 'runtime?view=items', 'service-identities?view=items', 'qos-overrides?view=items']);
});

test('the same unresolved list is reused and can revoke permissions across refreshes', async (t) => {
  location.searchParams.set('tab', 'cases');
  const { calls, render, api, tick } = pollingScreen(t, [node('n')], { abuse: true });
  const get = api.get;
  let reply = casesPage();
  api.get = async path => path.includes('/incidents?') ? (await get(path), reply) : get(path);
  const initial = await render();
  assert.equal(eventProps(initial).group.can_manage, true);
  const pending = Promise.withResolvers();
  reply = pending.promise;
  await tick(30000);
  await tick(30000);
  assert.equal(calls.filter(c => c[1].includes('/incidents?')).length, 2);
  pending.resolve(casesPage('p', false));
  const readOnly = eventProps(await render());
  assert.equal(readOnly.group.can_manage, false);
  assert.equal(await readOnly.onClose('case-1', { reason: 'checked', status: 'resolved' }), false);
  assert.equal(calls.filter(c => c[0] === 'POST').length, 0);
  reply = casesPage('other', true);
  const other = eventProps(await tick(30000));
  assert.equal(other.group, null);
  assert.notEqual(other.key, readOnly.key);
});

test('a linked incident denial drops project events, including any outstanding signal list, until a fresh read', async (t) => {
  location.searchParams.set('tab', 'signals');
  const { calls, render, api, tick } = pollingScreen(t, [node('n')], { abuse: true });
  const get = api.get;
  const group = { project: 'p', total: 1, items: [{ id: 83, incident_id: 'archived' }] };
  let answer = group;
  api.get = async (path) => (path.includes('/signals?') ? (await get(path), answer) : get(path));
  const before = eventProps(await render());
  assert.equal(before.project, 'p');
  assert.equal(before.api, api);
  assert.equal(before.group, group);
  assert(!calls.some((c) => c[1].includes('/incidents')));
  const slow = Promise.withResolvers();
  answer = slow.promise;
  await tick(30000);
  before.onDenied();
  const denied = eventProps(await render());
  assert.equal(denied.group.denied, true);
  assert.notEqual(denied.key, before.key);
  slow.resolve(group);
  assert.equal(eventProps(await render()).group.denied, true);
  answer = group;
  denied.reload();
  const renewed = eventProps(await render());
  assert.equal(renewed.group, group);
  assert.notEqual(renewed.key, before.key);
  assert.equal(calls.filter((c) => c[0] !== 'GET').length, 0);
});

for (const tab of ['signals', 'cases']) {
  for (const denied of ['summary', 'list']) {
    test(
      tab + ' · a denied ' + denied + ' hides both event reads before a late success can restore either one',
      async (t) => {
        location.searchParams.set('tab', tab);
        const { render, api, tick } = pollingScreen(t, [node('n')], { abuse: true });
        const get = api.get;
        const list =
          tab === 'cases' ? casesPage() : { project: 'p', total: 1, items: [{ id: 83, incident_id: 'historic' }] };
        const delayed = Promise.withResolvers();
        let revoke = false;
        api.get = async (path) => {
          await get(path);
          if (path.endsWith('/overview')) return { project: 'p', can_view: true, abuse: true, nodes: [] };
          const summary = path.endsWith('/summary');
          if (!revoke) return summary ? { open_incidents: 9 } : list;
          if (summary === (denied === 'summary')) throw { status: tab === 'cases' ? 401 : 403 };
          return delayed.promise;
        };
        const before = await render();
        assert.equal(eventProps(before).group, list);
        assert.match(text(before), /Открытые инциденты 9/);
        revoke = true;
        const out = await tick(30000);
        assert.notEqual(eventProps(out).key, eventProps(before).key);
        assert.equal(eventProps(out).group.denied, true);
        assert.doesNotMatch(text(out), /Открытые инциденты 9/);
        delayed.resolve(denied === 'summary' ? list : { open_incidents: 23 });
        const late = await render();
        assert.equal(eventProps(late).group.denied, true);
        assert.doesNotMatch(text(late), /Открытые инциденты (9|23)/);
        if (tab === 'cases') {
          const args = { status: 'resolved', reason: 'checked' };
          assert.equal(await eventProps(late).onClose('case-1', args), false);
          assert.equal(await eventProps(before).onClose('case-1', args), false);
        }
        revoke = false;
        eventProps(late).reload();
        const current = await render();
        assert.equal(eventProps(current).group, list);
        assert.match(text(current), /Открытые инциденты 9/);
      },
    );
  }
}

test('session revocation hides cases immediately even with settings access and recovery waits for fresh reads', async (t) => {
  location.searchParams.set('tab', 'cases');
  const permissions = { canViewAbuse: true, sessionViewEvents: true, sessionManageEvents: true };
  const { render, api, calls } = pollingScreen(
    t,
    [node('n')],
    { abuse: true, can_manage_incidents: true },
    permissions,
  );
  const get = api.get;
  let answer = casesPage();
  api.get = async (path) => (path.includes('/incidents?') ? (await get(path), answer) : get(path));
  const initial = eventProps(await render());
  assert.equal(initial.group.can_manage, true);
  permissions.sessionManageEvents = false;
  const viewer = eventProps(await render());
  assert.equal(viewer.group.can_manage, false);
  const args = { status: 'resolved', reason: 'checked' };
  assert.equal(await viewer.onClose('case-1', args), false);
  assert.equal(await initial.onClose('case-1', args), false);
  permissions.sessionViewEvents = false;
  assert.equal(eventProps(await render()), undefined);
  permissions.sessionViewEvents = true;
  await render();
  const restored = eventProps(await render());
  assert.equal(restored.group.can_manage, false);
  assert.equal(restored.group.items[0].id, 'case-1');
  permissions.canViewAbuse = false;
  assert.equal(eventProps(await render()), undefined);
  const slow = Promise.withResolvers();
  answer = slow.promise;
  permissions.canViewAbuse = permissions.sessionManageEvents = true;
  await render();
  assert.equal(eventProps(await render()).group.can_manage, false);
  slow.resolve(casesPage());
  const renewed = eventProps(await render());
  assert.equal(renewed.group.can_manage, true);
  assert.notEqual(renewed.key, initial.key);
  assert.equal(calls.filter((c) => c[0] !== 'GET').length, 0);
});

test('decision is project scoped, survives a temporary outage and drops the editor on lost access', async (t) => {
  location.searchParams.set('tab', 'cases');
  const { api, render, calls, tick } = pollingScreen(t, [node('n')], { abuse: true });
  const get = api.get;
  let err = 0;
  api.get = async path => {
    if (path.includes('/incidents?')) return casesPage();
    if (err && path.endsWith('/overview')) throw Object.assign(Error(), { status: err });
    return get(path);
  };
  const editor = eventProps(await render());
  assert.ok(editor.group.can_manage);
  const body = { reason: 'checked', status: 'resolved' };
  const post = api.post;
  api.post = async (...args) => { await post(...args); throw Object.assign(Error(), { status: 503 }); };
  err = 503;
  assert.equal(await editor.onClose('case-1', body), false);
  const outage = eventProps(await render());
  assert.equal(outage.key, editor.key);
  assert.equal(outage.group, null);
  assert.equal(await outage.onClose('case-1', body), false);
  err = 0;
  const again = eventProps(await tick(30000));
  assert.equal(again.key, editor.key);
  api.post = async (...args) => {
    await post(...args);
    return { ok: true, id: 'case-1', status: 'resolved' };
  };
  assert.equal(await again.onClose('case-1', body), true);
  assert.deepEqual(calls.filter(c => c[0] === 'POST'),
    Array(2).fill(['POST', '/api/v1/abuse/incidents/case-1/close', body]));
  err = 403;
  assert.equal(eventProps(await tick(30000)), undefined);
});

test('the response must confirm the same incident and resolution before reporting success', async (t) => {
  location.searchParams.set('tab', 'cases');
  const { api, render } = pollingScreen(t, [node('n')], { abuse: true });
  const get = api.get;
  api.get = path => path.includes('/incidents?') ? Promise.resolve(casesPage()) : get(path);
  const valid = { ok: true, id: 'case-1', status: 'resolved' };
  for (const mismatch of [{ ok: false }, { id: 'other' }, { status: 'false_positive' }]) {
    api.post = async () => ({ ...valid, ...mismatch });
    const props = eventProps(await render());
    assert.equal(await props.onClose('case-1', { status: 'resolved', reason: 'checked' }), false);
    assert.match(text(await render()), /Сервер не подтвердил/);
  }
});

test('a fast overview revokes incident management before the slow list arrives', async (t) => {
  location.searchParams.set('tab', 'cases');
  const { api, data, render, tick } = pollingScreen(t, [node('n', { check_status: 'pending' })],
    { abuse: true, can_manage_incidents: true });
  const slow = Promise.withResolvers();
  let reply = casesPage();
  const get = api.get;
  api.get = path => path.includes('/incidents?') ? Promise.resolve(reply) : get(path);
  const initial = await render();
  assert.equal(eventProps(initial).group.can_manage, true);
  reply = slow.promise;
  button(actions(initial), 'Обновить').props.onClick();
  await render();
  data.can_manage_incidents = false;
  const revoked = eventProps(await tick(3500));
  assert.equal(revoked.group.can_manage, false);
  assert.notEqual(revoked.key, eventProps(initial).key);
  slow.resolve(casesPage());
  assert.equal(eventProps(await render()).group.can_manage, false);
});

test('search and state filters use all managed nodes, not just the first page', () => {
  const list = Array.from({ length: 25 }, (_, i) => node(String(i)));
  list.push(
    node('x', { management_mode: 'agentless', check_status: 'review', issues: ['root'] }),
    node('gate', { check_status: 'review', issues: ['password'], egress: 'drift' }),
    node('down', { online: false, check_status: 'offline', last_report: { checked_at: checked, issues: ['password'] } }),
    node('pending', { recovery: { state: 'verifying' } }),
    node('attention', { recovery: { state: 'blocked' } }),
  );
  const { root, render, data } = screen(list, { can_check: false });
  const cards = () => byClass(render(), 'sc-node').map(c => c.props['data-node-id']);
  const filters = () => byClass(render(), 'sc-filters')[0];
  const apply = (type, value) => byType(filters(), type)[0].props.onChange({ target: { value } });
  assert.equal(cards().length, 24);
  button(root, 'Показать ещё · 5').props.onClick();
  assert.equal(cards().length, 29);
  for (const [scope, id] of Object.entries({
    review: 'gate', ssh: 'gate', egress: 'gate', pending: 'pending', blocked: 'attention', missing: 'down',
  })) {
    apply('select', scope);
    assert.deepEqual(cards(), [id]);
  }
  apply('input', '  GATE ');
  assert.deepEqual(cards(), []);
  assert.match(text(render()), /Подходящих нод нет/);
  apply('select', 'ssh');
  assert.deepEqual(cards(), ['gate']);
  assert.equal(byClass(render(), 'sc-stat').length, 3);
  assert.match(text(byClass(render(), 'sc-stat')[0]), /28 \/ 29/);
  button(filters(), 'Сбросить фильтры').props.onClick();
  assert.equal(cards().length, 24);
  assert.equal(data.nodes.length, 30);
});

test('unexpected schedule replies retain the draft without announcing a save', async () => {
  location.searchParams.set('tab', 'policy');
  for (const response of [null, {}, { schedule: { minutes: 60, revision: 'r1' } },
    { schedule: { minutes: 15, revision: 'r2' } }, { schedule: { minutes: 60, revision: ' ' } }]) {
    const { api, render } = screen([node('a')]);
    let writes = 0;
    api.patch = async (_, body, options) => {
      writes++;
      assert.equal(options.timeout, 20000);
      return response;
    };
    button(editor(render()), '60 мин').props.onClick();
    await button(editor(render()), 'Сохранить').props.onClick();
    assert.equal(writes, 1);
    assert.deepEqual(selected(editor(render())), ['60 мин']);
    assert.match(text(render()), /Сервер не подтвердил расписание/);
    assert.doesNotMatch(text(render()), /Расписание сохранено/);
  }
});

test('a recovery grant needs a new revision and explicit confirmation', async () => {
  const { api, render } = screen([node('a', { recovery: { state: 'off', revision: 'grant' } })],
    { can_authorize_recovery: true });
  for (const response of [{}, { ok: false, revision: 'new' }, { ok: true, revision: 'grant' }, { ok: true, revision: 'new' }]) {
    api.patch = async () => response;
    const saved = await byType(render(), ServiceRepair)[0].props.save({
      node_id: 'a', confirmed: true, service: 'fail2ban', revision: 'grant',
    });
    assert.equal(saved, response.ok === true && response.revision === 'new');
    assert.match(text(render()), saved ? /Восстановление разрешено/ : /Сервер не подтвердил разрешение/);
  }
});

test('invalid queue counts or mismatched schedules do not announce a queued task', async () => {
  for (const response of [null, { queued: '1', schedule }, { queued: -1, schedule },
    { queued: 1, schedule: { ...schedule, revision: 'other' } }]) {
    const { api, cards, render } = screen([node('a')]);
    api.post = async () => response;
    await check(cards[0]).props.onClick();
    assert.match(text(render()), /Запуск не подтверждён/);
    assert.doesNotMatch(text(render()), /Заданий отправлено|Новых заданий нет/);
  }
});

test('a manual check waits for recovery when Egress Guard has no baseline', () => {
  const { cards } = screen([node('a', { egress: 'no_reference', recovery: { state: 'verifying' } })]);
  assert(check(cards[0]).props.disabled);
  assert.match(text(cards[0]), /Дождитесь результата восстановления/);
});

test('a project mismatch hides node data and local owner loss takes effect before another overview', async () => {
  const { root, data, render } = screen([node('a', { recovery: { state: 'off' } })],
    { can_authorize_recovery: true });
  assert.equal(byType(root, ServiceRepair)[0].props.canAuthorize, true);
  assert.equal(byType(render({ sessionOwner: false }), ServiceRepair)[0].props.canAuthorize, false);
  assert.equal(byType(render({ sessionCanCheck: false }), ServiceRepair)[0].props.canAuthorize, false);
  data.project = 'q';
  data.nodes = [node('foreign')];
  button(actions(render()), 'Обновить').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(byClass(render(), 'sc-node').length, 0);
  assert.doesNotMatch(text(render()), /foreign/);
});

test('repeated recovery overview does not reset freshness and still applies stricter permissions', async t => {
  const { data, render } = screen([node('a', { recovery: { state: 'off', revision: 'r1' } })],
    { can_authorize_recovery: true, now: checked });
  let wall = Date.now();
  t.mock.method(Date, 'now', () => wall);
  const refresh = async () => {
    button(actions(render()), 'Обновить').props.onClick();
    await new Promise(setImmediate);
    return byType(render(), ServiceRepair)[0].props;
  };
  const initial = await refresh();
  assert(initial.clock() - Date.parse(checked) < 120000);
  wall += 121000;
  data.can_authorize_recovery = false;
  const repeated = await refresh();
  assert.equal(repeated.canAuthorize, false);
  assert(repeated.clock() - Date.parse(checked) >= 121000);
  data.now = new Date(Date.parse(checked) + 122000).toISOString();
  const next = await refresh();
  assert(next.clock() >= Date.parse(data.now));
});

for (const name of ['summary', 'runtime', 'service-identities', 'qos-overrides']) {
  test('infrastructure clears pending registries on denial by ' + name, async (t) => {
    location.searchParams.set('tab', 'infra');
    const { api, render, tick } = pollingScreen(t, [node('n')], { abuse: true });
    const slow = Promise.withResolvers();
    const get = api.get;
    const registries = ['runtime', 'service-identities', 'qos-overrides'];
    const page = { project: 'p', total: 1, items: [{ id: 'active' }] };
    const props = root => byType(root, Infrastructure)[0].props.data;
    let revoke = false;
    api.get = async path => {
      if (path.endsWith('/overview')) return get(path);
      const key = path.split('/').at(-1).split('?')[0];
      if (!revoke) return key === 'summary' ? { open_incidents: 4 } : page;
      if (key === name) throw { status: 403 };
      return slow.promise;
    };
    await render();
    const loaded = props(await tick(30000));
    for (const key of registries) assert.equal(loaded[key], page);
    revoke = true;
    const denied = props(await tick(30000));
    assert.equal(denied.summary, null);
    for (const key of registries) assert.equal(denied[key].denied, true);
    slow.resolve({ ...page, open_incidents: 8 });
    const late = props(await render());
    assert.equal(late.summary, null);
    for (const key of registries) assert.equal(late[key].denied, true);
    revoke = false;
    const restored = props(await tick(30000));
    for (const key of registries) assert.equal(restored[key], page);
  });
}

test('infrastructure ignores a successful registry from a different project', async t => {
  location.searchParams.set('tab', 'infra');
  const { api, render, tick } = pollingScreen(t, [node('n')], { abuse: true });
  const get = api.get;
  api.get = path => path.includes('?view=items')
    ? Promise.resolve({ project: 'q', items: [{ id: 'foreign' }] })
    : get(path);
  await render();
  const data = byType(await tick(30000), Infrastructure)[0].props.data;
  for (const key of ['runtime', 'service-identities', 'qos-overrides']) assert.equal(data[key], null);
});

test('the node summary and Egress Guard age the same measurement during a pending read', async t => {
  let wall = Date.now();
  t.mock.method(Date, 'now', () => wall);
  const sample = Date.parse(compared);
  const completed = new Date(sample + 60000).toISOString();
  const values = { egress_measured_at: compared, egress_at: completed };
  const page = pollingScreen(t, [node('a', values), node('b', { ...values, egress: 'drift' })],
    { now: completed });
  const first = await page.render();
  assert.match(text(stats(first)[2]), /1 \/ 2/);
  const delayed = Promise.withResolvers();
  page.api.get = () => delayed.promise;
  wall += 34 * 60000 + 100;
  document.dispatchEvent(new Event('visibilitychange'));
  const expired = await page.render();
  const totals = text(stats(expired)[2]);
  assert.match(totals, /0 \/ 2/);
  assert.match(totals, /Отчёт устарел · 2/);
  assert.doesNotMatch(totals, /Правила расходятся/);
  for (const card of byClass(expired, 'sc-node')) assert.match(text(card), /Отчёт устарел/);
  byType(expired, 'Tabs')[0].props.onChange('egress');
  const panel = byType(await page.render(), Guard)[0].props;
  assert.deepEqual(panel.nodes.map(n => n.egress), ['stale', 'stale']);
  delayed.resolve(page.data);
});
