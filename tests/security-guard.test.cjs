'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Guard, currentEgress, egressExpiry } = require('../components/new/operations/guard.cjs');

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

const shift = seconds => new Date(Date.parse(stamp) + seconds * 1000).toISOString();
test('summary and Guard expire comparisons at the first elapsed task or measurement deadline', () => {
  for (const egress of ['applied', 'drift']) {
    for (const minutes of [0, 15, 30, 60, 180, 360]) {
      for (const measured of [-15, 15, null]) {
        const n = node({ egress, egress_measured_at: measured == null ? undefined : shift(measured) });
        const expiry = Date.parse(stamp) + ((minutes || 30) + 5) * 60000 + Math.min(0, measured) * 1000;
        assert.equal(egressExpiry(n, minutes), expiry);
        assert.equal(currentEgress(n, expiry, minutes), egress);
        assert.equal(currentEgress(n, expiry + 1, minutes), 'stale');
        const screenState = screen([n], 'en', { clock: () => expiry + 1, schedule: { revision: 'r', minutes } });
        assert.equal(screenState.nodes[0]['data-state'], 'stale');
        assert.equal(n.egress, egress);
      }
    }
  }
});

test('summary ageing preserves other states and does not infer a deadline from invalid or missing timestamps', () => {
  const now = Date.parse(shift(3600));
  for (const clock of [undefined, null, NaN, Infinity]) assert.equal(currentEgress(node(), clock, 15), 'applied');
  for (const minutes of [undefined, null, -1, 21, '15']) assert.equal(currentEgress(node(), now, minutes), 'applied');
  for (const patch of [
    { egress: 'failed' }, { egress: 'pending' }, { egress: 'stale' }, { egress_at: null },
    { egress_at: 'invalid' }, { egress_measured_at: shift(61) }, { egress_measured_at: 'invalid' },
  ]) {
    const n = node(patch);
    assert.ok(Number.isNaN(egressExpiry(n, 15)));
    assert.equal(currentEgress(n, now, 15), n.egress);
  }
  assert.equal(currentEgress({ egress: 'drift', egress_at: stamp }, now, 15), 'stale');
});

test('searching for a rule past the preview shows every match outside the collapsed group', () => {
  const ui = hooks();
  const members = [
    node({ node_id: 'one' }), node({ node_id: 'two' }),
    node({ node_id: 'three', rules: Array.from({ length: 6 }, (_, i) => rule('route-' + i)) }),
  ];
  const render = () => screen(members, 'en', { React: ui.reset() });
  const find = value => render().items.find(item => item.tag === 'input').onChange({ target: { value } });
  const preview = card => rules(card.children.find(item => item.tag === 'ul')).map(row => row['data-rule']);
  const initial = preview(render().nodes[2]);
  assert.deepEqual(initial, ['route-0', 'route-1', 'route-2', 'route-3']);
  find(' ROUTE-5 ');
  const filtered = render();
  assert.deepEqual(filtered.nodes.map(card => card['data-node-id']), ['three']);
  assert.ok(preview(filtered.nodes[0]).includes('route-5'));
  assert.equal(rules(filtered.nodes[0]).length, 6);
  find('route-');
  assert.equal(preview(render().nodes[0]).length, 6);
  find('');
  assert.deepEqual(preview(render().nodes[2]), initial);
});

test('a late task completion cannot make a stale measurement current', () => {
  const { nodes: [entry] } = screen([node({ egress_measured_at: shift(-35 * 60 - 1) })], 'ru', { now: stamp });
  assert.equal(entry['data-state'], 'stale');
  assert.equal(rules(entry)[0]['data-diff'], 'unknown');
  assert.doesNotMatch(text(entry), /Правила совпадают|Совпадение подтверждено/);
});

test('a malformed timestamp or payload cannot confirm a matching policy', () => {
  for (const change of [
    { egress_at: 2026 }, { egress_measured_at: 'yesterday' }, { egress_measured_at: shift(61) },
    { observed: [rule('smtp', { ports:[80] })] },
  ]) assert.equal(screen([node(change)], 'en', { now: stamp }).nodes[0]['data-state'], 'invalid');
});

test('an unconfirmed connection is not online and intentionally unmanaged nodes are not checked', () => {
  const result = screen([node({ online: 'false' }), node({ node_id:'wl', management_mode:'agentless' })]);
  assert.equal(result.nodes.length, 1);
  assert.match(text(result.root), /Связь неизвестна/);
  assert.doesNotMatch(text(result.root), /На связи|Правила совпадают/);
});

test('age keeps advancing from the overview clock across a tab change', () => {
  const result = screen([node()], 'en', { now:stamp, clock:()=>Date.parse(shift(2101)) });
  assert.equal(result.nodes[0]['data-state'], 'stale');
});

