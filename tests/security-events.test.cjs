'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SecurityEvents } = require('../components/new/operations/events.cjs');

const at = '2026-03-19T17:05:51Z';
const item = (fields = {}) => ({
  id: 'case-001', status: 'open', severity: 'medium', node_id: 'edge', node_name: 'Нидерланды',
  user_username: 'my-user', title: 'Пик скорости, Мбит/с', trigger_type: 'bandwidth_spike',
  detected_by: 'axottle-abuse', evidence: { value: 44.75, threshold: 40, telegram: true },
  summary: 'Пик скорости, Мбит/с · 44.8 при пороге 40. Общий показатель ноды. Требуется проверка.',
  opened_at: at, ...fields,
});
const signal = (fields = {}) => ({
  id: 45, node_name: 'Тест', signal_type: 'connection_count', source: 'axottle-abuse',
  severity: 'high', metric: { value: 250 }, threshold: { threshold: 50 }, incident_id: 'case-001',
  detected_at: at, ...fields,
});
const page = (...items) => ({ total: items.length, items, can_manage: true });
const text = n => n?.children ? n.children.map(text).filter(Boolean).join(' ')
  : ['number', 'string'].includes(typeof n) ? String(n) : '';
const all = (n, type) => n?.children ? [...(n.type === type ? [n] : []), ...n.children.flatMap(c => all(c, type))] : [];
const by = (n, label) => all(n, 'button').find(b => text(b) === label);
const change = (n, value) => n.props.onChange({ target: { value } });
const form = root => all(root, 'textarea')[0];
const find = (root, value) => change(all(root, 'input')[0], value);

