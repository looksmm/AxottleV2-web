const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");

const lib = {};
const source = fs.readFileSync(require.resolve("../app/new/profile/account.ts"), "utf8");
new Function(
  "exports",
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
)(lib);
const { sessionList, sameSessions, factorState, accountClient } = lib;
const tick = () => new Promise(setImmediate);
const actor = { id: "u", username: "test", status: "active", has_password: true, role: "admin" };
const off = { enabled: false, pending: false };
const pending = { enabled: false, pending: true };
const enabled = { enabled: true, pending: false };
const session = (current) => ({
  current,
  started_at: "2026-03-20T09:10:00Z",
  expires_at: "2026-03-20T21:10:00Z",
});
const list = (total = 2) => ({
  total,
  items: Array.from({ length: Math.min(total, 20) }, (_, i) => session(!i)),
});
const change = { kind: "password", old: "old-fixture", password: "new-fixture", repeat: "new-fixture" };
const setup = { kind: "setup", password: "old-fixture" };
const confirm = { kind: "confirm", password: "old-fixture", code: "012345" };
const disable = { ...confirm, kind: "disable" };
const secret = "A".repeat(32);
const uri = "otpauth://totp/Axottle:test?algorithm=SHA1&digits=6&issuer=Axottle&period=30&secret=" + secret;
const problem = (reason) => ({ kind: "error", reason });
const fail = (status) => () => {
  throw Object.assign(new Error("sensitive-error"), { status });
};

async function screen(overrides = {}, tools = true) {
  const handlers = {
    "GET auth/me": actor,
    "GET auth/totp": off,
    "GET auth/sessions": list(),
    "POST auth/change-password": { status: "password changed" },
    "POST auth/totp/setup": { secret, uri },
    "POST auth/totp/confirm": { status: "enabled" },
    "DELETE auth/totp": { status: "disabled" },
    "DELETE auth/sessions/others": { revoked: 1 },
    ...overrides,
  };
  const calls = [],
    history = [];
  const client = accountClient(
    actor.id,
    tools,
    async (path, options) => {
      const key = options.method + " " + path;
      calls.push({ key, ...options });
      const handle = handlers[key];
      return typeof handle === "function" ? handle() : handle;
    },
    (state) => history.push(state),
  );
  await client.read();
  return {
    ...client,
    calls,
    handlers,
    history,
    state: () => history.at(-1),
    writes: () => calls.filter((c) => c.method !== "GET"),
    assertPrivate() {
      const published = JSON.stringify(history);
      for (const value of ["sensitive-error", secret, uri, change.password, change.old, confirm.code])
        assert.equal(published.includes(value), false);
      for (const call of calls) {
        assert.equal(call.project, "");
        assert.ok(call.signal instanceof AbortSignal);
        if (call.method === "GET") assert.equal(call.body, undefined);
      }
    },
  };
}

test("sessions accept a bounded page with exactly one current row first, and drop unneeded fields", () => {
  const page = list(28);
  page.items[3].token = secret;
  assert.deepEqual(sessionList(page), list(28));
  assert.deepEqual(sessionList(list(1)), list(1));
  for (const bad of [
    null,
    list(0),
    { items: [] },
    { total: 3, items: list().items },
    { total: 2, items: [session(false), session(true)] },
    { total: 2, items: [session(true), session(true)] },
    { total: 1, items: [{ ...session(true), started_at: "1" }] },
    { total: 1, items: [{ ...session(true), expires_at: "invalid" }] },
    { total: 1, items: [{ ...session(true), expires_at: "2026-03-19T13:00:00Z" }] },
  ])
    assert.equal(sessionList(bad), null);
});

test("incomplete or contradictory factor status is never off", () => {
  assert.equal(factorState(off), "off");
  assert.equal(factorState(pending), "pending");
  assert.equal(factorState(enabled), "enabled");
  for (const bad of [
    null,
    {},
    { pending: true },
    { enabled: false },
    { enabled: 0 },
    { ...enabled, pending: true },
  ])
    assert.equal(factorState(bad), null);
});

