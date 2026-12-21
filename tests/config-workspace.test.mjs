import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validArchive, confirmedImport, inspectCanvas, archivedRevision } from '../app/new/flows/archive.ts';
import { editorId, catalogUrl, ownsDiagram } from '../components/new/flow-studio/studio-model.mjs';
import { unpack, pack, remove } from '../components/new/flow-studio/graph.mjs';
import {
  readDirectory,
  paths,
  nextPort,
  validPort,
  needsCredentials,
} from '../app/new/haproxy/resources.mjs';
import {
  selection,
  validCatalog,
  validReadings,
  routeHistory,
  coverage,
  poolMemberState,
  memberState,
  directory,
  filters,
} from '../components/new/workspace/config-model.mjs';
import { configText, failure } from '../components/new/workspace/config-copy.mjs';

const item = { id: 'p1', project_id: 'project', name: 'Test' };
const flow = {
  id: 'flow_1',
  name: 'North',
  revision: 3,
  revisions: [3, 2, 1],
  blocks: 2,
  edges: 1,
  saved_at: '2026-01-02T03:04:05Z',
};

test('archive distinguishes incomplete snapshots from an empty project', () => {
  assert.ok(validArchive({ flows: [] }));
  assert.ok(validArchive({ flows: [flow] }));
  for (const list of [
    null,
    {},
    [],
    { flows: [flow, flow] },
    { flows: [{ ...flow, revisions: [2, 1] }] },
    { flows: [{ ...flow, revision: -1 }] },
    { flows: [{ ...flow, edges: -1 }] },
  ]) {
    assert.equal(validArchive(list), false);
  }
  assert.equal(archivedRevision(flow, '1'), 1);
  assert.equal(archivedRevision(flow, '20'), 3);
  assert.equal(archivedRevision(flow, '../other'), 3);
});
test('archive recognises new and identical versions and rejects ambiguous acknowledgements', () => {
  const next = { id: 'flow_1', revision: 4 };
  assert.equal(confirmedImport(201, next, flow), true);
  assert.equal(confirmedImport(200, flow, flow), true);
  assert.equal(confirmedImport(201, flow, flow), false);
  assert.equal(confirmedImport(201, next, null), false);
  assert.equal(confirmedImport(201, { ...next, id: 'other' }, flow), false);
  assert.equal(confirmedImport(201, { ...next, revision: 1 }, null), true);
  assert.equal(confirmedImport(200, { ...next, revision: 0 }, null), false);
  assert.equal(confirmedImport(503, next, flow), false);
  assert.equal(confirmedImport(200, null, flow), false);
});
test('archive checks references without overwriting original JSON bytes', async () => {
  const source = {
    blocks: [{ id: 'one', type: 'future', options: { future: true } }, { id: 'two' }],
    edges: [{ id: 'edge', source_block_id: 'one', target_block_id: 'two' }],
  };
  const file = new Blob([JSON.stringify(source, null, 2)]);
  assert.equal(await inspectCanvas(file), null);
  assert.equal(await file.text(), JSON.stringify(source, null, 2));
  assert.equal(await inspectCanvas(new Blob(['{"blocks":[],"edges":[]}'])), null);
  assert.equal(await inspectCanvas(new Blob(['{}'])), 'format');
  assert.equal(await inspectCanvas(new Blob([])), 'size');
  assert.equal(await inspectCanvas(new Blob([new Uint8Array(4 * 1024 * 1024 + 1)])), 'size');
  assert.equal(
    await inspectCanvas(new Blob([JSON.stringify({ ...source, blocks: [{ id: 'one' }] })])),
    'edges',
  );
  assert.equal(
    await inspectCanvas(new Blob([JSON.stringify({ ...source, blocks: [{ id: 'one' }, { id: 'one' }] })])),
    'blocks',
  );
});
test('studio restores the originating route and rejects a different version or project', () => {
  assert.equal(editorId('/new/node-groups/central/', true), 'central');
  assert.equal(editorId('/new/connection-units/%73tudio', false), 'studio');
  assert.equal(editorId('/new/connection-units/%2e%2e/', false), '');
  assert.equal(editorId('/new/connection-units/%2F/', false), '');
  assert.equal(editorId('/new/node-groups/f/', false), '');
  assert.equal(catalogUrl(false, '?from=overview'), '/new/connection-units/verification');
  assert.equal(catalogUrl(true, '?from=overview'), '/new/node-groups');
  assert.equal(catalogUrl(false, '?from=resources&resource=ha%3A1'), '/new/haproxy?resource=ha%3A1');
  const doc = { ...item, draft_version_id: 'v3' };
  const same = (unit = doc, res = {}, graph = { version_id: 'v3' }) =>
    ownsDiagram('project', 'p1', unit, res, graph);
  assert.ok(same());
  assert.ok(!same({ ...doc, id: 'p2' }));
  assert.ok(!same(doc, { project_id: 'private' }));
  assert.ok(!same(doc, { flow_id: 'p2' }));
  assert.ok(!same(doc, {}, { version_id: 'v2' }));
  assert.ok(!same(doc, {}, { version_id: 'v3', bundle_id: 'p2' }));
});
test('unknown payload fields survive roundtrip, incomplete edges and legacy nonempty nodes cannot appear empty', () => {
  const block = {
    id: 'a',
    type: 'external_proxy',
    data: { newSchema: true },
    status: 'ok',
    position_x: 6,
    position_y: 42,
  };
  const edge = { id: 'e', source_block_id: 'a', target_block_id: 'b' };
  const original = { blocks: [block, { ...block, id: 'b' }], edges: [edge] };
  assert.deepEqual(pack(unpack(original), original).blocks[0], block);
  assert.throws(() => unpack({ nodes: [block], edges: [] }));
  assert.throws(() => unpack({ ...original, edges: [edge, edge] }));
  assert.throws(() => unpack({ ...original, edges: [{ ...edge, target_block_id: 'missing' }] }));
  const graph = unpack(original);
  assert.equal(remove(graph, { ...graph.edges[0], deletable: false }), graph);
});
test('a direct link supersedes old filters and cross-project lists fail closed', () => {
  const old = { query: 'North', chip: 'Сбои', selected: 'p1' };
  assert.deepEqual(selection(old), old);
  assert.deepEqual(selection(old, 'p2'), { query: '', chip: 'Все', selected: 'p2' });
  assert.equal(selection({ chip: 'constructor' }).chip, 'Все');
  assert.ok(validCatalog({ items: [item] }, 'project'));
  assert.ok(!validCatalog({ items: [item, item] }, 'project'));
  assert.ok(!validCatalog({ items: [item] }, 'wrong'));
  assert.ok(!validCatalog({ items: [{ ...item, members: {} }] }, 'project'));
  assert.ok(!validCatalog({ items: null }, 'project'));
});
test('WL-2 is not a failed port or missing server and independent failures remain visible', () => {
  const member = {
    enabled: true,
    agent_status: 'offline',
    node_name: 'WL-2',
    online: false,
    management_mode: 'agentless',
    role: 'entry',
  };
  const enabled = { enabled: true, agent_status: 'online' };
  assert.equal(coverage([poolMemberState(member)]), 'Без агента');
  assert.equal(
    coverage([memberState(member), poolMemberState(enabled), poolMemberState({ ...enabled, drained: true })]),
    '1 / 1',
  );
  assert.equal(
    coverage([
      memberState(member),
      poolMemberState(enabled),
      poolMemberState({ ...enabled, agent_status: 'offline' }),
    ]),
    '1 / 2',
  );
  const row = directory(
    'project',
    [{ ...item, active_version_id: 'a' }],
    [],
    [{ id: item.id, active_version_id: 'a', members: [member] }],
    [{ flow_id: item.id, active_version_id: 'a', tunnel: { status: 'critical', freshness: 'fresh' } }],
  ).flows[0];
  assert.ok(filters.Сбои(row));
  assert.equal(
    configText('Без агента', (_, en) => en),
    'Agentless',
  );
  assert.equal(
    configText('Диск · 95%', (_, en) => en),
    'Disk · 95%',
  );
});
test('park validates project boundaries for individual resources and recovers after a synchronous fetch failure', async () => {
  const data = await readDirectory(
    {
      get(path, opts) {
        assert.equal(opts.timeout, 15000);
        if (path === paths.nodes) throw Error('disabled');
        if (path === paths.resources) return { resources: [{ id: 'i', kind: 'instance' }] };
        if (path === paths.proxies) return { items: [{ id: 'wrong', project_id: 'private' }] };
        if (path === paths.groups) return { groups: [{ id: 'ok' }] };
        return { links: [] };
      },
    },
    'project',
    true,
  );
  assert.deepEqual(data.errors, { nodes: true, resources: true, proxies: true });
  assert.equal(data.groups[0].id, 'ok');
  assert.deepEqual(data.proxies, []);
});
test('resource forms validate ports and require fresh credentials for changed endpoints', () => {
  assert.equal(nextPort([{ port: 8443 }, { listen_port: 8444 }]), 8445);
  assert.ok(validPort(65535));
  for (const value of [0, -1, 65536, 1.2, NaN]) assert.equal(validPort(value), false);
  const proxy = { has_credentials: true, proxy_type: 'socks', address: 'test.invalid', port: 123 };
  assert.equal(needsCredentials(proxy, proxy), false);
  for (const patch of [{ port: 124 }, { address: 'other.invalid' }, { proxy_type: 'http' }])
    assert.equal(needsCredentials(proxy, { ...proxy, ...patch }), true);
});
test('all project API methods respect owner, timeout and mount lifetime even without browser storage', async () => {
  const source = readFileSync(new URL('../components/new/operations/host.jsx', import.meta.url), 'utf8');
  const body = source
    .slice(source.indexOf('export function useProjectAPI'), source.indexOf('function SettingRow'))
    .replace('export ', '');
  const calls = [];
  let cleanup;
  const load = (owner, storage) =>
    Function(
      'React',
      'request',
      'useMemo',
      'useSession',
      'sessionStorage',
      body + ';return useProjectAPI("p")',
    )(
      {
        useLayoutEffect: (f) => {
          cleanup = f();
        },
      },
      (path, options) => {
        calls.push({ path, ...options });
        return options;
      },
      (f) => f(),
      () => ({ project: { id: owner } }),
      storage,
    );
  const api = load('p', {
    getItem: () => {
      throw Error('disabled');
    },
  });
  await api.get('read', { timeout: 10 });
  for (const method of ['put', 'post', 'patch', 'delete'])
    await api[method]('/api/v1/write', { example: true }, { timeout: 10 });
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'PUT', 'POST', 'PATCH', 'DELETE'],
  );
  assert.ok(calls.every((c) => c.project === 'p' && c.signal && !c.signal.aborted));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(calls.every((c) => c.signal.aborted));
  cleanup();
  await assert.rejects(api.get('later'), { name: 'AbortError' });
  await assert.rejects(load('other', null).get('no'));
  await assert.rejects(load('p', { getItem: () => 'other' }).post('no', {}));
  assert.equal(calls.length, 5);
});

