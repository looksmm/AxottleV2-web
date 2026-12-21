import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectionDraft,
  connectionSnapshot,
  date,
  size,
  decodeList,
  problem,
  archiveIssue,
} from '../components/new/workspace/infra-model.mjs';

const en = (_, english) => english;
const ru = (first) => first;
const link = { id: 'a', project_id: 'p', api_url: 'https://demo.invalid', revision: '8' };
const details = { project_id: 'p', connection_id: 'a', revision: '8', dependencies: { nodes: 2 } };

test('Connection uses one consistent project and revision for the directory and overview', async () => {
  const get = (change) => (path) =>
    path === 'remnawave/connections' ? { connections: [link], can_manage: true } : { ...details, ...change };
  assert.deepEqual(await connectionSnapshot('p', get({})), { manage: true, item: link, details });
  for (const delta of [
    { revision: '9' },
    { connection_id: 'b' },
    { project_id: 'q' },
    { dependencies: null },
  ]) {
    await assert.rejects(connectionSnapshot('p', get(delta)), { status: 409 });
  }
  await assert.rejects(connectionSnapshot('q', get({})));
  await assert.rejects(connectionSnapshot('p', () => ({ connections: [link, link] })));
  assert.deepEqual(await connectionSnapshot('p', () => ({ connections: [] })), { manage: false });
});
test('Changing the endpoint requires a new token and retains the revision', () => {
  const form = new Map([
    ['name', ' Sandbox '],
    ['api_url', link.api_url + '/'],
    ['token', ''],
  ]);
  assert.deepEqual(connectionDraft(form, link), {
    name: 'Sandbox',
    api_url: link.api_url,
    api_token: '',
    revision: '8',
  });
  assert.equal(connectionDraft(form), null);
  form.set('api_url', 'https://new.invalid');
  assert.equal(connectionDraft(form, link), null);
  form.set('token', 'fixture');
  assert.equal(connectionDraft(form, link).revision, '8');
  assert(!Object.hasOwn(connectionDraft(form), 'revision'));
});
test('MCP list cannot reveal returned secrets. Malformed results are not empty directories', () => {
  const [key] = decodeList('keys', {
    keys: [{ id: 'one', label: 'Sandbox', token: 'fixture', password: 'fixture' }],
  });
  assert.equal(key.label, 'Sandbox');
  assert(!Object.hasOwn(key, 'token'));
  assert(!Object.hasOwn(key, 'password'));
  for (const kind of ['keys', 'archives', 'profiles', 'runs']) {
    assert.throws(() => decodeList(kind, {}));
    assert.throws(() => decodeList(kind, { [kind]: [{}] }));
    assert.deepEqual(decodeList(kind, { [kind]: [] }), []);
  }
});
test('Show archive sizes accurately for small files and distinguish missing evidence', () => {
  assert.equal(size(en, 0), '0 B');
  assert.equal(size(ru, 1536), '1,5 КиБ');
  assert.equal(size(en, 1048576), '1 MiB');
  assert.equal(size(ru, null), '—');
  assert.equal(date(en, 'invalid'), '—');
  assert.match(archiveIssue(ru, 'createdb'), /CREATEDB/);
  assert.match(archiveIssue(en, 'pg_restore'), /pg_restore/);
  assert.doesNotMatch(archiveIssue(ru, 'private text'), /private text/);
});
test('Read failures, rejected credentials and unconfirmed writes have distinct messages', () => {
  for (const t of [ru, en]) {
    assert.equal(
      new Set([
        problem(t, 503, 'read'),
        problem(t, 503, 'restore'),
        problem(t, 403, 'restore'),
        problem(t, 429, 'restore'),
        problem(t, 409, 'restore'),
      ]).size,
      5,
    );
  }
});