test("workspace tools disabled does not read or mutate sessions", async () => {
  const ui = await screen({}, false);
  assert.equal(ui.state().factor, "off");
  assert.equal(await ui.submit({ kind: "revoke" }), null);
  assert.deepEqual(
    ui.calls.map((c) => c.key),
    ["GET auth/me", "GET auth/totp"],
  );
});

test("failed subsection reads do not invent facts or enable account actions", async () => {
  const ui = await screen({ "GET auth/totp": fail(503), "GET auth/sessions": {} });
  assert.equal(ui.state().factor, null);
  assert.equal(ui.state().sessions, null);
  assert.equal(await ui.submit(setup), null);
  assert.equal(await ui.submit({ kind: "revoke" }), null);
  ui.handlers["GET auth/me"] = fail(503);
  await ui.read();
  assert.deepEqual(ui.state(), { reading: false });
  assert.equal(await ui.submit(change), null);
  ui.assertPrivate();
});

test("password must be different and match, with a byte limit even for Unicode", async () => {
  const ui = await screen();
  for (const [changes, reason] of [
    [{ old: "" }, "missing"],
    [{ repeat: "" }, "mismatch"],
    [{ password: " ".repeat(9), repeat: " ".repeat(9) }, "blank"],
    [{ password: change.old, repeat: change.old }, "unchanged"],
    [{ password: "1234567" }, "length"],
    [{ password: "ж".repeat(36) + "x" }, "length"],
  ]) {
    assert.deepEqual(await ui.submit({ ...change, ...changes }), problem(reason));
  }
  assert.equal(ui.calls.length, 3);
  const password = " " + "ж".repeat(35) + " ";
  assert.deepEqual(await ui.submit({ ...change, password, repeat: password }), { kind: "complete" });
  await tick();
  assert.deepEqual(
    ui.writes().map((c) => c.body),
    [{ old_password: change.old, new_password: password }],
  );
  assert.equal(ui.calls.filter((c) => c.key === "GET auth/sessions").length, 2);
  ui.assertPrivate();
});

test("a passwordless user may close sessions but cannot change a password or 2FA", async () => {
  const ui = await screen({ "GET auth/me": { ...actor, has_password: false } });
  assert.equal(await ui.submit(change), null);
  assert.equal(await ui.submit(setup), null);
  ui.handlers["DELETE auth/sessions/others"] = () => {
    ui.handlers["GET auth/sessions"] = list(1);
    return { revoked: 1 };
  };
  assert.deepEqual(await ui.submit({ kind: "revoke" }), { kind: "complete", revoked: 1 });
  await tick();
  assert.equal(await ui.submit({ kind: "revoke" }), null);
  assert.deepEqual(
    ui.writes().map((c) => c.key),
    ["DELETE auth/sessions/others"],
  );
  assert.equal(ui.state().sessions.total, 1);
});

test("one write at a time, including preflight and session refresh", async () => {
  const gate = Promise.withResolvers();
  const ui = await screen({ "POST auth/change-password": () => gate.promise });
  const result = ui.submit(change);
  assert.equal(await ui.submit(change), null);
  await tick();
  assert.equal(ui.state().busy, "password");
  const count = ui.calls.length;
  await ui.read();
  assert.equal(ui.calls.length, count);
  assert.equal(await ui.submit(setup), null);
  ui.handlers["GET auth/sessions"] = list(1);
  gate.resolve({ status: "password changed" });
  assert.deepEqual(await result, { kind: "complete" });
  assert.equal(await ui.submit(change), null);
  await tick();
  assert.equal(ui.state().sessions.total, 1);
  assert.equal(ui.writes().length, 1);
  ui.assertPrivate();
});

