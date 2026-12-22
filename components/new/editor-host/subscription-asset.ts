const root = '/axottle-assets/subscription-page/';

export function subscriptionAsset(version: string) {
  if (!/^[a-f0-9]{64}$/.test(version)) throw new Error('Invalid editor revision');
  return root + version + '.js';
}

// Custom elements cannot be redefined. Keep an existing editor (including
// unsaved edits) mounted until the operator explicitly reloads the document.
export function watchSubscriptionEditor(
  load: (version: string) => void,
  outdated: () => void,
  failed: () => void,
) {
  let selected = '';
  let request: AbortController | undefined;
  let closed = false;

  async function check() {
    if (closed || request || (selected && document.hidden)) return;
    request = new AbortController();
    const timeout = window.setTimeout(() => request?.abort(), 8000);
    try {
      const response = await fetch(root + 'revision', {
        cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal: request.signal,
      });
      if (!response.ok) throw new Error('Editor revision unavailable');
      const version = await response.text();
      if (closed) return;
      subscriptionAsset(version);
      const current = customElements.get('axottle-subpage') as (CustomElementConstructor & {assetVersion?: string}) | undefined;
      if ((current && current.assetVersion !== version) || (selected && selected !== version)) {
        closed = true;
        outdated();
      } else if (!selected) {
        selected = version;
        load(version);
      }
    } catch {
      if (!closed && !selected) failed();
    } finally {
      window.clearTimeout(timeout);
      request = undefined;
    }
  }

  void check();
  const interval = window.setInterval(check, 120000);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  return () => {
    closed = true;
    request?.abort();
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('pageshow', check);
  };
}
