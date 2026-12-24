const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const ts = require("typescript");

function source(file, append = "") {
  const source =
    fs.readFileSync(require.resolve("../app/new/franchises/" + file), "utf8") +
    append;
  return ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}
const modelText = source("model.ts"),
  workspaceText = source("workspace.ts"),
  pageText = source("page.tsx", "\nexport {Workspace};");
const model = {};
new Function("exports", modelText)(model);
const commerce = {};
new Function("exports", source("commerce.ts"))(commerce);
const w = {};
new Function("exports", "require", workspaceText)(w, (key) =>
  key === "./model" ? model : key === "./commerce" ? commerce : {},
);
const { FranchiseError, fresh } = model;
const ru = (ru, en) => ru;
const defaults = {
  Plans: [],
  Trial: model.plan(true),
  Cabinet: { Packs: [], Methods: {} },
  About: { Buttons: [] },
  Help: { Buttons: [] },
};
const item = (changes = {}) => ({
  ID: "studio",
  Revision: 2,
  Published: 1,
  HasToken: true,
  Username: "studio_bot",
  Running: true,
  Last: null,
  Draft: { ...fresh(), Name: "Studio", Connection: "server", External: "shop" },
  ...changes,
});
const list = (items = [item()]) => ({
  items,
  canBill: true,
  defaults,
  nodes: [{ ID: "n", Name: "Node", Ready: true, Bots: true }],
  connections: [{ id: "server", name: "RW" }],
  icons: {},
  zones: {},
});
const summary = {
  ID: "studio",
  Clients: 4,
  NewClients: 3,
  FirstOrders: 2,
  Active: 1,
  RUB: 2000,
  XTR: 0,
  Balances: null,
};
const tick = () => new Promise(setImmediate);

test("directory overview is complete, unique and scoped before any amounts can be presented", () => {
  const data = list([item(), item({ ID: "second" })]);
  const a = { ...summary, Pending: 2 },
    b = { ...summary, ID: "second", Pending: 0 };
  assert.equal(
    w.readOverview({ summaries: [b, a] }, data).get("studio").Pending,
    2,
  );
  for (const summaries of [
    [a],
    [a, a],
    [b, { ...a, ID: "wrong" }],
    [a, { ...b, RUB: "bad" }],
    [a, { ...b, Pending: -2 }],
    [b, { ...a, Balances: [{}] }],
  ]) {
    assert.throws(() => w.readOverview({ summaries }, data), FranchiseError);
  }
  assert.throws(
    () =>
      w.readSummary(
        { summary: { ...summary, Merchants: null, Payouts: [] } },
        "second",
      ),
    FranchiseError,
  );
});

test("invalid balances and returns do not become payout or refund limits", () => {
  const balance = {
    Beneficiary: "123",
    Currency: "RUB",
    Earned: 20,
    Reserved: 0,
    Waiting: 0,
    Paid: 40,
    Available: -20,
  };
  const read = (patch, Payouts = null) =>
    w.readSummary(
      {
        summary: {
          ...summary,
          Merchants: null,
          Payouts,
          Balances: [{ ...balance, ...patch }],
        },
      },
      summary.ID,
    );
  assert.equal(read({}).Balances[0].Available, -20);
  for (const patch of [
    { Beneficiary: "0" },
    { Beneficiary: "bad" },
    { Currency: "EUR" },
    { Reserved: -1 },
    { Waiting: undefined },
    { Earned: 1.5 },
    { Available: 100000 },
    { Paid: NaN },
  ])
    assert.throws(() => read(patch), FranchiseError);
  assert.throws(
    () =>
      read({}, [{ ID: "p1", Currency: "RUB", State: "reserved", Amount: 10 }]),
    FranchiseError,
  );
  const order = (patch) =>
    w.readReport({
      report: {
        Days: null,
        Orders: [
          {
            ID: "o",
            Status: "delivered",
            Currency: "RUB",
            Amount: 100,
            Returned: 0,
            ...patch,
          },
        ],
      },
    });
  for (const patch of [
    { Currency: "EUR" },
    { Returned: -1 },
    { Returned: 101 },
    { Amount: undefined },
  ])
    assert.throws(() => order(patch), FranchiseError);
  assert.equal(order({ Currency: "TRIAL", Amount: 0 }).Orders[0].Amount, 0);
  assert.equal(order({ Returned: 100 }).Orders[0].Returned, 100);
});

test("incomplete or foreign service replies cannot replace the local configuration", () => {
  for (const x of [
    item({ Project: "foreign" }),
    item({ Revision: 0 }),
    item({ Published: 5 }),
    item({ Draft: null }),
    item({ Running: undefined }),
  ])
    assert.throws(() => w.readList(list([x]), "p"));
  assert.throws(() => w.readList(list([item(), item()]), "p"));
  assert.equal(
    w.readList(
      list([
        item({
          Draft: {
            Name: "Legacy",
            Plans: null,
            Business: { Rate: 0, Hold: 0, MaxDiscount: 0 },
          },
        }),
      ]),
      "p",
    ).items[0].Draft.Business.MaxDiscount,
    0,
  );
  assert.throws(() => w.readReport({ report: { Days: [{}], Orders: null } }));
  assert.deepEqual(
    w.readReport({ report: { Days: null, Orders: null, History: null } })
      .History,
    [],
  );
  assert.deepEqual(
    w.readCatalog({ catalog: { Internal: null, External: [] } }).Internal,
    [],
  );
});

test("navigation restores the chosen tab, drops missing or forbidden targets and preserves unrelated query/hash", () => {
  const href = "https://panel.test/new/franchises?other=1#area";
  for (let i = 0; i < w.sections.length; i++) {
    const url = new URL(w.workspaceURL(href, "studio", i));
    assert.equal(w.selection(list(), url.search).tab, i);
    assert.equal(w.workspaceURL(url.href, undefined, 0), href);
  }
  const q = "?franchise=studio&section=payouts";
  assert.deepEqual(w.selection(list([]), q), { x: undefined, tab: 0 });
  assert.equal(w.selection({ ...list(), canBill: false }, q).tab, 0);
  assert.equal(w.selection(list(), "?franchise=studio&section=other").tab, 0);
});

test("agent freshness uses the received time and does not mislabel future, invalid or old measurements", () => {
  const now = Date.parse("2026-03-03T03:03:00Z");
  const check = (patch, status) =>
    assert.equal(w.botState(item(patch), now), status);
  check({ Last: new Date(now - 74999).toISOString() }, "online");
  for (const time of [
    new Date(now - 75000).toISOString(),
    new Date(now + 9999).toISOString(),
    "invalid",
  ])
    check({ Last: time }, "stale");
  check({}, "waiting");
  check({ Fault: "fault" }, "fault");
  check({ Running: false }, "paused");
  check({ Deleting: true }, "deleting");
  check({ Running: false, Published: 0 }, "draft");
});
test("a trial can be offered without a paid plan or custom domain", () => {
  const config = {
    ...fresh(),
    Trial: { ...model.plan(true), Squads: ["basic"] },
    Node: "n",
  };
  const steps = w.readySteps(list(), item(), config, undefined, ru);
  assert.equal(steps.find((x) => x.tab === 1).ok, true);
  assert.ok(!steps.some((x) => x.tab === 4 || x.tab === 2));
  config.Plans = [{ ...config.Trial, Kopecks: 10000, Squads: [] }];
  const paid = w.readySteps(list(), item(), config, undefined, ru);
  assert.ok(!paid.find((x) => x.tab === 1).ok);
  assert.ok(paid.some((x) => x.tab === 4));
});
test("bind confirms the same revision, publication and pause require the next revision and matching state", () => {
  assert.equal(
    w.checkReply("bind", item({ Bound: true }), "p", item()).Revision,
    2,
  );
  assert.throws(() =>
    w.checkReply("publish", item({ Revision: 3 }), "p", item()),
  );
  assert.throws(() =>
    w.checkReply("pause", item({ Revision: 3 }), "p", item()),
  );
  assert.throws(() =>
    w.checkReply("save", item({ Revision: 3, ID: "other" }), "p", item()),
  );
  assert.equal(
    w.checkReply("publish", item({ Revision: 3, Published: 3 }), "p", item())
      .Published,
    3,
  );
  assert.throws(() => w.deletionPlan({ Name: "Studio", Digest: "" }, item()));
});

