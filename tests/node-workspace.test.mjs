import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  readDirectory,
  newNode,
  removalBody,
  removalPreview,
  validNode,
  nodeFields,
  nodeChanges,
  unavailable,
} from '../components/new/workspace/node-workspace.mjs';
import { nodeRow } from '../components/new/workspace/node-model.mjs';
import {
  taskRows,
  taskFilter,
  chartWindow,
  channels,
  timeline,
  checkRows,
  diagnosis,
} from '../app/new/nodes/editor/detail-model.mjs';
const en = (ru, en) => en;
const row = {
  id: 'n',
  project_id: 'p',
  status: 'active',
  management_mode: 'axottle_managed',
  name: 'Node 1',
  display_name: 'Display',
  ip: '192.0.2.8',
  city: 'Hague',
  notes: 'Operations',
  country_code: 'NL',
  updated_at: '2026-01-03T11:23:34Z',
};
test('directory rejects incomplete, duplicated and cross-project data without rendering it as empty', () => {
  for (const payload of [
    {},
    { items: {} },
    { items: [row, row] },
    { items: [{ ...row, project_id: 'q' }] },
    { items: [{ ...row, id: '..' }] },
    { items: [{ ...row, country_code: {} }] },
    { items: [{ ...row, memberships: [null] }] },
    { items: [null] },
  ])
    assert.throws(() => readDirectory(payload, 'p'));
  assert.deepEqual(readDirectory({ nodes: [row] }, 'p').items, [row]);
  assert.deepEqual(readDirectory({ items: [] }, 'p').items, []);
  assert.equal(validNode(row, 'p', 'another'), false);
  assert.equal(validNode({ ...row, ip: {} }, 'p'), false);
});
test('new node defaults to automatic location, invalid addresses and bad domains never become requests', () => {
  const input = { name: ' NL-1 ', ip: '192.0.2.7', domain: 'EXAMPLE.TEST', country: '' };
  assert.deepEqual(newNode(input, en).body, {
    name: 'NL-1',
    ip: input.ip,
    domain: 'example.test',
    country_code: '',
    management_mode: 'axottle_managed',
  });
  for (const patch of [
    { ip: '192.0.2.999' },
    { ip: '001.2.3.4' },
    { ip: 'abcd:::' },
    { domain: 'https://example.test' },
    { domain: 'a..b' },
    { name: '  ' },
  ])
    assert.ok(newNode({ ...input, ...patch }, en).error);
  assert.equal(newNode({ ...input, ip: '2001:db8::1', country: 'NL' }, en).body.country_code, 'NL');
  assert.equal(nodeRow({ ...row, country_code: 'NE' }, false, 'en').geo, 'Niger');
  assert.equal(nodeRow(row, false, 'en').geo, 'Netherlands');
});
test('removal confirmation requires current rights and an explicit choice matching the inspected target', () => {
  const v = {
    id: 'n',
    name: 'Node',
    address: row.ip,
    agent: true,
    blockers: [],
    remote_id: 'r',
    remote_name: 'Remote',
    remote_address: 'vpn.test',
    remote_blocker: '',
  };
  const owner = () => true,
    local = (k) => k !== 'remnawave.manage';
  assert.equal(removalPreview(v, 'n'), true);
  for (const patch of [
    { id: 'wrong' },
    { name: '' },
    { agent: null },
    { remote_blocker: undefined },
    { blockers: [{}] },
  ])
    assert.equal(removalPreview({ ...v, ...patch }, 'n'), false);
  for (const args of [
    [v, 'both', 'Node', local],
    [v, 'local', 'Node', () => false],
    [v, '', 'Node', owner],
    [v, 'both', 'other', owner],
    [{ ...v, remote_id: '' }, 'both', 'Node', owner],
    [{ ...v, remote_blocker: 'blocked' }, 'both', 'Node', owner],
    [{ ...v, blockers: ['Busy'] }, 'local', 'Node', owner],
  ])
    assert.equal(removalBody(...args), undefined);
  const expected = {
    confirm_name: 'Node',
    address: row.ip,
    remote_id: 'r',
    remote_name: 'Remote',
    remote_address: 'vpn.test',
  };
  assert.deepEqual(removalBody(v, 'local', 'Node', local), expected);
  assert.deepEqual(removalBody(v, 'both', 'Node', owner), expected);
});
test('agentless presentation skips old bridge, metrics and agent evidence, retaining independent checks in English', () => {
  const n = nodeRow(
    {
      ...row,
      management_mode: 'agentless',
      node_type: 'relay',
      agent_status: 'offline',
      directory: {
        as_of: row.updated_at,
        metrics: { measured_at: row.updated_at },
        relay: { verified: false },
      },
    },
    true,
    'en',
  );
  assert.equal(n.notices.length, 0);
  assert.equal(n.agent.label, 'Agentless');
  assert.match(n.agent.reason, /owner/);
  assert.equal(n.description, 'Operations');
  const rows = checkRows(
    n,
    {
      nodes: [
        {
          id: 'n',
          sources: { xray: { code: 'failed', at: Date.parse(row.updated_at) / 1000, total: 1, ok: 0 } },
        },
      ],
    },
    row.updated_at,
    en,
  );
  assert.equal(rows.length, 1);
  assert.equal(diagnosis(n, rows, en).title, 'Xray tunnels 0 of 1');
});
test('task history only accepts an exact node, task and selected status', () => {
  const task = { id: 'tk_1', node_id: 'n', status: 'canceled', kind: 'service.status' };
  assert.equal(taskFilter('?status=canceled'), 'canceled');
  assert.equal(taskFilter('?status=malformed'), '');
  assert.deepEqual(taskRows(task, 'n', 'tk_1', 'failed'), [task]);
  assert.deepEqual(taskRows({ tasks: [task] }, 'n', '', 'canceled'), [task]);
  for (const args of [
    [task, 'n', 'tk_2'],
    [{}, 'n', ''],
    [{ tasks: [task] }, 'n', '', 'failed'],
    [{ tasks: [task] }, 'q', ''],
  ])
    assert.throws(() => taskRows(...args));
});
test('events, chart and health transitions ignore foreign nodes and malformed samples', () => {
  const ev = { node_id: 'n', created_at: row.updated_at, kind: 'connected' };
  const history = [
    { source: 'xray', code: 'ok', at: 1, ok: 1, total: 1 },
    null,
    { source: 'xray', code: 'fail', at: 2, ok: 2, total: 1 },
  ];
  const items = timeline(
    [ev, { ...ev, message: {} }, { ...ev, node_id: 'q' }],
    { nodes: [{ id: 'n', history }] },
    'n',
    en,
  );
  assert.deepEqual(
    items.map((i) => i.label),
    ['connected'],
  );
  const m = chartWindow(
    { as_of: row.updated_at, hours: 1, samples: [{ at: row.updated_at, cpu: 130 }] },
    1,
    channels[1],
  );
  assert.equal(m.hasSamples, false);
});
test('settings save minimal edits including explicit return to automatic country', () => {
  const fields = nodeFields(row);
  assert.deepEqual(nodeChanges(row, fields), {});
  assert.deepEqual(nodeChanges(row, { ...fields, display_name: ' Office ', country_code: '' }), {
    display_name: 'Office',
    country_code: '',
  });
  assert.deepEqual(
    nodeChanges(row, { ...fields, notes: ' ', ip: '192.0.2.99', management_mode: 'agentless' }),
    { notes: '' },
  );
});