for (const language of ['ru', 'en']) {
  const ru = language === 'ru';
  test(language + ' · the reference, timestamp source and expiry are separate, including manual schedules', () => {
    const options = { now:stamp, schedule:{ minutes:0, revision:'r1' } };
    const recent = screen([node({ egress_measured_at:shift(-2100) })], language, options);
    assert.equal(recent.nodes[0]['data-state'], 'applied');
    assert.equal(recent.items.find(el=>el['data-eg-time'])['data-eg-time'], 'measurement');
    assert.equal(recent.items.find(el=>el['data-eg-age'] != null)['data-eg-age'], 2100);
    assert.match(text(recent.nodes[0]), ru ? /35 мин назад/ : /35 min ago/);
    const task = screen([node({ egress_at:shift(-60) })], language, options);
    assert.equal(task.items.find(el=>el['data-eg-time'])['data-eg-time'], 'task');
    assert.match(text(task.nodes[0]), ru ? /Время замера не подтверждено/ : /Measurement time unconfirmed/);
    const stale = screen([node({ egress_at:shift(-2101) })], language, options);
    assert.equal(stale.nodes[0]['data-state'], 'stale');
    assert.equal(stale.items.find(el=>el['data-eg-reference'])['data-eg-reference'], 'ready');
    const inconsistent = screen([node({ egress:'stale',egress_measured_at:shift(-15) })], language, options);
    assert.equal(inconsistent.nodes[0]['data-state'],'stale');
    const noClock = screen([node({ egress_at:shift(-90) })], language);
    assert.match(text(noClock.root),ru ? /Возраст неизвестен/ : /Age unknown/);
  });
  test(language + ' · only actual differences are counted; removed and added ports are explicit', () => {
    const { items, root } = screen([node({
      egress:'drift', observed:[rule('smtp', { ports:[587, 587, 25, 2525], protocol:'udp', action:'drop' })],
    })], language);
    assert.deepEqual(items.filter(el=>el['data-difference']).map(text), [ru ? 'Изменено · 1' : 'Changed · 1']);
    const deltas = items.filter(el=>el['data-eg-delta']);
    assert.deepEqual(Object.fromEntries(deltas.map(el=>[el['data-eg-delta'],text(el.children[1])])), {
      protocol:'TCP → UDP', action:'reject → drop', removed:'465', added:'2525',
    });
    assert.match(text(root), ru ? /Порты только в эталоне465/ : /Ports only in reference465/);
    const same = screen([node({ egress:'drift', observed:[rule('smtp')] })], language);
    assert.equal(same.items.some(el=>el['data-difference']), false);
    assert.match(text(same.root), ru ? /агент сообщил о расхождении/ : /agent reported a discrepancy/);
  });
}

test('disjoint totals never count pending, unsupported and offline as policy matches', () => {
  const rows = [
    node({egress:'drift'}), node({egress:'unknown'}), node({egress:'stale'}),
    node({egress:'unsupported',rules:undefined}), node({online:false}), node({egress:'pending'}),
    node({egress:'no_reference',rules:undefined}), node(), node({rules:[]}),
    node({rules:[rule('bad',{ports:[]})]}), node({management_mode:'agentless'}),
  ].map((v,i)=>({...v,node_id:'id'+i}));
  const { items, nodes }=screen(rows);
  const stats=items.filter(el=>el['data-eg-stat']).map(el=>[el['data-eg-stat'],el['data-count']]);
  assert.deepEqual(Object.fromEntries(stats),{drift:1,unavailable:6,pending:1,no_reference:1,applied:1});
  assert.equal(nodes.length,10);
  const reference = id => all(nodes.find(el=>el['data-node-id']===id)).find(el=>el['data-eg-reference'])['data-eg-reference'];
  assert.equal(reference('id3'),'unknown');
  assert.equal(reference('id4'),'ready');
  assert.equal(reference('id6'),'absent');
  assert.equal(reference('id9'),'invalid');
});

test('filtering across the entire inventory, limiting cards, and preserving action IDs after a reorder', () => {
  const members=Array.from({length:27},(_,i)=>node({node_id:'id'+i,node_name:'POP '+i}));
  members[25]=node({node_id:'slow',node_name:'Delayed',egress:'stale'});
  members[26]=node({node_id:'last',node_name:'Last',egress:'drift',observed:[rule('zz-new')]});
  const ui=hooks();
  const render=()=>screen(members,'en',{React:ui.reset(),now:stamp});
  const choose=value=>render().items.find(el=>el.tag==='select').onChange({target:{value}});
  const find=value=>render().items.find(el=>el.tag==='input').onChange({target:{value}});
  const ids = () => render().nodes.map(el=>el['data-node-id']);
  assert.equal(ids().length,12);
  assert.deepEqual(ids().slice(0,2),['last','slow']);
  assert.ok(all(render().nodes[0]).some(el=>el['aria-describedby']==='reason-26'));
  render().items.find(el=>el['data-eg-more']).onClick();
  assert.equal(ids().length,24);
  find('POP 24');
  assert.deepEqual(ids(),['id24']);
  choose('attention');
  assert.equal(ids().length,0);
  find('ZZ-NEW');
  assert.deepEqual(ids(),['last']);
  find('');
  assert.deepEqual(ids(),['last','slow']);
  choose('stale');
  assert.deepEqual(ids(),['slow']);
  members[25]=node({node_id:'slow',node_name:'Delayed'});
  assert.equal(ids().length,0);
  render().items.find(el=>el.tag==='button' && text(el)==='Clear').onClick();
  assert.equal(ids().length,12);
});
