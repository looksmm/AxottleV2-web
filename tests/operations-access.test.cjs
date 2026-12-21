'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { operationsAccess, settingsTab } = require('../components/new/operations/access.cjs');

const access = (...rights) => operationsAccess(p => rights.includes(p));

for (const scope of ['view', 'manage']) {
  test(scope + ' · settings and health permissions match Core', () => {
    const settings = 'settings.' + scope;
    const health = 'health.' + scope;
    for (const right of [settings, health]) {
      assert.equal(access(right).health, true);
      assert.equal(access(right).monitoring, false);
      assert.equal(access(right, 'nodes.view').monitoring, true);
      assert.equal(access(right).probes, false);
      assert.equal(access(right, 'nodes.view').probes, true);
      assert.equal(access(right).abuse, right === settings);
      assert.equal(access(right).telegram, right === settings);
      assert.equal(access(right, 'nodes.view').security, false);
    }
  });

  test(scope + ' · incident access is independent of node checks', () => {
    const abuse = access('abuse.' + scope);
    assert.deepEqual(abuse, {
      health: false, monitoring: false, probes: false, telegram: false, abuse: true, security: true,
    });
    assert.equal(access('security.' + scope).security, false);
    assert.equal(access('security.' + scope, 'nodes.view').security, true);
  });
}

test('direct links accept existing tab names without exposing inherited keys', () => {
  for (const [key, tab] of [['antiabuse', 'abuse'], ['providers', 'probes'], ['accounts', 'auth']]) {
    assert.equal(settingsTab(key), tab);
    assert.equal(settingsTab(tab), tab);
  }
  assert.equal(settingsTab('constructor'), 'constructor');
  assert.equal(settingsTab(null), null);
  assert(!Object.values(access('nodes.view')).some(Boolean));
});

test('Telegram callback opens sign-in, explicit navigation and unrelated parameters take priority', () => {
  for (const result of ['linked', 'error']) {
    assert.equal(settingsTab(null, result), 'auth');
    assert.equal(settingsTab('general', result), 'general');
    assert.equal(settingsTab('providers', result), 'probes');
  }
  assert.equal(settingsTab(null, 'finish'), null);
});
