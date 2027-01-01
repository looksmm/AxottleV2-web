'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ru = (s) => s;
const en = (_, s) => s;
function load(name, imports = {}) {
  const fileName = require.resolve('../components/new/flow-studio/' + name + '.jsx');
  const mod = {};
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
  assert.equal(diagnostics.length, 0);
  new Function('exports', 'require', outputText)(mod, (key) => imports[key]);
  return mod;
}

const settings = load('settings');
test('translated transport labels do not change XHTTP values or the default validator language', () => {
  const values = {
    mode: 'packet-up',
    maxConnections: '2-6',
    xPaddingBytes: '100-1000',
    hKeepAlivePeriod: 600,
  };
  assert.deepEqual(settings.localizedXHTTPFields(ru), settings.xhttpFields);
  assert.deepEqual(
    settings.localizedXHTTPFields(en).map((f) => f[0]),
    settings.xhttpFields.map((f) => f[0]),
  );
  assert.deepEqual(settings.flowTransport(values, en), { ...values, managed: true });
  const extra = { xmux: { maxConcurrency: '16-32' } };
  assert.deepEqual(settings.checkedEntryExtra(extra, en), extra);
  assert.throws(
    () => settings.flowTransport({ ...values, maxConcurrency: '16-32' }, en),
    /XMUX accepts one limit/,
  );
  assert.throws(() => settings.flowTransport({ ...values, maxConcurrency: '16-32' }), /два лимита/);
  assert.throws(
    () => settings.checkedEntryExtra({ xmux: { maxConnections: 65 } }, en),
    /Connections.*1 and 64/,
  );
});