function screen(options = {}) {
  const calls = [];
  let props = { group: page(item()), signal: false, busy: false, lang: 'ru', reload: () => calls.push('reload'),
    onClose: async (...args) => { calls.push(args); return true; }, ...options };
  const hooks = [];
  let cursor, tree;
  const h = (type, attrs, ...children) => ({ type, props: attrs || {}, children: children.flat() });
  const React = {
    useState(initial) {
      const n = cursor++;
      if (!(n in hooks)) hooks[n] = typeof initial === 'function' ? initial() : initial;
      return [hooks[n], v => { hooks[n] = typeof v === 'function' ? v(hooks[n]) : v; }];
    },
    useRef(current) { return hooks[cursor++] ??= { current }; },
    useEffect(effect, deps) {
      const n = cursor++;
      if (!hooks[n] || deps.some((v, j) => v !== hooks[n][j])) {
        hooks[n] = deps;
        effect();
      }
    },
  };
  const ui = { h, t: (ru, en) => props.lang === 'ru' ? ru : en,
    btn: (label, onClick, disabled, variant) => h('button', { onClick, disabled, variant }, label),
    time: iso => iso,
  };
  function render(next = {}) {
    props = { ...props, ...next };
    cursor = 0;
    tree = SecurityEvents({ React, ui, ...props });
    return tree;
  }
  async function click(label, root = tree) {
    const button = by(root, label);
    assert.ok(button, label);
    assert.ok(!button.props.disabled, label + ' disabled');
    await button.props.onClick();
    return render();
  }
  render();
  return { calls, render, click };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · loading, failure, malformed, empty and filtered pages are distinct', async () => {
    const ui = screen({ lang, group: undefined });
    assert.match(text(ui.render()), ru ? /Загрузка событий/ : /Loading events/);
    for (const group of [null, {}, { items: [] }, { total: 1, items: [] }, page(null), page(item(), item())]) {
      const failed = ui.render({ group });
      assert.match(text(failed), ru ? /Не удалось загрузить/ : /Could not load/);
      assert.equal(all(failed, 'article').length, 0);
    }
    await ui.click(ru ? 'Повторить' : 'Retry');
    assert.deepEqual(ui.calls, ['reload']);
    assert.match(text(ui.render({ group: page() })), ru ? /Инцидентов пока нет/ : /No incidents yet/);
    const partial = ui.render({ group: { ...page(item()), total: 312 } });
    assert.match(text(partial), ru ? /1 из 312/ : /1 of 312/);
    assert.match(text(partial), ru ? /загруженных записей · 1/ : /loaded entries only · 1/);
    find(partial, 'unrelated-query');
    const filtered = ui.render();
    assert.match(text(filtered), ru ? /совпадений нет/ : /No matching entries/);
    assert.doesNotMatch(text(filtered), /пока нет|No incidents yet/);
    assert.equal(all(await ui.click(ru ? 'Сбросить фильтры' : 'Clear filters'), 'article').length, 1);
  });

  test(lang + ' · localized metrics, localized search and decision history', () => {
    const closed = item({ id: 'custom', status: 'resolved', severity: 'critical', closed_by: 'sara',
      closed_reason: 'переезд', resolved_at: '2026-03-20T09:10:00Z', trigger_type: 'manual',
      title: 'Support request', summary: 'Custom text', detected_by: 'operator', evidence: {} });
    const ui = screen({ lang, group: page(item(), closed) });
    const [opened, done] = all(ui.render(), 'article');
    assert.match(text(opened), ru ? /Пик скорости/ : /Peak bandwidth/);
    assert.match(text(opened), ru ? /44,75 Мбит\/с.*40 Мбит\/с/ : /44.75 Mbps.*40 Mbps/);
    if (!ru) assert.doesNotMatch(text(opened), /Пик скорости|показатель ноды/);
    assert.equal(all(opened, 'time')[0].props.dateTime, at);
    assert.match(text(done), ru ? /Важность · Критическая/ : /Severity · Critical/);
    assert.match(text(done), /Support request.*Custom text.*sara.*переезд/);
    assert.equal(all(done, 'time').length, 2);
    assert.equal(all(done, 'button').length, 0);
    for (const query of [ru ? 'РЕШЕН' : 'resolved', 'Переезд', 'SARA', ru ? 'критич' : 'CRITICAL']) {
      find(ui.render(), query);
      assert.equal(all(ui.render(), 'article')[0].props['data-event-id'], 'custom');
    }
    for (const query of [ru ? 'ПИК СКОРОСТИ' : 'PEAK BANDWIDTH', 'bandwidth_spike', 'case-001']) {
      find(ui.render(), query);
      assert.equal(all(ui.render(), 'article')[0].props['data-event-id'], 'case-001');
    }
    find(ui.render(), '  ');
    change(all(ui.render(), 'select')[0], 'resolved');
    assert.deepEqual(all(ui.render(), 'article').map(el => el.props['data-event-id']), ['custom']);
  });

  test(lang + ' · signals keep source and related case ID, without incident actions', () => {
    const ui = screen({ lang, signal: true, group: page(signal(), signal({ id: 46, signal_type: 'smtp_count',
      metric: { value: 0 }, threshold: { threshold: 0 }, incident_id: 'case-002' })) });
    const root = ui.render();
    assert.equal(all(root, 'button').length, 0);
    assert.equal(all(root, 'select').length, 0);
    const [normal, zero] = all(root, 'article');
    assert.match(text(normal), /TCP.*UDP.*250.*50.*axottle-abuse.*case-001/);
    assert.match(text(zero), ru ? /Значение 0 Порог 0/ : /Value 0 Threshold 0/);
    assert.doesNotMatch(text(root), /Мбит|Mbps/);
    for (const query of ['CASE-002', ru ? 'Соединения SMTP' : 'SMTP connections']) {
      find(root, query);
      assert.deepEqual(all(ui.render(), 'article').map(el => el.props['data-event-id']), [46]);
    }
    assert.match(text(ui.render({ group: page() })), ru ? /Сигналов пока нет/ : /No signals yet/);
  });
}

