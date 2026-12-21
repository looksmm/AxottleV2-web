'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Guard } = require('../components/new/operations/guard.cjs');

function hooks() {
  const slots = [];
  let i;
  return {
    reset() { i = 0; return this; },
    useRef(current) { return slots[i++] ??= { current }; },
    useState(initial) { const j = i++; return [slots[j] ??= initial, value => { slots[j] = value; }]; },
    useEffect() {},
  };
}

const h = (tag, props, ...children) => ({ tag, ...props, children: children.flat().filter(c => c != null && c !== false) });
const all = tree => tree?.tag ? [tree, ...tree.children.flatMap(all)] : [];
const text = tree => tree?.tag ? tree.children.map(text).join('') : String(tree);
const rules = tree => all(tree).filter(el => el['data-rule']);
const stamp = '2026-12-19T13:42:00Z';
const rule = (id, fields) => ({ id, protocol: 'tcp', enabled: true, ports: [25, 465, 587], action: 'reject', ...fields });
const node = fields => ({ node_id: 'edge', node_name: 'Edge', online: true, egress: 'applied', egress_at: stamp, rules: [rule('smtp')], ...fields });

function screen(nodes, lang = 'ru', options = {}) {
  const calls = [];
  const ui = {
    h, t: (ru, en) => lang === 'ru' ? ru : en,
    badge: (label, tone) => h('span', { tone }, label),
    btn: (label, onClick, disabled) => h('button', { onClick, disabled }, label),
    time: v => v,
  };
  const root = Guard({
    React: hooks().reset(),
    nodes, ui, change: tab => calls.push(tab), canCheck: true, hasInventory: Array.isArray(nodes),
    schedule: { revision: 'r1', minutes: 30 },
    checkAction: (n, index) => {
      const id = 'reason-' + index;
      return {
        name: n.node_name,
        button: h('button', { disabled: true, 'aria-describedby': id }, 'Check'),
        reason: h('div', { id }, 'Wait for the current task'),
      };
    },
    ...options,
  });
  const items = all(root);
  return { root, items, nodes: items.filter(el => el.tag === 'article'), action: items.find(el => el.tag === 'button'), calls };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ': an applied result confirms the reference, with no fabricated live fields', () => {
    const { root, nodes, calls, action } = screen([node()], lang);
    assert.equal(nodes[0]['data-state'], 'applied');
    assert.equal(nodes[0]['data-node-id'], 'edge');
    const [row] = rules(root);
    assert.equal(row['data-diff'], 'same');
    assert.match(text(row), ru ? /Совпадение подтверждено/ : /Match confirmed/);
    assert.equal(text(row).match(/25, 465, 587/g).length, 1);
    assert.match(text(root), ru ? /30 мин/ : /30 min/);
    assert.match(text(root), /OUTPUT/);
    assert.equal(all(root).find(el => el.tag === 'time').dateTime, stamp);
    action.onClick();
    assert.deepEqual(calls, ['policy']);
  });

  test(lang + ': changes come before matches, grouped by rule ID and normalized port set', () => {
    const same = rule('same');
    const long = 'a'.repeat(64);
    const { root, nodes } = screen([node({
      egress: 'drift',
      rules: [same, rule('block'), rule('proto'), rule('ports'), rule('old')],
      observed: [rule('proto', { protocol: 'udp' }), rule('block', { action: 'drop' }),
        rule(long, { ports: [65535] }), rule('ports', { ports: [80, 443] }), rule('same', { ports: [587, 25, 25, 465] })],
    })], lang);
    assert.equal(nodes[0]['data-state'], 'drift');
    assert.deepEqual(rules(root).map(r => [r['data-rule'], r['data-diff']]), [
      ['block', 'changed'], ['proto', 'changed'], ['ports', 'changed'],
      ['old', 'missing'], [long, 'extra'], ['same', 'same'],
    ]);
    const [block, proto, ports, old, extra] = rules(root);
    assert.match(text(block), /reject.*drop/);
    assert.match(text(proto), /TCP.*UDP/);
    assert.match(text(ports), /25, 465, 587.*80, 443/);
    assert.match(text(old), ru ? /Правило отсутствует/ : /Rule absent/);
    assert.match(text(extra), ru ? /Нет в эталоне/ : /Not in reference/);
    assert.equal(rules(all(root).find(el => el.tag === 'details')).length, 2);
  });

  test(lang + ': missing or invalid observations never imply a removed rule', () => {
    for (const observed of [undefined, [], [rule('x'), rule('x')], [rule('x', { ports: [0] })], [rule('x', { action: 'accept' })]]) {
      const { nodes: [entry] } = screen([node({ egress: 'drift', observed })], lang);
      assert.equal(entry['data-state'], 'drift');
      assert.deepEqual(rules(entry).map(r => r['data-diff']), ['unknown']);
      assert.match(text(entry), ru ? /Полного списка с ноды нет/ : /No complete node ruleset/);
    }
  });

  test(lang + ': failed vs empty inventory, read-only vs missing schedule', () => {
    const empty = screen([], lang, {
      canCheck: false, schedule: { minutes: 0, revision: 'r2' },
    });
    assert.match(text(empty.root), ru ? /Вручную.*О расписании.*Только просмотр.*нет управляемых/ : /Manual.*View schedule.*Read only.*No managed/);
    assert.equal(empty.action.disabled, false);
    const failed = screen(undefined, lang, { schedule: null });
    assert.equal(failed.action.disabled, true);
    assert.equal(failed.items.find(el => el.role === 'alert')?.tag, 'p');
    assert.match(text(failed.root), ru ? /Список нод недоступен/ : /Node list unavailable/);
  });
}

