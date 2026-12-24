'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const ts = require('typescript');
const fs = require('node:fs');
const { bindEntryDomain, manualReality } = require('../components/new/flow-studio/entry-domain.mjs');
const graph = require('../components/new/flow-studio/graph.mjs');

const nodes = ['a', 'b', 'empty'].map((id) => ({
  id,
  name: id.toUpperCase(),
  domain: id === 'empty' ? '' : id + '.example',
}));
const original = {
  protocol: 'vless',
  security: 'reality',
  transport: 'xhttp',
  node_domain: 'a.example',
  assigned_node_ids: ['a'],
  advanced: { port: 443 },
  reality: { dest: 'a.example:8443', serverNames: ['a.example'], fingerprint: 'firefox' },
};

function component(name, imports) {
  const fileName = require.resolve('../components/new/flow-studio/' + name + '.jsx');
  const { outputText, diagnostics } = ts.transpileModule(fs.readFileSync(fileName, 'utf8'), {
    fileName,
    reportDiagnostics: true,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  assert.deepEqual(diagnostics, []);
  const mod = {};
  new Function('exports', 'require', outputText)(mod, (key) => imports[key]);
  return mod;
}

function edit(payload, blockType = 'entry_node', pool = false) {
  let at = 0,
    saved;
  const hooks = [],
    actions = {},
    checkboxes = [];
  const ui = {
    ...React,
    useState(initial) {
      const key = at++;
      if (!(key in hooks)) hooks[key] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks[key],
        (next) => {
          hooks[key] = typeof next === 'function' ? next(hooks[key]) : next;
        },
      ];
    },
    useRef(initial) {
      const key = at++;
      return (hooks[key] ||= { current: initial });
    },
    createElement(type, props, ...children) {
      if (type === 'input' && props.type === 'checkbox') checkboxes.push(props.onChange);
      return React.createElement(type, props, ...children);
    },
  };
  const { Properties } = component('properties', {
    react: ui,
    '@/lib/state': { useText: () => (s) => s },
    '../button': {
      Button: ({ onClick, children }) => {
        actions[children] = onClick;
        return children;
      },
    },
    '../dialog': {
      Dialog: ({ children, footer }) => React.createElement(React.Fragment, null, children, footer),
    },
    '../input': {
      FormField: ({ label, children }) => {
        actions[label] = children?.props?.onChange;
        return children;
      },
      Input: () => null,
    },
    '../select': { Select: () => null },
    './entry-domain.mjs': require('../components/new/flow-studio/entry-domain.mjs'),
    './graph.mjs': graph,
    './settings': {},
  });
  const render = () => {
    at = 0;
    checkboxes.length = 0;
    return renderToStaticMarkup(
      React.createElement(Properties, {
        inventory: { nodes, ha: [] },
        item: { id: 'e', data: { blockType, payload } },
        pool,
        save: (item) => {
          saved = item.data.payload;
        },
      }),
    );
  };
  render();
  return {
    change(id, checked) {
      checkboxes[nodes.findIndex((n) => n.id === id)]({ target: { checked } });
      return render();
    },
    act(key, v) {
      actions[key](v);
      return render();
    },
    save() {
      actions['Готово']();
      return saved;
    },
  };
}

test('switch node through an empty or shared selection, save and reopen the same graph', () => {
  for (const first of ['a', 'b']) {
    const form = edit(original);
    form.change(first, first === 'b');
    form.change(first === 'a' ? 'b' : 'a', first === 'a');
    const changed = form.save();
    const raw = { blocks: [{ id: 'e', type: 'entry_node', data: changed }], edges: [] };
    const graphRoundTrip = JSON.parse(JSON.stringify(graph.pack(graph.unpack(raw), raw)));
    const reopened = edit(graphRoundTrip.blocks[0].data).save();
    assert.deepEqual(reopened.assigned_node_ids, ['b']);
    assert.equal(reopened.node_domain, 'b.example');
    assert.deepEqual(reopened.reality, {
      dest: 'b.example:8443',
      serverNames: ['b.example'],
      fingerprint: 'firefox',
    });
    assert.equal(reopened.advanced.port, 443);
  }
});

test('manual target survives reopening and a new assignment until explicitly reset', () => {
  const form = edit(original);
  form.act('Цель REALITY', { target: { value: 'manual.example:9443' } });
  form.act('SNI', { target: { value: 'manual.example,other.example' } });
  const reopened = edit(form.save());
  reopened.change('a', false);
  assert.match(reopened.change('b', true), /data-entry-domain="manual"/);
  assert.equal(reopened.save().reality.dest, 'manual.example:9443');
  assert.deepEqual(reopened.save().reality.serverNames, ['manual.example', 'other.example']);
  assert.match(reopened.act('Взять из ноды'), /data-entry-domain="auto"/);
  assert.equal(reopened.save().reality.dest, 'b.example:8443');
  assert.equal(manualReality(reopened.save()), false);
});

test('discard stale defaults on a node without a domain, but keep unknown inventory and custom drafts', () => {
  const missing = bindEntryDomain({ ...original, assigned_node_ids: ['empty'] }, nodes);
  assert.equal(missing.node_domain, undefined);
  assert.equal(missing.reality.dest, undefined);
  assert.equal(missing.reality.serverNames, undefined);
  assert.equal(bindEntryDomain(original, []), original);
  const custom = { ...original, reality: { ...original.reality, dest: 'manual.example:8443' } };
  assert.equal(bindEntryDomain(custom, nodes), custom);
  assert.equal(edit({ ...original, assigned_node_ids: ['b'] }).save().node_domain, 'b.example');
});

test('cached transport must not restore previous automatic SNI after changing nodes', () => {
  const form = edit(original);
  form.act('Транспорт', 'ws');
  form.change('a', false);
  form.change('b', true);
  form.act('Транспорт', 'xhttp');
  assert.equal(form.save().reality.dest, 'b.example:8443');
  form.act('Транспорт', 'ws');
  assert.equal(form.save().node_domain, undefined);
  assert.equal(form.save().reality, undefined);
});

test('plan and receipt show separate client and Xray ports, target, SNI and transport Host', () => {
  for (const lang of ['ru', 'en']) {
    const { EntryReview } = component('entry-review', {
      react: React,
      '@/lib/state': { useText: () => (ru, en) => (lang === 'en' ? en : ru) },
      '../button': { Button: 'button' },
    });
    const entry = {
      node_id: 'n',
      address: 'client.example',
      port: 443,
      xray_port: 9003,
      site_target: '127.0.0.1:8443',
      host: 'transport.example',
      sni: 'sni.example',
    };
    const html = renderToStaticMarkup(
      React.createElement(EntryReview, {
        published: true,
        after: [entry],
        before: [{ ...entry, port: 9443 }],
      }),
    );
    assert.match(html, /data-entry-field="port" data-changed="true"/);
    assert.match(html, /data-entry-field="xray_port" data-changed="false"/);
    for (const token of ['443', '9443', '9003', '127.0.0.1:8443', 'transport.example', 'sni.example'])
      assert.ok(html.includes(token));
    if (lang === 'en') assert.doesNotMatch(html, /[а-яА-Я]/);
  }
});

test('pool and flow transit follow old targets and keep explicitly assigned ones', () => {
  for (const pool of [true, false]) {
    for (const domain of ['www.microsoft.com', 'a.example']) {
      const form = edit(
        { ...original, node_domain: undefined, reality: { dest: domain + ':443', serverNames: [domain] } },
        'transit_node',
        pool,
      );
      form.change('a', false);
      form.change('b', true);
      assert.equal(form.save().reality.dest, 'b.example:8443');
      form.act('SNI', { target: { value: ' first.example, , second.example, ' } });
      assert.deepEqual(form.save().reality.serverNames, ['first.example', 'second.example']);
      form.act('Взять из ноды');
      assert.deepEqual(form.save().reality.serverNames, ['b.example']);
    }
  }
  const manual = { ...original, manual_reality: true };
  assert.equal(bindEntryDomain(manual, nodes), manual);
});

test('inventory uses only a single confirmed fallback site and respects primary domains', () => {
  const { withSites, entryDomain } = require('../components/new/flow-studio/entry-domain.mjs');
  const site = {
    node_id: 'empty',
    enabled: true,
    domain: 'SITE.example.',
    deploy_status: 'verified',
    last_deployed_at: '2026',
  };
  const get = (...sites) => entryDomain({ assigned_node_ids: ['empty'] }, withSites(nodes, sites));
  assert.equal(get(site), 'site.example');
  assert.equal(get(site, { ...site, domain: 'other.example' }), '');
  assert.equal(get({ ...site, deploy_status: 'failed' }), '');
  assert.equal(get({ ...site, enabled: false }), '');
  assert.equal(entryDomain(original, withSites(nodes, [{ ...site, node_id: 'a' }])), 'a.example');
});

test('clearing SNI restores automatic mode and TLS discards REALITY fields', () => {
  const form = edit(original);
  form.act('SNI', { target: { value: ' , ' } });
  assert.deepEqual(form.save().reality.serverNames, ['a.example']);
  for (const transport of ['tcp', 'grpc']) {
    const tls = edit({ ...original, transport, security: 'tls' }).save();
    assert.equal(tls.reality, undefined);
    assert.equal(tls.node_domain, undefined);
    assert.equal(tls.flow, transport === 'tcp' ? 'xtls-rprx-vision' : '');
  }
  assert.equal(edit({ ...original, security: 'tls' }, 'transit_node').save(), undefined);
  assert.equal(edit({ ...original, transport: 'ws' }, 'transit_node').save(), undefined);
});

test('explicit WARP modes, invalid ports and empty route conditions', () => {
  const warp = edit({ backend: 'native_wireguard', with_psiphon: true, psiphon_port: 1080 }, 'warp');
  warp.act('Служба', 'native_wireguard');
  assert.equal(warp.save().with_psiphon, false);
  warp.act('Служба', 'psiphon');
  assert.equal(warp.save().psiphon_port, 1080);
  for (const port of [0, -1, 65536, 1.5]) {
    assert.equal(edit({ backend: 'psiphon', psiphon_port: port }, 'warp').save(), undefined);
    assert.equal(edit({ port }, 'external_ingress').save(), undefined);
  }
  assert.equal(
    edit(
      { condition_type: 'conditions', conditions: [{ type: 'domain', values: [' '] }] },
      'route_rule',
    ).save(),
    undefined,
  );
  assert.ok(graph.titles.openflux);
});