test("another signed-in account or disabled user blocks submission before sending credentials", async () => {
  for (const user of [
    { ...actor, id: "another" },
    { id: "another" },
    { ...actor, status: "disabled" },
    fail(401),
    fail(403),
  ]) {
    const ui = await screen();
    ui.handlers["GET auth/me"] = user;
    assert.equal(await ui.submit(change), null);
    assert.deepEqual(ui.state(), { reading: false, denied: true });
    assert.equal(ui.writes().length, 0);
    await ui.read();
    assert.equal(ui.calls.length, 4);
  }
});

test("a failed identity check is not reported as an incorrect password", async () => {
  for (const status of [400, 503]) {
    const ui = await screen({}, false);
    ui.handlers["GET auth/me"] = fail(status);
    assert.deepEqual(await ui.submit(change), problem("unavailable"));
    await tick();
    assert.deepEqual(ui.state(), { reading: false });
    assert.equal(ui.writes().length, 0);
    ui.handlers["GET auth/me"] = actor;
    await ui.read();
    assert.equal(ui.state().identity.id, actor.id);
    ui.assertPrivate();
  }
});

test("access loss clears all sections immediately, before the other requests finish", async () => {
  const ui = await screen();
  const gate = Promise.withResolvers();
  ui.handlers["GET auth/totp"] = fail(403);
  ui.handlers["GET auth/sessions"] = () => gate.promise;
  const read = ui.read();
  await tick();
  assert.deepEqual(ui.state(), { reading: false, denied: true });
  assert.ok(ui.calls.at(-1).signal.aborted);
  gate.resolve(list());
  await read;
  assert.equal(ui.state().sessions, undefined);
});

test("unmount cancels work and late identity reads cannot start a write", async () => {
  const ui = await screen();
  const gate = Promise.withResolvers();
  ui.handlers["GET auth/me"] = () => gate.promise;
  const result = ui.submit(setup);
  ui.dispose();
  const count = ui.history.length;
  assert.ok(ui.calls.at(-1).signal.aborted);
  gate.resolve(actor);
  assert.equal(await result, null);
  assert.equal(ui.history.length, count);
  assert.equal(ui.writes().length, 0);
});

test("setup returns transient QR data only to the form, confirmation uses a six-digit string", async () => {
  const ui = await screen({ "GET auth/me": { ...actor, token: secret } });
  assert.equal(await ui.submit(confirm), null);
  assert.deepEqual(await ui.submit(setup), { kind: "setup", enrollment: { secret, uri } });
  assert.equal(ui.state().factor, "pending");
  ui.handlers["GET auth/totp"] = pending;
  for (const code of ["", "1234", "1234567", "12 345", "12345x"])
    assert.deepEqual(await ui.submit({ ...confirm, code }), problem("code"));
  ui.handlers["POST auth/totp/confirm"] = () => {
    ui.handlers["GET auth/totp"] = enabled;
    return { status: "enabled" };
  };
  assert.deepEqual(await ui.submit(confirm), { kind: "complete" });
  await tick();
  assert.equal(ui.state().factor, "enabled");
  assert.equal(await ui.submit(setup), null);
  assert.deepEqual(
    ui.writes().map((c) => [c.key, c.body]),
    [
      ["POST auth/totp/setup", { password: setup.password }],
      ["POST auth/totp/confirm", { password: confirm.password, code: confirm.code }],
    ],
  );
  ui.assertPrivate();
});

test("pending enrollment can be completed without replacing the key", async () => {
  const ui = await screen({ "GET auth/totp": pending });
  assert.deepEqual(await ui.submit(confirm), { kind: "complete" });
  assert.deepEqual(
    ui.writes().map((c) => c.key),
    ["POST auth/totp/confirm"],
  );
});

test("disable requires an enabled factor, fresh status, password and code", async () => {
  const ui = await screen({ "GET auth/totp": enabled });
  assert.deepEqual(await ui.submit({ ...disable, code: "12" }), problem("code"));
  assert.deepEqual(await ui.submit({ ...disable, password: "" }), problem("missing"));
  assert.deepEqual(await ui.submit(disable), { kind: "complete" });
  assert.deepEqual(
    ui.writes().map((c) => [c.key, c.body]),
    [["DELETE auth/totp", { password: disable.password, code: disable.code }]],
  );
  ui.assertPrivate();
});