// Exercise event handlers with delayed requests. Only fixture data is used.
const settingsSource = ts.transpileModule(
  readFileSync(new URL('../app/new/nodes/editor/settings.jsx', import.meta.url), 'utf8'),
  {
    fileName: 'settings.jsx',
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;
function editor(edit = true) {
  const calls = [],
    slots = [],
    ui = {
      row,
      edit,
      hasAccess: () => !ui.denied,
      draft: null,
      busy: false,
      node: nodeRow(row, false),
      base: '/nodes/n',
      api: {
        patch: (...args) => {
          const wait = Promise.withResolvers();
          calls.push({ ...wait, args });
          return wait.promise;
        },
      },
      onDenied: (e) => {
        ui.denied = e;
        ui.setDraft(null);
      },
      setDraft: (value) => {
        ui.draft = value;
      },
      refresh: (x) => {
        ui.received = x;
      },
      lock: (value) => {
        ui.busy = value;
      },
    };
  let i = 0;
  const hooks = {
    useRef: (value) => (slots[i++] ??= { current: value }),
    useState: (initial) => {
      const n = i++;
      if (!(n in slots)) slots[n] = initial;
      return [slots[n], (value) => (slots[n] = value)];
    },
  };
  const jsx = (type, props) => ({ type, ...props });
  const exports = {};
  new Function('exports', 'require', settingsSource)(
    exports,
    (path) =>
      ({
        react: hooks,
        'react/jsx-runtime': { jsx, jsxs: jsx },
        '@/lib/state': { useText: () => en },
        '@/components/new/workspace/node-workspace.mjs': {
          nodeFields,
          nodeChanges,
          validNode,
          unavailable,
        },
      })[path] || { default: {} },
  );
  function elements(el) {
    if (Array.isArray(el)) return el.flatMap(elements);
    return el && typeof el === 'object' ? [el, ...elements(el.children)] : [];
  }
  const find = (pred) => {
    i = 0;
    return elements(exports.Settings(ui)).find(pred);
  };
  const change = (v) => find((p) => p.name === 'display_name').onChange({ target: { value: v } });
  const submit = () => find((p) => p.type === 'form').onSubmit({ preventDefault() {} });
  return { ui, change, submit, calls, find };
}
test('duplicate submissions share the first write, revision conflict retains edits and blocks blind retry', async () => {
  const { ui, submit, calls, change } = editor();
  change('Office');
  const first = submit();
  await submit();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, [
    '/nodes/n',
    { display_name: 'Office', expected_updated_at: row.updated_at },
    { timeout: 20000 },
  ]);
  calls[0].reject({ status: 409 });
  await first;
  assert.equal(ui.draft.fields.display_name, 'Office');
  assert.ok(ui.draft.uncertain);
  await submit();
  assert.equal(calls.length, 1);
});
test('foreign replies and unconfirmed writes preserve the draft while access loss clears it', async () => {
  for (const status of [0, 401, 403, 503, 200]) {
    const { ui, submit, calls, change } = editor();
    change('Office');
    const sent = submit();
    if (status === 200) calls[0].resolve({ ...row, display_name: 'Office', project_id: 'other' });
    else calls[0].reject({ status });
    await sent;
    if ([401, 403].includes(status)) {
      assert.equal(ui.draft, null);
      assert.equal(ui.denied.status, status);
    } else {
      assert.equal(ui.draft.fields.display_name, 'Office');
      assert.ok(ui.draft.uncertain);
    }
    assert.equal(ui.received, undefined);
  }
});
test('a fresh read after a conflict can carry only intended edits onto the new version without resubmitting', async () => {
  for (const alreadySaved of [true, false]) {
    const { ui, calls, change, submit, find } = editor();
    change('Office');
    const sent = submit();
    calls[0].reject({ status: alreadySaved ? 504 : 409 });
    await sent;
    const action = () =>
      find(
        (e) =>
          e.onClick &&
          ['Compare with server', 'Keep my edits', 'Accept server values'].includes(e.children),
      );
    assert.equal(action().children, 'Compare with server');
    ui.row = {
      ...row,
      notes: 'new shared notes',
      display_name: alreadySaved ? 'Office' : 'Renamed',
      updated_at: '2026-01-03T11:24:00Z',
    };
    assert.equal(action().children, alreadySaved ? 'Accept server values' : 'Keep my edits');
    action().onClick();
    assert.equal(calls.length, 1);
    if (alreadySaved) {
      assert.equal(ui.draft, null);
      continue;
    }
    assert.equal(ui.draft.fields.notes, ui.row.notes);
    const next = submit();
    assert.deepEqual(calls[1].args[1], {
      display_name: 'Office',
      expected_updated_at: ui.row.updated_at,
    });
    calls[1].resolve({ ...ui.row, display_name: 'Office', updated_at: '2026-01-03T11:24:01Z' });
    await next;
    assert.equal(ui.draft, null);
  }
});
test('read-only, reset and changed revisions cannot submit, confirmed update refreshes from the reply', async () => {
  for (const edit of [false, true]) {
    const { ui, submit, calls, change } = editor(edit);
    change('Office');
    change('Display');
    await submit();
    assert.equal(calls.length, 0);
    change('Office');
    if (!edit) {
      await submit();
      assert.equal(calls.length, 0);
      continue;
    }
    ui.row = { ...row, updated_at: '2026-01-03T11:23:35Z' };
    await submit();
    assert.equal(calls.length, 0);
    ui.row = row;
    const sent = submit();
    calls[0].resolve({ ...row, display_name: 'Office', updated_at: '2026-01-03T11:23:36Z' });
    await sent;
    assert.equal(ui.received.display_name, 'Office');
    assert.equal(ui.draft, null);
  }
});

test('revoked access fences both late successful and failed settings writes', async () => {
  for (const success of [true, false]) {
    const { ui, change, calls, submit } = editor();
    change('Private');
    const pending = submit();
    ui.onDenied({ status: 403 });
    if (success)
      calls[0].resolve({ ...row, display_name: 'Private', updated_at: '2026-01-03T11:23:36Z' });
    else calls[0].reject({ status: 504 });
    await pending;
    assert.equal(ui.draft, null);
    assert.equal(ui.received, undefined);
  }
});
