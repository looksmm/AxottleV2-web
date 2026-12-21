'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { pollVisible } = require('../components/new/operations/poll.cjs');

const start = 1766160000;
const counters = {
  requests: 120,
  limited: 12,
  denied: 3,
  not_found: 8,
  errors: 2,
  too_large: 1,
  received_bytes: 1048576,
  sent_bytes: 256,
};
function report(at = start) {
  return {
    at,
    since: start - 1800,
    active: 13,
    peak_rps: 20,
    protection_paused: false,
    partial: false,
    signals: ['limited'],
    last_minute: { ...counters },
    trend: Array.from({ length: 15 }, (_, i) => ({
      ...counters,
      at: at - (at % 60) - (14 - i) * 60,
      requests: 100 + i,
      limited: i,
    })),
    groups: ['login', 'api', 'web', 'health', 'monitor', 'services'].map((name) => ({
      ...counters,
      name,
      active: 2,
      max_active: 10,
      burst: 10,
      per_second: name === 'services' ? 0 : 1,
    })),
    sources: [{ ...counters, id: '012345abcdef' }],
  };
}

class APIError extends Error {
  constructor(status) {
    super();
    this.status = status;
  }
}
const js = ts.transpileModule(
  fs.readFileSync(require.resolve('../components/new/operations/traffic.tsx'), 'utf8'),
  {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  },
).outputText;

// Exercise the actual poller and component with a manual clock and deferred owner requests.
function screen(lang = 'ru') {
  const calls = [],
    page = new EventTarget(),
    timers = new Map(),
    hooks = [],
    effects = new Map();
  let time = start * 1000,
    tree,
    index;
  class Clock extends Date {
    static now() {
      return time;
    }
  }
  const clock = {
    setTimeout(fn, delay) {
      timers.set(fn, time + delay);
      return fn;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };
  const react = {
    useRef(initial) {
      return (hooks[index++] ??= { current: initial });
    },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = initial;
      return [
        hooks[i],
        (next) => {
          hooks[i] = typeof next === 'function' ? next(hooks[i]) : next;
        },
      ];
    },
    useEffect(effect, deps) {
      const i = index++;
      const last = effects.get(i);
      if (last && deps.every((v, j) => v === last.deps[j])) return;
      last?.stop?.();
      effects.set(i, { deps, stop: effect() });
    },
  };
  const modules = {
    react,
    'react/jsx-runtime': require('react/jsx-runtime'),
    'lucide-react': { RefreshCw: 'svg' },
    '@/lib/state': { useText: () => (ru, en) => (lang === 'ru' ? ru : en) },
    '@/lib/api': {
      APIError,
      request(path, options) {
        assert.equal(path, 'panel/traffic');
        assert.equal(options.project, '');
        const { promise, resolve, reject } = Promise.withResolvers();
        calls.push({ ...options, resolve, reject });
        return promise;
      },
    },
    './poll.cjs': { pollVisible: (fn, delay) => pollVisible(fn, delay, page, clock) },
    '../button': { Button: 'button' },
    '../card': { Card: 'section' },
    './traffic.module.css': { default: new Proxy({}, { get: (_, k) => k }) },
  };
  const exports = {};
  new Function('require', 'exports', 'Date', 'document', 'setTimeout', 'clearTimeout', js)(
    (k) => modules[k],
    exports,
    Clock,
    page,
    clock.setTimeout,
    clock.clearTimeout,
  );
  function visit(el) {
    if (el == null || typeof el === 'boolean') return [];
    if (Array.isArray(el)) return el.flatMap(visit);
    if (!el.props) return [{ text: String(el) }];
    if (typeof el.type === 'function') return visit(el.type(el.props));
    const nodes = visit(el.props.children);
    return [
      {
        ...el,
        text: nodes
          .filter((n) => !n.props)
          .map((n) => n.text)
          .join(''),
      },
      ...nodes,
    ];
  }
  function render() {
    index = 0;
    tree = visit(exports.PanelTraffic());
  }
  const all = (type) => tree.filter((v) => v.type === type);
  const attr = (name) => tree.find((v) => v.props?.[name] != null)?.props[name];
  render();
  return {
    calls,
    all,
    render,
    attr,
    text: () => tree[0].text,
    state: () => attr('data-traffic-state'),
    group: (name) => tree.find((v) => v.props?.['data-traffic-group'] === name)?.text,
    images: () => tree.filter((v) => v.props?.role === 'img'),
    refresh() {
      all('button')[0].props.onClick();
      render();
    },
    visible(value) {
      page.hidden = !value;
      page.dispatchEvent(new Event('visibilitychange'));
      render();
    },
    advance(seconds, frozen = false) {
      time += seconds * 1000;
      if (frozen) return;
      for (const [fn, due] of [...timers]) {
        if (time >= due && timers.delete(fn)) fn();
      }
      render();
    },
    stop() {
      for (const effect of effects.values()) effect.stop?.();
      assert.equal(timers.size, 0);
    },
    async answer(data, call = calls.at(-1)) {
      if (data instanceof Error) call.reject(data);
      else call.resolve(data);
      await new Promise(setImmediate);
      render();
    },
  };
}

