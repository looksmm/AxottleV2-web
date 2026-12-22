'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readiness } = require('../components/new/operations/readiness.cjs');
const { Readiness: integrated } = require('../components/new/operations/security.cjs');

const at = 1766160000;
const reading = { code: 'ok', ok: 1, total: 1, at };
const inspect = {
  active: true, api_peers: ['192.0.2.1'], allowed_api: null, free_1234: true,
  open_rules: ['22/tcp', '2222/tcp', '1234/udp'],
};
const item = (node = {}, settings = {}, fields = {}) => ({
  front_available: true, ipv6_available: true,
  node: { id: 'a', name: 'Edge', ip: '192.0.2.2', host: 'edge.example', live: true, paused: false,
    state: { sources: { core: reading, xray: reading }, signal: { status: 'ok' } }, ...node },
  settings: { role: 'entry', country: 'NL', api_port: 2222, ssh_port: 22, used: true, ipv6: '2001:db8::1', ...settings },
  history: true, total: 40, bad: 4, region: { state: 'idle' }, ...fields,
});
const report = (...nodes) => ({ project: 'p', edit: true, nodes });
const by = (root, match) => !root?.children ? [] :
  [...(match(root) ? [root] : []), ...root.children.flatMap(n => by(n, match))];
const text = root => root?.children ? root.children.map(text).filter(Boolean).join(' ')
  : ['number', 'string'].includes(typeof root) ? String(root) : '';
const elements = (root, type) => by(root, node => node.type === type);
const area = (root, source) => by(root, n => n.props['data-source'] === source)[0];
const button = (root, label) => elements(root, 'button').find(n => text(n) === label);
const change = (node, value) => node.props.onChange({ target: { value } });
const flush = () => new Promise(resolve => setImmediate(resolve));

function screen(initial = report(item()), { lang = 'ru', manage = true } = {}) {
  const calls = [];
  let input = { project: 'p', manage };
  const handlers = { get: () => initial, post: () => inspect };
  const api = Object.fromEntries(['get', 'post'].map(method => [method, async (path, data) => {
    assert.equal(path, '/api/v1/security/readiness');
    calls.push({ method, data });
    return handlers[method](data);
  }]));
  const slots = [];
  let i, previous, cleanup, root;
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat() });
  const React = {
    useState(initial) {
      const index = i++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
    },
    useRef(current) { return slots[i++] ??= { current }; },
    useEffect(effect, deps) {
      if (!previous || deps.some((v, j) => v !== previous[j])) {
        cleanup?.();
        previous = deps;
        cleanup = effect();
      }
    },
  };
  const ui = {
    h, t: (ru, en) => lang === 'ru' ? ru : en,
    btn: (label, onClick, disabled, variant) => h('button', { onClick, disabled, variant }, label),
    time: iso => iso,
  };
  function render(props = {}) {
    i = 0;
    input = { ...input, ...props };
    root = Readiness({ React, api, ui, ...input });
    return root;
  }
  async function settle(props) { await flush(); return render(props); }
  async function click(label) {
    const b = button(root, label);
    assert.ok(b, label);
    assert.ok(!b.props.disabled, label + ' disabled');
    await b.props.onClick();
    return settle();
  }
  render();
  return { settle, render, click, handlers, calls, stop: () => cleanup?.() };
}

test('SUB keeps a fixed role and does not offer VPN controls or a role selection', async () => {
  for (const lang of ['ru', 'en']) {
    const ui = screen(report(item({}, { role: 'subscription', used: false, api_port: 0 })), { lang });
    const root = await ui.settle();
    assert.match(text(root), lang === 'ru' ? /Сервер подписок/ : /Subscription server/);
    assert.doesNotMatch(text(root), /Сохранить роль|Save role|Проверить доступы|Inspect access|Порт API|API and SSH ports|Xray/);
    assert.equal(elements(root, 'select').length, 0);
    ui.stop();
  }
});