test('invalid metric is not a zero, unknown types and long node IDs stay readable', () => {
  const node = 'edge'.repeat(500);
  const ui = screen({ group: page(signal({ node_name: '', node_id: node, signal_type: 'custom_signal',
    metric: { value: 'bad' }, threshold: { threshold: null } })), signal: true });
  const card = all(ui.render(), 'article')[0];
  assert.ok(text(card).includes(node));
  assert.match(text(card), /custom_signal.*Значение — Порог —/);
  assert.doesNotMatch(text(card), /NaN|undefined|Infinity/);
});

test('open case requires explicit management access, and revoked permission wipes a draft', async () => {
  const ui = screen();
  change(form(await ui.click('Решён')), 'secret');
  assert.equal(form(ui.render()).props.value, 'secret');
  for (const can_manage of [false, true, undefined, 'true', null]) {
    const view = ui.render({ group: { ...page(item()), can_manage } });
    assert.equal(form(view), undefined);
    assert.equal(all(view, 'button').length, can_manage === true ? 2 : 0);
  }
  ui.render({ group: page(item()) });
  assert.equal(form(await ui.click('Решён')).props.value, '');
  assert.equal(by(ui.render({ group: page(item({ status: 'future' })) }), 'Решён'), undefined);
});

test('transient refresh failure hides and then restores the form, a remote decision drops it', async () => {
  const ui = screen();
  change(form(await ui.click('Решён')), 'Повторить');
  assert.equal(form(ui.render({ group: null })), undefined);
  assert.equal(form(ui.render({ group: page(item()) })).props.value, 'Повторить');
  assert.equal(form(ui.render({ group: page(item({ status: 'false_positive' })) })), undefined);
  ui.render({ group: page(item()) });
  assert.equal(form(await ui.click('Решён')).props.value, '');
});

test('one submission, no blank reason, exact request, global lock and local pending', async () => {
  const op = Promise.withResolvers();
  const calls = [];
  const ui = screen({ onClose: (...args) => { calls.push(args); return op.promise; } });
  const initial = await ui.click('Ложное срабатывание');
  const label = 'Подтвердить · Ложное срабатывание';
  assert.equal(form(initial).props.maxLength, 500);
  for (const reason of ['', '   ']) {
    change(form(initial), reason);
    assert.equal(by(ui.render(), label).props.disabled, true);
    await by(ui.render(), label).props.onClick();
  }
  assert.equal(calls.length, 0);
  change(form(initial), '  Проверено   ');
  assert.equal(by(ui.render({ busy: true }), label).props.disabled, true);
  assert.equal(form(ui.render()).props.disabled, true);
  const submit = by(ui.render({ busy: false }), label).props.onClick;
  const pending = submit();
  await submit();
  assert.equal(form(ui.render()).props.disabled, true);
  assert.deepEqual(calls, [['case-001', { status: 'false_positive', reason: 'Проверено' }]]);
  op.resolve(true);
  await pending;
  assert.equal(form(ui.render()), undefined);
  assert.equal(by(ui.render(), 'Решён'), undefined);
  assert.match(text(ui.render()), /Обновите список/);
});

test('failed close keeps input across a reorder and search, retry submits the right case', async () => {
  const a = item(), b = item({ id: 'case-002' });
  const ui = screen({ group: page(a, b), lang: 'en', onClose: async () => false });
  change(form(await ui.click('Resolved')), 'entry-1');
  ui.render();
  const failed = await ui.click('Confirm · Resolved');
  assert.match(text(failed), /not confirmed/);
  assert.equal(form(failed).props.value, 'entry-1');
  find(failed, 'case-002');
  assert.equal(form(ui.render()), undefined);
  change(form(await ui.click('False positive')), 'entry-2');
  find(ui.render(), '');
  const reordered = ui.render({ group: page(b, a), onClose: async () => { throw Error('server error'); } });
  assert.deepEqual(all(reordered, 'textarea').map(n => n.props.value), ['entry-2', 'entry-1']);
  const rejected = await ui.click('Confirm · False positive');
  assert.doesNotMatch(text(rejected), /server error/);
  assert.equal(form(rejected).props.value, 'entry-2');
  await ui.click('Cancel');
  const requests = [];
  ui.render({ onClose: async (...args) => { requests.push(args); return true; } });
  await ui.click('Confirm · Resolved');
  assert.deepEqual(requests, [['case-001', { reason: 'entry-1', status: 'resolved' }]]);
});