// Use the actual JSX and an in-memory client. Keep hook values across renders
// so a language change can be checked while a preset dialog is still open.
function screen() {
  let t = ru,
    at = 0;
  const hooks = [],
    buttons = new Map(),
    selects = [];
  const useText = () => t;
  const ui = {
    ...React,
    useState(initial) {
      const key = at++;
      if (!(key in hooks)) hooks[key] = typeof initial === 'function' ? initial() : initial;
      return [
        hooks[key],
        (v) => {
          hooks[key] = typeof v === 'function' ? v(hooks[key]) : v;
        },
      ];
    },
    useEffect(fn) {
      const key = at++;
      if (!(key in hooks)) {
        hooks[key] = true;
        fn();
      }
    },
    useLayoutEffect(fn, deps) {
      // Omit the external editor mount, which requires a real DOM node.
      if (typeof deps[0]?.mount === 'function') return;
      const key = at++;
      hooks[key]?.();
      hooks[key] = fn();
    },
  };
  const h = React.createElement;
  const Button = ({ children, onClick }) => {
    buttons.set(children, onClick);
    return h('button', {}, children);
  };
  const Field = ({ label, children }) => h('label', {}, label, children);
  const Input = ({ placeholder }) => h('input', { placeholder });
  const Select = (props) => {
    selects.push(props);
    return h('span', {}, props.options.map((o) => o.label).join('/'));
  };
  const Modal = ({ children, title, onClose, footer }) =>
    h(
      'section',
      { role: 'dialog' },
      title,
      h(Button, { onClick: onClose }, t('Закрыть', 'Close')),
      children,
      footer,
    );
  const components = { React: ui, Button, Field, Input, Select, Modal, useText };
  const { StudioPanels } = load('panels', {
    react: ui,
    '@/lib/state': { useText },
    '../card': { Card: 'section' },
    '../input': { FormField: Field, Input },
    '../select': { Select },
    '../button': { Button },
    '../dialog': { Dialog: Modal },
    './settings': settings,
    './graph.mjs': {},
  });
  return {
    components,
    StudioPanels,
    buttons,
    selects,
    render(component, props, lang) {
      at = 0;
      t = lang;
      buttons.clear();
      selects.length = 0;
      return renderToStaticMarkup(h(component, props));
    },
  };
}
const unit = {
  id: 'a',
  project_id: 'p',
  updated_at: 'r1',
  policy: { strategy: 'leastPing' },
  active_version_id: 'live',
};
test('pool strategy and version IDs survive language changes', async () => {
  const ui = screen();
  const pool = { tab: 'Балансировка', unit, pool: true, project: 'p' };
  const first = ui.render(ui.StudioPanels, pool, ru);
  assert.match(first, /Минимум доступных серверов/);
  ui.selects[0].onChange('roundRobin');
  const english = ui.render(ui.StudioPanels, pool, en);
  assert.match(english, /Minimum healthy servers/);
  assert.doesNotMatch(english, /[А-я]/);
  assert.equal(ui.selects[0].value, 'roundRobin');
  const versions = screen();
  const history = {
    tab: 'Версии',
    unit,
    project: 'p',
    api: async (path) => {
      assert.equal(path, '/connection-units/a/versions');
      return { items: [{ id: 'live', version_number: 23, created_at: '2026-04-04T00:00:00Z' }] };
    },
  };
  versions.render(versions.StudioPanels, history, en);
  await Promise.resolve();
  assert.match(versions.render(versions.StudioPanels, history, en), /#23.*Published.*Restore as draft/);
  assert.match(versions.render(versions.StudioPanels, history, ru), /№ 23.*Опубликована/);
});
test('switching languages keeps a selected preset and closing its dialog cancels the write', async () => {
  const ui = screen(),
    writes = [];
  const doc = {
    can_edit: true,
    mode: 'inject_hosts',
    modes: [
      { id: 'inject_hosts', title: 'Прямые выходы и мосты', description: 'Описание', recommended: true },
    ],
    xhttp: { mode: 'stream-up', maxConnections: '2-6' },
    recommended: { mode: 'inject_hosts' },
    presets: [{ name: 'first' }, { name: 'Личный шаблон' }],
  };
  const api = {
    summary: (_, modes) => modes[0].title,
    mount() {},
    async config(id, change) {
      if (change) writes.push(change);
      return doc;
    },
  };
  const { Settings } = settings.createFlowPanels({
    ...ui.components,
    current: () => ({ id: 'p', signal: new AbortController().signal }),
    client: async () => ({ studioPanels: api }),
  });
  const transport = { confirming: { current: false }, saving() {}, draft: null };
  const props = { unit, active: true, transport };
  for (let i = 0; i < 2; i++) {
    ui.render(Settings, props, ru);
    await Promise.resolve();
  }
  const initial = ui.render(Settings, props, ru);
  assert.match(initial, /Конфигуратор Remnawave/);
  ui.selects.at(-1).onChange('Личный шаблон');
  ui.render(Settings, props, ru);
  ui.buttons.get('Удалить')();
  assert.match(ui.render(Settings, props, ru), /Удалить шаблон/);
  const english = ui.render(Settings, props, en);
  assert.match(english, /Delete preset.*Delete “Личный шаблон”/);
  assert.match(english, /Direct exits and bridges/);
  assert.match(english, /XMUX limit/);
  assert.doesNotMatch(english.replaceAll('Личный шаблон', ''), /[А-я]/);
  assert.equal(transport.confirming.current, true);
  ui.buttons.get('Close')();
  const closed = ui.render(Settings, props, en);
  assert.doesNotMatch(closed, /role="dialog"/);
  assert.equal(transport.confirming.current, false);
  assert.equal(ui.selects.at(-1).value, 'Личный шаблон');
  assert.deepEqual(writes, []);
  ui.buttons.get('Update')();
  ui.render(Settings, props, en);
  ui.buttons.get('Confirm')();
  await Promise.resolve();
  assert.deepEqual(writes, [
    { preset: { action: 'update', name: 'Личный шаблон' }, expected_flow_updated_at: 'r1' },
  ]);
});

test('mobile example uses 30 seconds and 180-300 without changing previously saved custom settings', () => {
  const fields = Object.fromEntries(settings.xhttpFields.map(([key, , hint]) => [key, hint]));
  assert.equal(fields.hKeepAlivePeriod, '30');
  assert.equal(fields.hMaxReusableSecs, '180-300');
  const custom = { hMaxReusableSecs: '1200-2400', hKeepAlivePeriod: 600 };
  assert.deepEqual(settings.changeXHTTPField(custom, 'maxConnections', '2'), {...custom, maxConnections: '2'});
});
