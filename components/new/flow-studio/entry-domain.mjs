const clean = (s) => (typeof s === 'string' ? s.trim().toLowerCase().replace(/\.$/, '') : '');
export const strings = (list) => list?.map((s) => s.trim()).filter(Boolean) || [];

// A queued job, a failed deployment or two different live sites cannot
// identify a fallback. Keep the primary domain authoritative for TLS.
export function withSites(nodes, sites) {
  const active = new Map();
  for (const site of sites || []) {
    const name = clean(site.domain);
    if (
      !name ||
      site.enabled !== true ||
      !['installed', 'deployed', 'verified', 'verification_limited'].includes(site.deploy_status) ||
      !(site.last_deployed_at || site.metadata?.active_version)
    )
      continue;
    if (!active.has(site.node_id)) active.set(site.node_id, new Set());
    active.get(site.node_id).add(name);
  }
  return nodes.map((node) => {
    const names = active.get(node.id);
    return names?.size === 1 ? { ...node, siteDomain: [...names][0] } : node;
  });
}

// Preserve explicit edits, custom ports, multiple names and external targets.
// Older editors saved :443 without an origin flag. Only infer the default
// when the name matches the associated node or the old factory placeholder.
export function manualReality(data, nodes = []) {
  if (data.manual_reality === true) return true;
  if (data.manual_reality === false) return false;
  const names = strings(data.reality?.serverNames);
  const target = clean(data.reality?.dest);
  if (!target && !names.length) return !!(data.sni || data.serverName);
  const host = clean(data.node_domain) || clean(entryDomain(data, nodes));
  const generated = (name) =>
    name &&
    (!target || target === name + ':443' || target === name + ':8443') &&
    (!names.length || (names.length === 1 && clean(names[0]) === name));
  return !(generated(host) || (target === 'www.microsoft.com:443' && generated('www.microsoft.com')));
}

export function entryDomain(data, nodes) {
  const id = data.assigned_node_ids?.[0];
  const node = nodes.find((n) => n.id === id);
  return clean(node?.domain) || clean(node?.siteDomain);
}

export function bindEntryDomain(data, nodes, reset = false) {
  if (
    data.cdn_provider ||
    data.protocol === 'hysteria2' ||
    data.transport === 'ws' ||
    (data.security && data.security !== 'reality') ||
    (!reset && manualReality(data, nodes))
  )
    return data;
  const first = data.assigned_node_ids?.[0];
  // An unloaded inventory (e.g. no nodes.view) cannot prove a domain was removed.
  if (first && !nodes.some((node) => node.id === first)) return data;
  const domain = entryDomain(data, nodes);
  return {
    ...data,
    manual_reality: false,
    node_domain: domain || undefined,
    reality: {
      fingerprint: 'chrome',
      ...data.reality,
      dest: domain ? domain + ':8443' : undefined,
      serverNames: domain ? [domain] : undefined,
    },
  };
}
