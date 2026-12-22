'use strict';
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const validID = (id) => text(id) && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
const date = (d) => text(d) && Number.isFinite(Date.parse(d));
const denied = (e) => [401, 403].includes(e?.status);
const uncertain = (e) => !e?.status || e.status < 400 || e.status >= 500 || e.status === 408;
const active = (r) => ['canary', 'rolling', 'in_progress', 'running', 'pending'].includes(r.status);
function expect(ok) {
  if (!ok) throw Error('invalid_response');
}
function sameProject(payload, project) {
  return (
    !!payload &&
    (payload.project_id == null || payload.project_id === project) &&
    (payload.project == null || payload.project === project || payload.project.id === project)
  );
}
function items(rows) {
  expect(
    Array.isArray(rows) &&
      rows.every((n) => validID(n?.id) && typeof n.name === 'string') &&
      new Set(rows.map((n) => n.id)).size === rows.length,
  );
  return rows;
}
function managed(n, project) {
  return (
    !!n &&
    (!n.project_id || n.project_id === project) &&
    (!n.project || n.project === project) &&
    n.management_mode !== 'agentless' &&
    n.agent_status !== 'agentless' &&
    n.agentless !== true &&
    !n.paused &&
    !n.remnawave_deleted_at &&
    !['removed', 'archived', 'deleted', 'paused', 'disabled'].includes(n.status)
  );
}
function available(data, project) {
  expect(sameProject(data, project));
  return items(data?.items ?? data?.nodes).filter((n) => managed(n, project));
}
function fleet(data, inventory, project) {
  expect(sameProject(data, project));
  expect(
    typeof data?.ready === 'boolean' &&
      Array.isArray(data.history) &&
      data.history.every(
        (h) =>
          validID(h?.batch_id) &&
          typeof h.name === 'string' &&
          date(h.expires_at) &&
          (!h.revoked_at || date(h.revoked_at)) &&
          (!h.used_at || date(h.used_at)),
      ),
  );
  const byId = new Map(available(inventory, project).map((n) => [n.id, n]));
  const nodes = items(data.nodes).filter(
    (n) => managed(n, project) && byId.has(n.id) && n.name === byId.get(n.id).name,
  );
  return { nodes, ready: data.ready, history: data.history };
}
function batch(result, requested) {
  const ids = new Map(requested.map((n) => [n.id, n.name]));
  expect(
    validID(result?.batch_id) &&
      date(result.expires_at) &&
      Array.isArray(result.files) &&
      result.files.length === ids.size &&
      ids.size > 0 &&
      result.files.every(
        (f) =>
          ids.has(f?.node_id) &&
          ids.get(f.node_id) === f.name &&
          ids.delete(f.node_id) &&
          text(f.cloud_init) &&
          f.cloud_init.startsWith('#cloud-config\n'),
      ),
  );
  return result;
}
function invitation(h, now) {
  return h.used_at
    ? 'used'
    : h.revoked_at
      ? 'revoked'
      : Date.parse(h.expires_at) > now
        ? 'pending'
        : 'expired';
}
function remaining(group, history, now) {
  if (!group || Date.parse(group.expires_at) <= now) return null;
  const rows = history.filter((h) => h.batch_id === group.batch_id);
  if (!rows.length) return group;
  // History names may repeat and history is capped at 200. One completed server
  // must not erase the only copy of the other servers' cloud-init files.
  const files = group.files.filter((f) => {
    const same = rows.filter((r) => r.name === f.name);
    return !same.length || same.some((h) => invitation(h, now) === 'pending');
  });
  return files.length ? { ...group, files } : null;
}
function releases(result, inventory, project, edit) {
  expect(sameProject(result, project));
  const nodes = available(inventory, project);
  const history = result?.items ?? result?.rollouts;
  expect(
    Array.isArray(history) &&
      history.every(
        (r) =>
          validID(r?.id) &&
          text(r.status) &&
          text(r.target_version) &&
          date(r.created_at) &&
          (!r.nodes ||
            (Array.isArray(r.nodes) && r.nodes.every((n) => validID(n?.node_id) && text(n.status)))),
      ),
  );
  const version = edit && text(result.target_version) ? result.target_version : '';
  const live = history.some(active);
  const options = nodes.map((n) => {
    const info = edit && Object.hasOwn(result.candidates || {}, n.id) ? result.candidates[n.id] : undefined;
    const automatic = typeof info?.auto_update === 'boolean' ? info.auto_update : null;
    const autoPaused = automatic === true && info.staged === true;
    const eligible =
      !!version &&
      info?.eligible === true &&
      !info.reason &&
      (!automatic || autoPaused) &&
      (!info.agent_status || info.agent_status === 'online') &&
      info.version !== version;
    return {
      ...n,
      agent_version: info?.version || n.agent_version,
      agent_status: info?.agent_status || n.agent_status,
      heartbeat: date(info?.last_heartbeat_at) ? info.last_heartbeat_at : '',
      automatic,
      staged: eligible && autoPaused,
      migration:
        !live &&
        !!version &&
        info?.reason === 'migration_required' &&
        info.agent_status === 'online' &&
        !info.eligible &&
        text(info.migration) &&
        info.version !== version
          ? info.migration
          : '',
      reason: info?.reason || (!info ? 'unchecked' : automatic && !autoPaused ? 'auto_update' : ''),
      eligible,
    };
  });
  return {
    nodes: options,
    ready: !!version && !live,
    history,
    live,
    version,
    checked: date(result.checked_at) ? result.checked_at : '',
  };
}
function selected(data, ids) {
  if (!data?.ready || !ids.length || new Set(ids).size !== ids.length) return [];
  const byId = new Map(data.nodes.map((n) => [n.id, n]));
  const chosen = ids.map((id) => byId.get(id));
  if (chosen.some((n) => !n || n.eligible === false)) return [];
  return chosen;
}
function unchanged(before, after, ids) {
  if (before?.version !== after?.version) return false;
  const a = selected(before, ids),
    b = selected(after, ids);
  return (
    !!a.length &&
    a.length === b.length &&
    a.every(
      (n, i) =>
        n.name === b[i].name &&
        n.agent_version === b[i].agent_version &&
        (before.version === undefined || n.staged === b[i].staged),
    )
  );
}
function accepted(reply, version, ids) {
  expect(
    validID(reply?.id) &&
      reply.target_version === version &&
      text(reply.status) &&
      Array.isArray(reply.nodes) &&
      reply.nodes.length === ids.length &&
      reply.nodes.every((n, i) => n?.node_id === ids[i]),
  );
  return reply.id;
}
// Ordinary failures wait for the other endpoint. A denial must hide the previous view immediately.
async function paired(first, second) {
  const wrap = (p) =>
    p.catch((e) => {
      if (denied(e)) throw e;
      return undefined;
    });
  const result = await Promise.all([wrap(first), wrap(second)]);
  expect(result.every(Boolean));
  return result;
}
module.exports = {
  sameProject,
  remaining,
  denied,
  uncertain,
  active,
  managed,
  fleet,
  batch,
  invitation,
  releases,
  selected,
  unchanged,
  accepted,
  paired,
};

