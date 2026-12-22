'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const row = {
  id: 'flow-1',
  project_id: 'p',
  active_version_id: 'v3',
  links: [],
  entries: [],
  members: [{ node_id: 'node', node_name: 'AMS' }],
};
function sample() {
  const values = {
    address: 'entry.example.com',
    port: '443',
    sni: '',
    host: '',
    profile_uuid: '11223344-5566-7788-9900-aabbccddeeff',
    inbound_uuid: 'ff223344-5566-7788-9900-aabbccddeeff',
    hidden: 'false',
    disabled: 'false',
  };
  return {
    project_id: 'p',
    flow_id: 'flow-1',
    version_id: 'v3',
    version_number: 3,
    checked_at: '2026-12-22T16:07:25.123456789Z',
    status: 'match',
    hosts: [
      {
        role: 'standard',
        node_id: 'node',
        uuid: '00112233-4455-6677-8899-aabbccddeeff',
        status: 'match',
        fields: Object.entries(values).map(([name, expected]) => ({
          name,
          expected,
          actual: expected,
          status: 'match',
        })),
      },
    ],
  };
}

function compile(file) {
  const fileName = require.resolve('../components/new/workspace/' + file);
  const { outputText } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  return new Function(
    'exports',
    'require',
    'fetch',
    'sessionStorage',
    'setTimeout',
    'clearTimeout',
    outputText,
  );
}
const details = compile('config-details.jsx');
const compare = compile('host-comparison.tsx');

test('only published Flows with both permissions have the action, scoped to version and page', () => {
  const host = () => null;
  let rights = [],
    scope = 'session';
  const imports = {
    './host-comparison': { HostComparison: host },
    './config-model.mjs': require('../components/new/workspace/config-model.mjs'),
    '@/lib/state': { useText: () => (ru) => ru, useSession: () => ({ can: (p) => rights.includes(p), scope }) },
  };
  const exports = {};
  details(exports, (name) => imports[name] || (name.startsWith('react') ? require(name) : {}));
  function action(data = row, tab = 'flows') {
    const tree = exports.FlowDetails({ row: data, tab });
    return tree.props.children.find((child) => child?.type === host)?.key;
  }
  for (rights of [
    [],
    ['connection_units.view'],
    ['remnawave.view'],
    ['connection_units.view', 'remnawave.manage'],
  ]) {
    assert.equal(action(), undefined);
  }
  rights = ['connection_units.view', 'remnawave.view'];
  assert.equal(action({ ...row, active_version_id: '' }), undefined);
  const key = action();
  assert.ok(key);
  assert.equal(action({ ...row, members: [] }), key);
  for (const name of ['project_id', 'id', 'active_version_id'])
    assert.notEqual(action({ ...row, [name]: 'other' }), key);
  assert.notEqual(action(row, 'overview'), key);
  scope = 'new session';
  assert.notEqual(action(), key);
});

function screen(en = false) {
  let state = null,
    cleanup,
    timer;
  const ref = { current: null };
  const calls = [];
  const page = { project: 'p', calls, status: 200, next: () => sample() };
  const imports = {
    react: {
      useRef: () => ref,
      useState: () => [
        state,
        (value) => {
          state = value;
        },
      ],
      useEffect: (fn) => {
        cleanup ??= fn();
      },
    },
    '../button': {
      Button: ({ children, loading }) => React.createElement('button', { disabled: loading }, children),
    },
    '@/lib/state': { useText: () => (ru, english) => (en ? english : ru) },
    './host-comparison.module.css': {},
  };
  const exports = {};
  compare(
    exports,
    (name) => imports[name] || require(name),
    async (url, opts) => {
      calls.push({ url, ...opts });
      return { status: page.status, json: () => page.next(opts.signal) };
    },
    { getItem: (key) => key === 'axo.workspace' && page.project },
    (fn, delay) => {
      assert.equal(delay, 15000);
      timer = fn;
      return 1;
    },
    () => {
      timer = null;
    },
  );
  const render = () => exports.HostComparison({ row });
  page.html = () => renderToStaticMarkup(render());
  page.check = () => render().props.children[0].props.children[0].props.onClick();
  page.close = () => cleanup();
  page.timeout = () => timer();
  return page;
}