test("a factor status change in another tab prevents writes", async () => {
  for (const [before, after, action] of [
    [off, pending, setup],
    [enabled, off, disable],
    [pending, enabled, confirm],
  ]) {
    const ui = await screen({ "GET auth/totp": before });
    ui.handlers["GET auth/totp"] = after;
    assert.deepEqual(await ui.submit(action), problem("changed"));
    await tick();
    assert.equal(ui.state().factor, factorState(after));
    assert.equal(ui.writes().length, 0);
  }
});

test("unverified enrollment data is discarded and never causes an automatic retry", async () => {
  for (const response of [
    {},
    { secret, uri: "https://example.invalid" },
    { secret, uri: uri + "&secret=" + secret },
    { secret, uri: uri.replace(secret, "B".repeat(32)) },
  ]) {
    const ui = await screen({ "POST auth/totp/setup": response });
    assert.deepEqual(await ui.submit(setup), problem("unknown"));
    await tick();
    assert.equal(ui.writes().length, 1);
    ui.assertPrivate();
  }
});

test("failed or unconfirmed password changes refresh once, without echoing raw errors or resending", async () => {
  for (const [response, reason] of [
    [{}, "unknown"],
    [fail(), "unknown"],
    [fail(504), "unknown"],
    [fail(400), "rejected"],
    [fail(429), "limited"],
  ]) {
    const ui = await screen({ "POST auth/change-password": response });
    assert.deepEqual(await ui.submit(change), problem(reason));
    await tick();
    assert.equal(ui.writes().length, 1);
    assert.equal(ui.calls.filter((c) => c.key === "GET auth/sessions").length, 2);
    ui.assertPrivate();
  }
});

test("session confirmation verifies the visible rows and the total before one DELETE", async () => {
  const ui = await screen({ "GET auth/sessions": list(29) });
  const expected = ui.state().sessions;
  const gate = Promise.withResolvers();
  ui.handlers["GET auth/sessions"] = () => gate.promise;
  ui.handlers["DELETE auth/sessions/others"] = () => {
    ui.handlers["GET auth/sessions"] = list(1);
    return { revoked: 28 };
  };
  const submit = ui.submit({ kind: "revoke", expected });
  await tick();
  assert.equal(await ui.submit({ kind: "revoke", expected }), null);
  assert.equal(ui.calls.at(-1).key, "GET auth/sessions");
  assert.equal(ui.writes().length, 0);
  gate.resolve(list(29));
  assert.deepEqual(await submit, { kind: "complete", revoked: 28 });
  await tick();
  assert.equal(ui.state().sessions.total, 1);
  assert.equal(ui.writes().length, 1);
  assert.equal(ui.writes()[0].body, undefined);
  ui.assertPrivate();
});

test("a change outside the visible page invalidates consent even when the count stays the same", async () => {
  const before = { ...list(28), revision: "a".repeat(64) };
  const after = { ...before, revision: "b".repeat(64) };
  const ui = await screen({ "GET auth/sessions": before });
  ui.handlers["GET auth/sessions"] = after;
  assert.deepEqual(await ui.submit({ kind: "revoke", expected: before }), problem("changed"));
  assert.equal(ui.writes().length, 0);
  assert.deepEqual(ui.state().sessions, after);
  for (const revision of [null, 1, "", "a".repeat(63), "x".repeat(64)]) {
    assert.equal(sessionList({ ...before, revision }), null);
  }
});