for (const lang of ['ru', 'en']) {
  const ru = lang === 'ru';
  test(lang + ' · ответам HTTP соответствуют счётчики и доли, объём и лимиты разделены', async () => {
    const ui = screen(lang);
    assert.equal(ui.state(), 'loading');
    await ui.answer(report());
    assert.equal(ui.state(), 'alert');
    assert.match(ui.text(), ru ? /Стоит проверить активность/ : /Review activity/);
    assert.match(ui.text(), /012345abcdef/);
    assert.match(ui.text(), /1 MiB/);
    assert.match(ui.text(), /256 B/);
    assert.ok(ui.all('dd').some((el) => el.text === '12 10%'));
    assert.equal(ui.images().length, 15);
    assert.match(ui.group('login'), ru ? /1 в секунду, запас 10/ : /1\/s, burst 10/);
    assert.match(ui.group('services'), ru ? /Только наблюдение/ : /Monitor only/);
    assert.deepEqual(
      ui.all('a').map((a) => a.props.href),
      ['/new/security?tab=server'],
    );
    ui.stop();
  });

  test(lang + ' · пауза сохраняет общие лимиты, текущие сигналы и состояние мониторинга', async () => {
    const ui = screen(lang);
    const v = report();
    v.protection_paused = true;
    v.signals.push('partial');
    await ui.answer(v);
    assert.equal(ui.state(), 'paused');
    assert.match(ui.text(), ru ? /Стоит проверить активность/ : /Review activity/);
    assert.match(ui.text(), ru ? /Неполная выборка/ : /Partial sample/);
    const paused = ru ? /Лимит на источник приостановлен/ : /Per-source limit paused/;
    for (const group of ['login', 'api', 'web']) {
      assert.match(ui.group(group), paused);
      assert.match(ui.group(group), ru ? /2 из 10/ : /2 of 10/);
    }
    for (const group of ['health', 'monitor', 'services']) assert.doesNotMatch(ui.group(group), paused);
    assert.equal(ui.all('a')[0].props.href, '/new/settings?tab=general');
    ui.stop();
  });

  test(lang + ' · неполная выборка, тишина и нормальная активность различимы', async () => {
    const ui = screen(lang);
    const v = report();
    v.signals = [];
    v.last_minute.limited = 0;
    await ui.answer(v);
    assert.equal(ui.state(), 'quiet');
    assert.match(ui.text(), ru ? /общего HTTP-трафика/ : /overall HTTP traffic/);
    assert.match(ui.text(), ru ? /Предупреждения о входах/ : /Sign-in alerts/);
    assert.equal(ui.all('a')[0].props.href, '/new/security?tab=server');
    ui.advance(10);
    await ui.answer({ ...v, partial: true });
    assert.equal(ui.state(), 'partial');
    assert.doesNotMatch(ui.text(), ru ? /Стоит проверить активность/ : /Review activity/);
    ui.advance(10);
    const zero = Object.fromEntries(Object.keys(counters).map((k) => [k, 0]));
    await ui.answer({ ...v, last_minute: zero, peak_rps: 0, sources: [] });
    assert.equal(ui.state(), 'empty');
    assert.doesNotMatch(ui.text(), /NaN|Infinity|undefined/);
    ui.stop();
  });
}

test('повторный ответ со старым временем не продлевает срок замера', async () => {
  const ui = screen();
  await ui.answer(report());
  for (const age of [10, 20, 30]) {
    ui.advance(10);
    await ui.answer(report());
    assert.equal(ui.state(), age < 30 ? 'alert' : 'stale');
  }
  assert.equal(ui.images().length, 0);
  assert.doesNotMatch(ui.text(), /012345abcdef/);
  ui.refresh();
  await ui.answer(report(start + 40));
  assert.equal(ui.state(), 'alert');
  ui.refresh();
  await ui.answer(report(start + 120));
  assert.equal(ui.state(), 'stale');
  assert.match(ui.text(), /опережает/);
  ui.stop();
});

test('если Core опережал часы, замер всё равно устаревает через 30 с после его метки', async () => {
  const ui = screen();
  const sample = { ...report(start + 35), signals: [] };
  await ui.answer(sample);
  assert.equal(ui.state(), 'stale');
  for (let i = 0; i < 6; i++) {
    ui.advance(10);
    await ui.answer(sample);
  }
  assert.equal(ui.state(), 'quiet');
  ui.advance(6);
  assert.equal(ui.state(), 'stale');
  assert.doesNotMatch(ui.text(), /Пороги оповещения/);
  ui.stop();
});

test('возврат во время медленного GET проверяет срок замера и не дублирует чтение', async () => {
  const ui = screen();
  await ui.answer(report());
  ui.advance(10);
  ui.visible(false);
  ui.advance(25, true);
  ui.visible(true);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.state(), 'stale');
  await ui.answer(report(start + 35));
  assert.equal(ui.state(), 'alert');
  ui.visible(false);
  ui.advance(60);
  assert.equal(ui.calls.length, 2);
  ui.visible(true);
  assert.equal(ui.calls.length, 3);
  assert.equal(ui.state(), 'stale');
  ui.stop();
});