test('the node action and its reason keep their association for all non-current states', () => {
  const states = ['missing', 'stale', 'failed', 'unsupported', 'timeout', 'pending', 'invalid', 'offline', 'no_reference', 'unknown'];
  const { nodes } = screen(states.map((egress, index) => node({
    node_id: 'n' + index, online: egress !== 'offline', egress, observed: [rule('old')],
    ...(egress === 'no_reference' ? { rules: [] } : {}),
  })));
  assert.deepEqual(nodes.map(n => n['data-state']), states);
  nodes.forEach((entry, index) => {
    const button = all(entry).find(el => el.tag === 'button');
    assert.equal(button['aria-describedby'], 'reason-' + index);
    assert.equal(text(all(entry).find(el => el.id === button['aria-describedby'])), 'Wait for the current task');
    assert.ok(rules(entry).every(r => r['data-diff'] === 'unknown'));
  });
});

test('applied results require a usable reference and a timestamp, and never override stale connectivity', () => {
  for (const fields of [
    { rules: [] }, { rules: [rule('x', { enabled: false })] }, { rules: [rule('x', { ports: [65536] })] },
    { rules: [rule('x', { protocol: 'icmp' })] }, { egress_at: null }, { egress_at: '0001-01-01T00:00:00Z' },
  ]) assert.equal(screen([node(fields)]).nodes[0]['data-state'], 'invalid');
  assert.equal(screen([node({ online: false })]).nodes[0]['data-state'], 'offline');
  assert.equal(screen([node({ online: null })]).nodes[0]['data-state'], 'unknown');
});

test('only the current observations count, including after a long pause with a repeated response', t => {
  const ui = hooks();
  let elapsed = 0;
  t.mock.method(Date, 'now', () => elapsed);
  const render = (now, row = node()) => screen([row], 'en', { now, React: ui.reset() }).nodes[0];
  assert.equal(render(stamp)['data-state'], 'applied');
  elapsed += 35 * 60000 + 100;
  const old = render(stamp);
  assert.equal(old['data-state'], 'stale');
  assert.equal(rules(old)[0]['data-diff'], 'unknown');
  const current = new Date(Date.parse(stamp) + elapsed).toISOString();
  assert.equal(render(current, node({egress_at:current}))['data-state'], 'applied');
  const later = new Date(Date.parse(current) + 62000).toISOString();
  assert.equal(render(current, node({egress_at:later}))['data-state'], 'invalid');
});

test('filtering by drift preserves the original control ID and counts verified differences only', () => {
  const ui = hooks();
  const members = [
    node({node_id:'one'}), node({node_id:'two', egress:'offline', online:false}),
    node({node_id:'three', node_name:'North', egress:'drift',
      rules:[rule('old'), rule('change')], observed:[rule('new'), rule('change',{action:'drop'})]}),
  ];
  const render = () => screen(members, 'en', { React:ui.reset() });
  const control = render().items.find(item => item['aria-pressed'] === false);
  control.onClick();
  const filtered = render();
  assert.deepEqual(filtered.nodes.map(row => row['data-node-id']), ['three']);
  assert.ok(filtered.items.some(item => item['aria-describedby']==='reason-2'));
  assert.deepEqual(filtered.items.filter(item => item['data-difference']).map(text),
    ['Changed · 1', 'Missing on node · 1', 'Only on node · 1']);
  filtered.items.find(item => item.tag === 'input').onChange({target:{value:'no match'}});
  assert.equal(render().nodes.length, 0);
  assert.match(text(render().root), /No matching nodes/);
});