test('config readings reject incomplete or mismatched results before rendering details', () => {
  const live = { id: 'flow_1', members: [{ inlets: [{ protocol: 'tls' }] }] };
  assert.ok(validReadings({ flows: [live] }, 'project', 'flows'));
  assert.ok(validReadings({ items: [{ flow_id: 'flow_1' }] }, 'project', 'items'));
  assert.ok(validReadings({ items: [] }, 'project', 'items'));
  assert.ok(validReadings({ flows: [{ id: 'one', members: null }] }, 'project', 'flows'));
  for (const rows of [
    null,
    {},
    { flows: [null] },
    { flows: [live, live] },
    { flows: [{ ...live, project_id: 'other' }] },
    { flows: [{ ...live, members: [{ inlets: [null] }] }] },
  ]) {
    assert.equal(validReadings(rows, 'project', 'flows'), false);
  }
  assert.equal(validReadings({ items: [{ id: 'one' }] }, 'project', 'items'), false);
  assert.equal(validReadings({ project_id: 'other', items: [] }, 'project', 'items'), false);
});

test('route history belongs to this flow and distinguishes no paths from malformed data', () => {
  const reading = { details: { path: 'entry' } };
  const data = { connection_unit_id: 'first', probes: [reading, { details: {} }] };
  assert.deepEqual(routeHistory(data, 'first'), [reading]);
  assert.deepEqual(routeHistory({ ...data, probes: [] }, 'first'), []);
  assert.equal(routeHistory(data, 'other'), null);
  assert.equal(routeHistory({ ...data, probes: [null] }, 'first'), null);
  assert.match(
    failure('ws_response_timeout', 'failed', (ru, en) => en),
    /WebSocket request timed out/,
  );
  assert.match(
    failure('ws_response_timeout', 'failed', (ru) => ru),
    /не ответил на запрос WebSocket/,
  );
  assert.equal(
    failure('toString', 'failed', (ru) => ru),
    'toString',
  );
});
test('ambiguous import locks submit until a successful archive refresh, retaining the file', async () => {
  const { default: ts } = await import('typescript');
  const source = readFileSync(new URL('../app/new/flows/page.tsx', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    fileName: 'page.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText;

  const values = [],
    effects = [];
  let pos = 0,
    posts = 0,
    available = true;
  function useState(initial) {
    const i = pos++;
    if (!(i in values)) values[i] = initial;
    return [
      values[i],
      (next) => {
        values[i] = typeof next === 'function' ? next(values[i]) : next;
      },
    ];
  }
  const modules = {
    react: {
      useState,
      useRef: (v) => useState({ current: v })[0],
      useCallback: (f) => f,
      useEffect: (f) => effects.push(f),
    },
    'react/jsx-runtime': await import('react/jsx-runtime'),
    './archive': await import('../app/new/flows/archive.ts'),
    './archive.module.css': { default: {} },
    '@/lib/state': { useText: () => (ru, en) => en, useSession: () => ({ can: () => true }) },
    '@/lib/api': { request: async () => (available ? { flows: [] } : Promise.reject(Error())) },
    '@/components/new/button': { Button: 'button' },
  };
  const fetch = async () => {
    posts++;
    return { status: 200, json: async () => ({}) };
  };
  const Archive = new Function('require', 'exports', 'fetch', js + '\nreturn Archive')(
    (id) => modules[id] ?? {},
    {},
    fetch,
  );
  function render() {
    pos = 0;
    const elements = [];
    function visit(node) {
      if (Array.isArray(node)) node.forEach(visit);
      else if (node?.props) {
        elements.push(node);
        visit(node.props.children);
      }
    }
    visit(Archive({ project: 'p' }));
    return {
      submit: () => elements.find((e) => e.type === 'form').props.onSubmit({ preventDefault() {} }),
      pick: (file) =>
        elements.find((e) => e.props.id === 'flow-file').props.onChange({ target: { files: [file] } }),
      locked: elements.find((e) => e.props.type === 'submit')?.props.disabled,
      refresh: () => elements.find((e) => e.props.children === 'Refresh archive').props.onClick(),
      includes: (label) =>
        elements.some((e) => typeof e.props.children === 'string' && e.props.children.includes(label)),
    };
  }
  const tick = () => new Promise(setImmediate);
  render();
  effects[0]();
  await tick();
  render().pick(new File(['{"blocks":[],"edges":[]}'], 'one.json'));
  const ready = render();
  assert.equal(ready.locked, false);
  await Promise.all([ready.submit(), ready.submit()]);
  const blocked = render();
  assert.equal(blocked.locked, true);
  assert.ok(blocked.includes('Save not confirmed'));
  assert.ok(blocked.includes('one.json'));
  await blocked.submit();
  assert.equal(posts, 1);
  available = false;
  blocked.refresh();
  await tick();
  assert.equal(render().locked, true);
  available = true;
  render().refresh();
  await tick();
  assert.equal(render().locked, false);
  assert.ok(render().includes('one.json'));
});
