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
async function screen(type = 'fleet', store, updates = available) {
  const calls = [];
  const h = hooks();
  let project = 'p';
  const replies = {
    nodes: inventory,
    read: type === 'fleet' ? free : updates,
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

async function wizard({ defaults, subscription = false, lang = 'en', setup, started } = {}) {
  const calls = [];
  const reads = [];
  const h = hooks();
  const api = {
    async get(path) {
      reads.push(path);
      if (setup) {
        if (path === '/api/v1/remnawave/connections')
          return { connections: [{ id: 'one', name: 'First' }, { id: 'two', name: 'Second' }] };
        if (path.startsWith('/api/v1/subscription-page/server?view=setup&connection_id='))
          return setup(path.split('=').at(-1));
      }
      return { connections: [] };
    },
    async post(path, body) {
      calls.push({ path, body });
      if (path.endsWith('/standby')) return { nodes: [{ ...stub, online: true }], resumable: [] };
      if (path.endsWith('/host-key')) return { fingerprint: 'test-fingerprint' };
      if (path.endsWith('/start?background=1') && started) return { id: 'sub', recipe_id: 'r' };
      if (path.endsWith('/start?background=1')) throw Object.assign(Error('example-secret'), { status: 504 });
      assert.fail(path);
    },
  };
  const ui = {
    React: h.react,
    Frame: 'Frame',
    Name: 'Name',
    Access: 'Access',
    Select: 'Select',
    Panel: 'Panel',
    Domain: 'Domain',
    Choice: 'Choice',
    Button: 'Button',
    Summary: 'Summary',
    project: 'p',
    api,
    translate: lang,
    subscription,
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
      ...defaults,
    },
    ...model,
    domainTools: { NV: (d) => d.trim().toLowerCase(), Es: model.domainOK },
  };
  let tree;
  function collect(x) {
    if (Array.isArray(x)) return x.flatMap(collect);
    if (!x?.props) return [];
    return [x, ...collect(x.props.children), ...collect(x.props.footer)];
  }
  function render() {
    tree = collect(h.render(() => Wizard({
      ui,
      onClose: started ? () => {} : assert.fail,
      onCreated: started || assert.fail,
    })));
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
    reads,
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
const subSetup = (connection_id = 'one', changes) => ({
  connection_id, project_id: 'p', available: true, active: true,
  domain: 'sub.example.org', target: '8.8.8.8', origin: '1.1.1.1', prefix: 'sub', ...changes,
});
const subDraft = { name: 'SUB-1', remnawave_attach_mode: 'subscription' };
const change = (w, component, patch) => {
  const { setForm, form } = w.get(component);
  setForm({ ...form, ...patch });
  w.render();
};
const forward = (w, text = 'Continue') => {
  w.button(text)();
  w.render();
};
function installView(file, h, imports, location, history) {
  const code = ts.transpileModule(fs.readFileSync(require.resolve(file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const jsx = (type, props) => ({ type, props });
  const deps = {
    react: { ...h.react, useMemo: (fn) => fn() },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    './provision.cjs': model,
    './provision.module.css': { default: {} },
    '@/components/new/operations/provision.cjs': model,
    './detail.module.css': { default: {} },
    '@/lib/i18n': { useI18n: () => ({ lang: 'ru' }) },
    './host': { useProjectAPI: () => ({}) },
    ...imports,
  };
  const view = {};
  new Function('exports', 'require', 'location', 'history', code)(view, (k) => deps[k] || {}, location, history);
  return view;
}
test('SUB • opening the link waits for wizard access and consumes the request only once', () => {
  const h = hooks();
  const location = new URL('https://panel.example.org/new/nodes/?install=subscription&connection_id=two&lang=ru#top');
  const history = { replaceState: (_, __, next) => { location.href = next.href; } };
  let allowed = false;
  const session = {
    project: { id: 'p' }, me: { is_bootstrap_superuser: true },
    can: (key) => key !== 'nodes.create' || allowed,
  };
  const view = installView('../components/new/operations/install.jsx', h, {
    '@/lib/state': {
      useSession: () => session, useText: () => (ru) => ru, useResource: () => ({ data: { node_wizard: true } }),
    },
  }, location, history);
  const render = () => h.render(() => {
    const state = view.useInstallation('p');
    view.Installation(state);
    return state;
  });
  render();
  assert.equal(render().draft, null);
  allowed = true;
  render();
  const opened = render();
  assert.deepEqual(opened.draft, { connection_id: 'two', remnawave_attach_mode: 'subscription' });
  assert.equal(location.href, 'https://panel.example.org/new/nodes/?lang=ru#top');
  opened.show(null);
  render();
  assert.equal(render().draft, null);
});
test('SUB • completed setup links to the pool only for an unassigned server in the current project', async () => {
  const h = hooks();
  const view = installView('../app/new/nodes/editor/tasks.jsx', h, {
    '@/lib/state': {
      useText: () => (ru) => ru,
      useSession: () => ({ project: { id: 'p' }, can: () => true, me: { is_bootstrap_superuser: true } }),
    },
    '@/components/new/operations/poll.cjs': { pollVisible: (fn) => { void fn(); return () => {}; } },
  });
  const api = { get: async () => ({ recipe: { node_id: 'sub', status: 'success' } }) };
  const card = (domain, project_id = 'p') => h.render(() => {
    const subscription = { id: 'sub', connection_id: 'two', status: 'active', management_mode: 'axottle_managed', domain, project_id };
    const entry = view.InstallStatus({ api, subscription, agent: {} });
    return entry && entry.type(entry.props)?.props.children.at(-1).props.href;
  });
  assert.equal(card(''), null);
  await turn();
  assert.equal(card(''), '/new/subscription-page/?pane=agent&connection_id=two&pool_node=sub');
  assert.equal(card('sub.example.org'), '/new/subscription-page/?pane=server&connection_id=two&node_id=sub');
  assert.equal(card('', 'other'), undefined);
  h.close();
});
test('SUB • only the owner with delivery permissions can prepare the server', async () => {
  const owner = { is_bootstrap_superuser: true };
  assert.equal(model.canManageSubscription({}, () => true), false);
  assert.equal(model.canManageSubscription(owner, (v) => v !== 'settings.manage'), false);
  assert.equal(model.canManageSubscription(owner, () => true), true);
  assert.equal(model.subscriptionURL('one', 'sub'), '/new/subscription-page/?pane=server&connection_id=one&node_id=sub');
  assert.equal(model.subscriptionURL('one', 'sub', 'sub.example.org'), model.subscriptionURL('one', 'sub'));
  assert.equal(model.subscriptionURL('one', 'sub', ''), '/new/subscription-page/?pane=agent&connection_id=one&pool_node=sub');
  assert.equal(model.subscriptionURL('one', 'sub&extra'), '');
  assert.equal(model.subscriptionURL('one', 'sub&extra', ''), '');
  const w = await wizard({ defaults: subDraft });
  assert.equal(w.get('Button', 'Continue').disabled, true);
  assert.equal(w.reads.some((url) => url.includes('view=setup')), false);
});
test('SUB • launch only the requested connection from delivery and leave the domain unassigned', async () => {
  const search = new URLSearchParams('install=subscription&connection_id=two&domain=ignored.example.org&ip=1.1.1.1');
  const requested = model.subscriptionInstallDraft(search, true);
  assert.deepEqual(requested, { connection_id: 'two', remnawave_attach_mode: 'subscription' });
  assert.equal(model.subscriptionInstallDraft(search, false), null);
  for (const q of ['install=subscription', 'install=other&connection_id=one', 'install=subscription&connection_id=../x',
    'install=subscription&connection_id=one&connection_id=two', 'install=subscription&install=subscription&connection_id=two'])
    assert.equal(model.subscriptionInstallDraft(new URLSearchParams(q), true), null);
  const created = [];
  const w = await wizard({
    defaults: { ...requested, name: 'SUB-2', cert_mode: 'auto_issue', dns_mode: 'cloudflare_auto' },
    subscription: true, setup: subSetup, started: (id) => created.push(id),
  });
  forward(w);
  await turn();
  w.render();
  assert.equal(w.get('Select').value, 'two');
  assert.equal(w.get('Domain').form.domain, '');
  assert.deepEqual(w.reads, [
    '/api/v1/remnawave/connections', '/api/v1/subscription-page/server?view=setup&connection_id=two',
  ]);
  for (const domain of ['.', 'sub.123', 'sub.x', 'sub.co2', 'sub.local', 'https://bad.org']) {
    change(w, 'Domain', { domain });
    assert.equal(w.get('Button', 'Continue').disabled, true, domain);
  }
  change(w, 'Domain', { domain: '  ' });
  forward(w);
  for (const ip of ['1.1.1.1', '8.8.8.8']) {
    change(w, 'Access', { ip, ssh_password: 'sample' });
    assert.equal(w.get('Button', 'Continue').disabled, true);
  }
  change(w, 'Access', { ip: '9.9.9.9' });
  forward(w);
  await w.button('Check SSH host key')();
  w.render();
  w.get('input').onChange({ target: { checked: true } });
  w.render();
  forward(w);
  assert.deepEqual(w.get('Summary').rows.map((r) => r.value), [
    'SUB-2', 'Second', 'Connect later', 'root@9.9.9.9 · 22', 'test-fingerprint',
  ]);
  await w.button('Prepare server')();
  assert.deepEqual(created, ['sub']);
  assert.deepEqual(w.calls.map((c) => c.path.split('/').at(-1)), ['standby', 'host-key', 'start?background=1']);
  const request = w.calls.at(-1).body;
  assert.equal(request.domain, '');
  assert.equal(request.connection_id, 'two');
  assert.equal(request.remnawave_attach_mode, 'subscription');
  assert.equal(request.dns_mode, 'manual');
  assert.equal(request.cert_mode, 'none');
});
test('SUB • an unavailable connection in a link cannot silently select the first project connection', async () => {
  const w = await wizard({
    defaults: { ...subDraft, connection_id: 'other' }, subscription: true, setup: subSetup,
  });
  forward(w);
  await turn();
  w.render();
  assert.equal(w.get('Button', 'Continue').disabled, true);
  assert.deepEqual(w.reads, ['/api/v1/remnawave/connections']);
  w.get('Select').onChange('two');
  w.render();
  await turn();
  w.render();
  assert.equal(w.get('Button', 'Continue').disabled, false);
  assert.equal(w.get('Select').value, 'two');
  assert.equal(w.reads.at(-1), '/api/v1/subscription-page/server?view=setup&connection_id=two');
});
test('SUB • validate public IPv4 before reviewing the SSH key', () => {
  for (const ip of ['::1', '0.1.1.1', '10.0.0.1', '172.16.0.1', '127.0.0.1', '192.168.1.1',
    '169.254.1.1', '100.64.1.1', '192.0.2.1', '198.51.100.1', '203.0.113.1', '240.1.1.1',
    '198.18.1.1', '224.0.0.1', '1.2.03.4', '8.8.8.8:1234', '256.0.0.1'])
    assert.equal(model.subscriptionIP(ip), false, ip);
  assert.equal(model.subscriptionIP('8.8.8.8'), true);
});
test('SUB • new node keeps the short form data, protects active IPs and submits only the setup request', async () => {
  const created = [];
  const w = await wizard({
    defaults: {
      ...subDraft, ip: '9.9.9.9', domain: 'New.Example.org', country: 'NL',
      cert_mode: 'auto_issue', dns_mode: 'cloudflare', setup_ufw: true, publish_inkdown: true,
      node_port: '9003', remnawave_node_id: 'old', config_profile_uuid: 'old',
    },
    subscription: true, setup: subSetup, started: (id) => created.push(id),
  });
  assert.equal(w.get('Choice', 'subscription').selected, true);
  assert.equal(w.get('Choice', 'standard').selected, false);
  assert.deepEqual(w.get('Frame').steps.map((s) => s.id), ['name', 'subscription', 'access', 'ssh', 'review']);
  forward(w);
  await turn();
  w.render();
  assert.equal(w.get('Domain').form.domain, 'New.Example.org');
  assert.equal(w.get('a', 'Open active delivery').href, model.subscriptionURL('one'));
  change(w, 'Domain', { domain: 'https://bad.example.org/path' });
  assert.equal(w.get('Button', 'Continue').disabled, true);
  change(w, 'Domain', { domain: 'New.Example.org' });
  forward(w);
  assert.equal(w.get('Access').form.ip, '9.9.9.9');
  for (const ip of ['8.8.8.8', '1.1.1.1', '10.0.0.1']) {
    change(w, 'Access', { ip, ssh_password: 'sample' });
    assert.equal(w.get('Button', 'Continue').disabled, true);
  }
  for (const ssh_port of ['80', '443']) {
    change(w, 'Access', { ip: '9.9.9.9', ssh_port });
    assert.equal(w.get('Button', 'Continue').disabled, true);
  }
  change(w, 'Access', { ssh_port: '22' });
  forward(w);
  await w.button('Check SSH host key')();
  w.render();
  w.get('input').onChange({ target: { checked: true } });
  w.render();
  forward(w);
  assert.deepEqual(w.get('Summary').rows.map((r) => r.value), [
    'SUB-1', 'First', 'new.example.org', 'root@9.9.9.9 · 22', 'test-fingerprint',
  ]);
  const prepare = w.button('Prepare server');
  await Promise.all([prepare(), prepare()]);
  assert.deepEqual(created, ['sub']);
  assert.deepEqual(w.reads, [
    '/api/v1/remnawave/connections', '/api/v1/subscription-page/server?view=setup&connection_id=one',
  ]);
  assert.deepEqual(w.calls.map((c) => c.path.split('/').at(-1)), ['standby', 'host-key', 'start?background=1']);
  const { location, ...body } = w.calls.at(-1).body;
  assert.equal(location.country_code, 'NL');
  assert.deepEqual(body, {
    name: 'SUB-1', notes: '', ip: '9.9.9.9', ssh_port: 22, ssh_user: 'root', ssh_auth_mode: 'password',
    ssh_password: 'sample', ssh_fingerprint: 'test-fingerprint', connection_id: 'one',
    remnawave_attach_mode: 'subscription', domain: 'new.example.org', dns_mode: 'manual', cert_mode: 'none',
  });
});
test('SUB • switching connections ignores a late setup response and discards previous credentials', async () => {
  const old = Promise.withResolvers();
  const w = await wizard({
    subscription: true, lang: 'ru', defaults: { name: 'SUB', domain: 'stale.example.org', ssh_password: 'old' },
    setup: (conn) => conn === 'one' ? old.promise : subSetup(conn, { domain: 'second.example.org', active: null }),
  });
  w.get('Choice', 'subscription').onSelect();
  w.render();
  forward(w, 'Продолжить');
  assert.equal(w.get('Button', 'Продолжить').disabled, true);
  w.get('Select').onChange('two');
  w.render();
  await turn();
  w.render();
  old.resolve(subSetup('one'));
  await turn();
  w.render();
  assert.equal(w.get('Domain').form.domain, '');
  w.button('Использовать этот домен')();
  w.render();
  assert.equal(w.get('Domain').form.domain, 'second.example.org');
  assert.equal(w.get('a').href, model.subscriptionURL('two'));
  forward(w, 'Продолжить');
  assert.equal(w.get('Access').form.ssh_password, '');
  change(w, 'Access', { ip: '8.8.8.8', ssh_password: 'sample' });
  assert.equal(w.get('Button', 'Продолжить').disabled, true);
  w.button('Назад')();
  w.render();
  w.button('Назад')();
  w.render();
  w.get('Choice', 'standard').onSelect();
  w.render();
  assert.equal(w.get('Name').form.ssh_password, '');
  assert.equal(w.get('Name').form.domain, '');
  assert.ok(w.get('Frame').steps.every(({ id }) => id !== 'subscription'));
});
test('SUB • a standby address only accepts its assigned domain', async () => {
  const w = await wizard({
    subscription: true, defaults: subDraft, setup: (cid) => subSetup(cid, { active: false }),
  });
  forward(w);
  await turn();
  w.render();
  for (const domain of ['', 'other.example.org']) {
    change(w, 'Domain', { domain });
    forward(w);
    change(w, 'Access', { ip: '8.8.8.8', ssh_password: 'sample' });
    assert.equal(w.get('Button', 'Continue').disabled, true);
    w.button('Back')();
    w.render();
  }
  change(w, 'Domain', { domain: 'sub.example.org' });
  forward(w);
  assert.equal(w.get('Button', 'Continue').disabled, false);
});
test('SUB • fail closed on missing delivery access and a foreign project or connection', async () => {
  for (const patch of [{ available: false }, { project_id: 'other' }, { connection_id: 'other' }, { active: undefined }]) {
    const w = await wizard({ subscription: true, defaults: subDraft, setup: (cid) => subSetup(cid, patch) });
    forward(w);
    await turn();
    w.render();
    assert.equal(w.get('Button', 'Continue').disabled, true);
    assert.ok(w.button('Retry'));
    if (patch.project_id || patch.connection_id) assert.ok(!JSON.stringify(w.tree()).includes('sub.example.org'));
  }
});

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

const stagedCandidate = { ...candidate, auto_update: true, staged: true };
const stagedRelease = { ...available, candidates: { n: stagedCandidate } };

test('rollout • only the confirmed pause of an eligible automatic update enters the queue', () => {
  const page = (extra, edit = true) =>
    model.releases({ ...available, candidates: { n: { ...stagedCandidate, ...extra } } }, inventory, 'p', edit);
  const staged = page({});
  assert.equal(staged.nodes[0].automatic, true);
  assert.equal(staged.nodes[0].staged, true);
  assert.equal(model.selected(staged, ['n']).length, 1);
  assert.ok(model.unchanged(staged, page({}), ['n']));
  for (const blocked of [
    page({}, false),
    page({ reason: 'scheduled' }),
    page({ reason: 'migration_required', eligible: false, migration: 'local-action' }),
    page({ reason: 'auto_update', eligible: false }),
    page({ eligible: false }),
    page({ agent_status: 'offline' }),
    page({ version }),
    page({ staged: false }),
    page({ staged: 'true' }),
    page({ staged: undefined }),
  ]) {
    assert.equal(blocked.nodes[0].staged, false);
    assert.deepEqual(model.selected(blocked, ['n']), []);
    assert.ok(!model.unchanged(staged, blocked, ['n']));
  }
  const ordinary = page({ auto_update: false });
  assert.equal(ordinary.nodes[0].staged, false);
  assert.equal(model.selected(ordinary, ['n']).length, 1);
  assert.ok(!model.unchanged(staged, ordinary, ['n']));
  assert.ok(!model.unchanged(ordinary, staged, ['n']));
  assert.equal(page({}, false).nodes[0].automatic, null);
  assert.equal(model.releases({ ...stagedRelease, items: [rollout] }, inventory, 'p', true).ready, false);
});

test('rollout • a changed pause or preference cancels confirmation before a write', async () => {
  for (const [before, after] of [
    [stagedRelease, available],
    [available, stagedRelease],
    [stagedRelease, { ...available, candidates: { n: { ...candidate, auto_update: true, staged: false } } }],
  ]) {
    const ui = await screen('updates', undefined, before);
    ui.replies.read = after;
    await ui.render().submit();
    assert.equal(ui.writes().length, 0);
    assert.equal(ui.render().review, null);
    assert.deepEqual(ui.render().ids, []);
    assert.match(ui.render().feedback.props.children, /list has changed/);
    ui.close();
  }
});

test('rollout • staged automatic candidates use the same canary and stop-on-failure contract', async () => {
  const ui = await screen('updates', undefined, stagedRelease);
  ui.replies.write = () => {
    ui.replies.read = { ...stagedRelease, items: [rollout] };
    return rollout;
  };
  await ui.render().submit();
  assert.equal(ui.writes().length, 1);
  assert.deepEqual(ui.writes()[0].body, {
    node_ids: ['n'],
    target_version: version,
    max_parallel: 1,
    canary_size: 1,
    stop_on_failure: true,
  });
  assert.equal(ui.render().data.live, true);
  assert.equal(ui.render().data.nodes[0].automatic, true);
  ui.close();
});

const updatesPage = ts.transpileModule(
  fs.readFileSync(require.resolve('../app/new/agent-updates/page.jsx'), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

function updateMarkup({ en, readOnly, review, ids = ['n', 's'], candidates, live }) {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const data = model.releases(
    {
      ...available,
      items: live ? [rollout] : [],
      candidates: candidates || { n: stagedCandidate, s: { ...candidate, auto_update: false } },
    },
    { items: [node, second] },
    'p',
    !readOnly,
  );
  const deps = {
    react: React,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { ArrowLeft: 'i', CloudDownload: 'i', History: 'i', Server: 'i' },
    '@/components/new/section-intro': { SectionIntro: ({ description }) => description },
    '@/components/new/section-nav': { StatusLabel: ({ children }) => children },
    '@/components/new/button': { Button: ({ children }) => React.createElement('button', null, children) },
    '@/lib/state': {
      useSession: () => ({ project: { id: 'p' }, can: (p) => p === 'nodes.view' || !readOnly }),
      useText: () => (ru, english) => (en ? english : ru),
    },
    '@/components/new/operations/provision': { useProvision: () => ({ data, ids, review }), local: (v) => v },
    '@/components/new/operations/provision.cjs': model,
    '@/components/new/operations/provision.module.css': { default: {} },
  };
  const page = {};
  new Function('exports', 'require', updatesPage)(page, (key) => deps[key]);
  return renderToStaticMarkup(React.createElement(page.default));
}

for (const en of [false, true]) {
  test(
    'rollout • pause and saved preference appear on selection and mixed confirmation ' + (en ? 'EN' : 'RU'),
    () => {
      const list = updateMarkup({ en });
      assert.match(list, en ? /Staged rollout · 1/ : /Поэтапное обновление · 1/);
      assert.match(list, en ? /Eligible for rollout · 2/ : /Доступно для очереди · 2/);
      assert.equal(list.match(/type="checkbox"/g).length, 2);
      const card = list.split('data-agent-id="n"')[1].split('</article>')[0];
      assert.match(card, en ? /paused for this version/ : /Для этой версии действует пауза/);
      const other = list.split('data-agent-id="s"')[1].split('</article>')[0];
      assert.match(other, en ? /Auto-update off/ : /Автообновление выключено/);
      const confirm = updateMarkup({ en, review: 'update' }).split('data-rollout-confirm')[1];
      assert.match(confirm, en ? /this version is paused/ : /этой версии на паузе/);
      assert.match(confirm, en ? /first failure stops/ : /При первом сбое/);
      assert.match(
        confirm,
        en ? /North<small>Auto-update will stay enabled/ : /North<small>Автообновление останется включённым/,
      );
      assert.match(confirm, /South<\/li>/);
      assert.doesNotMatch(updateMarkup({ en, review: 'update', ids: ['s'] }), /data-staged-confirm/);
      assert.doesNotMatch(
        updateMarkup({ en, readOnly: true }),
        /data-staged|type="checkbox"|data-rollout-confirm/,
      );
      assert.doesNotMatch(updateMarkup({ en, live: true }), /data-staged-updates|data-rollout-confirm/);
    },
  );
}

test('rollout • migration across channels remains separate from staged candidates', () => {
  const html = updateMarkup({
    ids: ['n'],
    candidates: {
      n: stagedCandidate,
      s: { ...stagedCandidate, eligible: false, reason: 'migration_required', migration: 'local-action' },
    },
  });
  assert.match(html, /Поэтапное обновление · 1/);
  assert.match(html, /Переход на V2 · 1/);
  assert.match(html, /Перейти на V2/);
  assert.equal(html.match(/type="checkbox"/g).length, 1);
});
test('SUB • a pinned standby cannot be reinstalled', async () => {
  const w = await wizard({
    subscription: true, defaults: subDraft, setup: (cid) => subSetup(cid, { active: false, target_reserved: true }),
  });
  forward(w);
  await turn();
  w.render();
  change(w, 'Domain', { domain: 'sub.example.org' });
  forward(w);
  change(w, 'Access', { ip: '8.8.8.8', ssh_password: 'sample' });
  assert.equal(w.get('Button', 'Continue').disabled, true);
});