test("requests enforce the selected project, abort, and do not echo private gateway messages", async () => {
  const calls = [];
  let reply = { project: "p", accepted: true },
    status = 200;
  const local = {};
  new Function("exports", "fetch", modelText)(local, async (path, options) => {
    calls.push({ path, ...options });
    return { ok: status === 200, status, json: async () => reply };
  });
  await local.api("p", "save", { ID: "studio", Project: "other" });
  assert.equal(JSON.parse(calls[0].body).Project, "p");
  assert.equal(calls[0].headers["X-Axottle-Project"], "p");
  assert.ok(calls[0].signal instanceof AbortSignal);
  reply = { project: "other" };
  await assert.rejects(local.api("p", ""), (e) => e.status === 0);
  reply = { project: "p", canBill: false };
  await assert.rejects(local.api("p", "overview"), (e) => local.lostAccess(e));
  reply = { error: "Secret fixture. Токен private-1234" };
  status = 422;
  await assert.rejects(
    local.api("p", "save", {}),
    (e) =>
      e.status === 422 &&
      !JSON.stringify(e).includes("private-1234") &&
      !e.message.includes("private-1234"),
  );
  reply = { error: "Хранилище франшиз недоступно." };
  await assert.rejects(local.api("p", "reserve", {}), (e) => e.status === 0);
  status = 403;
  await assert.rejects(local.api("p", "reserve", {}), (e) =>
    local.lostAccess(e),
  );
  const c = new AbortController();
  c.abort();
  await assert.rejects(
    local.api("p", "", undefined, c.signal),
    (e) => e.name === "AbortError",
  );
  assert.equal(calls.length, 6);
});

