const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const ts = require('typescript');
const src = fs.readFileSync(require.resolve('../components/new/editor-host/subscription-asset.ts'), 'utf8');
const code = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const original = 'a'.repeat(64), next = 'b'.repeat(64);
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(current) {
  const events = [], calls = [], browser = new EventTarget(), doc = new EventTarget();
  Object.assign(browser, {setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {}});
  const api = {}, env = {doc, browser, events, calls, current, version: original};
  new Function('exports', 'window', 'document', 'fetch', 'customElements', code)(
    api, browser, doc, async (url, opts) => {
      calls.push({url, opts});
      return {ok: !!env.version, text: () => env.version};
    }, {get: () => env.current});
  env.stop = api.watchSubscriptionEditor(
    v => events.push(api.subscriptionAsset(v)), () => events.push('outdated'), () => events.push('error'));
  return env;
}
test('legacy script URLs are never reused, same revision resumes, later changes do not replace the live editor', async () => {
  const f = fixture();
  await tick();
  assert.equal(f.calls[0].url, '/axottle-assets/subscription-page/revision');
  assert.equal(f.calls[0].opts.cache, 'no-store');
  const path = '/axottle-assets/subscription-page/' + original + '.js';
  assert.deepEqual(f.events, [path]);
  f.current = {assetVersion:original};
  f.version = null;
  f.browser.dispatchEvent(new Event('pageshow'));
  await tick();
  f.doc.hidden = true;
  f.version = next;
  f.doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.deepEqual(f.events, [path]);
  f.doc.hidden = false;
  f.doc.dispatchEvent(new Event('visibilitychange'));
  f.browser.dispatchEvent(new Event('pageshow'));
  await tick();
  assert.deepEqual(f.events, [path, 'outdated']);
  assert.equal(f.calls.length, 3);
  f.stop();
});
test('existing versionless and stale elements require an explicit reload', async () => {
  for (const current of [{}, {assetVersion:next}]) {
    const f = fixture(current);
    await tick();
    assert.deepEqual(f.events, ['outdated']);
    f.stop();
  }
});
test('malformed, unavailable and aborted revision checks cannot inject scripts', async () => {
  for (const v of ['../other', '<html>', null, original+'x']) {
    const f = fixture();
    f.version = v;
    await tick();
    assert.deepEqual(f.events, ['error']);
    f.stop();
  }
  const f = fixture();
  f.stop();
  await tick();
  assert.ok(f.calls[0].opts.signal.aborted);
  assert.deepEqual(f.events, []);
});
