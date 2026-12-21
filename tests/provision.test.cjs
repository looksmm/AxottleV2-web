'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const model = require('../components/new/operations/provision.cjs');
const { Wizard, waitForLogin, installation } = require('../components/new/operations/wizard.cjs');
const node = { id: 'n', name: 'North', project_id: 'p', management_mode: 'axottle_managed' };
const second = { id: 's', name: 'South' };
const stub = { id: 'w', name: 'WL-2', management_mode: 'agentless' };
const inventory = { items: [node, stub] };
const free = { ready: true, nodes: [node, stub], history: [] };
const expires = new Date(Date.now() + 3600 * 1000).toISOString();
const file = (n) => ({ node_id: n.id, name: n.name, cloud_init: '#cloud-config\n# sample' });
const group = { files: [file(node)], expires_at: expires, batch_id: 'b' };
const receipt = { batch_id: 'b', name: node.name, used_at: null, revoked_at: null, expires_at: expires };
const version = 'looksmm-123456789012';
const candidate = { version: 'looksmm-111111111111', eligible: true, agent_status: 'online' };
const available = { items: [], target_version: version, candidates: { n: candidate, w: candidate } };
const rollout = {
  id: 'r',
  created_at: new Date().toISOString(),
  target_version: version,
  status: 'canary',
  nodes: [{ node_id: 'n', status: 'waiting' }],
};
test('fleet and rollout • intersect project inventory and ignore unavailable nodes even if returned as eligible', () => {
  const nodes = [
    node,
    stub,
    { ...second, management_mode: undefined, agent_status: 'agentless' },
    { ...second, id: 'z', project_id: 'wrong' },
    { ...second, id: 'p', paused: true },
    { ...second, id: 'd', status: 'removed' },
  ];
  const list = model.fleet({ ...free, nodes }, { items: nodes }, 'p');
  assert.deepEqual(list.nodes, [node]);
  const release = model.releases(available, { nodes }, 'p', true);
  assert.deepEqual(
    release.nodes.map((n) => n.id),
    ['n'],
  );
  assert.deepEqual(model.selected(release, ['n', 'w']), []);
  assert.deepEqual(model.selected(release, ['n', 'n']), []);
  assert.deepEqual(model.fleet(free, { items: [] }, 'p').nodes, []);
  assert.throws(() => model.fleet({ ...free, history: null }, inventory, 'p'));
});
test('fleet • batch must contain exactly one file for each selected node, independent of order', () => {
  const files = [file(node), file(second)];
  const valid = { ...group, files };
  assert.equal(model.batch(valid, [second, node]), valid);
  for (const wrong of [
    [files[0]],
    [files[0], files[0]],
    [files[0], file(stub)],
    [files[0], { ...files[1], cloud_init: '' }],
  ]) {
    assert.throws(() => model.batch({ ...valid, files: wrong }, [node, second]));
  }
});
test('fleet • used or expired credentials cannot be downloaded while the remaining files stay available', () => {
  const both = { ...group, files: [file(node), file(second)] };
  const now = Date.now();
  const history = [
    { ...receipt, used_at: expires },
    { ...receipt, name: second.name },
  ];
  assert.equal(model.invitation(receipt, now), 'pending');
  assert.equal(model.invitation(history[0], now), 'used');
  assert.equal(model.invitation({ ...receipt, revoked_at: expires }, now), 'revoked');
  assert.equal(model.invitation(receipt, Date.parse(expires)), 'expired');
  assert.deepEqual(model.remaining(both, history, now).files, [file(second)]);
  assert.equal(model.remaining(both, history, Date.parse(expires)), null);
});
test('rollout • stale version, revoked permissions and conflicting eligibility invalidate the selection', () => {
  const read = (r, edit = true) => model.releases(r, inventory, 'p', edit);
  const a = read(available);
  assert.equal(model.selected(a, ['n']).length, 1);
  for (const b of [
    read(available, false),
    read({ ...available, items: [rollout] }),
    read({ ...available, target_version: 'other' }),
    read({ ...available, candidates: {} }),
    read({ ...available, candidates: { n: { ...candidate, version } } }),
    read({ ...available, candidates: { n: { ...candidate, reason: 'offline' } } }),
  ]) {
    assert.ok(!model.unchanged(a, b, ['n']));
  }
  assert.equal(model.accepted(rollout, version, ['n']), 'r');
  assert.throws(() => model.accepted(rollout, version, ['z']));
});
test('provision • a simultaneous 503 or pending read cannot mask access denial', async () => {
  for (const a of [Promise.reject({ status: 503 }), new Promise(() => {})]) {
    await assert.rejects(model.paired(a, Promise.reject({ status: 403 })), (error) => error.status === 403);
  }
});
test('wizard • valid names use code points, bad addresses, ports, domain and user do not pass validation', () => {
  assert.ok(model.nameOK('😀'.repeat(30)));
  assert.ok(!model.nameOK('😀'.repeat(31)));
  for (const raw of ['10.0.0.1234', '1.2.3.400', ':', '127.0.0.1:22', '::1/test'])
    assert.equal(model.ipOK(raw), false);
  assert.ok(model.ipOK('2001:db8::1'));
  assert.ok(model.sourcesOK('192.0.2.1, 2001:db8::2'));
  assert.ok(!model.sourcesOK(Array.from({ length: 17 }, () => '192.0.2.1').join(' ')));
  assert.ok(!model.domainOK('node..example'));
  assert.ok(!model.domainOK('node.internal'));
  assert.ok(model.domainOK('node-1.example'));
  assert.ok(!model.userOK('root@server'));
  assert.ok(!model.portOK('0') && !model.portOK('65536'));
});
test('wizard • each server role has its own payload, passwords and keys are mutually exclusive', () => {
  const form = {
    name: 'North',
    ip: '192.0.2.55',
    ssh_port: '22',
    ssh_user: 'root',
    ssh_auth_mode: 'password',
    ssh_password: 'example',
    ssh_key: 'unused',
    remnawave_attach_mode: 'bot_runner',
    connection_id: 'c',
    relay_target_id: 'bridge',
    setup_ufw: true,
  };
  const bot = installation(form, 'sample.example', 'fp', []);
  assert.equal(bot.domain, '');
  assert.equal(bot.connection_id, '');
  assert.ok(!('ssh_key' in bot));
  assert.ok(!('setup_ufw' in bot));
  const standard = installation(
    {
      ...form,
      ssh_auth_mode: 'key',
      remnawave_attach_mode: 'create_new',
      node_port: '3000',
      config_profile_uuid: '@primary',
    },
    '',
    'fp',
    ['@local'],
  );
  assert.equal(standard.use_primary, true);
  assert.ok(!('relay_target_id' in standard));
  assert.ok(!('ssh_password' in standard));
});
test('wizard • ticket polling stops on lost access without replaying SSH credentials', async () => {
  let calls = 0;
  const api = {
    post: async (path, body) => {
      calls++;
      assert.equal(path, 'install/start-status');
      assert.deepEqual(body, { ticket: 't' });
      throw { status: 403 };
    },
  };
  await assert.rejects(
    waitForLogin(
      api,
      'install/',
      { ticket: 't', status: 'connecting' },
      () => {},
      () => true,
      async () => {},
    ),
    (e) => e.status === 403,
  );
  assert.equal(calls, 1);
});