test('the tab uses the extracted component and only loads the selected project', async () => {
  assert.strictEqual(Readiness, integrated);
  const old = Promise.withResolvers();
  const ui = screen(old.promise);
  assert.match(text(ui.render()), /Обновить данные…/);
  ui.handlers.get = () => ({ ...report(item({ name: 'New' })), project: 'q' });
  assert.doesNotMatch(text(ui.render({ project: 'q' })), /Edge/);
  await ui.settle();
  old.resolve(report(item()));
  const current = text(await ui.settle());
  assert.match(current, /New/);
  assert.doesNotMatch(current, /Edge/);
  ui.handlers.get = () => report(item());
  assert.match(text(await ui.click('Обновить данные')), /Отчёт недоступен/);
  assert.equal(elements(ui.render(), 'article').length, 0);
});

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · an empty inventory and an unavailable report are distinct', async () => {
    const ui = screen(report(item({ management_mode: 'agentless' })), { lang });
    const empty = await ui.settle();
    assert.match(text(empty), ru ? /нет управляемых нод/ : /No managed nodes/);
    assert.equal(elements(empty, 'article').length, 0);
    assert.equal(elements(empty, 'button').length, 1);
    ui.handlers.get = () => { throw Error('private-error'); };
    const error = await ui.click(ru ? 'Обновить данные' : 'Refresh data');
    assert.match(text(error), ru ? /Отчёт недоступен/ : /Report unavailable/);
    assert.doesNotMatch(text(error), /private-error/);
    ui.handlers.get = () => report(item());
    assert.match(text(await ui.click(ru ? 'Обновить данные' : 'Refresh data')), /Edge/);
  });

  test(lang + ' · read-only, stale, partial, recovery, region mismatch, missing history and cached IWTSY', async () => {
    const p = item({
      state: { signal: { status: 'incident' }, sources: {
        core: { ...reading, stale: true }, xray: { ...reading, ok: 1, total: 3, code: 'tunnel' },
        b: { ...reading, alarm: true }, c: reading, foreign: reading,
      } },
    }, {}, {
      history: false, iw: { status: 'cached', at, ok: 2, total: 8, alert: true },
      region: { state: 'done', codes: { Google: 'DE' }, mismatch: true },
    });
    const ui = screen(report(p, item({ id: 'b', name: 'Peer' }),
      item({ id: 'c', management_mode: 'agentless' })), { manage: false, lang });
    const root = await ui.settle();
    const card = elements(root, 'article')[0];
    assert.match(text(root), ru ? /Только просмотр/ : /Read-only/);
    assert.match(text(root), ru ? /Инциденты доступности 1/ : /Availability incidents 1/);
    assert.equal(elements(card, 'button').length, 0);
    assert.equal(elements(card, 'select').length, 0);
    assert.match(text(area(card, 'core')), ru ? /устарел/ : /Stale/);
    assert.match(text(area(card, 'xray')), ru ? /Сбой туннеля/ : /Tunnel failed/);
    assert.match(text(area(card, 'peers')), /0\/1/);
    assert.match(text(area(card, 'peers')), ru ? /Ошибка загрузки истории/ : /History unavailable/);
    assert.match(text(area(card, 'region')), ru ? /Страны расходятся/ : /Country mismatch/);
    assert.match(text(card), /Google DE/);
    assert.match(text(card), ru ? /Восстановление/ : /Recovering/);
    assert.match(text(card), ru ? /Из кеша/ : /Cached/);
    assert.match(text(card), ru ? /Есть предупреждение/ : /Alert active/);
    assert.equal(ui.calls.length, 1);
  });
}

test('a relay exposes only its actual endpoint and no IPv6 or regular peer checks', async () => {
  const ui = screen(report(item({ relay: { port: 4443, generation: 1, sni: 'site.example' }, host: '' })));
  const live = await ui.settle();
  assert.match(text(area(live, 'core')), /Relay · TCP\/4443/);
  assert.match(text(area(live, 'peers')), /Нет опроса/);
  assert.equal(button(live, 'HTTPS IPv6'), undefined);
  assert.equal(button(live, 'HTTPS IPv4').props.disabled, false);
  ui.handlers.get = () => report(item({ relay: {} }));
  const invalid = await ui.click('Обновить данные');
  assert.match(text(area(invalid, 'core')), /Мост не подтверждён/);
  assert.equal(button(invalid, 'HTTPS IPv4').props.disabled, true);
});

test('Core selects eligible addresses, including a primary IPv6 and a second IPv6 check', async () => {
  const ui = screen(report(
    item({ ip: '10.0.0.20' }, {}, { front_available: false }),
    item({ id: 'b', ip: '2606:4700:4700::1111' }, {}, { ipv6_available: false }),
    item({ id: 'c', relay: { port: 22, generation: 1, sni: 'node.example' } }, {}, { front_available: false }),
    item({ id: 'd' }, {}, { front_available: undefined, ipv6_available: undefined }),
  ));
  const [privateIP, ipv6, relay, legacy] = elements(await ui.settle(), 'article');
  assert.equal(button(privateIP, 'HTTPS IPv4').props.disabled, true);
  assert.equal(button(privateIP, 'HTTPS IPv6').props.disabled, false);
  assert.equal(button(ipv6, 'HTTPS IPv4'), undefined);
  assert.equal(button(ipv6, 'HTTPS IPv6').props.disabled, false);
  assert.equal(button(ipv6, 'HTTPS IPv6 по адресу').props.disabled, true);
  assert.equal(button(relay, 'HTTPS IPv4').props.disabled, true);
  assert.equal(button(legacy, 'HTTPS IPv4').props.disabled, true);
  assert.equal(button(legacy, 'HTTPS IPv6').props.disabled, true);
  ui.handlers.post = () => { throw { status: 409 }; };
  await button(ipv6, 'HTTPS IPv6').props.onClick();
  assert.match(text(await ui.settle()), /Проверка HTTPS недоступна/);
  assert.deepEqual(ui.calls.at(-1).data, { project: 'p', node_id: 'b', action: 'front' });
});