test('a new open incident can push a draft past the 100-item limit without erasing it', async () => {
  const cases = Array.from({ length: 100 }, (_, id) => item({ id: 'case-' + id }));
  const ui = screen({ group: page(...cases) });
  const last = all(ui.render(), 'article').at(-1);
  change(form(await ui.click('Решён', last)), 'Проверили логи');
  ui.render();
  const shifted = { ...page(item({ id: 'new' }), ...cases.slice(0, -1)), total: 101 };
  assert.equal(form(ui.render({ group: shifted })), undefined);
  const restored = { ...page(...cases), total: 101 };
  assert.equal(form(ui.render({ group: restored }))?.props.value, 'Проверили логи');
  ui.render({ group: { ...shifted, can_manage: false } });
  assert.equal(form(ui.render({ group: restored })), undefined);
  change(form(await ui.click('Решён', all(ui.render(), 'article').at(-1))), 'Уточнили время');
  ui.render();
  ui.render({ group: page(...cases.slice(0, -1)) });
  assert.equal(form(ui.render({ group: restored })), undefined);
});

test('a late response cannot restore a draft after managing access is revoked', async () => {
  const op = Promise.withResolvers();
  const ui = screen({ onClose: () => op.promise });
  change(form(await ui.click('Решён')), 'Только для оператора');
  const pending = by(ui.render(), 'Подтвердить · Решён').props.onClick();
  ui.render({ group: { ...page(item()), can_manage: false } });
  op.resolve(false);
  await pending;
  assert.equal(form(ui.render({ group: page(item()) })), undefined);
});

for (const lang of ['ru', 'en']) {
  test(lang + ' · comparisons use recorded automatic thresholds and distinguish equality and unavailable limits', () => {
    const data = (id, value, threshold) => item({id,evidence:{value,threshold}});
    const view = screen({lang,group:page(data('a',245,200),data('b',200,200),data('c',1,0),
      data('d',-1,4),item({id:'m',trigger_type:'manual'}),data('e',190,200))});
    const rows = all(view.render(), 'article');
    const deltas = row => all(row, 'div').filter(el => el.props['data-delta']);
    assert.deepEqual(rows.flatMap(deltas).map(el => el.props['data-delta']), ['above','equal']);
    assert.match(text(rows[0]), lang === 'ru' ? /Выше порога на 22,5%/ : /Above threshold by 22.5%/);
    assert.equal(text(all(rows[3], 'dd')[0]), '—');
  });
}

test('important filter combines with search without losing a draft or mistaking paged data for a global total', async () => {
  const more = item({id:'b', severity:'high'});
  const view = screen({group:{...page(item(),more,item({id:'c',severity:'critical'})),total:101}});
  const root = await view.click('Решён');
  change(form(root), 'Комментарий');
  const check = () => all(view.render(), 'input').find(field=>field.props.type==='checkbox');
  check().props.onChange({target:{checked:true}});
  assert.equal(all(view.render(),'article').length,2);
  assert.match(text(view.render()),/Среди загруженных/);
  find(view.render(), 'critical');
  assert.deepEqual(all(view.render(),'article').map(el=>el.props['data-event-id']),['c']);
  find(view.render(), '');
  check().props.onChange({target:{checked:false}});
  assert.equal(form(view.render()).props.value,'Комментарий');
});

test('an explicit loss of write permission clears drafts even in a malformed page', async () => {
  const ui = screen();
  change(form(await ui.click('Решён')), 'Рабочая заметка');
  assert.equal(form(ui.render()).props.value, 'Рабочая заметка');
  ui.render({group:{can_manage:false,items:null}});
  assert.equal(form(ui.render({group:page(item())})), undefined);
});