function ipOK(value) {
  if (!text(value)) return false;
  if (value.includes(':')) {
    if (!/^[a-f0-9:]+$/i.test(value)) return false;
    try {
      return new URL('http://[' + value + ']/').hostname.startsWith('[');
    } catch {
      return false;
    }
  }
  const parts = value.split('.');
  return parts.length === 4 && parts.every((x) => /^(0|[1-9]\d{0,2})$/.test(x) && Number(x) <= 255);
}
// Match the delivery agent's public IPv4 check. The server repeats this
// validation before connecting, including a check against the live origin.
function subscriptionIP(ip) {
  if (!ipOK(ip) || ip.includes(':')) return false;
  const [a, b, c] = ip.split('.').map(Number);
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
function canManageSubscription(me, can) {
  return me?.is_bootstrap_superuser === true &&
    ['subscription_page.view', 'subscription_page.deploy', 'settings.manage', 'remnawave.manage', 'nodes.operate', 'nodes.view'].every(can);
}
function subscriptionInstallDraft(params, allowed) {
  const connection = params.get('connection_id');
  if (!allowed || params.get('install') !== 'subscription' || params.getAll('install').length !== 1 ||
      params.getAll('connection_id').length !== 1 || !validID(connection)) return null;
  return { remnawave_attach_mode: 'subscription', connection_id: connection };
}
function subscriptionDomainOK(value) {
  const host = value.trim().toLowerCase();
  return host === '' || (domainOK(host) && /\.[a-z]{2,63}$/.test(host));
}
function subscriptionURL(connection, node, domain) {
  if (!validID(connection) || (node !== undefined && !validID(node))) return '';
  const pool = node && domain === '';
  const params = new URLSearchParams({ pane: pool ? 'agent' : 'server', connection_id: connection });
  if (node) params.set(pool ? 'pool_node' : 'node_id', node);
  return '/new/subscription-page/?' + params;
}
function sourcesOK(value) {
  if (!value?.trim()) return true;
  const list = value.trim().split(/[\s,]+/);
  return list.length <= 16 && list.every(ipOK);
}
function domainOK(value) {
  const host = value.trim().toLowerCase();
  return (
    host.length <= 253 &&
    !host.endsWith('.local') &&
    !host.endsWith('.internal') &&
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(host)
  );
}
const userOK = (value) => /^[a-zA-Z_][a-zA-Z0-9_.-]{0,62}$/.test(value);
const portOK = (value) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 65535;
const nameOK = (value) => {
  const n = [...value.trim()].length;
  return n >= 3 && n <= 30 && !/[\r\n\x00]/.test(value);
};
Object.assign(module.exports, {
  ipOK, sourcesOK, domainOK, userOK, portOK, nameOK, subscriptionIP, canManageSubscription, subscriptionURL,
  subscriptionInstallDraft, subscriptionDomainOK,
});