test('a remaining Xray incident stays attributable when the active Flow changes', async () => {
  const root = await screen(report(item({ state: {
    signal: { status: 'incident' },
    sources: { core: reading, xray: { ...reading, code: 'tunnel', ok: 0, total: 2, alarm: true } },
  } }, { used: false }))).settle();
  assert.match(text(root), /Инциденты доступности 1/);
  assert.match(text(elements(root, 'article')[0]), /Инцидент доступности/);
  assert.match(text(area(root, 'xray')), /Нет активного Flow Последний замер Сбой туннеля/);
  assert.equal(elements(area(root, 'xray'), 'time')[0].props.dateTime, new Date(at * 1000).toISOString());
});

test('paused, offline and incompatible ports disable only the relevant controls', async () => {
  const ui = screen(report(item({ paused: true, live: false }, { used: false }), item({ id: 'b' }, { api_port: 22 })));
  const [a, b] = elements(await ui.settle(), 'article');
  for (const label of ['HTTPS IPv4', 'HTTPS IPv6', 'Проверить регион', 'Проверить доступы'])
    assert.equal(button(a, label).props.disabled, true);
  assert.match(text(area(a, 'xray')), /Нет активного Flow/);
  assert.match(text(area(a, 'core')), /На паузе/);
  assert.equal(button(b, 'Проверить доступы').props.disabled, true);
  assert.equal(button(b, 'Проверить регион').props.disabled, false);
  assert.match(text(b), /разные порты/);
});

test('a region timeout does not reuse an earlier completion date', async () => {
  const ui = screen(report(item({}, {}, { region: { state: 'timeout', at: '2021-01-02T03:04:05Z' } })));
  const view = await ui.settle();
  assert.match(text(area(view, 'region')), /Нет ответа/);
  assert.doesNotMatch(text(area(view, 'region')), /2021/);
});

test('a manual Sample has no total, and a pending region carries an older timestamp', async () => {
  const ui = screen(report(item({ state: {} })));
  await ui.settle();
  ui.handlers.post = ({ action }) => ({
    front: { code: 'dns_mismatch' }, ipv6: { code: 'ok', tcp_ms: 21, tls_ms: 77 },
    region: { state: 'pending', at: '2021-01-02T03:04:05Z' },
  })[action];
  assert.match(text(await ui.click('HTTPS IPv4')), /Другой IP в DNS/);
  assert.match(text(await ui.click('HTTPS IPv6')), /TLS 77 ms/);
  const pending = await ui.click('Проверить регион');
  assert.equal(button(pending, 'Проверить регион').props.disabled, true);
  assert.match(text(area(pending, 'region')), /Идёт проверка/);
  assert.doesNotMatch(text(area(pending, 'region')), /2021/);
  assert.deepEqual(ui.calls.at(-1).data, { project: 'p', node_id: 'a', action: 'region' });
});

test('role is not posted until save, and sends previous role for optimistic concurrency', async () => {
  const ui = screen();
  change(elements(await ui.settle(), 'select')[0], 'transit');
  assert.equal(ui.calls.length, 1);
  ui.render();
  ui.handlers.post = () => { throw { status: 409 }; };
  assert.match(text(await ui.click('Сохранить роль')), /Роль изменилась/);
  assert.deepEqual(ui.calls[1].data, { project: 'p', node_id: 'a', action: 'role', role: 'transit', previous: 'entry' });
  ui.handlers.get = () => report(item({}, { role: 'exit' }));
  const latest = await ui.click('Обновить данные');
  assert.equal(elements(latest, 'select')[0].props.value, 'exit');
  change(elements(latest, 'select')[0], 'standby');
  ui.render();
  ui.handlers.post = data => ({ role: data.role });
  const saved = await ui.click('Сохранить роль');
  assert.match(text(saved), /Роль сохранена/);
  assert.equal(button(saved, 'Сохранить роль').props.disabled, true);
  assert.equal(ui.calls.at(-1).data.previous, 'exit');
});

test('editing a role on another node does not discard the first unsaved role', async () => {
  const ui = screen(report(item(), item({ id: 'b', name: 'West' })));
  change(elements(await ui.settle(), 'select')[0], 'standby');
  change(elements(ui.render(), 'select')[1], 'exit');
  assert.deepEqual(elements(ui.render(), 'select').map(el => el.props.value), ['standby', 'exit']);
  assert.equal(ui.calls.length, 1);
});

