'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SecurityCenter } = require('../components/new/operations/security.cjs');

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

// Inspect the elements and handlers produced by SecurityCenter without mounting
// a browser or starting the visibility poller. Supply the loaded overview as state.
function screen(nodes, options = {}, lang = 'ru') {
  const data = { project: 'p', can_view: true, can_check: true, schedule, nodes, ...options };
  const calls = [];
  let first = true;
  const React = {
    useState(initial) {
      const value = first ? data : typeof initial === 'function' ? initial() : initial;
      first = false;
      return [value, () => {}];
    },
    useRef: (current) => ({ current }),
    useEffect() {},
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat().filter((c) => c != null && c !== false) };
    },
  };
  const root = SecurityCenter({
    React, lang, Card: 'Card', Button: 'button', Badge: 'Badge', StatusLabel: 'StatusLabel',
    Tabs: 'Tabs', SectionIntro: 'SectionIntro', Title: 'Title',
    api: {
      async post(path, body) { calls.push(['POST', path, body]); return { queued: 1 }; },
      async get(path) { calls.push(['GET', path]); return data; },
    },
  });
  const area = byClass(root, 'sc-nodes')[0];
  return { root, area, cards: byClass(area, 'sc-node'), calls };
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
  assert.equal(check(cards[0]).props['aria-describedby'], byClass(cards[0], 'sc-results')[0].props.id);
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
