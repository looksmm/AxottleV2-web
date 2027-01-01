const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const compile = file => ts.transpileModule(fs.readFileSync(require.resolve('../components/new/routing/' + file), 'utf8'), {
  fileName:file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const model = {};
new Function('exports', compile('model.ts'))(model);
const probe = {};
new Function('exports', compile('probe.ts'))(probe);
const hook = compile('use-editor.ts');
const ru = (ru, en) => ru;
const tick = () => new Promise(setImmediate);
const fail = status => Object.assign(new Error('private-error'), { status });
const snapshot = (extra = {}) => ({
  project_id:'p', version:3, manage:true, assign:true, all_flows:true,
  profile:{name:'Demo',domain_strategy:'IPIfNonMatch'},
  policy:{tag:'inline',torrent:false},
  settings:{routes_enabled:true,geo_enabled:false,tag:'',routes:{
    domains:['domain:example.org'],ips:null,torrent:false,direct_dns:'yandex',proxy_dns:'cloudflare',fallback_dns:'google',
  },groups:[]},
  available:[],routing:{allowed:true,connections:[{id:'rw',name:'Demo'}]},recommended:{torrent:true},
  templates:{current:true,total:3,changed:0}, ...extra,
});
const release = () => ({
  tag:'202612010100',
  site:{name:'geosite.dat',sha256:'a'.repeat(64),size:108,codes:['ru','fr']},
  ip:{name:'geoip.dat',sha256:'b'.repeat(64),size:148,codes:['de','fr']},
});
const delivery = {clients:['happ','xray'],all:false,auto:true,inline:true,connection:'rw',updates:false,detect:true,sources:{}};
const clients = {link:'private-link',options:delivery,current:true,pending:false,tag:'inline'};

async function screen(first = snapshot()) {
  const calls = [], slots = [];
  let i, mount, cleanup;
  const react = {
    useState(value) {
      const index = i++;
      if (!(index in slots)) slots[index] = value;
      return [slots[index], v => { slots[index] = typeof v === 'function' ? v(slots[index]) : v; }];
    },
    useRef(value) {
      return slots[i++] ??= {current:value};
    },
    useEffect(effect) {mount = effect},
  };
  const request = (path, options) => {
    const gate = Promise.withResolvers();
    calls.push({path, ...options, ...gate});
    return gate.promise;
  };
  const lib = {}, modules = {'./model': model, './probe': probe, react, '@/lib/api': {request}, '@/lib/state':{useText:()=>ru}};
  new Function('require','exports','window',hook)(k=>modules[k], lib, {scrollTo(){}});
  function state(){ i=0; return lib.useEditor('p') }
  state();
  cleanup = mount();
  const ui = {
    state, calls, cleanup, last:()=>calls.at(-1),
    async answer(reply, call=ui.last()) {
      if(reply instanceof Error) call.reject(reply); else call.resolve(reply);
      await tick();
    },
    edit(domain='domain:edited.org') {
      state().edit({fields:{...state().draft.fields,domains:domain}});
    },
    async preview(publish=false, extra={}) {
      state().preview(publish);
      const b=ui.last().body;
      await ui.answer(snapshot({version:b.version,routing:undefined,settings:b.settings,profile:b.profile, ...extra}));
    }
  };
  await ui.answer(first);
  return ui;
}

test('Core version 0 is valid, while foreign and incomplete snapshots never enable editing', async () => {
  const ui=await screen(snapshot({version:0,templates:undefined}));
  assert.equal(ui.state().editable,true);
  ui.state().preview();
  assert.equal(ui.last().body.version,0);
  for (const bad of [null, {}, snapshot({project_id:'other'}),snapshot({version:undefined}),
    snapshot({settings: {routes:{}}}),snapshot({routing:{allowed:true,connections:[null]}}),
    snapshot({delivery:{clients:{}}}),snapshot({clients:{...clients,options:null}})]) {
    const u = await screen(bad);
    assert.ok(u.state().error);
    assert.equal(u.state().data,undefined);
    u.state().load();
    await u.answer(snapshot());
    assert.equal(u.state().data.project_id,'p');
  }
});
test('all required rights are checked before any mutation or preview', async () => {
  for (const flags of [{assign:false},{manage:false},{routing:undefined},{routing:{allowed:false,connections:[]}}]) {
    const ui=await screen(snapshot(flags));
    ui.edit();
    ui.state().preview();
    ui.state().check('');
    ui.state().act('publish');
    assert.equal(ui.calls.length,1);
    assert.equal(ui.state().dirty,false);
  }
});
test('dirty tracks reversions across all tabs and excludes ordering of app selections and release timestamps', () => {
  const data=snapshot({delivery,catalog:release()});
  data.settings.tag=data.catalog.tag;
  const draft=model.draftFrom(data);
  assert.equal(model.changed(data,draft),false);
  for (const change of [{manual:false},{geo:true},{torrent:true},{dns:{...draft.dns,proxy_dns:'google'}},
    {profile:{...draft.profile,name:'New'}}, {delivery:{...delivery,auto:false}},
    {groups:[{action:'proxy',selector:'geosite:ru'}]},
    {release:{...release(),ip:{...release().ip,sha256:'c'.repeat(64)}}}])
    assert.equal(model.changed(data,{...draft,...change}),true);
  const updated={...draft,release:{...release(),verified:'2026-03-01'},delivery:{...draft.delivery,clients:['xray','happ']}};
  assert.equal(model.changed(data,updated),false);
  assert.equal(model.payload(data,updated).delivery,undefined);
  assert.equal(model.payload(data,updated,true).save_only,true);
});
test('invalid drafts never reach preview, including dormant rules and groups', async () => {
  const ui=await screen(snapshot({delivery}));
  const d=ui.state().draft;
  for (const [tab,edit] of [
    ['geo',{geo:true}],['geo',{geo:true,release:release()}],
    ['geo',{groups:[{action:'proxy',selector:'geoip:ru'}],release:release()}],
    ['subscriptions',{profile:{...d.profile,name:'   '}}],
    ['subscriptions',{delivery:{...delivery,clients:[]}}],
    ['manual',{dns:{...d.dns,proxy_dns:'google'}}],
    ['manual',{manual:false,fields:{...d.fields,ips:'geoip:de'}}],
    ['manual',{fields:{...d.fields,domains:'x'.repeat(271)}}],
    ['manual',{fields:{...d.fields,domains:Array.from({length:193},(_,i)=>'d'+i).join('\n')}}],
  ]) {
    ui.state().edit({...d,...edit});
    assert.equal(ui.state().invalid.tab,tab);
    ui.state().preview();
    ui.state().act('publish');
  }
  assert.equal(ui.calls.length,1);
});
test('release checks require the requested version, two verified files and all selected groups',async ()=>{
  const ui=await screen();
  ui.state().check('wrong');
  assert.equal(ui.calls.length,1);
  for(const reply of [release(),{...release(),tag:'202612020100',site:{...release().site,sha256:''}}]){
    ui.state().check('202612020100');
    await ui.answer(reply);
    assert.equal(ui.state().dirty,false);
    assert.ok(ui.state().error);
  }
  ui.state().check('');
  await ui.answer(release());
  ui.state().edit({geo:true,groups:[{action:'direct',selector:'geosite:ru'}]});
  ui.state().check('');
  await ui.answer({...release(),site:{...release().site,codes:['de']}});
  assert.match(ui.state().error,/geosite:ru/);
  ui.state().preview();
  const sent=ui.last().body;
  assert.equal(sent.site_hash,'a'.repeat(64));
  assert.equal(sent.ip_hash,'b'.repeat(64));
  assert.equal(sent.settings.tag,release().tag);
});
test('confirmation saves only the reviewed payload and excludes duplicate sends', async () => {
  const ui=await screen();
  ui.edit();
  assert.equal(ui.state().dirty,true);
  ui.edit('domain:example.org');
  assert.equal(ui.state().dirty,false);
  ui.edit('EXAMPLE.com\nexample.com');
  await ui.preview();
  const body=ui.last().body;
  assert.deepEqual(body.settings.routes.domains,['example.com']);
  ui.edit('other.org');
  ui.state().confirm();
  ui.state().confirm();
  assert.equal(ui.state().writing,true);
  assert.equal(ui.last().body,body);
  assert.equal(ui.last().method,'PUT');
  assert.equal(ui.calls.length,3);
  assert.ok(ui.calls.every(c=> c.signal instanceof AbortSignal && c.project==='p'));
  await ui.answer(snapshot({version:4,settings:body.settings}));
  assert.equal(ui.state().dirty,false);
  assert.equal(ui.state().data.version,4);
  assert.equal(ui.state().writing,false);
});
test('409 keeps the local draft intact until the user expressly accepts the changed version', async ()=>{
  const ui=await screen();
  ui.edit();
  ui.state().preview();
  await ui.answer(fail(409));
  assert.equal(ui.state().blocked,true);
  assert.equal(ui.state().dirty,true);
  ui.state().preview();
  assert.equal(ui.calls.length,2);
  ui.state().load();
  await ui.answer(snapshot({version:4}));
  assert.equal(ui.state().newer.version,4);
  ui.state().ask('discard');
  ui.state().close();
  assert.equal(ui.state().draft.fields.domains,'domain:edited.org');
  ui.state().ask('discard');
  ui.state().confirm();
  assert.equal(ui.state().data.version,4);
  assert.equal(ui.state().dirty,false);
  assert.equal(ui.state().blocked,false);
});
test('unknown save outcome requires rereading, and a failed reread does not re-enable writes', async ()=>{
  for(const reply of [fail(0),fail(502),fail(408),{},snapshot({version:4,project_id:'other'}),snapshot()]) {
    const ui=await screen();
    ui.edit();
    await ui.preview();
    ui.state().confirm();
    await ui.answer(reply);
    ui.state().load();
    await ui.answer(fail(503));
    assert.equal(ui.state().blocked,true);
    assert.doesNotMatch(ui.state().error,/private-error/);
    ui.state().load();
    await ui.answer(snapshot());
    assert.equal(ui.state().blocked,false);
    assert.equal(ui.state().draft.fields.domains,'domain:edited.org');
    assert.equal(ui.calls.filter(c=>c.method==='PUT').length,1);
  }
});
test('failed or incomplete previews cannot be confirmed, and late responses cannot reach a new project',async()=>{
  for (const response of [fail(503), snapshot({project_id:'other'}),snapshot({templates:undefined}),snapshot({version:4})]){
    const ui=await screen();
    ui.edit();
    ui.state().preview();
    await ui.answer(response);
    assert.equal(ui.state().dirty,true);
    ui.state().confirm();
    assert.equal(ui.calls.length,2);
  }
  const ui=await screen();
  ui.state().preview();
  ui.cleanup();
  await ui.answer(snapshot());
  assert.equal(ui.last().signal.aborted,true);
  assert.equal(ui.state().review,undefined);
});
test('permission loss clears data, draft and dialogs immediately',async()=>{
  const ui=await screen();
  ui.edit();
  await ui.preview();
  ui.state().confirm();
  await ui.answer(fail(403));
  const result=ui.state();
  assert.ok(result.denied);
  for (const k of ['draft','review','data','newer']) assert.equal(result[k],undefined);
  assert.equal(result.dirty,false);
});
test('publishing uses the confirmed version and verifies the result by reading the project',async()=>{
  const ui=await screen();
  await ui.preview(true);
  assert.equal(ui.last().body.delivery.connection,'rw');
  assert.equal(ui.last().body.save_only,true);
  ui.state().confirm();
  await ui.answer(snapshot({version:4,delivery}));
  assert.equal(ui.last().path,'geo-assets/direct/clients');
  assert.deepEqual(JSON.parse(JSON.stringify(ui.last().body)),{action:'publish',version:4});
  await ui.answer({project_id:'p'});
  assert.equal(ui.last().method,'GET');
  await ui.answer(snapshot({version:4,clients}));
  assert.equal(ui.state().data.clients.current,true);
  assert.equal(ui.state().writing,false);
});
test('a failed template check never starts publishing; a lost publication response never repeats the PUT',async()=>{
  const ui=await screen();
  await ui.preview(true);
  ui.state().confirm();
  await ui.answer(snapshot({version:4,templates:{total:1,changed:1,current:false}}));
  assert.equal(ui.calls.length,3);
  await ui.preview(true);
  ui.state().confirm();
  await ui.answer(snapshot({version:5}));
  await ui.answer(fail(504));
  assert.equal(ui.state().blocked,true);
  assert.equal(ui.state().data.version,5);
  ui.state().act('publish');
  assert.equal(ui.calls.length,6);
});
test('existing subscriptions can only be changed using their current link after confirmation',async()=>{
  const ui=await screen(snapshot({clients}));
  ui.edit();
  ui.state().act('pause');
  assert.equal(ui.state().question,undefined);
  ui.state().ask('discard');
  ui.state().confirm();
  ui.state().act('pause');
  assert.equal(ui.calls.length,1);
  ui.state().confirm();
  assert.deepEqual(ui.last().body,{action:'pause',version:3,link:clients.link});
  await ui.answer({project_id:'p'});
  await ui.answer(snapshot({clients:{...clients,options:{...delivery,auto:false}}}));
  assert.equal(ui.state().data.clients.options.auto,false);
});
test('a changed standalone Happ rule cannot be silently rolled back',async()=>{
  const ui=await screen(snapshot({routing:{...snapshot().routing,connection:'rw',link:'old'}}));
  ui.state().act('legacy');
  ui.state().confirm();
  await ui.answer({project_id:'p',routing:{link:'different'},revision:'r'});
  assert.equal(ui.calls.length,2);
  assert.equal(ui.state().blocked,true);
});

function verified() {
  const xmux = {source:'extra', defaults:false, values:{ hKeepAlivePeriod:30, hMaxReusableSecs:'180-300' }};
  const one = {index:1,network:'xhttp',security:'reality',mode:'auto',effective:'stream-one',xmux};
  const profile = {index:1,expected:2,routes:[one,{...one,index:3}]};
  return {project_id:'p',version:3,probe:{http:200,matched:true,delivery:{
    checked:2,matched:2,legacy:0,profiles:[profile],
  }}};
}

test('published Xray verification locks the editor, is read only and never sends a URL or device ID', async()=>{
  const ui=await screen(snapshot({clients}));
  const q={username:'test_user',app:'happ',os:'android'};
  const run=ui.state().verify(q);
  const c=ui.last();
  assert.equal(c.path,'geo-assets/direct/clients');
  assert.equal(c.method,'POST');
  assert.equal(c.project,'p');
  assert.deepEqual(c.body,{...q,action:'verify',version:3,link:clients.link});
  assert.equal(ui.state().disabled,true);
  assert.equal(ui.state().writing,false);
  ui.state().act('sync');
  ui.state().verify(q);
  assert.equal(ui.last(),c);
  await ui.answer(verified());await run;
  assert.equal(ui.state().probe.matched,true);
  assert.equal(ui.state().disabled,false);
  ui.edit();
  assert.equal(ui.state().probe,undefined);
  ui.state().verify(q);
  assert.equal(ui.last(),c);
});

test('rejects stale, foreign and inconsistent verification responses, no success on older Core', async()=>{
  const wrong=verified();wrong.probe.delivery.matched=0;
  const old=verified();delete old.probe.delivery;
  for(const reply of [old,wrong, {...verified(),version:4},{...verified(),project_id:'other'},fail(409)]){
    const ui=await screen(snapshot({clients}));
    ui.state().verify({username:'test',app:'xray',os:'android'});
    await ui.answer(reply);
    assert.ok(ui.state().error);
    assert.equal(ui.state().probe,undefined);
    assert.ok(!ui.state().error.includes('private'));
  }
  const ui=await screen(snapshot({clients}));
  ui.state().verify({username:'test',app:'xray',os:'android'});
  ui.cleanup();
  await ui.answer(verified());
  assert.equal(ui.state().probe,undefined);
});

test('only eligible published clients and test logins can be checked',()=>{
  const s=snapshot({clients});
  const q={username:'test_user',app:'happ',os:'android'};
  for(const username of ['https://test.invalid/token','.', '..', 'a'.repeat(65)]){
    assert.equal(probe.validQuery(s,{...q,username}),false);
  }
  assert.equal(probe.validQuery(s,{...q,os:'__proto__'}),false);
  assert.equal(probe.validQuery(s,{...q,app:'xray',os:'ios'}),false);
  assert.deepEqual(probe.verifyApps(s),['happ','xray']);
  for(const options of [{current:false},{pending:true},{options:{...delivery,detect:false}}]){
    assert.deepEqual(probe.verifyApps({...s,clients:{...clients,...options}}),[]);
  }
  assert.deepEqual(probe.verifyApps({...s,clients:{...clients,tag:'202612010100'}}),['xray']);
});

test('the compatibility check needs a complete matched response with legacy destinations',()=>{
  const {probe:v}=verified();
  v.delivery.flat_copy=true;
  assert.equal(probe.validProbe(v),false);
  v.delivery.legacy=1;
  v.delivery.profiles[0].routes[0].legacy=true;
  assert.ok(probe.validProbe(v));
  v.delivery.flat_copy=false;
  assert.ok(probe.validProbe(v));
  v.delivery.flat_copy='untrusted';
  assert.equal(probe.validProbe(v),false);
  v.delivery.flat_copy=true;
  v.delivery.profiles[0].issues=['routing'];
  v.matched=false;
  assert.equal(probe.validProbe(v),false);
});

test('groups equal XMUX paths but preserves differences, source and shadowed settings',()=>{
  const {probe:v}=verified();
  const routes=v.delivery.profiles[0].routes;
  assert.ok(probe.validProbe(v));
  assert.deepEqual(probe.pathGroups(routes).map(g=>g.positions),[[1,3]]);
  routes[1].xmux={source:'extra',defaults:true,values:{},shadowed:true};
  routes[1].differences=['xmux'];
  v.matched=false;
  v.delivery.matched=1;
  assert.ok(probe.validProbe(v));
  assert.deepEqual(probe.pathGroups(routes).map(g=>g.positions),[[1],[3]]);
  routes[1].xmux.values.hMaxReusableSecs='private-value';
  assert.equal(probe.validProbe(v),false);
  routes[1].xmux.values.hMaxReusableSecs='200-300';
  routes[1].index=1;
  assert.equal(probe.validProbe(v),false);
  assert.ok(probe.validProbe({http:200,matched:false,delivery:{checked:0,matched:0,legacy:0,profiles:null,issue:'account'}}));
});

test('delivery formatting keeps nonadjacent positions separate and never invents HTTP status',()=>{
  assert.equal(probe.positionRanges([1,2,3,7,9,10,14]),'1–3, 7, 9–10, 14');
  assert.equal(probe.positionRanges(Array.from({length:24},(_,i)=>i+1)),'1–24');
  const inactive={http:0,matched:false,delivery:{checked:0,matched:0,legacy:0,profiles:null,issue:'account'}};
  assert.ok(probe.validProbe(inactive));
  assert.equal(probe.validProbe({...inactive,matched:true}),false);
  assert.equal(probe.validProbe({...inactive,http:99}),false);
  assert.equal(probe.validProbe({...inactive,delivery:{...inactive.delivery,issue:'format'}}),false);
});

test('shared dependencies refer only to other profiles in the same response',()=>{
  const {probe:v}=verified(), d=v.delivery, row=d.profiles[0];
  row.shared_target=true;
  row.shared_with=[2];
  assert.equal(probe.validProbe(v),false);
  d.profiles.push({...row,index:2,shared_with:[1]});
  d.checked=d.matched=4;
  assert.ok(probe.validProbe(v));
  for (const value of [[1], [2,2], [-3], ['external.example'], null, 2]) {
    row.shared_with=value;
    assert.equal(probe.validProbe(v),false);
  }
});