test('one in-flight inspection, and no edits or stale inspection on permission change', async () => {
  const ui = screen({ ...report(item()), edit: false });
  const slow = Promise.withResolvers();
  ui.handlers.post = () => slow.promise;
  const click = button(await ui.settle(), 'Проверить доступы').props.onClick;
  const loading = click();
  await click();
  assert.equal(ui.calls.length, 2);
  assert.equal(button(ui.render(), 'Обновить данные').props.disabled, true);
  slow.resolve(inspect);
  await loading;
  const view = await ui.settle();
  assert.match(text(view), /UFW активен/);
  assert.equal(elements(view, 'select').length, 0);
  assert.equal(button(view, 'Ограничить API'), undefined);
  assert.doesNotMatch(text(ui.render({ manage: false })), /UFW активен/);
  assert.equal(button(await ui.settle(), 'Проверить доступы'), undefined);
});

test('management changes require UFW, matching rules, confirmed API peers and unused starter port', async () => {
  const ui = screen(report(item({}, { api_port: 1234 })));
  await ui.settle();
  ui.handlers.post = () => ({ ...inspect, api_peers: [], open_rules: ['1234/tcp'] });
  const noPeers = await ui.click('Проверить доступы');
  assert.equal(button(noPeers, 'Ограничить API'), undefined);
  assert.equal(button(noPeers, 'Убрать разрешения 1234'), undefined);
  ui.handlers.post = () => ({ ...inspect, active: false, allowed_api: ['192.0.2.1'] });
  const inactive = await ui.click('Проверить доступы');
  assert.match(text(inactive), /nftables/);
  assert.equal(button(inactive, 'Ограничить SSH'), undefined);
});

test('cancel and mismatched confirmations never apply rules, API change triggers one verification', async () => {
  const ui = screen();
  await ui.settle();
  await ui.click('Проверить доступы');
  const dialog = await ui.click('Ограничить SSH');
  const [ips] = elements(dialog, 'input');
  change(ips, '192.0.2.15, 192.0.2.15');
  change(elements(ui.render(), 'input')[1], 'Edge');
  assert.equal(button(ui.render(), 'Подтвердить изменение').props.disabled, true);
  for (const address of ['192.0.2.999', 'example.org', '2001::a::b', '192.0.2.15/24']) {
    change(elements(ui.render(), 'input')[0], address);
    assert.equal(button(ui.render(), 'Подтвердить изменение').props.disabled, true);
    assert.match(text(ui.render()), /Проверьте адреса и повторы/);
  }
  change(elements(ui.render(), 'input')[0], '192.0.2.1, 2001:db8::1');
  assert.equal(button(ui.render(), 'Подтвердить изменение').props.disabled, false);
  await ui.click('Отмена');
  assert.equal(ui.calls.length, 2);
  const proposal = await ui.click('Ограничить API');
  change(elements(proposal, 'input')[0], 'other');
  assert.equal(button(ui.render(), 'Подтвердить изменение').props.disabled, true);
  change(elements(ui.render(), 'input')[0], 'Edge');
  ui.render();
  ui.handlers.post = ({ action }) => {
    if (action === 'inspect') throw Error('recheck failed');
    return { ...inspect, removed: ['2222/tcp'] };
  };
  const result = await ui.click('Подтвердить изменение');
  assert.deepEqual(ui.calls[2].data, { project: 'p', node_id: 'a', action: 'api', confirm: 'Edge', sources: inspect.api_peers });
  assert.equal(ui.calls[3].data.action, 'inspect');
  assert.match(text(result), /повторная проверка не удалась/);
  assert.doesNotMatch(text(result), /Проверка после изменения завершена/);
  assert.equal(button(result, 'Ограничить API'), undefined);
});

test('revocation removes displayed measurements and prevents the follow-up after unmount', async () => {
  const ui = screen();
  await ui.settle();
  await ui.click('Проверить доступы');
  ui.handlers.post = () => { throw { status: 403 }; };
  const denied = await ui.click('Проверить регион');
  assert.match(text(denied), /Недостаточно прав/);
  assert.doesNotMatch(text(denied), /Edge|192\.0\.2/);
  ui.handlers.post = () => inspect;
  await ui.click('Обновить данные');
  await ui.click('Проверить доступы');
  const editing = await ui.click('Убрать разрешения 1234');
  change(elements(editing, 'input')[0], 'Edge');
  ui.render();
  const slow = Promise.withResolvers();
  ui.handlers.post = () => slow.promise;
  const applied = ui.click('Подтвердить изменение');
  ui.stop();
  slow.resolve(inspect);
  await applied;
  assert.equal(ui.calls.at(-1).data.action, 'cleanup');
  assert.equal('sources' in ui.calls.at(-1).data, false);
});

