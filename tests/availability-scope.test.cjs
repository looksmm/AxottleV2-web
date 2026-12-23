'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const source = fs.readFileSync(require.resolve('../components/new/operations/availability-scope.tsx'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const text = n => Array.isArray(n) ? n.map(text).join('') :
  n?.props ? text(n.props.children) : ['string', 'number'].includes(typeof n) ? String(n) : '';
const walk = n => Array.isArray(n) ? n.flatMap(walk) : n?.props ? [n, ...walk(n.props.children)] : [];
const endpoint = '/api/v1/health/availability-scope';
function screen(ru = true, manage = true) {
  const calls = [], slots = [], out = {};
  let i, refreshed = 0;
  const hooks = {
    useState(value) {
      const index = i++;
      if (!(index in slots)) slots[index] = value;
      return [slots[index], v => { slots[index] = v; }];
    },
    useRef(current) { return slots[i++] ??= { current }; },
    useEffect() {},
  };
  const modules = {
    react: hooks, 'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': {}, '../button': {Button:'button'}, '../select': {Select:'select'},
    './availability-scope.module.css': {default:{}},
  };
  new Function('require','exports',js)(name => modules[name], out);
  const api = {
    get: path => request(path),
    post: (path, body) => request(path, body),
  };
  function request(path, body) {
    const {promise,resolve,reject} = Promise.withResolvers();
    calls.push({path,body,resolve,reject});
    return promise;
  }
  function tree() {
    i=0;
    return out.AvailabilityScope({project:'p', id:'edge+1', api, ru, manage, refresh:()=>refreshed++});
  }
  const get = label => walk(tree()).find(n => n.type === 'button' && text(n).trim() === label);
  const click = label => { const b=get(label); assert.ok(b, label); assert.ok(!b.props.disabled); b.props.onClick(); };
  const select = (i,value) => walk(tree()).filter(n=>n.type==='select')[i].props.onChange(value);
  async function answer(change={}) {
    calls.at(-1).resolve({project:'p',node_id:'edge+1',revision:4,can_manage:true,
      peers:[{id:'a',name:'A',country:'FI'},{id:'b',name:'B',country:'RU'},{id:'c',name:'C',country:''}],
      policy:{mode:'all',countries:[],overrides:{}},...change});
    await new Promise(resolve=>setImmediate(resolve));
    return text(tree());
  }
  return {calls, tree, answer, get, click, select, refreshed:()=>refreshed};
}

test('geography is scoped to the node, supports peer exceptions and preserves unlabelled sources', async () => {
  const ui=screen();
  assert.equal(ui.calls.length,0);
  ui.click('Настроить');
  assert.equal(ui.calls[0].path,endpoint+'?node_id=edge%2B1');
  await ui.answer();
  assert.ok(ui.get('Сохранить').props.disabled);
  ui.click('Выбранные страны');
  ui.click('Финляндия');
  assert.match(text(ui.tree()), /Обязательные 2Только статистика 1/);
  ui.click('Россия');
  assert.ok(ui.get('Сохранить').props.disabled);
  ui.click('Россия');
  ui.select(0,'required');
  ui.select(1,'statistics');
  ui.select(1,'inherit');
  assert.match(text(ui.tree()), /Обязательные 3Только статистика 0/);
  ui.click('Сохранить');
  const policy={mode:'selected',countries:['RU'],overrides:{a:'required'}};
  assert.equal(ui.calls[1].path,endpoint);
  assert.deepEqual(ui.calls[1].body,{project:'p',node_id:'edge+1',revision:4,policy});
  assert.ok(ui.get('Сохранить').props.disabled);
  assert.match(await ui.answer({policy,revision:5}),/Сохранено/);
  assert.equal(ui.refreshed(),1);
});

test('read-only, conflict and wrong-node replies cannot silently rewrite the policy', async () => {
  const view=screen(false,false);
  view.click('View');
  await view.answer({can_manage:false});
  assert.equal(view.get('Save'),undefined);
  assert.ok(view.get('Selected countries').props.disabled);
  const ui=screen(false);
  ui.click('Configure');
  await ui.answer();
  ui.select(0,'statistics');
  ui.click('Save');
  ui.calls[1].reject({status:409});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.get('Save'),undefined);
  ui.click('Reload');
  assert.equal(ui.calls[2].body,undefined);
  await ui.answer({node_id:'foreign'});
  assert.equal(ui.get('Save'),undefined);
  assert.equal(ui.refreshed(),0);
});
