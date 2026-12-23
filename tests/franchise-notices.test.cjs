const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const source = fs.readFileSync(
  require.resolve("../app/new/franchises/notices.ts"),
  "utf8",
);
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
});
const n = {};
new Function("exports", outputText)(n);

const def = {
  Text: "Hello {имя}",
  Variables: ["имя"],
  Actions: ["home", "none"],
  Limit: 32,
};
const catalog = Object.fromEntries(n.noticeKinds.map((kind) => [kind, def]));

test("the editor accepts only a complete Core catalog and valid per-message variables", () => {
  assert(n.usableCatalog(catalog));
  assert(!n.usableCatalog({ ...catalog, days: undefined }));
  for (const text of [" ", "{имя", "{{имя}}", "{сумма}", "hi}", "a".repeat(33)])
    assert(!n.validTemplate(text, def), text);
  assert(n.validTemplate("{имя}", def));
  assert(n.validTemplate("🎁".repeat(32), def));
  assert.equal(
    n.fillExample("{имя}, {имя}", { имя: "{дата}", дата: "later" }),
    "{дата}, {дата}",
  );
});
test("editing notifications preserves the other templates and the referral ledger settings", () => {
  const original = {
    TrialHours: 0,
    ReferralPercent: 0,
    ReferralDays: 7,
    Templates: { paid: { Text: "Paid!" } },
  };
  assert(n.templateFor(original, catalog, "trial").Paused);
  const changed = n.changeTemplate(original, catalog, "trial", {
    Paused: false,
    Action: "none",
  });
  assert.equal(changed.TrialHours, 24);
  assert.equal(original.TrialHours, 0);
  assert.equal(changed.Templates.trial.Action, "none");
  assert.equal(changed.Templates.paid.Text, "Paid!");
  const paused = n.changeTemplate(changed, catalog, "days", { Paused: true });
  assert.equal(paused.ReferralDays, 7);
  assert.equal(paused.ReferralPercent, 0);
  assert(n.templateFor(paused, catalog, "days").Paused);
  assert(!n.templateFor(paused, catalog, "credit").Paused);
});
test("example times omit expiry itself and distinguish once from the default daily reminders", () => {
  assert.deepEqual(n.schedule({}, "trial").hours, [24, 48, 72]);
  assert.deepEqual(n.schedule({}, "expiry").hours, [0, 24, 48]);
  assert.deepEqual(
    n.schedule({ ExpiryDays: 4, ExpiryRepeatHours: 48 }, "expiry").hours,
    [0, 48],
  );
  assert.deepEqual(
    n.schedule({ TrialHours: 72, TrialRepeatHours: 0 }, "trial").hours,
    [72],
  );
  assert.deepEqual(n.schedule({ ExpiryDays: 1 }, "expiry").hours, [0]);
});

test("editing a zero interval does not resume a legacy reminder", () => {
  for (const [kind, field] of [["trial", "TrialHours"], ["expiry", "ExpiryDays"]]) {
    const settings = { [field]: 0, Templates: { [kind]: { Text: "Custom" } } };
    const next = n.changeDelay(settings, catalog, kind, 12);
    assert.equal(next[field], 12);
    assert.equal(next.Templates[kind].Text, "Custom");
    assert.equal(n.templateFor(next, catalog, kind).Paused, true);
    assert.equal(settings[field], 0);
    const enabled = n.changeTemplate(next, catalog, kind, { Paused: false });
    assert.equal(n.templateFor(n.changeDelay(enabled, catalog, kind, 7), catalog, kind).Paused, false);
  }
});