test('refresh retains role drafts and never rebases a conflicting submission silently', async () => {
  const ui = screen();
  change(elements(await ui.settle(), 'select')[0], 'transit');
  ui.render();
  assert.equal(elements(await ui.click('Обновить данные'), 'select')[0].props.value, 'transit');
  ui.handlers.post = () => { throw { status: 409 }; };
  const failed = await ui.click('Сохранить роль');
  assert.equal(button(failed, 'Сохранить роль').props.disabled, true);
  ui.handlers.get = () => { throw { status: 503 }; };
  assert.doesNotMatch(text(await ui.click('Обновить данные')), /Edge/);
  ui.handlers.get = () => report(item({}, { role: 'exit' }));
  const conflict = await ui.click('Обновить данные');
  assert.match(text(conflict), /Роль изменилась.*Выход.*Транзит/);
  assert.equal(elements(conflict, 'select')[0].props.value, 'exit');
  assert.equal(elements(await ui.click('Вернуть черновик'), 'select')[0].props.value, 'transit');
  ui.handlers.post = ({ role }) => ({ role });
  await ui.click('Сохранить роль');
  assert.equal(ui.calls.at(-1).data.previous, 'exit');
  assert.equal(ui.calls.filter(call => call.method === 'post').length, 2);
});

function clock(t) {
  let now = Date.now(), changed, tick;
  const was = globalThis.document;
  globalThis.document = {
    hidden: false,
    addEventListener(_key, listener) { changed = listener; },
    removeEventListener() { changed = undefined; },
  };
  t.after(() => {
    if (was) globalThis.document = was;
    else delete globalThis.document;
  });
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'setInterval', fn => { tick = fn; return 7; });
  t.mock.method(globalThis, 'clearInterval', () => { tick = undefined; });
  return {
    advance(ms) { now += ms; tick?.(); },
    hide(value) { globalThis.document.hidden = value; changed?.(); },
  };
}

test('polling resolves pending regions by GET, no duplicate POST and no expired reading on return', async t => {
  const timer = clock(t);
  const ui = screen();
  await ui.settle();
  ui.handlers.post = () => ({ state: 'pending' });
  await ui.click('Проверить регион');
  ui.handlers.get = () => report(item({}, {}, { region: {state: 'done', codes: { Google: 'NL' } } }));
  timer.advance(10000);
  assert.match(text(area(await ui.settle(), 'region')), /Совпадает/);
  assert.deepEqual(ui.calls.map(call => call.method), ['get', 'post', 'get']);
  timer.hide(true);
  timer.advance(3600000);
  assert.equal(ui.calls.length, 3);
  const slow = Promise.withResolvers();
  ui.handlers.get = () => slow.promise;
  timer.hide(false);
  assert.doesNotMatch(text(ui.render()), /Агент на связи|Доступно/);
  timer.advance(10000);
  assert.equal(ui.calls.length, 4);
  slow.resolve(report(item({live:false})));
  assert.match(text(await ui.settle()), /Агент недоступен/);
  ui.stop();
  timer.advance(60000);
  assert.equal(ui.calls.length, 4);
});

for (const lang of ['ru', 'en']) {
  test(lang + ' · search includes the address and temporary failures stay distinct from incidents', async () => {
    const n = item({ state: { signal: { status: 'pending' }, sources: {
      core: { ...reading, http: 403 }, xray: { ...reading, ok: 0, failed: 1, code: 'tunnel' }
    } } });
    const ui = screen(report(n, item({ id: 'b' }), item({ id: 'c', host: 'west.example' })), { lang });
    const root = await ui.settle();
    const card = elements(root, 'article')[0];
    assert.match(text(area(card, 'core')), lang === 'ru' ? /Есть ответ.*HTTP 403/ : /Response received.*HTTP 403/);
    assert.match(text(area(card, 'xray')), lang === 'ru' ? /Ожидает подтверждения/ : /Unconfirmed/);
    assert.equal(card.props['data-signal'], 'pending');
    change(elements(root, 'input')[0], 'WEST');
    assert.deepEqual(elements(ui.render(), 'article').map(el => el.props['data-node-id']), ['c']);
    assert.equal(ui.calls.length, 1);
  });
}

test('only loss of access, membership or a changed project discards a hidden draft on refresh failure', async () => {
  for (const [get, role] of [
    [() => ({project:'p',nodes:null,edit:true}), 'transit'],
    [() => { throw { status:200, code:'api.invalid_response' }; }, 'transit'],
    [() => ({...report(item()), project:'q'}), 'entry'],
    [() => { throw {status:403}; }, 'entry'],
    [() => { throw {status:404}; }, 'entry'],
  ]) {
    const ui = screen();
    change(elements(await ui.settle(), 'select')[0], 'transit');
    ui.handlers.get = get;
    ui.render();
    assert.equal(elements(await ui.click('Обновить данные'), 'article').length, 0);
    ui.handlers.get = () => report(item());
    assert.equal(elements(await ui.click('Обновить данные'), 'select')[0].props.value, role);
  }
});