test("revoke submits the confirmed revision and refreshes after a conflict without retrying", async () => {
  const before = { ...list(), revision: "a".repeat(64) };
  const after = { ...list(3), revision: "b".repeat(64) };
  const ui = await screen({ "GET auth/sessions": before });
  ui.handlers["DELETE auth/sessions/others"] = () => {
    ui.handlers["GET auth/sessions"] = after;
    fail(409)();
  };
  assert.deepEqual(await ui.submit({ kind: "revoke", expected: before }), problem("changed"));
  await tick();
  assert.equal(ui.writes().length, 1);
  assert.equal(ui.writes()[0].sessionRevision, before.revision);
  assert.deepEqual(ui.state().sessions, after);
  ui.assertPrivate();
});

test("a different session, a changed count outside page one, or an incomplete reply requires new consent", async () => {
  for (const [before, after] of [
    [list(), list(1)],
    [list(28), list(29)],
    [list(), list()],
    [list(), {}],
  ]) {
    if (after.total === 2) after.items[1].started_at = "2026-03-20T09:10:01Z";
    const ui = await screen({ "GET auth/sessions": before });
    const expected = ui.state().sessions;
    assert.equal(sameSessions(expected, after.total ? after : null), false);
    ui.handlers["GET auth/sessions"] = after;
    assert.deepEqual(
      await ui.submit({ kind: "revoke", expected }),
      problem(after.total ? "changed" : "unavailable"),
    );
    assert.equal(ui.writes().length, 0);
    assert.deepEqual(ui.state().sessions, after.total ? after : null);
    if (after.total > 1) {
      const count = ui.calls.length;
      assert.deepEqual(await ui.submit({ kind: "revoke", expected }), problem("changed"));
      assert.equal(ui.calls.length, count);
    }
    ui.assertPrivate();
  }
});

test("account refusal clears controls immediately during the session preflight", async () => {
  const ui = await screen();
  ui.handlers["GET auth/sessions"] = fail(403);
  assert.equal(await ui.submit({ kind: "revoke" }), null);
  assert.equal(ui.state().denied, true);
  assert.equal(ui.state().identity, undefined);
  assert.equal(ui.writes().length, 0);
  const inactive = await screen({ "GET auth/me": { ...actor, authenticated: false } });
  assert.equal(inactive.state().denied, true);
});

test("session timestamps must name a real date and clock time", () => {
  for (const stamp of ["2026-02-29T10:00:00Z", "2026-03-19T24:00:00Z", "2026-03-20T12:72:00Z"]) {
    const value = list();
    value.items[0].started_at = stamp;
    assert.equal(sessionList(value), null);
  }
  const value = list();
  value.items[0].started_at = "2024-02-29T23:59:59.998765+02:00";
  assert.deepEqual(sessionList(value), value);
});

test("QR setup requires this username and exactly one of each expected parameter", async () => {
  for (const bad of [
    uri.replace("Axottle:test", "Axottle:another"),
    uri + "&period=120",
    uri + "&issuer=other",
    uri + "&algorithm=other",
  ]) {
    const ui = await screen({ "POST auth/totp/setup": { secret, uri: bad } });
    assert.deepEqual(await ui.submit(setup), problem("unknown"));
    await tick();
    assert.equal(ui.writes().length, 1);
    ui.assertPrivate();
  }
  const encoded = uri.replace("Axottle:test", "Axottle:alex%2B1");
  const ui = await screen({
    "GET auth/me": { ...actor, username: "alex+1" },
    "POST auth/totp/setup": { secret, uri: encoded },
  });
  assert.deepEqual(await ui.submit(setup), { kind: "setup", enrollment: { secret, uri: encoded } });
});

test("password access is withdrawn without waiting for the session request", async () => {
  const ui = await screen();
  const slow = Promise.withResolvers();
  ui.handlers["GET auth/me"] = { ...actor, has_password: false };
  ui.handlers["GET auth/sessions"] = () => slow.promise;
  const next = ui.read();
  await tick();
  assert.equal(ui.state().identity.has_password, false);
  assert.equal(ui.state().reading, true);
  slow.resolve(list());
  await next;
  assert.equal(await ui.submit(change), null);
});