function hooks() {
  const state = [],
    effects = [],
    pending = [];
  let i = 0;
  const react = {
    useState(initial) {
      const k = i++;
      if (!(k in state)) state[k] = typeof initial === 'function' ? initial() : initial;
      return [state[k], (v) => (state[k] = typeof v === 'function' ? v(state[k]) : v)];
    },
    useRef(initial) {
      return (state[i++] ??= { current: initial });
    },
    useEffect(cb, deps) {
      const k = i++;
      if (!effects[k] || deps.some((d, j) => !Object.is(d, effects[k].deps[j])))
        pending.push(() => {
          effects[k]?.off?.();
          effects[k] = { deps, off: cb() };
        });
    },
    createElement(type, props, ...children) {
      return { type, props: { ...props, children } };
    },
  };
  return {
    react,
    render(fn) {
      i = 0;
      const v = fn();
      pending.splice(0).forEach((f) => f());
      return v;
    },
    close() {
      for (const e of effects) e?.off?.();
    },
  };
}
const script = ts.transpileModule(
  fs.readFileSync(require.resolve('../components/new/operations/provision.jsx'), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;
const turn = () => new Promise((r) => setImmediate(r));
async function screen(type = 'fleet', store) {
  const calls = [];
  const h = hooks();
  let project = 'p';
  const replies = {
    nodes: inventory,
    read: type === 'fleet' ? free : available,
    write: type === 'fleet' ? group : rollout,
  };
  const request = async (path, options) => {
    calls.push({ path, ...options });
    const val = replies[path === 'nodes' ? 'nodes' : options.method === 'GET' ? 'read' : 'write'];
    if (typeof val === 'function') return val();
    return val;
  };
  const deps = {
    react: h.react,
    'react/jsx-runtime': { jsx: (type, props) => ({ type, props }) },
    './provision.cjs': model,
    './provision.module.css': { default: {} },
    '../button': {},
    '@/lib/api': { request },
    '@/lib/state': { useText: () => (_ru, en) => en },
    'lucide-react': {},
  };
  const mod = {};
  const noop = () => {};
  new Function('exports', 'require', 'sessionStorage', 'document', 'setInterval', 'clearInterval', script)(
    mod,
    (k) => deps[k],
    store || { getItem: () => project },
    { addEventListener: noop, removeEventListener: noop },
    noop,
    noop,
  );
  const render = () => h.render(() => mod.useProvision('p', type));
  render();
  await turn();
  render().toggle('n', true);
  render().ask(type === 'fleet' ? 'issue' : 'update');
  return {
    render,
    calls,
    replies,
    writes: () => calls.filter((c) => c.method !== 'GET'),
    switch() {
      project = 'other';
    },
    close: h.close,
  };
}
test('fleet • two fast confirmations issue one batch, stale refresh never re-enables issuing', async () => {
  const ui = await screen();
  const q = ui.render();
  const credentials = { password: 'test', code: '' };
  await Promise.all([q.submit(credentials), q.submit(credentials)]);
  assert.equal(ui.writes().length, 1);
  assert.deepEqual(ui.writes()[0].body, { node_ids: ['n'], password: 'test', totp_code: '' });
  const stale = ui.render();
  assert.deepEqual(stale.files, group);
  assert.equal(stale.data, null);
  assert.equal(stale.review, null);
  ui.replies.read = { ...free, history: [receipt], nodes: [] };
  await stale.refresh();
  assert.deepEqual(ui.render().data.nodes, []);
  ui.replies.read = () => Promise.reject({ status: 403 });
  await ui.render().refresh();
  assert.equal(ui.render().files, null);
  assert.equal(ui.render().data, null);
});
test('fleet • another device revokes the batch before confirmation, hiding downloads without a second write', async () => {
  const ui = await screen();
  ui.replies.write = () => {
    ui.replies.read = { ...free, history: [receipt], nodes: [] };
    return group;
  };
  await ui.render().submit({ password: 'fixture', code: '' });
  assert.deepEqual(ui.render().files, group);
  ui.render().ask({ batch_id: group.batch_id });
  const revoked = { ...receipt, revoked_at: new Date().toISOString() };
  ui.replies.read = { ...free, history: [revoked], nodes: [] };
  await ui.render().submit();
  const q = ui.render();
  assert.equal(q.data.history[0].revoked_at, revoked.revoked_at);
  assert.equal(q.files, null);
  assert.equal(q.review, null);
  assert.match(q.feedback.props.children, /list has changed/);
  assert.equal(ui.writes().length, 1);
});
test('fleet • the read immediately after issue already reflects a revoked or consumed key', async () => {
  for (const field of ['revoked_at', 'used_at']) {
    const ui = await screen();
    ui.replies.write = () => {
      ui.replies.read = { ...free, history: [{ ...receipt, [field]: new Date().toISOString() }], nodes: [] };
      return group;
    };
    await ui.render().submit({ password: 'fixture', code: '' });
    const q = ui.render();
    assert.ok(q.data.history[0][field]);
    assert.equal(q.files, null);
    assert.doesNotMatch(q.feedback?.props.children ?? '', /Download your files/);
    assert.equal(ui.writes().length, 1);
  }
});
test('fleet • preflight aborts on project switch or when a selected node becomes agentless', async () => {
  for (const type of ['fleet', 'updates'])
    for (const cause of ['project', 'agentless', 'denied']) {
      const ui = await screen(type);
      if (cause === 'project') ui.switch();
      if (cause === 'agentless') ui.replies.nodes = { items: [{ ...node, management_mode: 'agentless' }] };
      if (cause === 'denied') ui.replies.read = () => Promise.reject({ status: 403 });
      await ui.render().submit({ password: 'test', code: '' });
      assert.equal(ui.writes().length, 0);
      assert.equal(ui.render().review, null);
      assert.deepEqual(ui.render().ids, []);
    }
});
test('rollout • one write in selected order, no resubmission after a lost response', async () => {
  const ui = await screen('updates');
  const gate = Promise.withResolvers();
  ui.replies.write = () => gate.promise;
  const command = ui.render().submit;
  const first = command();
  await turn();
  assert.equal(ui.render().busy, true);
  await command();
  gate.reject({ status: 504 });
  await first;
  assert.equal(ui.writes().length, 1);
  assert.deepEqual(ui.writes()[0].body, {
    node_ids: ['n'],
    target_version: version,
    max_parallel: 1,
    canary_size: 1,
    stop_on_failure: true,
  });
  assert.equal(ui.render().data, null);
  assert.equal(ui.render().review, null);
  await ui.render().refresh();
  assert.equal(ui.writes().length, 1);
});
test('rollout • revocation during a post-write read hides status and selection', async () => {
  const ui = await screen('updates');
  ui.replies.write = () => {
    ui.replies.read = () => Promise.reject({ status: 403 });
    return rollout;
  };
  await ui.render().submit();
  const q = ui.render();
  assert.equal(q.data, null);
  assert.deepEqual(q.ids, []);
  assert.match(q.feedback.props.children, /Access denied/);
});
test('rollout • closing the page during a pending preflight aborts the request', async () => {
  const ui = await screen('updates');
  const gate = Promise.withResolvers();
  ui.replies.read = () => gate.promise;
  const posted = ui.render().submit();
  await turn();
  ui.close();
  gate.resolve(available);
  await posted;
  assert.equal(ui.writes().length, 0);
  assert.ok(ui.calls.every((c) => c.signal.aborted));
});

async function wizard() {
  const calls = [];
  const h = hooks();
  const api = {
    async get() {
      return { connections: [] };
    },
    async post(path, body) {
      calls.push({ path, body });
      if (path.endsWith('/standby')) return { nodes: [{ ...stub, online: true }], resumable: [] };
      if (path.endsWith('/host-key')) return { fingerprint: 'test-fingerprint' };
      if (path.endsWith('/start?background=1')) throw Object.assign(Error('example-secret'), { status: 504 });
      assert.fail(path);
    },
  };
  const ui = {
    React: h.react,
    Frame: 'Frame',
    Name: 'Name',
    Access: 'Access',
    Panel: 'Panel',
    Domain: 'Domain',
    Choice: 'Choice',
    Button: 'Button',
    Summary: 'Summary',
    project: 'p',
    api,
    translate: 'en',
    defaults: {
      name: '',
      ip: '',
      domain: '',
      ssh_port: '22',
      ssh_user: 'root',
      ssh_auth_mode: 'password',
      ssh_password: '',
      ssh_key: '',
      connection_id: '',
      use_domain: true,
      remnawave_attach_mode: 'create_new',
    },
    ...model,
    domainTools: { NV: (d) => d.trim(), Es: model.domainOK },
  };
  let tree;
  function collect(x) {
    if (Array.isArray(x)) return x.flatMap(collect);
    if (!x?.props) return [];
    return [x, ...collect(x.props.children), ...collect(x.props.footer)];
  }
  function render() {
    tree = collect(h.render(() => Wizard({ ui, onClose: assert.fail, onCreated: assert.fail })));
  }
  render();
  await turn();
  render();
  function get(type, name) {
    const target = tree.find(
      (n) =>
        n.type === type && (name === undefined || n.props.children.includes(name) || n.props.mode === name),
    );
    assert.ok(target, name || type);
    return target.props;
  }
  return {
    calls,
    render,
    get,
    button(name) {
      const b = get('Button', name);
      assert.ok(!b.disabled);
      return b.onClick;
    },
    tree: () => tree,
  };
}
test('wizard • role switch clears stale credentials and a timeout cannot submit twice', async () => {
  const w = await wizard();
  assert.equal(w.tree().filter((n) => n.type === 'Choice').length, 4);
  assert.ok(!JSON.stringify(w.tree()).includes('WL-2'));
  const name = w.get('Name');
  name.setForm({ ...name.form, name: 'North' });
  w.render();
  w.get('Choice', 'bots').onSelect();
  w.render();
  assert.deepEqual(
    w.get('Frame').steps.map((s) => s.id),
    ['name', 'access', 'ssh', 'review'],
  );
  w.button('Continue')();
  w.render();
  const patch = (v) => {
    const a = w.get('Access');
    a.setForm({ ...a.form, ...v });
    w.render();
  };
  patch({ ip: '192.0.2.3', ssh_password: 'example-secret' });
  patch({ ssh_auth_mode: 'key' });
  assert.equal(w.get('Access').form.ssh_password, '');
  patch({ ssh_key: 'example' });
  w.button('Continue')();
  w.render();
  await w.button('Check SSH host key')();
  w.render();
  assert.deepEqual(w.calls.at(-1).body, { ip: '192.0.2.3', ssh_port: 22, ssh_user: 'root' });
  w.get('input').onChange({ target: { checked: true } });
  w.render();
  w.button('Continue')();
  w.render();
  const command = w.button('Start installation');
  await Promise.all([command(), command()]);
  w.render();
  assert.equal(w.calls.filter((c) => c.path.endsWith('/start?background=1')).length, 1);
  assert.ok(!JSON.stringify(w.tree()).includes('example-secret'));
  assert.equal(
    w.tree().filter((n) => n.type === 'Button' && n.props.children.includes('Start installation')).length,
    0,
  );
  assert.ok(w.button('Close'));
});

test('project • limited storage is supported, mismatched response scopes never pass', async () => {
  for (const storage of [
    { getItem: () => null },
    {
      getItem: () => {
        throw Error('Storage disabled');
      },
    },
  ]) {
    const ui = await screen('updates', storage);
    assert.equal(ui.render().data.nodes[0].id, 'n');
  }
  assert.throws(() => model.fleet({ ...free, project: 'other' }, inventory, 'p'));
  assert.throws(() => model.releases(available, { ...inventory, project_id: 'other' }, 'p', true));
  const ui = await screen();
  ui.replies.write = { ...group, project: 'other' };
  await ui.render().submit({ password: 'test', code: '' });
  assert.equal(ui.render().files, null);
  assert.equal(ui.render().data, null);
});
test('rollout • first V2 transition is local, scoped to live enrollment and never part of a rollout', () => {
  const item = { ...candidate, reason: 'migration_required', eligible: false, migration: 'local-action', auto_update: true };
  const page = (extra, edit = true, items = []) => model.releases({
    ...available, items, candidates: { n: { ...item, ...extra } },
  }, inventory, 'p', edit);
  assert.equal(page({}).nodes[0].migration, 'local-action');
  assert.equal(page({}).nodes[0].automatic, true);
  assert.deepEqual(model.selected(page({}), ['n']), []);
  for (const data of [page({}, false), page({agent_status:'offline'}),page({version}),page({},true,[rollout]),page({reason:'scheduled'})]) {
    assert.equal(data.nodes[0].migration, '');
  }
});