test('inspection does not renew manual HTTPS samples and pausing suppresses a previous measurement', async t => {
  const timer = clock(t);
  const ui = screen();
  ui.handlers.post = q => q.action === 'inspect' ? inspect : {code:'ok', tcp_ms:777};
  await ui.settle();
  await ui.click('HTTPS IPv4');
  timer.advance(115000);
  assert.match(text(await ui.settle()), /TCP 777 ms/);
  await ui.click('Проверить доступы');
  timer.advance(85000);
  const later = text(await ui.settle());
  assert.doesNotMatch(later, /TCP 777 ms/);
  assert.match(later, /UFW активен/);
  await ui.click('HTTPS IPv4');
  ui.handlers.get = () => report(item({paused:true}));
  timer.advance(61000);
  const paused = text(await ui.settle());
  assert.match(paused,/На паузе/);
  assert.doesNotMatch(paused, /TCP 777 ms/);
  ui.stop();
});

const dataControl = (root, attr, value) => by(root, n => n.props['data-' + attr] === value)[0];
const cards = root => elements(root, 'article');
const state = card => card.props['data-state'];

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · page, search by role, draft filter, conflicting refresh and save stay local to the same node', async () => {
    const nodes = Array.from({ length: 11 }, (_, i) =>
      item({ id: String(i), name: 'Edge ' + i, live: i !== 4, paused: i === 6 }));
    const ui = screen(report(...nodes, item({ id: 'other', name: 'WL-2', management_mode: 'agentless' })), { lang });
    const first = await ui.settle();
    assert.equal(cards(first).length, 8);
    assert.equal(dataControl(first, 'page', 'previous').props.disabled, true);
    assert.equal(dataControl(first, 'filter', 'all').props['aria-pressed'], true);
    dataControl(first, 'page', 'next').props.onClick();
    const second = ui.render();
    assert.deepEqual(cards(second).map(n => n.props['data-node-id']), ['8', '9', '10']);
    change(elements(cards(second)[1], 'select')[0], 'transit');
    const selectFilter = key => {
      const control = dataControl(ui.render(), 'filter', key);
      assert.equal(control.props.disabled, false);
      control.props.onClick();
      const next = ui.render();
      assert.equal(dataControl(next, 'filter', key).props['aria-pressed'], true);
      return next;
    };
    assert.deepEqual(cards(selectFilter('attention')).map(n => n.props['data-node-id']), ['4']);
    assert.deepEqual(cards(selectFilter('paused')).map(n => n.props['data-node-id']), ['6']);
    change(elements(selectFilter('all'), 'input')[0], ru ? 'ТРАНЗИТ' : 'TRANSIT');
    assert.deepEqual(cards(ui.render()).map(n => n.props['data-node-id']), ['9']);
    change(elements(ui.render(), 'input')[0], '');
    const draft = selectFilter('drafts');
    assert.equal(cards(draft).length, 1);
    assert.equal(elements(draft, 'details')[0].props.open, true);
    assert.equal(elements(draft, 'select')[0].props.value, 'transit');
    assert.equal(ui.calls.length, 1);
    ui.handlers.get = () => report(...nodes.map((r, i) => i === 9 ? item(r.node, { role: 'standby' }) : r));
    const conflict = await ui.click(ru ? 'Обновить данные' : 'Refresh data');
    assert.match(text(conflict), ru ? /Роль изменилась/ : /Role changed/);
    await ui.click(ru ? 'Вернуть черновик' : 'Restore draft');
    ui.handlers.post = req => ({ role: req.role });
    const saved = await ui.click(ru ? 'Сохранить роль' : 'Save role');
    assert.deepEqual(ui.calls.at(-1).data, { project: 'p', action: 'role', node_id: '9', role: 'transit', previous: 'standby' });
    assert.match(text(saved), ru ? /Роль сохранена/ : /Role saved/);
    assert.equal(cards(saved).length, 0);
    assert.equal(cards(await ui.click(ru ? 'Показать все' : 'Show all')).length, 8);
  });

  test(lang + ' · confirmed and absent evidence, a paused incident and unavailable sources have different states', async () => {
    const withCore = (id, r) => item({ id, state: { signal: { status: 'ok' }, sources: { core: r, xray: reading } } });
    const ui = screen({ ...report(
      item(), withCore('empty', null), withCore('stale', { ...reading, stale: true }),
      withCore('future', { ...reading, at: at + 90 }), withCore('bad', { ...reading, code: 'failed' }),
      item({ id: 'paused', paused: true, state: { signal: { status: 'incident' }, sources: { xray: reading, core: reading } } }),
      item({ id: 'mismatch' }, {}, { region: { state: 'done', codes: { Google: 'DE' } } }),
      item({ id: 'issue', state: { signal: { status: 'incident' }, sources: {
        core: { ...reading, code: 'tcp', alarm: true, ok: 0 }, xray: reading,
      } } })
    ), now: at, can_check: true, iw_available: true }, { lang });
    const root = await ui.settle();
    const all = cards(root);
    assert.deepEqual(all.map(state), ['observed', 'waiting', 'waiting', 'waiting', 'waiting', 'paused', 'attention', 'attention']);
    assert.match(text(root), ru ? /Инциденты доступности 1/ : /Availability incidents 1/);
    assert.doesNotMatch(text(all[5]), ru ? /Инцидент доступности|Доступно/ : /Availability incident|Available/);
    assert.match(text(area(all[3], 'core')), ru ? /устарел/ : /Stale/);
    assert.doesNotMatch(text(area(all[4], 'core')), ru ? /Доступно/ : /Available/);
    assert.match(text(area(all[6], 'region')), ru ? /Страны расходятся/ : /Country mismatch/);
    assert.equal(elements(all[7], 'a')[0].props.href, '/new/nodes/issue');
    ui.handlers.get = () => ({ ...report(item({}, {}, {
      iw: { status: 'ok', at, ok: 1, total: 1 }, region: { state: 'unavailable' },
    })), now: at + 1, iw_available: false });
    const unavailable = await ui.click(ru ? 'Обновить данные' : 'Refresh data');
    assert.equal(state(cards(unavailable)[0]), 'waiting');
    assert.match(text(unavailable), ru ? /Данные IWTSY недоступны/ : /IWTSY data unavailable/);
    assert.match(text(area(unavailable, 'region')), ru ? /Данные региона недоступны/ : /Region data unavailable/);
    assert.equal(button(unavailable, ru ? 'Проверить регион' : 'Check region').props.disabled, true);
    assert.doesNotMatch(text(unavailable), /400|Завершено|Complete/);
  });
}

