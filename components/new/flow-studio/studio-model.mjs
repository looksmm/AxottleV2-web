export function editorId(pathname, pool) {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length !== 3 || parts[0] !== 'new' || parts[1] !== (pool ? 'node-groups' : 'connection-units'))
    return '';
  try {
    const id = decodeURIComponent(parts[2]);
    return id && !['.', '..'].includes(id) && !/[/?#\\]/.test(id) ? id : '';
  } catch {
    return '';
  }
}
export function catalogUrl(pool, search) {
  const params = new URLSearchParams(search);
  if (params.get('from') === 'resources') {
    const key = params.get('resource');
    return '/new/haproxy' + (key ? '?resource=' + encodeURIComponent(key) : '');
  }
  return pool
    ? '/new/node-groups'
    : params.get('from') === 'overview'
      ? '/new/connection-units/verification'
      : '/new/connection-units';
}
export function ownsDiagram(project, id, unit, res, source) {
  return (
    unit?.id === id &&
    unit.project_id === project &&
    !!res &&
    (!res.project_id || res.project_id === project) &&
    (!res.flow_id || res.flow_id === id) &&
    (!source ||
      ((!source.bundle_id || source.bundle_id === id) && source.version_id === unit.draft_version_id))
  );
}
export function paletteLabel(key) {
  return (
    {
      gateway_root: 'Delivery point',
      gateway: 'Gateway',
      entry_node: 'Entry node',
      transit_node: 'Transit node',
      tcp_relay: 'TCP relay',
      l4_relay: 'HAProxy',
      external_ingress: 'External entry',
      external_transit_node: 'External transit node',
      external_proxy: 'External proxy',
      blackhole: 'Block traffic',
      pool_output: 'Continue flow',
      route_rule: 'Routing rule',
      internet: 'Internet',
      warp: 'WARP exit',
      geo_asset: 'Geo',
    }[key] || key
  );
}