for (const en of [false, true]) {
  test(
    'explicit read, project headers, version, no client subscription claims ' + (en ? 'EN' : 'RU'),
    async () => {
      const page = screen(en);
      assert.match(page.html(), en ? /Check published Hosts/ : /Проверить опубликованные Host/);
      assert.match(
        page.html(),
        en ? /client subscription is not checked/ : /Клиентская подписка не проверяется/,
      );
      assert.equal(page.calls.length, 0);
      await page.check();
      assert.equal(page.calls.length, 1);
      const [request] = page.calls;
      assert.equal(request.url, '/api/v1/flow-tools/local-reality/flow-1/hosts');
      assert.equal(request.method, 'POST');
      assert.equal(request.mode, 'same-origin');
      assert.equal(request.cache, 'no-store');
      assert.equal(request.body, '{}');
      assert.equal(request.headers['X-Axottle-Project'], 'p');
      assert.equal(request.headers['X-Axottle-Action'], 'flow-tools');
      assert.equal(request.headers['Content-Type'], 'application/json');
      const html = page.html();
      assert.match(html, /Flow v3/);
      assert.match(html, /2026-12-22T16:07:25.123456789Z/);
      assert.match(html, /AMS/);
      assert.match(html, en ? /Match/ : /Совпадает/);
      assert.match(html, en ? /8 of 8 fields match/ : /Совпало 8 из 8 полей/);
      assert.equal(html.match(/<dt>/g).length, 8);
      assert.equal(html.split(en ? 'No override' : 'Без переопределения').length, 5);
    },
  );

  test('distinguishes missing Host, transport Host, SNI and omitted data ' + (en ? 'EN' : 'RU'), async () => {
    const page = screen(en);
    const report = sample();
    const [changed] = report.hosts;
    const missing = {
      ...changed,
      uuid: '00112233-4455-6677-8899-000000000000',
      node_id: '',
      status: 'missing',
      fields: changed.fields.map(({ expected, name }) => ({ name, expected, status: 'unknown' })),
    };
    report.hosts.push(missing);
    changed.status = report.status = 'different';
    Object.assign(changed.fields[2], { actual: 'sni.example.com', status: 'different' });
    Object.assign(changed.fields[3], { actual: 'host.example.com:8443', status: 'different' });
    changed.fields[6] = { name: 'hidden', actual: 'true', status: 'unknown' };
    page.next = () => report;
    await page.check();
    const html = page.html();
    assert.ok(html.indexOf(missing.uuid) < html.indexOf('AMS'));
    assert.match(html, en ? /Host missing in Remnawave/ : /Host не найден в Remnawave/);
    const summaries = Array.from(html.matchAll(/<summary>(.*?)<\/summary>/g), (m) => m[1]);
    assert.match(summaries[0], en ? /0 of 8 fields match/ : /Совпало 0 из 8 полей/);
    assert.match(summaries[1], en ? /5 of 8 fields match/ : /Совпало 5 из 8 полей/);
    assert.match(html, en ? /SNI \(TLS\) · Transport Host header/ : /SNI \(TLS\) · Заголовок Host транспорта/);
    assert.match(html, /sni.example.com/);
    assert.match(html, /host.example.com:8443/);
    assert.match(html, en ? /No data/ : /Нет данных/);
    assert.match(html, en ? /No override/ : /Без переопределения/);
    assert.match(html, en ? /Yes/ : /Да/);
  });

  test('unknown transport Host, missing remote data and cleared override ' + (en ? 'EN' : 'RU'), async () => {
    const page = screen(en);
    const report = sample();
    const [host] = report.hosts;
    const hostField = host.fields.find((field) => field.name === 'host');
    host.fields.reverse();
    host.status = report.status = hostField.status = 'unknown';
    delete hostField.expected;
    page.next = () => report;
    const note = en
      ? /expected transport Host header cannot be verified for this Flow version/
      : /В этой версии Flow нельзя подтвердить ожидаемое значение транспортного Host/;
    const summary = () => page.html().match(/<summary>(.*?)<\/summary>/)[1];
    const field = () => page.html().match(/<div data-state="unknown">(.*?)<\/div>/)[1];

    await page.check();
    assert.match(summary(), en ? /7 of 8 fields match/ : /Совпало 7 из 8 полей/);
    assert.match(summary(), note);
    assert.match(field(), en ? /No version data/ : /Нет данных версии/);
    assert.match(field(), en ? /No override/ : /Без переопределения/);

    hostField.actual = 'legacy.example.com';
    await page.check();
    assert.match(summary(), note);
    assert.match(field(), /legacy\.example\.com/);
    assert.match(field(), en ? /No version data/ : /Нет данных версии/);

    hostField.expected = '';
    delete hostField.actual;
    await page.check();
    assert.doesNotMatch(page.html(), note);
    assert.match(field(), en ? /No data from Remnawave/ : /Нет данных Remnawave/);
    assert.match(field(), en ? /No override/ : /Без переопределения/);

    hostField.actual = '';
    host.status = report.status = hostField.status = 'match';
    await page.check();
    assert.match(summary(), en ? /8 of 8 fields match/ : /Совпало 8 из 8 полей/);
    assert.doesNotMatch(page.html(), note);
    assert.doesNotMatch(page.html(), /data-state="unknown"/);
  });
}

