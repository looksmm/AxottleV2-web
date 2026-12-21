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
  if (!d || typeof d.enabled !== 'boolean' || typeof d.configured !== 'boolean' ||
    typeof d.can_manage !== 'boolean' || typeof d.linked !== 'boolean' ||
    typeof d.callback !== 'string' || typeof d.client_id !== 'string') throw Error('incomplete');
  return {
    enabled: d.enabled, configured: d.configured, can_manage: d.can_manage, linked: d.linked,
    client_id: d.client_id, callback: d.callback,
  };
}

export function unchanged(a: SignIn, b: SignIn): boolean {
  return a.enabled === b.enabled && a.can_manage === b.can_manage && a.linked === b.linked &&
    a.client_id === b.client_id && a.configured === b.configured && a.callback === b.callback;
}

export function providerIssue(data: SignIn, client: string, secret: string) {
  if (!data.can_manage || !data.callback) return 'unavailable';
  if (!/^[0-9]{4,24}$/.test(client)) return 'client';
  if (!secret && data.configured && client === data.client_id) return null;
  return new TextEncoder().encode(secret).length < 16 || /\s/.test(secret) ? 'secret' : null;
}

// Disabling a provider must not submit an unsaved replacement key.
// The personal binding endpoints accept only the confirmation fields.
export function changeRequest(action: Change, data: SignIn, client: string, secret: string) {
  const ready = data.enabled && !!data.callback;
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

export function authorizationURL(value: unknown): string {
  if (typeof value !== 'string') throw Error('missing');
  const url = new URL(value);
  if (url.origin !== 'https://oauth.telegram.org' || url.username || url.password ||
      url.pathname !== '/auth' || !url.searchParams.get('state')) throw Error('unexpected');
  return url.href;
}