test('replaying the same snapshot does not renew its age or lose the draft, even when returning to a slow GET', async t => {
  const timer = clock(t);
  const apiReport = { ...report(item()), now: at, can_check: true };
  const ui = screen(apiReport);
  change(elements(await ui.settle(), 'select')[0], 'transit');
  ui.render();
  timer.advance(60000);
  assert.equal(state(cards(await ui.settle())[0]), 'observed');
  const delayed = Promise.withResolvers();
  ui.handlers.get = () => delayed.promise;
  timer.hide(true);
  timer.advance(125000);
  timer.hide(false);
  assert.equal(cards(ui.render()).length, 0);
  delayed.resolve(apiReport);
  assert.match(text(await ui.settle()), /Ответ устарел/);
  ui.handlers.get = () => ({ ...apiReport, now: at - 60 });
  assert.equal(cards(await ui.click('Обновить данные')).length, 0);
  ui.handlers.get = () => ({ ...apiReport, now: at + 185 });
  const fresh = await ui.click('Обновить данные');
  assert.equal(elements(fresh, 'select')[0].props.value, 'transit');
  assert.deepEqual(ui.calls.map(call => call.method), Array(5).fill('get'));
  ui.stop();
});

test('server permission downgrade clears both inspections and drafts, including malformed replies', async t => {
  const timer = clock(t);
  for (const nodes of [[item()], null]) {
    const ui = screen();
    change(elements(await ui.settle(), 'select')[0], 'transit');
    ui.render();
    await ui.click('Проверить доступы');
    ui.handlers.get = () => ({ ...report(), nodes, can_check: false });
    timer.advance(60000);
    const denied = await ui.settle();
    assert.doesNotMatch(text(denied), /UFW активен|Ограничить|Проверить доступы|Не сохранено/);
    assert.equal(elements(denied, 'select').length, 0);
    if (nodes) assert.match(text(denied), /Только просмотр/);
    ui.handlers.get = () => report(item());
    const restored = await ui.click('Обновить данные');
    assert.equal(elements(restored, 'select')[0].props.value, 'entry');
    assert.doesNotMatch(text(restored), /UFW активен|Ограничить/);
    ui.stop();
  }
});

test('one open access confirmation cannot be silently replaced by refresh or navigation', async () => {
  const nodes = Array.from({ length: 9 }, (_, i) => item({ id: String(i) }));
  const ui = screen(report(...nodes));
  await ui.settle();
  await ui.click('Проверить доступы');
  const editing = await ui.click('Ограничить SSH');
  assert.equal(button(editing, 'Обновить данные').props.disabled, true);
  assert.equal(button(editing, 'Проверить регион').props.disabled, true);
  assert.equal(dataControl(editing, 'page', 'next').props.disabled, true);
  assert.equal(dataControl(editing, 'filter', 'waiting').props.disabled, true);
  assert.equal(elements(editing, 'input')[0].props.disabled, true);
  await button(editing, 'Обновить данные').props.onClick();
  assert.equal(ui.calls.length, 2);
  assert.equal(button(await ui.click('Отмена'), 'Обновить данные').props.disabled, false);
});

