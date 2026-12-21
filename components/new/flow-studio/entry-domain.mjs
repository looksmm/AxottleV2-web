// Older drafts have no source flag. Only the exact triplet written by
// Properties is recognisable as generated. Keep custom targets as a unit.
export function manualReality(data) {
  if (data.manual_reality === true) return true;
  const { dest, serverNames } = data.reality || {};
  const domain = data.node_domain;
  if (!domain && !dest && !serverNames?.length) return false;
  return !(domain && dest === domain + ':8443' && serverNames?.length === 1 && serverNames[0] === domain);
}

export function entryDomain(data, nodes) {
  const id = data.assigned_node_ids?.[0];
  return nodes.find((node) => node.id === id)?.domain?.trim() || '';
}

export function bindEntryDomain(data, nodes, reset = false) {
  if (
    data.cdn_provider ||
    data.protocol === 'hysteria2' ||
    data.transport === 'ws' ||
    (data.security && data.security !== 'reality') ||
    (!reset && manualReality(data))
  )
    return data;
  const first = data.assigned_node_ids?.[0];
  // An unloaded inventory (e.g. no nodes.view) cannot prove a domain was removed.
  if (first && !nodes.some((node) => node.id === first)) return data;
  const domain = entryDomain(data, nodes);
  return {
    ...data,
    manual_reality: undefined,
    node_domain: domain || undefined,
    reality: {
      fingerprint: 'chrome',
      ...data.reality,
      dest: domain ? domain + ':8443' : undefined,
      serverNames: domain ? [domain] : undefined,
    },
  };
}