test("a late successful write cannot publish completion after disposal", async () => {
  for (const [key, action, response] of [
    ["POST auth/change-password", change, { status: "password changed" }],
    ["POST auth/totp/setup", setup, { secret, uri }],
    ["DELETE auth/sessions/others", { kind: "revoke" }, { revoked: 1 }],
  ]) {
    const waiting = Promise.withResolvers();
    const ui = await screen({ [key]: () => waiting.promise });
    const submitted = ui.submit(action);
    await tick();
    assert.equal(ui.writes().length, 1);
    const count = ui.history.length;
    ui.dispose();
    waiting.resolve(response);
    assert.equal(await submitted, null);
    assert.equal(ui.history.length, count);
    ui.assertPrivate();
  }
});

// Exercise the actual session panel with an isolated action portal and a deferred write.
function sessionPanel(lang = "ru", initial = list()) {
  const source = fs.readFileSync(require.resolve("../app/new/profile/sessions.tsx"), "utf8");
  const hooks = [],
    effects = [],
    calls = [];
  let cursor, changed, tree;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = initial;
      return [
        hooks[index],
        (next) => {
          if (!Object.is(hooks[index], next)) changed = true;
          hooks[index] = next;
        },
      ];
    },
    useRef(current) {
      return (hooks[cursor++] ??= { current });
    },
    useEffect(effect) {
      effects.push(effect);
    },
  };
  const create = (tag, props) => ({ tag, ...props });
  const deps = {
    react,
    "react/jsx-runtime": { jsx: create, jsxs: create, Fragment: "fragment" },
    "lucide-react": { LogOut: "svg", Clock: "svg", Monitor: "svg" },
    "@/components/new/dialog": { Dialog: "dialog" },
    "@/components/new/button": { Button: "button" },
    "@/lib/state": { useText: () => (ru, en) => (lang === "ru" ? ru : en) },
    "./account": lib,
    "./profile.module.css": { default: {} },
  };
  const module = {};
  new Function(
    "exports",
    "require",
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText,
  )(module, (key) => deps[key]);
  const gate = Promise.withResolvers();
  let state = { sessions: initial, reading: false };
  const submit = (action) => {
    calls.push(action);
    return gate.promise;
  };
  function render(next = {}) {
    state = { ...state, ...next };
    do {
      cursor = 0;
      changed = false;
      tree = module.Sessions({ state, submit, reload: () => {} });
      effects.splice(0).forEach((effect) => effect());
    } while (changed);
  }
  function all(node) {
    if (Array.isArray(node)) return node.flatMap(all);
    if (!node?.tag) return [];
    return [node, ...all(node.children)];
  }
  render();
  const button = (label) => all(tree).find((n) => n.tag === "button" && n.children === label);
  return {
    calls,
    gate,
    render,
    button,
    dialog: () => all(tree).find((n) => n.tag === "dialog"),
    find: (k, v) => all(tree).find((n) => n[k] === v),
    click(label) {
      const b = button(label);
      assert.ok(b && !b.disabled, label);
      const pending = b.onClick();
      render();
      return pending;
    },
  };
}