test('при ошибке или отзыве доступа очистить прежние сведения, после повтора показать свежие', async () => {
  const ui = screen();
  await ui.answer(report());
  for (const status of [403, 401, 503]) {
    ui.advance(10);
    await ui.answer(new APIError(status));
    assert.equal(ui.state(), status === 503 ? 'read' : 'access');
    assert.doesNotMatch(ui.text(), /012345abcdef|Стоит проверить активность/);
    ui.refresh();
    await ui.answer(report(start + 30));
    assert.equal(ui.state(), 'alert');
  }
  ui.stop();
});

test('неполный или повреждённый ответ не показывает ложную норму и сырые адреса', async () => {
  for (const change of [
    (v) => {
      v.trend[4].at++;
    },
    (v) => {
      v.sources[0].id = '192.0.2.1';
    },
    (v) => {
      v.last_minute.limited = v.last_minute.requests + 1;
    },
    (v) => {
      v.peak_rps = -1;
    },
    (v) => {
      delete v.protection_paused;
    },
    (v) => {
      v.signals = null;
    },
    (v) => {
      v.last_minute = null;
    },
    (v) => {
      v.groups[0].active = '0';
    },
    (v) => {
      v.since = v.at + 1;
    },
  ]) {
    const ui = screen();
    const v = report();
    change(v);
    await ui.answer(v);
    assert.equal(ui.state(), 'invalid');
    assert.doesNotMatch(ui.text(), /192\.0\.2\.1|Пороги оповещения/);
    ui.stop();
  }
});

test('график отличает минуты до запуска, сохраняет выбор и возвращается к текущей минуте после сдвига', async () => {
  const ui = screen();
  await ui.answer({ ...report(), since: start - 60 });
  assert.equal(ui.images().filter((el) => el.props['data-missing']).length, 13);
  assert.equal(ui.all('option').length, 2);
  ui.all('select')[0].props.onChange({ target: { value: String(start - 60) } });
  ui.render();
  assert.equal(ui.all('select')[0].props.value, start - 60);
  ui.advance(10);
  await ui.answer({ ...report(start + 10), since: start - 60 });
  assert.equal(ui.all('select')[0].props.value, start - 60);
  ui.advance(900);
  await ui.answer({ ...report(start + 910), since: start - 60 });
  assert.equal(ui.all('select')[0].props.value, 0);
  ui.stop();
});

for (const lang of ['ru', 'en']) {
  test(
    lang + ' · the comparison ignores current, overlapping and startup minutes, including zero baselines',
    async () => {
      const ui = screen(lang);
      const v = report();
      v.trend[7].requests = 950;
      v.trend[13].requests = 1300;
      v.trend[14].requests = 980;
      v.groups[2].active = 10;
      await ui.answer(v);
      assert.equal(ui.attr('data-traffic-comparison'), 'ready');
      // [108,109,110,111,112] precedes the rolling window.
      assert.equal(ui.attr('data-traffic-delta'), 10);
      assert.match(ui.group('web'), lang === 'ru' ? /одновременных запросов/ : /Concurrent request limit/);
      ui.refresh();
      await ui.answer({
        ...v,
        trend: v.trend.map((p) => ({ ...p, requests: 0, limited: 0 })),
        partial: true,
      });
      assert.equal(ui.attr('data-traffic-delta'), 120);
      assert.doesNotMatch(ui.text(), /Infinity|NaN/);
      ui.refresh();
      await ui.answer({ ...v, since: start - 12, signals: [] });
      assert.equal(ui.state(), 'warming');
      assert.equal(ui.attr('data-traffic-comparison'), 'warming');
      assert.doesNotMatch(ui.text(), /Пороги оповещения|No alert thresholds/);
      ui.stop();
    },
  );
}
test('a late sample from the same Core cannot replace a fresher warning', async () => {
  const ui = screen();
  await ui.answer(report());
  ui.advance(10);
  await ui.answer({ ...report(start - 2), signals: [] });
  assert.equal(ui.state(), 'invalid');
  assert.doesNotMatch(ui.text(), /Пороги оповещения|012345abcdef/);
  ui.refresh();
  await ui.answer(report(start + 10));
  assert.equal(ui.state(), 'alert');
  ui.stop();
});

test('responses from a previous Core instance and missing or duplicate groups cannot announce a quiet minute', async () => {
  const ui = screen();
  await ui.answer({ ...report(), since: start - 3 });
  ui.advance(10);
  await ui.answer({ ...report(start - 7), signals: [] });
  assert.equal(ui.state(), 'invalid');
  ui.refresh();
  await ui.answer({ ...report(start + 10), since: start + 5, signals: [] });
  assert.equal(ui.state(), 'warming');
  const { groups } = report();
  for (const malformed of [[], groups.slice(1), [...groups, groups[0]]]) {
    ui.refresh();
    await ui.answer({ ...report(start + 10), since: start + 5, groups: malformed });
    assert.equal(ui.state(), 'invalid');
    assert.doesNotMatch(ui.text(), /Пороги оповещения/);
  }
  ui.stop();
});
