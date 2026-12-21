export type SignIn = {
  enabled: boolean;
  configured: boolean;
  can_manage: boolean;
  linked: boolean;
  client_id: string;
  callback: string;
};

export type Change = 'enable' | 'disable' | 'link' | 'unlink';

export function parseSignIn(raw: unknown): SignIn {
  const d = raw as SignIn;
  if (
    !d ||
    typeof d.enabled !== 'boolean' ||
    typeof d.configured !== 'boolean' ||
    typeof d.can_manage !== 'boolean' ||
    typeof d.linked !== 'boolean' ||
    typeof d.callback !== 'string' ||
    typeof d.client_id !== 'string'
  )
    throw Error('incomplete');
  if (
    (d.enabled && !d.configured) ||
    (d.configured && !/^[0-9]{4,24}$/.test(d.client_id)) ||
    (d.callback && !originFor(d.callback))
  )
    throw Error('invalid');
  return {
    enabled: d.enabled,
    configured: d.configured,
    can_manage: d.can_manage,
    linked: d.linked,
    client_id: d.client_id,
    callback: d.callback,
  };
}

export function unchanged(a: SignIn, b: SignIn): boolean {
  return (
    a.enabled === b.enabled &&
    a.can_manage === b.can_manage &&
    a.linked === b.linked &&
    a.client_id === b.client_id &&
    a.configured === b.configured &&
    a.callback === b.callback
  );
}

export function providerIssue(data: SignIn, client: string, secret: string) {
  if (!data.can_manage || !originFor(data.callback)) return 'unavailable';
  if (!/^[0-9]{4,24}$/.test(client)) return 'client';
  if (!secret && data.configured && client === data.client_id) return null;
  return new TextEncoder().encode(secret).length < 16 || /\s/.test(secret) ? 'secret' : null;
}

// Disabling a provider must not submit an unsaved replacement key.
// The personal binding endpoints accept only the confirmation fields.
export function changeRequest(action: Change, data: SignIn, client: string, secret: string) {
  const ready = data.enabled && data.configured && !!originFor(data.callback);
  switch (action) {
    case 'enable':
      if (providerIssue(data, client, secret)) return null;
      return { path: '', fields: { enabled: true, client_id: client, client_secret: secret } };
    case 'disable':
      return data.can_manage && data.enabled ? { path: '', fields: { enabled: false } } : null;
    case 'link':
      return ready && !data.linked ? { path: '/link', fields: {} } : null;
    case 'unlink':
      return data.linked ? { path: '/unlink', fields: {} } : null;
  }
}

export function originFor(callback: string) {
  try {
    const url = new URL(callback);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/api/v1/workspace/telegram/callback'
      ? url.origin
      : '';
  } catch {
    return '';
  }
}

export function authorizationURL(value: unknown, current?: SignIn): string {
  if (typeof value !== 'string') throw Error('missing');
  const url = new URL(value);
  if (
    url.origin !== 'https://oauth.telegram.org' ||
    url.username ||
    url.password ||
    url.pathname !== '/auth' ||
    !url.searchParams.get('state')
  )
    throw Error('unexpected');
  if (current) {
    for (const [name, expected] of [
      ['client_id', current.client_id],
      ['redirect_uri', current.callback],
      ['response_type', 'code'],
    ]) {
      const values = url.searchParams.getAll(name);
      if (values.length !== 1 || values[0] !== expected) throw Error('unexpected');
    }
    if (url.hash || url.searchParams.getAll('state').length !== 1) throw Error('unexpected');
  }
  return url.href;
}

type Account = {
  id: string;
  status?: string;
  permissions?: string[];
  is_bootstrap_superuser?: boolean;
  has_password?: boolean;
  totp_enabled?: boolean;
  auth_methods?: { password?: boolean; totp?: boolean };
};

export function mayConfigure(account?: Account | null): boolean {
  const perms = account?.permissions;
  return (
    Array.isArray(perms) &&
    (perms.includes('global.admin') || (account?.is_bootstrap_superuser === true && perms.includes('*')))
  );
}

export type Snapshot = { settings: SignIn; password?: boolean; totp?: boolean };
export class AccountChanged extends Error {}

export function accountSnapshot(raw: unknown, id: string) {
  const account = raw as Account;
  if (!id || id !== account?.id || (account.status !== undefined && account.status !== 'active'))
    throw new AccountChanged();
  const totp = account.totp_enabled ?? account.auth_methods?.totp;
  const password = account.has_password ?? account.auth_methods?.password;
  if (
    (totp !== undefined && typeof totp !== 'boolean') ||
    (password !== undefined && typeof password !== 'boolean')
  )
    throw new AccountChanged();
  return { totp, password, manage: mayConfigure(account) };
}

export function sameSnapshot(before: Snapshot, after: Snapshot) {
  return (
    unchanged(before.settings, after.settings) &&
    before.password === after.password &&
    before.totp === after.totp
  );
}

export function matchesChange(change: Change, before: SignIn, after: SignIn, client: string) {
  if (change === 'unlink') return unchanged({ ...before, linked: false }, after);
  if (!after.can_manage || before.callback !== after.callback) return false;
  if (change === 'disable') return unchanged({ ...before, enabled: false }, after);
  return change === 'enable' && after.enabled && after.configured && after.client_id === client;
}