// Exercise the actual editor state machine with delayed replies. No external
// services, persisted credentials, timers or browser globals are required.
function screen(
  search = "?franchise=studio&section=overview",
  canViewDelivery = false,
  canAddDomain = false,
) {
  const slots = [],
    calls = [],
    events = [],
    hooks = [],
    pending = [],
    uploads = [];
  const noop = () => {};
  let i,
    view,
    answer = true;
  const hook = {
    useState(init) {
      const index = i++;
      if (!(index in slots))
        slots[index] = typeof init === "function" ? init() : init;
      return [
        slots[index],
        (value) => {
          slots[index] =
            typeof value === "function" ? value(slots[index]) : value;
        },
      ];
    },
    useRef(initial) {
      return (slots[i++] ??= { current: initial });
    },
    useCallback(callback, deps) {
      const n = i++;
      if (!slots[n] || deps.some((d, j) => !Object.is(d, slots[n].deps[j])))
        slots[n] = { callback, deps };
      return slots[n].callback;
    },
    useEffect(cb, deps) {
      const n = i++;
      if (!hooks[n] || deps.some((d, j) => !Object.is(d, hooks[n].deps[j]))) {
        pending.push(() => {
          hooks[n]?.off?.();
          hooks[n] = { deps, off: cb() };
        });
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const location = new URL("https://panel.test/new/franchises" + search),
    history = {
      replaceState(_, __, url) {
        location.href = url;
      },
    };
  const timers = new Map();
  const onTimeout = (fn, delay) => {
    timers.set(fn, delay);
    return fn;
  };
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = Object.assign(new EventTarget(), { scrollTo: noop });
  const objects = {
    react: hook,
    "@/lib/api": {
      readResource(path, { project, signal }) {
        const gate = Promise.withResolvers();
        calls.push({ pid: project, path, signal, ...gate });
        return gate.promise;
      },
    },
    "./commerce": commerce,
    "./model": {
      ...model,
      api: (pid, path, body, signal) => {
        const gate = Promise.withResolvers();
        calls.push({ pid, path, body, signal, ...gate });
        return gate.promise;
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "./artwork": {
      artDraft: () => ({ changed: false, selected: {} }),
      materializeArt: async (d, art) => {
        if (art.changed) uploads.push([d.Domain, art.selected]);
        return d;
      },
    },
    "@/lib/state": { useText: () => ru },
  };
  const requireMod = (k) =>
    objects[k] ?? new Proxy({}, { get: (_, key) => String(key) });
  function compile(text) {
    const out = {};
    new Function(
      "exports",
      "require",
      "location",
      "history",
      "document",
      "window",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "confirm",
      text,
    )(
      out,
      requireMod,
      location,
      history,
      doc,
      win,
      onTimeout,
      (f) => timers.delete(f),
      noop,
      noop,
      (msg) => {
        events.push(msg);
        return answer;
      },
    );
    return out;
  }
  objects["./workspace"] = compile(workspaceText);
  const { Workspace } = compile(pageText);
  function render() {
    i = 0;
    view = Workspace({
      pid: "p",
      project: "Demo",
      canNodes: true,
      canViewDelivery,
      canAddDomain,
    });
    pending.splice(0).forEach((f) => f());
    return view;
  }
  function elements(x) {
    if (Array.isArray(x)) return x.flatMap(elements);
    if (!x?.props) return [];
    return [
      x,
      ...elements(x.props.children),
      ...elements(x.props.actions),
      ...elements(x.props.description),
    ];
  }
  const find = (pred) =>
    elements(view).find((n) => pred(n.props, n.type))?.props;
  const click = (name) => {
    const button = find(
      (p) =>
        p.onClick &&
        (p["aria-label"] === name ||
          p.children === name ||
          (Array.isArray(p.children) && p.children.includes(name))),
    );
    assert.ok(button, "missing " + name);
    if (!button.disabled) void button.onClick();
    render();
  };
  render();
  return {
    calls,
    location,
    events,
    uploads,
    click,
    render,
    find,
    last: () => calls.at(-1),
    ask: (v) => {
      answer = v;
    },
    doc,
    win,
    poll() {
      const [fn] = timers.keys();
      assert.ok(fn);
      timers.delete(fn);
      void fn();
    },
    root: () => find((p) => p["data-franchise-section"]),
    edit(name) {
      find((p) => p.name === "franchiseName").onChange({
        target: { value: name },
      });
      render();
    },
    async reply(data, call = calls.at(-1)) {
      if (data instanceof Error) call.reject(data);
      else call.resolve(data);
      await tick();
      render();
      render();
    },
  };
}
const domainPage = "?franchise=studio&section=domain";
const availablePool = {
  project_id: "p",
  connection_id: "server",
  domains: [
    { domain: "free.test", kind: "free", state: "ready", can_partner: true },
    { domain: "other.test", kind: "partner", state: "ready" },
    { domain: "main.test", kind: "main", state: "ready" },
    {
      domain: "offline.test",
      kind: "free",
      state: "offline",
      can_partner: true,
    },
    { domain: "wrong.test", kind: "free", state: "ready", can_partner: "true" },
  ],
};
const poolSelector = (ui) => ui.find((p) => p.ariaLabel === "Готовый домен");
const franchiseSelector = (ui) => ui.find((p) => p.ariaLabel === "Франшиза");
const manualDomain = (ui) =>
  ui.find((p) => p.placeholder === "sub.example.org");
const domainSettings = (ui) => ui.find((p) => p.href?.includes("pane=agent"));

const partnerItem = (domain, Revision = 2) => {
  const x = item({ Revision, Bound: false });
  x.Draft.PartnerDomain = true;
  x.Draft.Domain = domain;
  return x;
};
const withDNS = (service, Targets, proof = "check-studio") => ({
  ...list([service]),
  edge: { IP: "192.0.2.1", Targets, TXT: { studio: proof } },
});
const dnsField = (ui, value) => ui.find((p) => p.readOnly && p.value === value);
const moveLink = (ui) => ui.find((p) => p.href?.includes("pool_move=1"));
const moveDraft = () => ({
  ...partnerItem("studio.test"),
  Running: false,
  Published: 0,
});
const movePool = (n, changes = {}) => ({
  ...availablePool,
  nodes: [{ id: "s" + n, name: "SUB-" + n, ip: "192.0.2." + n }],
  domains: [
    {
      domain: "studio.test",
      kind: "draft",
      state: "dns",
      node_id: "s" + n,
      ip: "192.0.2." + n,
      txt: "proof-" + n,
      can_move: true,
      ...changes,
    },
    availablePool.domains[0],
  ],
});
const moveList = (service, n) =>
  withDNS(service, { studio: "192.0.2." + n }, "proof-" + n);
test("the owner can move an unpublished DNS draft and return without saving or discarding local edits", async () => {
  const x = moveDraft();
  const ui = screen("?franchise=studio", true, true);
  await ui.reply(moveList(x, 2));
  ui.edit("Unsaved brand name");
  ui.click("Домен и сайт");
  await ui.reply(movePool(2));
  const link = moveLink(ui);
  assert.ok(link.children.includes("Сменить ноду"));
  assert.equal(
    link.href,
    "/new/subscription-page/?pane=agent&connection_id=server&pool_domain=studio.test&pool_move=1",
  );
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener");
  assert.ok(dnsField(ui, "proof-2"));
  link.onClick();
  const before = ui.calls.length;
  ui.doc.hidden = true;
  ui.doc.dispatchEvent(new Event("visibilitychange"));
  ui.render();
  assert.equal(ui.calls.length, before);
  ui.doc.hidden = false;
  ui.doc.dispatchEvent(new Event("visibilitychange"));
  ui.win.dispatchEvent(new Event("focus"));
  ui.render();
  assert.equal(ui.calls.length, before + 2);
  assert.equal(dnsField(ui, "proof-2"), undefined);
  const [dns, pool] = ui.calls.slice(before);
  assert.equal(dns.path, "");
  assert.ok(pool.path.includes("view=pool"));
  await ui.reply(movePool(3), pool);
  assert.equal(dnsField(ui, "192.0.2.2"), undefined);
  await ui.reply(moveList(x, 3), dns);
  assert.ok(ui.find((p) => p.children?.includes?.("SUB-3")));
  assert.ok(dnsField(ui, "192.0.2.3"));
  assert.ok(dnsField(ui, "proof-3"));
  assert.equal(ui.root()["data-franchise-dirty"], true);
  assert.equal(
    ui.calls.some((c) => c.body),
    false,
  );
  ui.click("Обзор");
  assert.equal(
    ui.find((p) => p.name === "franchiseName").value,
    "Unsaved brand name",
  );
});
test("only a saved eligible partner draft with deploy permission offers a node move", async () => {
  for (const [service, changes, deploy] of [
    [{ Published: 1 }, {}, true],
    [{ Bound: true }, {}, true],
    [{}, { kind: "partner" }, true],
    [{}, { can_move: false }, true],
    [{}, { can_move: "true" }, true],
    [{}, {}, false],
  ]) {
    const ui = screen(domainPage, true, deploy);
    await ui.reply(moveList({ ...moveDraft(), ...service }, 2));
    await ui.reply(movePool(2, changes));
    assert.equal(moveLink(ui), undefined);
  }
  const ui = screen(domainPage, true, true);
  await ui.reply(moveList(moveDraft(), 2));
  await ui.reply(movePool(2, { state: "gateway" }));
  assert.ok(moveLink(ui));
  poolSelector(ui).onChange("free.test");
  ui.render();
  assert.equal(moveLink(ui), undefined);
  ui.win.dispatchEvent(new Event("focus"));
  ui.render();
  assert.equal(ui.calls.length, 2);
});
test("partial or inconsistent replies after a move cannot expose stale DNS or allow binding", async () => {
  const x = moveDraft();
  const ui = screen(domainPage, true, true);
  await ui.reply(moveList(x, 2));
  await ui.reply(movePool(2));
  moveLink(ui).onClick();
  ui.win.dispatchEvent(new Event("focus"));
  ui.render();
  const [dns, pool] = ui.calls.slice(-2);
  await ui.reply(moveList(x, 2), dns);
  assert.equal(dnsField(ui, "proof-2"), undefined);
  await ui.reply(movePool(3), pool);
  assert.equal(dnsField(ui, "proof-2"), undefined);
  assert.equal(
    ui.find((p) => p.children === "Привязать и проверить HTTPS").disabled,
    true,
  );
  ui.click("Обновить домены");
  await ui.reply(moveList(x, 3), ui.calls.at(-2));
  await ui.reply(movePool(3));
  assert.ok(dnsField(ui, "proof-3"));
  moveLink(ui).onClick();
  ui.win.dispatchEvent(new Event("focus"));
  ui.render();
  await ui.reply(moveList({ ...x, Revision: 3 }, 4), ui.calls.at(-2));
  await ui.reply(movePool(4));
  assert.equal(dnsField(ui, "proof-3"), undefined);
  assert.equal(dnsField(ui, "proof-4"), undefined);
});
test("DNS defaults to the project IP only when the franchise has no explicit target", async () => {
  for (const [targets, address] of [
    [undefined, "192.0.2.1"],
    [{ other: "192.0.2.7" }, "192.0.2.1"],
    [{ studio: "192.0.2.2" }, "192.0.2.2"],
  ]) {
    const ui = screen(domainPage);
    await ui.reply(withDNS(partnerItem("manual.test"), targets));
    assert.ok(dnsField(ui, address));
    assert.ok(dnsField(ui, "check-studio"));
    if (targets?.studio) assert.equal(dnsField(ui, "192.0.2.1"), undefined);
  }
});
test("a missing gateway hides old A and TXT, blocks binding and still allows a different SUB address", async () => {
  const ui = screen(domainPage, true, true);
  await ui.reply(withDNS(partnerItem("manual.test"), { studio: "" }));
  await ui.reply({
    ...availablePool,
    nodes: [{ id: "s2", name: "SUB-2", ip: "192.0.2.2" }],
    domains: [
      { domain: "manual.test", kind: "draft", state: "ready" },
      {
        domain: "another.test",
        kind: "free",
        state: "ready",
        node_id: "s2",
        ip: "192.0.2.2",
        can_partner: true,
      },
    ],
  });
  assert.equal(dnsField(ui, "192.0.2.1"), undefined);
  assert.equal(dnsField(ui, "check-studio"), undefined);
  assert.ok(ui.find((p) => p["data-partner-gateway"] === "pending"));
  assert.equal(
    ui.find((p) => p.children === "Привязать и проверить HTTPS").disabled,
    true,
  );
  poolSelector(ui).onChange("another.test");
  ui.render();
  assert.equal(poolSelector(ui).value, "another.test");
  assert.equal(
    ui.find((p) => p["data-partner-gateway"] === "pending"),
    undefined,
  );
  assert.equal(ui.calls.length, 2);
  ui.click("Подтвердить замену");
  await tick();
  assert.equal(ui.last().body.Draft.Domain, "another.test");
  assert.equal(ui.last().body.Draft.PartnerDomain, true);
});
test("changes, delayed saves and stale list responses cannot pair an old IP with a new domain", async () => {
  for (const stale of [false, true]) {
    const ui = screen(domainPage);
    const old = withDNS(partnerItem("old.test"), { studio: "192.0.2.4" });
    await ui.reply(old);
    assert.ok(dnsField(ui, "192.0.2.4"));
    manualDomain(ui).onChange({ target: { value: "new.test" } });
    ui.render();
    assert.equal(dnsField(ui, "192.0.2.4"), undefined);
    ui.click("Сохранить черновик");
    await tick();
    const saved = partnerItem("new.test", 3);
    await ui.reply({ item: saved });
    assert.equal(ui.last().path, "");
    assert.equal(dnsField(ui, "192.0.2.4"), undefined);
    assert.equal(dnsField(ui, "check-studio"), undefined);
    await ui.reply(
      stale ? old : withDNS(saved, { studio: "192.0.2.5" }, "new-check"),
    );
    assert.equal(dnsField(ui, "192.0.2.4"), undefined);
    assert.equal(dnsField(ui, "192.0.2.1"), undefined);
    assert.equal(!!dnsField(ui, "192.0.2.5"), !stale);
    assert.equal(!!dnsField(ui, "new-check"), !stale);
  }
});
test("restoring a different domain from history reloads the assignment for that revision", async () => {
  const ui = screen("?franchise=studio&section=history");
  await ui.reply(withDNS(partnerItem("old.test"), { studio: "192.0.2.6" }));
  await ui.reply({
    report: {
      Days: [],
      Orders: [],
      History: [{ Revision: 1, Action: "save", At: "2026-01-01T10:00:00Z" }],
    },
  });
  ui.click("В черновик");
  await tick();
  assert.equal(ui.last().body.Restore, 1);
  const restored = partnerItem("restored.test", 3);
  await ui.reply({ item: restored });
  assert.equal(ui.last().path, "");
  await ui.reply(withDNS(restored, { studio: "192.0.2.8" }, "restored-proof"));
  ui.click("Домен и сайт");
  assert.equal(manualDomain(ui).value, "restored.test");
  assert.ok(dnsField(ui, "192.0.2.8"));
  assert.ok(dnsField(ui, "restored-proof"));
  assert.equal(dnsField(ui, "192.0.2.6"), undefined);
});
test("registry links require a franchise on the same connection and an eligible pool reply", async () => {
  const ui = screen(
    "?delivery_domain=FREE.test&connection_id=server&keep=ok",
    true,
    true,
  );
  const foreign = item({ ID: "foreign" });
  foreign.Draft.Connection = "different";
  await ui.reply(
    list([foreign, item(), item({ ID: "removing", Deleting: true })]),
  );
  assert.deepEqual(
    franchiseSelector(ui).options.map((x) => x.value),
    ["studio"],
  );
  franchiseSelector(ui).onChange("foreign");
  ui.render();
  assert.equal(ui.calls.length, 1);
  franchiseSelector(ui).onChange("studio");
  ui.render();
  assert.equal(ui.root()["data-franchise-section"], "domain");
  assert.equal(poolSelector(ui), undefined);
  assert.equal(ui.location.searchParams.get("keep"), "ok");
  await ui.reply({
    ...availablePool,
    nodes: [{ id: "s2", name: "SUB-2" }],
    domains: [
      {
        domain: "another.test",
        kind: "free",
        state: "ready",
        can_partner: true,
      },
      { ...availablePool.domains[0], node_id: "s2" },
    ],
  });
  assert.equal(poolSelector(ui).value, "free.test");
  assert.equal(ui.root()["data-franchise-dirty"], false);
  assert.equal(ui.calls.length, 2);
  assert.equal(
    domainSettings(ui).href,
    "/new/subscription-page/?pane=agent&connection_id=server&pool_add=1",
  );
  ui.click("Сохранить домен");
  await tick();
  assert.equal(ui.last().path, "save");
  assert.equal(ui.last().body.Draft.Domain, "free.test");
  assert.equal(ui.last().body.Draft.PartnerDomain, true);
  assert.equal(ui.last().body.Revision, 2);
});
test("artwork navigation preserves the suggested address, a chosen domain and manual edits", async () => {
  const ui = screen(
    domainPage + "&delivery_domain=free.test&connection_id=server",
    true,
  );
  const pool = {
    ...availablePool,
    domains: [
      {
        domain: "second.test",
        kind: "free",
        state: "ready",
        can_partner: true,
      },
      ...availablePool.domains,
    ],
  };
  await ui.reply(list());
  await ui.reply(pool);
  async function visitArtwork() {
    ui.click("Генератор оформления");
    assert.equal(ui.root()["data-franchise-section"], "design");
    ui.click("Домен и сайт");
    await ui.reply(pool);
    assert.equal(
      ui.calls.some((x) => x.body),
      false,
    );
  }
  await visitArtwork();
  assert.equal(poolSelector(ui).value, "free.test");
  assert.equal(ui.root()["data-franchise-dirty"], false);
  poolSelector(ui).onChange("second.test");
  ui.render();
  await visitArtwork();
  assert.equal(poolSelector(ui).value, "second.test");
  assert.equal(ui.root()["data-franchise-dirty"], true);
  poolSelector(ui).onChange("");
  ui.render();
  manualDomain(ui).onChange({ target: { value: "manual.neva.test" } });
  ui.render();
  await visitArtwork();
  assert.equal(manualDomain(ui).value, "manual.neva.test");
  assert.equal(ui.root()["data-franchise-dirty"], true);
});
test("an expired registry suggestion is not silently replaced by the first domain", async () => {
  const ui = screen(
    domainPage + "&delivery_domain=other.test&connection_id=server",
    true,
  );
  await ui.reply(list());
  await ui.reply(availablePool);
  assert.equal(poolSelector(ui).value, "");
  assert.equal(ui.root()["data-franchise-dirty"], false);
  ui.click("Сохранить домен");
  await tick();
  assert.equal(ui.calls.length, 2);
  assert.equal(
    w.deliveryOffer(list(), "?connection_id=wrong&delivery_domain=free.test"),
    undefined,
  );
  assert.equal(
    w.deliveryOffer(
      list(),
      "?connection_id=server&delivery_domain=https://free.test/a",
    ),
    undefined,
  );
});
test("switching a franchise never discards unsaved domain edits", async () => {
  const ui = screen(domainPage, true);
  await ui.reply(list([item(), item({ ID: "second" })]));
  await ui.reply(availablePool);
  franchiseSelector(ui).onChange("second");
  ui.render();
  assert.equal(franchiseSelector(ui).value, "second");
  await ui.reply(availablePool);
  poolSelector(ui).onChange("free.test");
  ui.render();
  assert.equal(franchiseSelector(ui).disabled, true);
  franchiseSelector(ui).onChange("studio");
  ui.render();
  assert.equal(franchiseSelector(ui).value, "second");
  assert.equal(ui.root()["data-franchise-dirty"], true);
});
test("replacing a bound address requires confirmation and only saves a draft", async () => {
  const ui = screen(
    domainPage + "&delivery_domain=free.test&connection_id=server",
    true,
    true,
  );
  const saved = item({ Bound: true });
  saved.Draft.Domain = "bound.test";
  saved.Draft.PartnerDomain = true;
  await ui.reply(list([saved]));
  await ui.reply(availablePool);
  assert.equal(poolSelector(ui).value, "free.test");
  ui.ask(false);
  ui.click("Подтвердить замену");
  await tick();
  assert.match(ui.events[0], /bound\.test → free\.test/);
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.root()["data-franchise-dirty"], false);
  ui.ask(true);
  ui.click("Подтвердить замену");
  await tick();
  assert.equal(ui.last().path, "save");
  assert.equal(ui.last().body.Draft.Domain, "free.test");
  assert.equal(ui.last().body.Draft.PartnerDomain, true);
  assert.equal(ui.last().body.Revision, saved.Revision);
});
test("an existing offline address never displays a ready state", async () => {
  const ui = screen(domainPage, true);
  const saved = item({ Bound: true });
  saved.Draft.PartnerDomain = true;
  saved.Draft.Domain = "assigned.test";
  await ui.reply(list([saved]));
  await ui.reply({
    ...availablePool,
    domains: [
      {
        kind: "partner",
        domain: "assigned.test",
        state: "offline",
        node_id: "node",
      },
    ],
  });
  assert.equal(poolSelector(ui).value, "assigned.test");
  assert.ok(ui.find((p) => p["data-delivery-state"] === "offline"));
  assert.equal(
    ui.find((p) => p["data-delivery-state"] === "ready"),
    undefined,
  );
  assert.ok(manualDomain(ui));
});
test("choosing a verified pool domain only edits the franchise draft until explicit save", async () => {
  const ui = screen(domainPage, true);
  await ui.reply(list());
  assert.equal(ui.last().pid, "p");
  assert.equal(
    ui.last().path,
    "subscription-page/server?view=pool&connection_id=server",
  );
  assert.equal(
    domainSettings(ui).href,
    "/new/subscription-page/?pane=agent&connection_id=server",
  );
  await ui.reply(availablePool);
  assert.deepEqual(
    poolSelector(ui).options.map((x) => x.value),
    ["free.test", ""],
  );
  poolSelector(ui).onChange("main.test");
  ui.render();
  assert.equal(ui.root()["data-franchise-dirty"], false);
  poolSelector(ui).onChange("free.test");
  ui.render();
  assert.equal(poolSelector(ui).value, "free.test");
  assert.equal(manualDomain(ui), undefined);
  assert.equal(ui.root()["data-franchise-dirty"], true);
  assert.equal(ui.calls.length, 2);
  ui.click("Сохранить черновик");
  await tick();
  assert.equal(ui.last().path, "save");
  assert.equal(ui.last().body.Draft.Domain, "free.test");
  assert.equal(ui.last().body.Draft.PartnerDomain, true);
});
test("a saved partner domain stays selectable without offering another franchise's domain", async () => {
  const ui = screen(domainPage, true);
  const saved = item();
  saved.Draft.Domain = "bound.test";
  saved.Draft.PartnerDomain = true;
  await ui.reply(list([saved]));
  await ui.reply({
    ...availablePool,
    domains: [
      ...availablePool.domains,
      { domain: "bound.test", kind: "partner", state: "ready" },
    ],
  });
  assert.equal(poolSelector(ui).value, "bound.test");
  assert.deepEqual(
    poolSelector(ui).options.map((x) => x.value),
    ["free.test", "bound.test", ""],
  );
  poolSelector(ui).onChange("");
  ui.render();
  assert.equal(manualDomain(ui).value, "bound.test");
  assert.equal(ui.root()["data-franchise-dirty"], false);
});
test("manual domain editing survives missing pool access, empty, stale and cross-scope responses", async () => {
  const noAccess = screen(domainPage);
  await noAccess.reply(list());
  assert.equal(noAccess.calls.length, 1);
  assert.equal(domainSettings(noAccess), undefined);
  assert.ok(manualDomain(noAccess));
  for (const result of [
    { ...availablePool, domains: [] },
    { ...availablePool, project_id: "other" },
    { ...availablePool, connection_id: "elsewhere" },
    new FranchiseError(403),
  ]) {
    const ui = screen(domainPage, true);
    await ui.reply(list());
    manualDomain(ui).onChange({ target: { value: "Sub.Manual.Test" } });
    await ui.reply(result);
    assert.equal(manualDomain(ui).value, "sub.manual.test");
    assert.equal(poolSelector(ui), undefined);
    if (result.status === 403) assert.equal(domainSettings(ui), undefined);
  }
  const ui = screen(domainPage, true);
  await ui.reply(list());
  const old = ui.last();
  ui.click("Ноды");
  assert.equal(old.signal.aborted, true);
  ui.click("Домен и сайт");
  await ui.reply({ ...availablePool, domains: [] });
  await ui.reply(availablePool, old);
  assert.equal(poolSelector(ui), undefined);
});
test("a read-only deep link skips private queries and stale ids return to the directory", async () => {
  const ui = screen("?franchise=studio&section=payouts");
  await ui.reply({ ...list(), canBill: false });
  assert.ok(!ui.calls.find((x) => x.path.startsWith("business")));
  assert.equal(ui.root()["data-franchise-section"], "overview");
  assert.match(ui.location.search, /section=overview/);
  const missing = screen();
  await missing.reply(list([]));
  assert.equal(missing.location.search, "");
});
test("a hidden view never requests charts or financial data; completed reports are reused across tabs", async () => {
  const ui = screen("?franchise=studio&section=nodes");
  await ui.reply(list());
  assert.equal(ui.calls.length, 1);
  ui.click("История");
  assert.equal(ui.last().path, "report?id=studio");
  await ui.reply({ report: { Days: [], Orders: [], History: [] } });
  ui.click("Ноды");
  ui.click("История");
  assert.equal(ui.calls.length, 2);
});
test("reverting input removes the dirty flag and leaving the editor requires explicit consent", async () => {
  const ui = screen();
  await ui.reply(list());
  ui.edit("Edited");
  assert.equal(ui.root()["data-franchise-dirty"], true);
  ui.edit("Studio");
  assert.equal(ui.root()["data-franchise-dirty"], false);
  ui.edit("Another");
  ui.ask(false);
  ui.click("Все франшизы");
  assert.equal(ui.root()["data-franchise-dirty"], true);
  ui.ask(true);
  ui.click("Все франшизы");
  assert.equal(ui.location.search, "");
  assert.equal(ui.events.length, 2);
});
test("a save conflict cannot silently rebase or drop the draft", async () => {
  const ui = screen();
  await ui.reply(list());
  ui.edit("Local");
  ui.click("Сохранить черновик");
  ui.click("Сохранить черновик");
  await tick();
  assert.equal(ui.calls.filter((x) => x.path === "save").length, 1);
  await ui.reply(new FranchiseError(409));
  assert.equal(ui.root()["data-franchise-dirty"], true);
  ui.ask(false);
  ui.click("Обновить");
  await ui.reply(list([item({ Revision: 3 })]));
  assert.equal(ui.find((p) => p.name === "franchiseName").value, "Local");
  assert.equal(
    ui.find((p) => p["aria-label"] === "Сохранить черновик"),
    undefined,
  );
  ui.ask(true);
  ui.click("Обновить");
  await ui.reply(list([item({ Revision: 3 })]));
  assert.equal(ui.find((p) => p.name === "franchiseName").value, "Studio");
  assert.equal(ui.root()["data-franchise-dirty"], false);
});
test("a separate payment-provider form cannot block publishing a saved draft", async () => {
  const ui = screen("?franchise=studio&section=merchants");
  await ui.reply(list());
  ui.find((_, tag) => tag === "fieldset").ref.current = {
    querySelectorAll: () => [
      {
        closest: (q) => q.split(",").includes("form"),
        focus: () => assert.fail("focus moved to a provider credential"),
      },
    ],
  };
  ui.click("Опубликовать бота");
  assert.equal(ui.last().path, "publish");
});
test("publication uses the new saved revision, and uncertain publication cannot be repeated blindly", async () => {
  const ui = screen();
  await ui.reply(list());
  ui.edit("Edited");
  ui.click("Опубликовать бота");
  await tick();
  const { Draft } = ui.last().body;
  assert.equal(ui.last().path, "save");
  await ui.reply({ item: item({ Revision: 3, Draft }) });
  assert.equal(ui.last().path, "publish");
  assert.equal(ui.last().body.Revision, 3);
  await ui.reply(new FranchiseError(504));
  assert.equal(ui.root()["data-franchise-dirty"], false);
  assert.equal(ui.find((p) => p.name === "franchiseName").value, "Edited");
  assert.equal(
    ui.find((p) => p["aria-label"] === "Опубликовать бота"),
    undefined,
  );
});
test("a revoked project immediately drops the editor even while another request is outstanding", async () => {
  const ui = screen();
  await ui.reply(list());
  ui.edit("Private");
  await ui.reply(
    new FranchiseError(403),
    ui.calls.find((c) => c.path.startsWith("business")),
  );
  assert.equal(ui.root()["data-franchise-section"], "denied");
  assert.equal(
    ui.find((p) => p.name === "franchiseName"),
    undefined,
  );
  await ui.reply(
    { catalog: { Internal: [], External: [] } },
    ui.calls.find((c) => c.path.startsWith("catalog")),
  );
  assert.equal(ui.root()["data-franchise-section"], "denied");
});
const status = (changes = {}) => ({
  canBill: true,
  now: new Date().toISOString(),
  nodes: list().nodes,
  items: [
    {
      ID: "studio",
      Revision: 2,
      Published: 1,
      Running: true,
      Deleting: false,
      Last: new Date().toISOString(),
      Fault: "",
      ...changes,
    },
  ],
});
test("status-only refresh does not replace a draft or trigger reports, list or payout reloads", async () => {
  const ui = screen("");
  const first = list();
  await ui.reply(first);
  const old = ui.find((_, tag) => tag === "Directory");
  ui.poll();
  assert.equal(ui.last().path, "status");
  await ui.reply(status({ Draft: { Name: "unexpected" } }));
  const next = ui.find((_, tag) => tag === "Directory");
  assert.equal(next.source, old.source);
  assert.equal(next.stamp, old.stamp);
  assert.equal(next.list.items[0].Draft.Name, "Studio");
  assert.equal(w.botState(next.list.items[0], Date.now()), "online");
  assert.deepEqual(
    ui.calls.map((c) => c.path),
    ["", "status"],
  );
  ui.poll();
  await ui.reply(status({ Revision: 3 }));
  const stale = ui.find((_, tag) => tag === "Directory");
  assert.equal(stale.list.items[0].Revision, 2);
  assert.ok(stale.stale.has("studio"));
});
test("heartbeat refuses changed revisions and expired owner permissions", async () => {
  const ui = screen();
  await ui.reply(list());
  ui.edit("Local");
  ui.poll();
  await ui.reply(status({ Revision: 3 }));
  assert.equal(ui.find((p) => p.name === "franchiseName").value, "Local");
  assert.equal(ui.root()["data-franchise-dirty"], true);
  assert.equal(
    ui.find((p) => p["aria-label"] === "Сохранить черновик"),
    undefined,
  );
  const owner = screen("");
  await owner.reply(list());
  owner.poll();
  await owner.reply({ ...status(), canBill: false });
  assert.equal(owner.root()["data-franchise-section"], "denied");
});
test("no background polling in a hidden tab or without running bots", async () => {
  const ui = screen("");
  await ui.reply(list());
  ui.doc.hidden = true;
  ui.poll();
  await tick();
  assert.equal(ui.calls.length, 1);
  const paused = screen("");
  await paused.reply(list([item({ Running: false })]));
  assert.throws(() => paused.poll());
});

const proof = (changes = {}) => ({
  project: "p",
  canBill: true,
  ID: "studio",
  Revision: 2,
  Provider: "telegram",
  checked_at: "2026-03-16T19:00:00.00123Z",
  accepted: true,
  ...changes,
});
test("connection tests only accept the checked service, owner, revision and provider with a server date", () => {
  const valid = proof();
  assert.equal(w.verifiedAt(valid, "p", item(), "telegram"), valid.checked_at);
  for (const change of [
    { project: "other" },
    { ID: "q" },
    { Revision: 1 },
    { Provider: "rollypay" },
    { checked_at: "2026-02-31T12:00:00Z" },
    { checked_at: "2026" },
    { checked_at: null },
    { checked_at: "yesterday" },
    { canBill: false },
    { canBill: undefined },
    { accepted: "true" },
    { ok: false },
    { error: "test" },
    { success: false },
  ])
    assert.throws(
      () => w.verifiedAt(proof(change), "p", item(), "telegram"),
      FranchiseError,
    );
});

test("bot saves guard the secret shape and require a linked bot in the response", () => {
  const token = "12345:" + "x".repeat(30);
  assert(w.validBotToken(token));
  for (const value of [
    "",
    "1234:" + "x".repeat(30),
    token + "!",
    token.slice(0, -1),
    token.repeat(2),
  ])
    assert.equal(w.validBotToken(value), false);
  const old = item({ Running: false });
  for (const change of [
    { HasToken: false },
    { Username: "" },
    { Username: token },
    { Running: true },
    { Published: 2 },
  ])
    assert.throws(() =>
      w.checkReply("save", { ...old, Revision: 3, ...change }, "p", old, true),
    );
});

test("probe diagnostics never trust unknown reason strings or display a gateway response", async () => {
  const local = {};
  let data;
  new Function("exports", "fetch", modelText)(local, async () => ({
    ok: false,
    status: 422,
    json: async () => data,
  }));
  for (const reason of [
    "bot_webhook",
    "bot_identity",
    "merchant_denied",
    "unexpected-private-code",
  ]) {
    data = { reason, error: "private token text" };
    await assert.rejects(local.api("p", "bot-check", {}), (e) => {
      assert.equal(e.reason, reason.startsWith("unexpected") ? "" : reason);
      assert(!JSON.stringify(e).includes("private"));
      return true;
    });
  }
  await assert.rejects(
    local.api("p", "merchant", {}),
    (e) => e.reason === "merchant",
  );
});

test("disabled keys can be verified without configuring a provider or sending another secret", async () => {
  const ui = screen("?franchise=studio&section=merchants");
  const provider = { Provider: "rollypay", Shop: "", Enabled: false };
  await ui.reply(list());
  await ui.reply({
    summary: { ...summary, Merchants: [provider], Payouts: null },
  });
  const registers = () => ui.find((_, tag) => tag === "Registers");
  const check = () =>
    registers().run("merchant-check", { Provider: "rollypay" });
  const pending = check();
  assert.equal(await check(), false);
  assert.deepEqual(ui.last().body, {
    Provider: "rollypay",
    ID: "studio",
    Revision: 2,
  });
  const valid = proof({ Provider: "rollypay" });
  await ui.reply(valid);
  assert.equal(await pending, true);
  assert.equal(registers().checks.rollypay.at, valid.checked_at);
  assert.equal(registers().summary.Merchants[0].Enabled, false);
  const retry = check();
  await ui.reply(proof({ Provider: "cardlink" }));
  assert.equal(await retry, false);
  assert.ok(registers().checks.rollypay.error);
  assert.equal(registers().checks.rollypay.at, undefined);
  assert.equal(ui.calls.filter((x) => x.path === "merchant-check").length, 2);
});

test("a merchant save verifies the revision and persisted settings and reuses the confirmed summary", async () => {
  const saved = { Provider: "rollypay", Shop: "", Enabled: true };
  const form = { ...saved, Token: "synthetic" };
  for (const override of [
    null,
    { Enabled: false },
    { Provider: "cryptobot" },
  ]) {
    const ui = screen("?franchise=studio&section=merchants");
    const registers = () => ui.find((_, tag) => tag === "Registers");
    await ui.reply(list());
    await ui.reply({ summary: { ...summary, Merchants: [], Payouts: null } });
    const run = registers().run("merchant", form);
    await ui.reply({ accepted: true });
    assert.equal(ui.last().path, "");
    await ui.reply(list([item({ Revision: 3 })]));
    assert.equal(ui.last().path, "business?id=studio");
    await ui.reply({
      summary: {
        ...summary,
        Merchants: [{ ...saved, ...override }],
        Payouts: null,
      },
    });
    assert.equal(await run, !override);
    assert.equal(
      ui.calls.filter((x) => x.path.startsWith("business")).length,
      2,
    );
    if (!override) {
      assert.equal(registers().summary.Merchants[0].Enabled, true);
      assert.equal(registers().savingProvider, "rollypay");
    } else assert(ui.find((_, tag) => tag === "fieldset").disabled);
  }
  for (const Merchants of [
    [saved, saved],
    [{ ...saved, Shop: "bad" }],
    [{ ...saved, Provider: "wrong" }],
  ])
    assert.throws(() =>
      w.readSummary(
        { summary: { ...summary, Merchants, Payouts: null } },
        "studio",
      ),
    );
});

test("bot checks use only the saved identity, remove old success on failure and clear data after denial", async () => {
  const ui = screen("?franchise=studio&section=telegram");
  await ui.reply(list());
  const state = () =>
    ui.find(
      (p, tag) => tag === "ConnectionResult" && p.provider === "telegram",
    );
  ui.click("Проверить бота");
  assert.equal(ui.last().path, "bot-check");
  assert.deepEqual(ui.last().body, { ID: "studio", Revision: 2 });
  await ui.reply(proof());
  assert.equal(state().result.at, proof().checked_at);
  ui.click("Проверить бота");
  await ui.reply(new FranchiseError(422, "bot_webhook"));
  assert.match(state().result.error[0], /webhook/);
  assert.match(state().result.error[1], /webhook/);
  assert(!state().result.at);
  ui.click("Проверить бота");
  await ui.reply(new FranchiseError(403));
  assert.equal(ui.root()["data-franchise-section"], "denied");
  assert.equal(state(), undefined);
});

test("invalid Telegram tokens cannot be submitted after changing sections", async () => {
  const ui = screen("?franchise=studio&section=telegram");
  await ui.reply(list([item({ Running: false })]));
  const token = ui.find((p) => p["aria-label"] === "Токен BotFather");
  token.onChange({ target: { value: "invalid" } });
  ui.render();
  assert(ui.find((p) => p["aria-label"] === "Токен BotFather").invalid);
  ui.click("Ноды");
  ui.click("Сохранить черновик");
  await tick();
  assert.equal(ui.root()["data-franchise-section"], "telegram");
  assert(!ui.calls.find((x) => x.path === "save"));
});

test("failed replacement clears the payment key and keeps retry disabled until reset or fresh input", async () => {
  const calls = [],
    slots = [];
  let i, fields;
  const react = {
    useState(initial) {
      const k = i++;
      if (!(k in slots)) slots[k] = initial;
      return [slots[k], (value) => (slots[k] = value)];
    },
    useRef(initial) {
      return (slots[i++] ??= { current: initial });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const deps = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "./commerce": commerce,
    "./model": model,
    "./commerce.module.css": { default: {} },
    "@/lib/state": { useText: () => ru },
  };
  const out = {};
  new Function(
    "exports",
    "require",
    source("business.tsx", "\nexport { Register };"),
  )(out, (key) => deps[key] || {});
  const merchant = { Provider: "rollypay", Shop: "", Enabled: true };
  const form = {
    id: "rollypay",
    name: "RollyPay",
    merchant,
    editing: "",
    onEdit(value) {
      form.editing = value;
    },
    clearResult: () => {},
    run(action, input) {
      const gate = Promise.withResolvers();
      calls.push({ action, input, ...gate });
      return gate.promise;
    },
  };
  function render() {
    i = 0;
    fields = [];
    function collect(node) {
      if (Array.isArray(node)) node.forEach(collect);
      if (!node?.props) return;
      fields.push(node.props);
      collect(node.props.children);
    }
    collect(out.Register(form));
  }
  const key = () => fields.find((x) => x.type === "password");
  const save = () => fields.find((x) => x.type === "submit");
  const check = () =>
    fields.find((x) => x["data-connection-check"] === "rollypay");
  render();
  const field = (key().ref.current = { value: "fixture-replacement" });
  key().onChange({ target: field });
  render();
  fields
    .find((x) => x.type === "checkbox")
    .onChange({ target: { checked: false } });
  render();
  assert.equal(check().disabled, true);
  assert.equal(save().disabled, false);
  const submit = fields[0].onSubmit;
  submit({ preventDefault() {} });
  submit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  assert.equal(field.value, "");
  assert.equal(calls[0].action, "merchant");
  assert.equal(calls[0].input.Enabled, false);
  calls[0].resolve(false);
  await tick();
  render();
  assert.equal(key().required, true);
  assert.equal(save().disabled, true);
  fields[0].onSubmit({ preventDefault() {} });
  assert.equal(calls.length, 1);
  fields.find((x) => x.children === "Сбросить").onClick();
  render();
  assert.equal(check().disabled, false);
  assert.equal(form.editing, "");
  assert.equal(fields.find((x) => x.type === "checkbox").checked, true);
});

test("audience is owner-only and keeps legacy automation bookmarks", () => {
  for (const section of ["audience", "notifications"]) {
    const query = "?franchise=studio&section=" + section;
    assert.equal(w.selection(list(), query).tab, 9);
    assert.equal(w.selection({ ...list(), canBill: false }, query).tab, 0);
  }
  assert.equal(w.sectionNames(ru)[9], "Аудитория");
});

test("customer links stay out of request URLs and cross-project responses are rejected", async () => {
  const local = {};
  new Function("exports", "fetch", modelText)(local, async (path, opts) => {
    assert.equal(path, "/api/v1/franchises/audience");
    assert.equal(opts.method, "POST");
    assert.equal(opts.cache, "no-store");
    assert.equal(JSON.parse(opts.body).Chat, 123);
    return { ok: true, json: async () => ({ project: "other", audience: { url: "private" } }) };
  });
  await assert.rejects(
    local.api("p", "audience", { Action: "link", Chat: 123, Slot: "wl" }),
    (e) => e.status === 0 && !e.message.includes("private"),
  );
});

test("artwork upload follows the bound draft, including a new domain after publication", () => {
  const saved = item({ Bound: true });
  saved.Draft.Domain = "new.example.org";
  const config = { ...saved.Draft };
  assert.equal(w.canUploadArtwork(saved, config), true);
  assert.equal(w.canUploadArtwork({ ...saved, Bound: false }, config), false);
  assert.equal(w.canUploadArtwork({ ...saved, Published: 0 }, config), true);
  for (const change of [{ Domain: "old.example.org" }, { External: "other" }, { Connection: "other" }]) {
    assert.equal(w.canUploadArtwork(saved, { ...config, ...change }), false);
  }
});

test("subscription preview keeps the chosen landscape variation and encoded brand", () => {
  const config = item().Draft;
  config.Name = "Север & #9";
  const preview = (v) => {
    config.Business.ArtVariation = v;
    return new URLSearchParams(w.previewURL(config).split("#")[1]);
  };
  assert.equal(preview(undefined).get("variation"), "0");
  assert.equal(preview(9999).get("variation"), "9999");
  assert.equal(preview(37).get("brand"), config.Name);
});

test("the channel preview exposes just the two membership actions", () => {
  const view = {};
  const rule = { Mode: "entry", Handle: "@example", Prompt: "Join" };
  let stage = 0;
  new Function("exports", "require", source("audience-messages.tsx"))(view, (key) => {
    switch (key) {
      case "react/jsx-runtime":
        return require(key);
      case "react":
        return { useState: (v) => v === 0 ? [stage, (n) => { stage = n; }] : [v] };
      case "@/lib/state":
        return { useText: () => ru };
      case "./audience-data":
        return { useAction: () => ({}), useData: () => ({ data: { rule } }) };
      default:
        return { default: {} };
    }
  });
  const children = (node) => [node, ...[node?.props?.children].flat(Infinity)
    .filter((child) => child?.props).flatMap(children)];
  for (const mode of ["entry", "trial"]) {
    rule.Mode = mode;
    stage = 0;
    for (const expected of ["Join", "Подписка на канал не найдена", "Подписка подтверждена"]) {
      const tree = children(view.Channel({}));
      const preview = children(tree.find((node) => node.type === "aside"));
      const labels = preview.flatMap((node) => node.props.children).filter((v) => typeof v === "string");
      assert.ok(labels.some((v) => v.startsWith(expected)));
      assert.ok(!labels.some((v) => v.includes("Моя подписка") || v.includes("Поддержка")));
      const buttons = preview.filter((node) => node.type === "button");
      assert.deepEqual(buttons.map((b) => b.props.children),
        stage === 2 ? [] : ["Открыть канал", "Проверить подписку"]);
      buttons[1]?.props.onClick();
    }
  }
});

test("pending images survive domain save and binding, then upload only to the new host", async () => {
  for (const bound of [true, false]) {
    const ui = screen(domainPage);
    const old = partnerItem("old.test");
    old.Bound = bound;
    await ui.reply(withDNS(old, { studio: "192.0.2.4" }));
    ui.click("Генератор оформления");
    const art = ui.find((p) => p.draft && p.change);
    const selected = { new: "start" };
    art.change({}, { ...art.draft, changed: true, selected });
    ui.render();
    ui.click("Домен и сайт");
    manualDomain(ui).onChange({ target: { value: "new.test" } });
    ui.render();
    ui.click("Сохранить черновик");
    await tick();
    assert.equal(ui.last().body.Draft.Domain, "new.test");
    assert.deepEqual(ui.uploads, []);
    const saved = partnerItem("new.test", 3);
    await ui.reply({ item: saved });
    await ui.reply(withDNS(saved, { studio: "192.0.2.5" }, "proof"));
    assert.equal(ui.root()["data-franchise-dirty"], true);
    ui.click("Привязать и проверить HTTPS");
    await tick();
    assert.equal(ui.last().path, "bind");
    await ui.reply({ item: { ...saved, Bound: true } });
    ui.click("Сохранить черновик");
    await tick();
    assert.deepEqual(ui.uploads, [["new.test", selected]]);
    await ui.reply({ item: { ...saved, Bound: true, Revision: 4 } });
    assert.equal(ui.root()["data-franchise-dirty"], false);
  }
});

test("restoring absent help pages and selecting the account action keep a valid screen map", async () => {
  const ui = screen("?franchise=studio&section=telegram");
  const x = item();
  delete x.Draft.Screens.about;
  delete x.Draft.Screens.help;
  await ui.reply(list([x]));
  ui.click("Вернуть исходные тексты и ссылки");
  ui.find((p) => p.ariaLabel === "Экран бота").onChange("new");
  ui.render();
  const action = ui.find((p) => p.ariaLabel === "Действие");
  assert.equal(action.options.find((x) => x.value === "active").label, "Подписчик");
  action.onChange("account");
  ui.render();
  ui.click("Сохранить черновик");
  await tick();
  const screens = ui.last().body.Draft.Screens;
  assert.equal(screens.about.Image, "");
  assert.equal(screens.help.ImageVersion, "");
  assert.equal(screens.new.Buttons[0].Action, "account");
  assert(!Object.hasOwn(screens, "account"));
});

test("only a missing invoice offers dismissal after confirmation", () => {
  let yes = false;
  const calls = [];
  const out = {};
  const deps = {
    react: { useState: (x) => [x, () => {}], useRef: (current) => ({ current }) },
    "react/jsx-runtime": require("react/jsx-runtime"),
    "./commerce": commerce,
    "./model": model,
    "./commerce.module.css": { default: {} },
    "@/components/new/button": { Button: "button" },
    "@/components/new/input": { Input: "input" },
    "@/lib/state": { useText: () => ru },
  };
  new Function("exports", "require", "window", source("business.tsx", "\nexport { Transaction };"))(
    out, (k) => deps[k] || {}, { confirm: () => yes },
  );
  const children = (n) => [n, ...[n?.props?.children].flat(Infinity)
    .filter((child) => child?.props).flatMap(children)];
  const close = (CanDismiss) => children(out.Transaction({
    recheck: true, order: { ID: "order1", CanDismiss },
    run: (...args) => calls.push(args),
  })).find((x) => x.props.children === "Закрыть без счёта");
  assert(!close(false));
  assert(!close(undefined));
  close(true).props.onClick();
  assert.equal(calls.length, 0);
  yes = true;
  close(true).props.onClick();
  assert.deepEqual(calls, [["dismiss", { Payment: "order1" }]]);
});

function reviewForm(file, name, props) {
  const values = [], calls = [], out = {};
  let i, yes = true, reloads = 0;
  const react = {
    useState(initial) {
      const k = i++;
      if (!(k in values)) values[k] = initial;
      return [values[k], (v) => values[k] = v];
    },
    useRef(initial) {
      return (values[i++] ??= { current: initial });
    },
  };
  const deps = {
    react,
    "react/jsx-runtime": require("react/jsx-runtime"),
    "./commerce": commerce,
    "./model": model,
    "./commerce.module.css": { default: {} },
    "./panel.module.css": { default: {} },
    "./audience-data": { date: String, explain: () => "error" },
    "@/components/new/button": { Button: "button" },
    "@/components/new/input": { Input: "input" },
    "@/lib/state": { useText: () => ru },
  };
  new Function("exports", "require", "window",
    source(file, name === "Transaction" ? "\nexport { Transaction };" : "")
  )(out, (k) => deps[k] || {}, { confirm: () => yes });
  const send = (action, input) => {
    const gate = Promise.withResolvers();
    calls.push({ action, input, ...gate });
    return gate.promise;
  };
  function render() {
    i = 0;
    const elements = [];
    function collect(node) {
      if (Array.isArray(node)) node.forEach(collect);
      if (!node?.props) return;
      elements.push(node);
      collect(node.props.children);
    }
    collect(out[name]({ ...props, request: send, run: send, refresh: () => reloads++ }));
    return elements;
  }
  return {
    calls, render, agree: (value) => yes = value, reloads: () => reloads,
    input: () => render().find((el) => el.type === "input").props,
    button: (label) => render().find((el) => el.props.children === label).props,
  };
}

test("dismissal locks the invoice form through success or failure", async () => {
  const form = reviewForm("business.tsx", "Transaction", {
    recheck: true, order: { ID: "order1", CanDismiss: true },
  });
  const close = () => form.button("Закрыть без счёта");
  for (const result of [false, true]) {
    const click = close().onClick;
    click();
    click();
    assert.equal(form.calls.length, 1);
    assert.equal(close().loading, true);
    assert.equal(form.input().disabled, true);
    assert.equal(form.button("Сверить с кассой").disabled, true);
    form.calls.shift().resolve(result);
    await tick();
    assert.equal(close().loading, false);
    assert.equal(form.input().disabled, false);
  }
  form.input().onChange({ target: { value: "issued" } });
  assert.equal(close().disabled, true);
  assert.equal(form.button("Сверить с кассой").disabled, false);
});

test("review requires explicit notes and binds the authenticated request to one disputed revision", async () => {
  for (const [action, label, id] of [
    ["confirmDays", "Отметить выданными", "order"],
    ["cancelDays", "Отменить дни", "opening-one"],
    ["retryDays", "Повторить выдачу", "opening-two"],
  ]) {
    const grant = { id, days: 3, version: 7, review: false };
    const f = reviewForm("day-review.tsx", "DayReview", { grant, chat: 12, source: id });
    assert.equal(f.render().length, 0);
    grant.review = true;
    const submit = () => f.button(label);
    assert.equal(submit().disabled, true);
    f.input().onChange({ target: { value: " checked " } });
    f.agree(false);
    submit().onClick();
    assert.equal(f.calls.length, 0);
    f.agree(true);
    const click = submit().onClick;
    click();
    click();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].action, action);
    assert.deepEqual(f.calls[0].input, {
      Reward: id, Chat: 12, ReviewVersion: 7, Reason: "checked",
    });
    assert(submit().loading && f.input().disabled);
    f.calls[0].reject(new Error());
    await tick();
    assert.equal(submit().disabled, false);
    assert.equal(f.reloads(), 0);
    submit().onClick();
    f.calls[1].resolve();
    await tick();
    assert.equal(f.reloads(), 1);
    assert(submit().disabled);
  }
});