test('no binding or incomplete data never implies a confirmed match', async () => {
  const page = screen();
  const report = sample();
  const [host] = report.hosts;
  host.fields[3] = { name: 'host', expected: '', status: 'unknown' };
  host.status = report.status = 'unknown';
  page.next = () => report;
  await page.check();
  assert.match(page.html(), /Недостаточно данных/);
  assert.match(page.html(), /Нет данных/);
  assert.doesNotMatch(page.html(), /Совпадает/);
  report.hosts = [];
  await page.check();
  assert.match(page.html(), /Сравнение не выполнено/);
  assert.doesNotMatch(page.html(), /<details/);
});

test('wrong scope, timestamp, duplicate or contradictory fields and foreign values are discarded', async () => {
  const page = screen();
  for (const mutate of [
    (r) => {
      r.flow_id = 'other';
    },
    (r) => {
      r.project_id = 'other';
    },
    (r) => {
      r.version_id = 'v2';
    },
    (r) => {
      r.checked_at = 'now';
    },
    (r) => {
      r.hosts = [];
    },
    (r) => {
      r.hosts.push(r.hosts[0]);
    },
    (r) => {
      r.hosts[0].fields.pop();
    },
    (r) => {
      r.hosts[0].fields[1] = r.hosts[0].fields[2];
    },
    (r) => {
      r.hosts[0].fields[1].actual = '8443';
    },
    (r) => {
      r.hosts[0].fields[3].actual = r.hosts[0].fields[3].expected = 'https://private.example/path';
    },
    (r) => {
      r.hosts[0].fields[6].actual = undefined;
    },
    (r) => {
      r.status = 'different';
    },
  ]) {
    const report = sample();
    mutate(report);
    page.next = () => report;
    await page.check();
    assert.match(page.html(), /role="alert"/);
    assert.doesNotMatch(page.html(), /Совпадает|<details|private.example|Flow v3/);
  }
});

test('loading clears previous results and prevents overlapping reads, late results cannot cross project', async () => {
  const page = screen();
  await page.check();
  assert.match(page.html(), /Совпадает/);
  let resolve;
  page.next = () =>
    new Promise((done) => {
      resolve = done;
    });
  const pending = page.check();
  await page.check();
  assert.equal(page.calls.length, 2);
  assert.match(page.html(), /Проверяем Host/);
  assert.doesNotMatch(page.html(), /Совпадает|<details/);
  page.project = 'other';
  resolve(sample());
  await pending;
  assert.match(page.html(), /Обновите список Flow/);
  await page.check();
  assert.equal(page.calls.length, 2);
});

test('timeout and unmount abort pending read, no stale result survives', async () => {
  for (const action of ['timeout', 'close']) {
    const page = screen();
    const pending = page.check();
    page[action]();
    await pending;
    assert.equal(page.calls[0].signal.aborted, true);
    assert.doesNotMatch(page.html(), /Совпадает|<details/);
    if (action === 'timeout') assert.match(page.html(), /15 секунд/);
    else assert.doesNotMatch(page.html(), /role="alert"/);
  }
});

test('HTTP errors remove the report and never read response details', async () => {
  const page = screen();
  await page.check();
  let reads = 0;
  page.next = () => {
    reads++;
    return sample();
  };
  for (const [status, message] of [
    [403, /Нет доступа/],
    [404, /Flow не найден/],
    [409, /Обновите список Flow/],
    [413, /Слишком много/],
    [429, /уже выполняется/],
    [502, /Свежие данные недоступны/],
    [503, /Свежие данные недоступны/],
  ]) {
    page.status = status;
    await page.check();
    assert.match(page.html(), message);
    assert.doesNotMatch(page.html(), /Совпадает|<details/);
  }
  assert.equal(reads, 0);
});
