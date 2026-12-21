const assert = require('node:assert/strict');
const test = require('node:test');
const {
  parseSignIn,
  unchanged,
  changeRequest,
  providerIssue,
  authorizationURL,
} = require('../components/new/workspace/sign-in-model.ts');

const original = {
  enabled: true,
  client_id: '123456789',
  linked: false,
  configured: true,
  can_manage: true,
  callback: 'https://panel.example.test/api/v1/workspace/telegram/callback',
};
const key = 'synthetic-example';

test('reject partial state, retain no additional values from the API', () => {
  for (const field of Object.keys(original)) {
    assert.throws(() => parseSignIn({ ...original, [field]: undefined }));
    assert.equal(unchanged(original, { ...original, [field]: !original[field] }), false);
  }
  assert.deepEqual(parseSignIn({ ...original, client_secret: 'redacted' }), original);
  assert(unchanged(original, structuredClone(original)));
});

test('reuse the credential only for the same client, validate the ID and key separately', () => {
  assert.equal(providerIssue(original, original.client_id, ''), null);
  assert.equal(providerIssue({ ...original, configured: false }, original.client_id, ''), 'secret');
  for (const id of ['123', '1'.repeat(25), '123x']) assert.equal(providerIssue(original, id, key), 'client');
  for (const secret of ['', key.slice(0, 15), key + ' '])
    assert.equal(providerIssue(original, '4567', secret), 'secret');
  assert.equal(providerIssue(original, '4567', key), null);
  assert.equal(changeRequest('enable', original, '4567', ''), null);
  assert.deepEqual(changeRequest('enable', original, '4567', key), {
    path: '',
    fields: { enabled: true, client_id: '4567', client_secret: key },
  });
});

test('never send draft keys for personal actions or when turning the provider off', () => {
  assert.deepEqual(changeRequest('disable', original, '4567', key), { path: '', fields: { enabled: false } });
  assert.deepEqual(changeRequest('link', original, '4567', key), { path: '/link', fields: {} });
  assert.deepEqual(changeRequest('unlink', { ...original, linked: true, enabled: false }, '4567', key), {
    path: '/unlink',
    fields: {},
  });
});

test('personal links and panel settings have distinct permissions', () => {
  const personal = { ...original, can_manage: false };
  for (const op of ['enable', 'disable']) assert.equal(changeRequest(op, personal, '4567', key), null);
  assert.equal(changeRequest('link', personal, '', '').path, '/link');
  for (const change of [{ enabled: false }, { linked: true }, { callback: '' }])
    assert.equal(changeRequest('link', { ...personal, ...change }, '', ''), null);
  assert.equal(changeRequest('unlink', personal, '', ''), null);
});

test('the link response must be the configured Telegram authorization endpoint', () => {
  const valid = 'https://oauth.telegram.org/auth?state=example';
  assert.equal(authorizationURL(valid), valid);
  for (const url of [
    null,
    '/auth',
    valid.split('?')[0],
    valid.replace('https:', 'http:'),
    valid.replace('/auth', '/other'),
    valid.replace('.org', '.org.invalid'),
    valid.replace('//', '//user@'),
  ])
    assert.throws(() => authorizationURL(url));
});