test('an explicit role error is never a successful acknowledgment and registration changes discard inspections', async t => {
  const timer = clock(t);
  const ui = screen();
  change(elements(await ui.settle(), 'select')[0], 'transit');
  ui.render();
  ui.handlers.post = ({ action, role }) => action === 'role' ? { ok: false, role } : inspect;
  const failed = await ui.click('Сохранить роль');
  assert.match(text(failed), /Сохранение не подтверждено/);
  assert.equal(elements(failed, 'select')[0].props.value, 'transit');
  assert.equal(button(failed, 'Сохранить роль').props.disabled, true);
  await ui.click('Проверить доступы');
  ui.handlers.get = () => report(item({ state: { ...item().node.state, agent: 'replacement' } }));
  timer.advance(61000);
  assert.doesNotMatch(text(await ui.settle()), /UFW активен|Ограничить/);
  ui.stop();
});

test('IWTSY uses the configured reachability convention, rejects contradictory data and expires late samples', async () => {
  const withIW = (id, fields) => item({ id }, {}, { iw: {
    status: 'ok', at, next: at + 3600, ok: 4, total: 5, ...fields,
  } });
  const ui = screen({ ...report(
    withIW('ok', {}), withIW('partial', { ok: 3 }), withIW('old', { at: at - 600, next: at - 200 }),
    withIW('alert', { status: 'closed', ok: 0, alert: true }),
  ), now: at, iw_available: true });
  const [ok, bad, old, alert] = cards(await ui.settle());
  assert.equal(state(ok), 'observed');
  assert.match(text(ok), /Завершено 4 \/ 5/);
  assert.match(text(bad), /Некорректный ответ/);
  assert.match(text(old), /Замер устарел/);
  assert.equal(state(alert), 'attention');
  for (const n of [bad, old, alert]) assert.doesNotMatch(text(n), /Завершено|Доступность подтверждена/);
});

test('a barely newer timestamp cannot revive a frozen inventory after a background interval', async t => {
  const timer = clock(t);
  const base = { ...report(item()), now: at };
  const ui = screen(base);
  await ui.settle();
  timer.hide(true);
  timer.advance(185000);
  ui.handlers.get = () => ({ ...base, now: at + 1 });
  timer.hide(false);
  assert.match(text(await ui.settle()), /Ответ устарел/);
  ui.handlers.get = () => ({ ...base, now: at + 185 });
  assert.equal(state(cards(await ui.click('Обновить данные'))[0]), 'observed');
  ui.stop();
});

test('inventory ages from the start of a delayed GET even before the next response arrives', async t => {
  const timer = clock(t);
  const base = { ...report(item()), now: at };
  const ui = screen(base);
  await ui.settle();
  const slow = Promise.withResolvers();
  ui.handlers.get = () => slow.promise;
  timer.advance(61000);
  timer.hide(true);
  timer.advance(145000);
  slow.resolve({ ...base, now: at + 61 });
  assert.equal(state(cards(await ui.settle())[0]), 'observed');
  const pending = Promise.withResolvers();
  ui.handlers.get = () => pending.promise;
  timer.advance(46000);
  timer.hide(false);
  assert.equal(cards(ui.render()).length, 0);
  pending.resolve({ ...base, now: at + 252 });
  assert.equal(state(cards(await ui.settle())[0]), 'observed');
  ui.stop();
});

test('after correcting a device clock, only advancing Core time may reinstate the inventory', async t => {
  const timer = clock(t);
  const base = { ...report(item()), now: at };
  const ui = screen(base);
  await ui.settle();
  timer.advance(3600000);
  assert.equal(cards(await ui.settle()).length, 0);
  timer.advance(-3600000);
  assert.equal(cards(await ui.click('Обновить данные')).length, 0);
  ui.handlers.get = () => ({ ...base, now: at + 3 });
  assert.equal(state(cards(await ui.click('Обновить данные'))[0]), 'observed');
  ui.stop();
});

test('guarded agents point to SSH in node details while legacy inspection keeps its old action', async () => {
  const ui = screen();
  await ui.settle();
  ui.handlers.post = () => ({ ...inspect, ssh_guarded: true });
  const guarded = await ui.click('Проверить доступы');
  assert.equal(button(guarded, 'Ограничить SSH'), undefined);
  assert.equal(elements(guarded, 'a').find(n => text(n) === 'Ограничить SSH').props.href, '/new/nodes/a');
  ui.handlers.post = () => inspect;
  assert.ok(button(await ui.click('Проверить доступы'), 'Ограничить SSH'));
});