for (const locale of ["ru", "en"])
  test(locale + " session modal cancellation, double confirmation and stale list", async () => {
    const ru = locale === "ru";
    const open = ru ? "Завершить другие сеансы" : "Sign out other sessions";
    const cancel = ru ? "Отмена" : "Cancel";
    const confirm = ru ? "Завершить сеансы" : "End sessions";
    const ui = sessionPanel(locale);
    ui.click(open);
    assert.equal(ui.dialog().open, true);
    assert.equal(ui.find("data-session-count", 1).tag, "strong");
    ui.click(cancel);
    assert.equal(ui.dialog(), undefined);
    assert.equal(ui.calls.length, 0);
    ui.click(open);
    ui.render({ sessions: list(3) });
    assert.equal(ui.dialog(), undefined);
    assert.equal(ui.find("role", "alert").tag, "p");
    assert.equal(ui.calls.length, 0);
    ui.click(open);
    ui.render({ reading: true });
    assert.equal(ui.button(confirm).disabled, true);
    ui.render({ reading: false });
    const pending = ui.click(confirm);
    ui.click(confirm);
    ui.dialog().onClose();
    ui.render({ busy: "revoke" });
    assert.equal(ui.button(cancel).disabled, true);
    assert.equal(ui.button(confirm).disabled, true);
    assert.deepEqual(ui.calls, [{ kind: "revoke", expected: list(3) }]);
    ui.gate.resolve({ kind: "complete", revoked: 2 });
    await pending;
    ui.render({ busy: undefined, sessions: list(1) });
    assert.equal(ui.dialog(), undefined);
    assert.equal(ui.button(open), undefined);
    assert.equal(ui.find("role", "status").tag, "p");
  });

test("all other sessions are counted on a truncated list, including collapsed sessions", () => {
  const ui = sessionPanel("ru", list(28));
  ui.click("Завершить другие сеансы");
  assert.equal(ui.find("data-session-count", 27).tag, "strong");
  ui.click("Отмена");
  assert.equal(ui.find("aria-controls", "account-session-list")["aria-expanded"], false);
  ui.click(ui.find("aria-controls", "account-session-list").children);
  assert.equal(ui.find("aria-controls", "account-session-list")["aria-expanded"], true);
  assert.equal(ui.calls.length, 0);
});

test("a late successful identity reply after its timeout cannot release a write", async (t) => {
  const ui = await screen();
  const controller = new AbortController();
  const wait = Promise.withResolvers();
  ui.handlers["GET auth/me"] = () => wait.promise;
  t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const pending = ui.submit(change);
  controller.abort();
  wait.resolve(actor);
  assert.deepEqual(await pending, problem("unavailable"));
  assert.equal(ui.writes().length, 0);
  ui.assertPrivate();
});

test("contradictory HTTP successes never release a credential or confirm account changes", async () => {
  for (const [key, action, reply, base] of [
    ["POST auth/change-password", change, { status: "password changed", ok: false }],
    ["POST auth/totp/setup", setup, { secret, uri, error: "sensitive-error" }],
    ["POST auth/totp/confirm", confirm, { status: "enabled", success: false }, pending],
    ["DELETE auth/totp", disable, { status: "disabled", ok: false }, enabled],
    ["DELETE auth/sessions/others", { kind: "revoke" }, { revoked: 1, error_message: "sensitive-error" }],
  ]) {
    const ui = await screen({ [key]: reply, "GET auth/totp": base || off });
    assert.deepEqual(await ui.submit(action), problem("unknown"));
    await tick();
    assert.equal(ui.writes().length, 1);
    ui.assertPrivate();
  }
  const bad = await screen({ "GET auth/me": { ...actor, ok: false } });
  assert.equal(await bad.submit(change), null);
  assert.equal(bad.writes().length, 0);
});

test("WebViews without AbortSignal.any still cancel pending identity checks and clean all timers", async (t) => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
  t.after(() => Object.defineProperty(AbortSignal, "any", original));
  const timers = new Set();
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    assert.equal(ms, 15000);
    timers.add(fn);
    return fn;
  });
  t.mock.method(globalThis, "clearTimeout", (fn) => timers.delete(fn));
  const ui = await screen();
  assert.equal(ui.state().identity.id, actor.id);
  assert.equal(timers.size, 0);
  const gate = Promise.withResolvers();
  ui.handlers["GET auth/me"] = () => gate.promise;
  const result = ui.submit(change);
  assert.equal(timers.size, 1);
  ui.dispose();
  assert.equal(ui.calls.at(-1).signal.aborted, true);
  gate.resolve(actor);
  assert.equal(await result, null);
  assert.equal(ui.writes().length, 0);
  assert.equal(timers.size, 0);
});
