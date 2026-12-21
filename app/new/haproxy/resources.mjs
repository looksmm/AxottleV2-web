export const sections = [
  { kind: 'instance', title: 'Серверы HAProxy', label: 'Сервер HAProxy' },
  { kind: 'pool', title: 'Пулы HAProxy', label: 'Пул HAProxy' },
  { kind: 'proxy', title: 'Внешние прокси', label: 'Внешний прокси' },
];
export function resourceTitle(kind, t, plural = false) {
  const section = sections.find((g) => g.kind === kind);
  const one = { instance: 'HAProxy server', pool: 'HAProxy pool', proxy: 'External proxy' };
  const many = { instance: 'HAProxy servers', pool: 'HAProxy pools', proxy: 'External proxies' };
  return plural ? t(section.title, many[kind]) : t(section.label, one[kind]);
}
export const keyFor = (item) => (item.kind === 'proxy' ? 'proxy:' : 'ha:') + item.id;
export const paths = {
  resources: 'connection-units/haproxy-park/resources',
  proxies: 'connection-units/proxy-park/items',
  groups: 'connection-units/proxy-park/groups',
  usage: 'connection-units/resource-park/usage',
  nodes: 'nodes',
};
const lists = { resources: 'resources', proxies: 'items', groups: 'groups', usage: 'links', nodes: 'items' };

export async function readDirectory(api, project, nodes) {
  const entries = Object.entries(paths).filter(([key]) => key !== 'nodes' || nodes);
  const results = await Promise.allSettled(
    entries.map(async ([, path]) => api.get(path, { timeout: 15000 })),
  );
  const data = { resources: [], proxies: [], groups: [], usage: [], nodes: [], errors: {} };
  results.forEach((result, index) => {
    const key = entries[index][0];
    const value = result.value?.[lists[key]];
    if (
      result.status === 'rejected' ||
      !Array.isArray(value) ||
      value.some(
        (row) =>
          !row ||
          (row.project_id && row.project_id !== project) ||
          (key === 'usage' ? !row.resource || !row.flow_id : !row.id) ||
          (key === 'resources' &&
            !(
              (row.kind === 'instance' && Array.isArray(row.spec?.instance?.listeners)) ||
              (row.kind === 'pool' && Array.isArray(row.spec?.pool?.members))
            )),
      ) ||
      (result.value?.project_id && result.value.project_id !== project)
    ) {
      data.errors[key] = true;
      return;
    }
    data[key] = value;
  });
  data.proxies = data.proxies.map((p) => ({ ...p, kind: 'proxy' }));
  return data;
}

export const membersOf = (item) => item?.spec?.pool?.members || [];
export const listenersOf = (item) => item?.spec?.instance?.listeners || [];
export const portOf = (listener) => listener?.port || listener?.listen_port;
export function connections(item, resources) {
  const result = [];
  const server = item.kind === 'instance';
  for (const pool of server ? resources.filter((r) => r.kind === 'pool') : [item]) {
    for (const member of membersOf(pool)) {
      if (server && member.instance_id !== item.id) continue;
      const instance = server
        ? item
        : resources.find((r) => r.kind === 'instance' && r.id === member.instance_id);
      const listener = listenersOf(instance).find((l) => l.id === member.listener_id);
      result.push({ item: server ? pool : instance, member, port: portOf(listener) });
    }
  }
  return result;
}

export function linkStatus(link) {
  if (link.pending) return ['warn', link.active ? 'Опубликован · сверка' : 'Требует сверки'];
  if (link.active) return ['ok', 'Опубликован'];
  if (link.unverified) return ['warn', link.draft ? 'Черновик · нужна сверка' : 'Нужна сверка'];
  return ['warn', 'Черновик'];
}

export function proxyMeasurement(item) {
  if (!item.enabled) return ['muted', 'Отключён'];
  if (!Number.isFinite(Date.parse(item.last_checked_at)) || item.health_status === 'unknown')
    return ['muted', 'Нет замера'];
  if (item.health_status === 'healthy')
    return ['ok', item.latency_ms != null ? item.latency_ms + ' мс' : 'Доступен'];
  if (item.health_status === 'unhealthy') return ['crit', 'Сбой HTTPS'];
  return ['muted', 'Нет замера'];
}

export function validPort(n) {
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}
export function nextPort(listeners) {
  const used = new Set(listeners.map(portOf));
  let n = 8443;
  while (used.has(n) && n <= 65535) n++;
  return n <= 65535 ? n : undefined;
}
export function needsCredentials(item, form) {
  return (
    !!item.has_credentials &&
    (item.address !== form.address.trim() || item.port !== form.port || item.proxy_type !== form.proxy_type)
  );
}
