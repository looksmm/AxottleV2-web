// The catalog, published inlets and tunnel analytics are independent reads.
// Never attribute a measurement taken on another revision to the current Flow.
export const checks = {
  deployment: 'Развёртывание',
  resilience: 'Резерв',
  config: 'Конфигурация',
  capacity: 'Ресурсы',
  certificates: 'TLS',
  latency: 'Задержка',
  pool_eligibility: 'Пулы',
  regional_reachability: 'Регионы',
};
export const strategies = {
  leastPing: 'Низкая задержка',
  leastLoad: 'Стабильные пути',
  roundRobin: 'По кругу',
  random: 'Случайно',
};
const cellLabels = {
  deployment_apply_failed: 'Не применено',
  deployment_drift_detected: 'Нужна сверка',
  deployment_apply_in_progress: 'Применяется',
  deployment_partial: 'Частично',
  topology_single_point: 'Нет резерва',
  topology_redundant: 'Есть резерв',
  config_drift: 'Расхождение',
  config_ok: 'Совпадает',
  pool_catalog_missing: 'Пул удалён',
  pool_changes_waiting: 'Есть изменения',
  pool_runtime_below_minimum: 'Мало доступных',
  pool_catalog_below_minimum: 'Мало участников',
  pool_member_degraded: 'Есть сбой',
  certificate_expired: 'Истёк',
  certificate_expiring: 'Истекает',
  regional_not_configured: 'Не заданы',
  tunnel_failed: 'Сбой туннеля',
  tunnel_partial: 'Частичный сбой',
  tunnel_incomplete: 'Неполный замер',
};
export function metric(cell) {
  if (cell?.freshness === 'fresh' && Number.isFinite(cell.p95_latency_ms) && cell.p95_latency_ms > 0)
    return Math.round(cell.p95_latency_ms) + ' мс';
  return '—';
}
export function result(cell) {
  if (!cell) return ['muted', 'Нет данных'];
  const { status, code, freshness } = cell;
  const level = { critical: 'crit', warning: 'warn', ok: 'ok' }[status] || 'muted';
  if (freshness === 'stale' && /^(capacity_|pool_runtime_|pool_member_)/.test(code))
    return ['muted', 'Устарело'];
  if (status === 'unknown') {
    if (code === 'capacity_unavailable' && cell.agentless_nodes > 0 && cell.expected_evidence === 0)
      return ['muted', 'Без агента'];
    if (code === 'pool_runtime_unavailable') {
      const pools = Array.isArray(cell.pools) ? cell.pools : [cell];
      if (
        pools.length &&
        pools.every((p) => p?.agentless_members > 0 && p.agentless_members === p.applied_members)
      )
        return ['muted', 'Без агента'];
    }
    if (code === 'pool_runtime_partial') return ['muted', 'Частично'];
  }
  if (code === 'capacity_critical' || code === 'capacity_warning') {
    const name = { cpu: 'CPU', memory: 'Память', disk: 'Диск' }[cell.max_utilization_resource] || 'Ресурсы';
    return [
      level,
      name +
        (Number.isFinite(cell.max_utilization_percent)
          ? ' · ' + Math.round(cell.max_utilization_percent) + '%'
          : ''),
    ];
  }
  if (status === 'not_applicable') return ['muted', cellLabels[code] || 'Не требуется'];
  if (level === 'crit' || level === 'warn')
    return [
      level,
      cellLabels[code] || (metric(cell) !== '—' ? metric(cell) : level === 'crit' ? 'Сбой' : 'Внимание'),
    ];
  if (freshness === 'stale') return ['muted', 'Устарело'];
  if (freshness === 'partial') return ['muted', 'Частично'];
  if (status !== 'ok' || freshness !== 'fresh') return ['muted', cellLabels[code] || 'Нет данных'];
  return [level, cellLabels[code] || (metric(cell) !== '—' ? metric(cell) : 'Норма')];
}
const agentless = (m) => m.management_mode === 'agentless' || m.agent_status === 'agentless';
const validNodeId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(id);
export function agentReading(member) {
  if (agentless(member)) return ['muted', 'Без агента'];
  if (member.online === true) return ['ok', 'Агент в сети'];
  return member.online === false ? ['warn', 'Агент не в сети'] : ['muted', 'Нет замера'];
}
export function memberState(m) {
  const agent = agentReading(m);
  if (agent[0] !== 'ok') return agent;
  if (m.service === 'inactive') return ['crit', 'Служба остановлена'];
  const ports = m.inlets || [];
  if (ports.some((p) => p.status === 'missing')) return ['crit', 'Порт не слушает'];
  if (m.service !== 'active' || !ports.length || ports.some((p) => p.status !== 'listening'))
    return ['muted', 'Нет замера'];
  return ['ok', 'Слушает'];
}
export function poolMemberState(m) {
  if (!m.enabled) return ['muted', 'Выключен'];
  if (m.drained) return ['muted', 'Выведен'];
  if (agentless(m)) return ['muted', 'Без агента'];
  if (!m.agent_status || m.agent_status === 'unknown') return ['muted', 'Нет замера'];
  return m.agent_status === 'online' ? ['ok', 'В сети'] : ['warn', 'Нет связи'];
}
export function coverage(values) {
  const active = values.filter(([, status]) => !['Без агента', 'Выключен', 'Выведен'].includes(status));
  return active.length
    ? active.filter(([tone]) => tone === 'ok').length + ' / ' + active.length
    : values.some(([, status]) => status === 'Без агента')
      ? 'Без агента'
      : '—';
}

// Only link nodes identified by the applied version's analytics. The editable
// pool directory can already contain replacements for those nodes.
export function flowEvidence({ cells, members }) {
  const nodes = new Map(members.map((member) => [member.node_id, member]));
  const targets = (ids, name) =>
    [...new Set(ids)].flatMap((node_id) => {
      if (!validNodeId(node_id)) return [];
      const member = nodes.get(node_id);
      if (member && agentless(member)) return [];
      const label = member?.node_name || name;
      return [{ node_id, node_name: typeof label === 'string' && label.trim() ? label : node_id }];
    });
  const evidence = [];
  const capacity = cells?.capacity;
  if (capacity && capacity.freshness !== 'stale') {
    const alert = ['capacity_warning', 'capacity_critical'].includes(capacity.code);
    if (alert || capacity.agentless_nodes > 0 || capacity.code === 'capacity_partial')
      evidence.push({
        kind: 'capacity',
        cell: capacity,
        nodes: alert ? targets([capacity.max_utilization_node_id], capacity.max_utilization_node_name) : [],
      });
  }
  const eligibility = cells?.pool_eligibility;
  if (eligibility?.freshness !== 'stale' && Array.isArray(eligibility?.pools)) {
    for (const pool of eligibility.pools) {
      if (!pool || pool.freshness === 'stale' || (pool.status === 'ok' && !pool.agentless_members)) continue;
      const failed = pool.failed_runtime_members > 0 && Array.isArray(pool.failed_node_ids);
      evidence.push({ kind: 'pool', cell: pool, nodes: failed ? targets(pool.failed_node_ids) : [] });
    }
  }
  return evidence;
}

function state(flow, ready, cells, members) {
  const { applied, observed } = flow.state || {};
  if (
    ready?.pending ||
    applied?.transition === 'reconciliation_required' ||
    applied?.status === 'drift_detected'
  )
    return ['warn', 'Нужна сверка'];
  if (applied?.transition === 'failed') return ['crit', 'Не применено'];
  if (applied?.transition === 'applying') return ['muted', 'Применяется'];
  if (!flow.active_version_id) return ['muted', 'Черновик'];
  const fresh = observed?.freshness === 'fresh';
  if (
    (fresh && observed.status === 'critical') ||
    (cells?.tunnel?.status === 'critical' && cells.tunnel.freshness !== 'stale')
  )
    return ['crit', 'Сбой'];
  for (const key of ['capacity', 'certificates', 'regional_reachability', 'resilience']) {
    const c = cells?.[key];
    if (c?.status === 'critical' && c.freshness !== 'stale')
      return ['warn', key === 'capacity' ? result(c)[1] : checks[key] + ' · ' + result(c)[1]];
  }
  if (
    (fresh && observed.status === 'degraded') ||
    members.some((m) => ['warn', 'crit'].includes(memberState(m)[0])) ||
    [cells?.deployment, cells?.config].some((c) => c?.status === 'critical') ||
    [cells?.latency, cells?.tunnel].some(
      (c) =>
        c?.freshness !== 'stale' &&
        (c?.status === 'critical' || (c?.status === 'warning' && c?.code === 'tunnel_partial')),
    )
  )
    return ['warn', 'Есть сбой'];
  const pool = cells?.pool_eligibility;
  if (pool && pool.freshness !== 'stale') {
    // Equal-ranked catalog changes can precede a runtime failure in another pool.
    const changed = pool.code === 'pool_changes_waiting';
    const issue =
      changed && Array.isArray(pool.pools)
        ? pool.pools.find((p) => p?.code === 'pool_member_degraded' && p.freshness !== 'stale')
        : changed
          ? null
          : pool;
    if (issue && ['crit', 'warn'].includes(result(issue)[0]))
      return ['warn', checks.pool_eligibility + ' · ' + result(issue)[1]];
  }
  if (cells?.capacity?.code === 'capacity_warning' && result(cells.capacity)[0] === 'warn')
    return result(cells.capacity);
  if (
    cells?.tunnel
      ? cells.tunnel.status === 'ok' && cells.tunnel.freshness === 'fresh'
      : fresh && observed.status === 'healthy'
  )
    return ['ok', 'Работает'];
  if (cells?.tunnel?.freshness === 'stale' || observed?.freshness === 'stale')
    return ['muted', 'Замер устарел'];
  return ['muted', 'Нет замера'];
}
function current(byId, flow) {
  const value = byId.get(flow.id);
  return flow.active_version_id && value?.active_version_id === flow.active_version_id ? value : null;
}
export function directory(
  project,
  flows,
  pools,
  verification,
  analytics,
  now = Date.now(),
  unavailable = false,
) {
  const assigned = new Map();
  const inventory = new Map(verification.map((r) => [r.id, r]));
  const health = new Map(analytics.map((r) => [r.flow_id, r]));
  const rows = flows
    .filter((f) => f.project_id === project && f.status !== 'archived' && f.work_state !== 'archived')
    .map((flow) => {
      const ready = current(inventory, flow),
        raw = current(health, flow);
      const expired = Date.parse(raw?.tunnel?.expires_at) <= now;
      const stale = { status: 'unknown', freshness: 'stale', code: 'tunnel_stale' };
      const cells = unavailable
        ? { tunnel: stale }
        : expired
          ? { ...raw, tunnel: stale, latency: stale }
          : raw;
      const members = Array.isArray(ready?.members) ? ready.members : [];
      const item = {
        ...flow,
        ready,
        cells,
        members,
        entries: members.filter((m) => m.role === 'entry'),
        links: [],
        draft:
          !flow.active_version_id ||
          !!flow.state?.desired?.has_unapplied_changes ||
          flow.work_state === 'dirty',
        statusInfo: state(
          unavailable || expired ? { ...flow, state: { ...flow.state, observed: null } } : flow,
          ready,
          cells,
          members,
        ),
      };
      assigned.set(item.id, item);
      return item;
    });
  const groups = pools
    .filter((p) => p.project_id === project)
    .map((pool) => {
      const links = new Map();
      for (const ref of pool.flow_links || []) {
        const flow = assigned.get(ref.flow_id);
        if (!flow) continue;
        if (ref.source === 'active' && (!flow.active_version_id || ref.version_id !== flow.active_version_id))
          continue;
        if (ref.source === 'draft' && (ref.version_id !== flow.draft_version_id || !flow.draft)) continue;
        if (!links.has(flow.id)) links.set(flow.id, { id: flow.id, name: flow.name, sources: new Set() });
        links.get(flow.id).sources.add(ref.source);
      }
      for (const link of links.values())
        assigned.get(link.id).links.push({ id: pool.id, name: pool.name, sources: link.sources });
      return { ...pool, links: [...links.values()], members: pool.members || [] };
    });
  return { flows: rows, pools: groups };
}
export function visiblePools(flow) {
  const source = flow.active_version_id ? 'active' : 'draft';
  return flow.links.filter((link) => link.sources.has(source));
}
export function findRows(rows, query) {
  const q = query.trim().toLowerCase();
  return q
    ? rows.filter((row) =>
        [
          row.name,
          row.id,
          row.description,
          ...row.members.flatMap((m) => [m.node_name, m.relay_name, m.node_id]),
          ...row.links.map((l) => l.name),
        ].some((s) => typeof s === 'string' && s.toLowerCase().includes(q)),
      )
    : rows;
}
export const filters = {
  Все: () => true,
  Сбои: (r) => ['crit', 'warn'].includes(r.statusInfo[0]),
  'Без замера': (r) => ['Нет замера', 'Замер устарел'].includes(r.statusInfo[1]),
  Черновики: (r) => r.draft,
};

export function tunnelLabel(name) {
  if (name === 'entry') return 'Основной вход';
  if (name === 'connection') return 'Подключение Remnawave';
  if (name === 'template') return 'Шаблон подписки';
  const match = /^(ai_)?([rd])_([a-z0-9_-]+)$/i.exec(name);
  if (!match) return name || 'Маршрут';
  const [, ai, kind, node] = match;
  const group = kind === 'd' ? 'Прямой выход' : 'Вход';
  return [node.toUpperCase(), ai ? 'AI' : group].join(' · ');
}

export function traceLabel({ timing, node_source } = {}) {
  const parts = [];
  if (node_source === 'entry_fallback') parts.push('Привязка по входу');
  if (timing?.entry_family === 'ipv4') parts.push('Вход IPv4');
  if (timing?.entry_family === 'ipv6') parts.push('Вход IPv6');
  for (const [phase, label] of [
    ['connect', 'Локальный Xray'],
    ['tls', 'TLS в туннеле'],
    ['response', 'Ответ'],
  ]) {
    const ms = timing?.[phase + '_ms'];
    if (Number.isSafeInteger(ms) && ms >= 0)
      parts.push(label + ' ' + ms + ' мс' + (timing.phase === phase ? ' (обрыв)' : ''));
  }
  return parts.join(' · ');
}

export function siteLabel(status) {
  if (status === -1) return 'Главная страница не ответила по HTTPS';
  if (!Number.isInteger(status) || status < 100 || status > 599) return '';
  return 'Главная страница · HEAD / · HTTP ' + status;
}

export function setupProbe(check) {
  const { path, name, check_kind } = check.details || check;
  return [path || name, check_kind].some((kind) => kind === 'template' || kind === 'connection');
}

export function passedProbe(check) {
  return check.status === 'ok' && Number.isFinite(check.latency_ms) && check.latency_ms > 0;
}

export function showProbe(row, check) {
  if (!passedProbe(check) || check.site_http === -1 || (siteLabel(check.site_http) && check.site_http >= 400))
    return true;
  const member = probeMember(row, check);
  return !!member && agentReading(member)[0] === 'warn';
}

// Never infer a node from a route nickname. The current snapshot lacks
// node IDs, so only a single main entry is unambiguous in that view.
export function probeMember(row, check) {
  if (!row.active_version_id || row.ready?.pending || !check || setupProbe(check)) return null;
  const details = check.details || check;
  const path = details.path || details.name;
  if ((check.details || details.active_revision !== undefined) && details.active_revision !== row.active_version_id)
    return null;
  if (details.node_source === 'route_binding') {
    if (!validNodeId(check.node_id)) return null;
    return row.members.find((member) => member.node_id === check.node_id) || null;
  }
  if (path !== 'entry' || row.entries.length !== 1) return null;
  const member = row.entries[0];
  if (!validNodeId(member.node_id) || (check.node_id && check.node_id !== member.node_id)) return null;
  return member;
}

const optionalRows = (items, valid = () => true) =>
  items == null ||
  (Array.isArray(items) && items.every((item) => item && typeof item === 'object' && valid(item)));

export function validReadings(data, project, field) {
  const values = data?.[field];
  const key = field === 'flows' ? 'id' : 'flow_id';
  return (
    Array.isArray(values) &&
    (!data.project_id || data.project_id === project) &&
    values.every(
      (item) =>
        typeof item?.[key] === 'string' &&
        item[key] &&
        (!item.project_id || item.project_id === project) &&
        optionalRows(item.tunnel?.checks) &&
        optionalRows(item.members, (member) =>
          optionalRows(member.inlets, (inlet) => typeof inlet.protocol === 'string'),
        ),
    ) &&
    new Set(values.map((item) => item[key])).size === values.length
  );
}

export function validCatalog(data, project) {
  return (
    Array.isArray(data?.items) &&
    (!data.project_id || data.project_id === project) &&
    data.items.every(
      (x) =>
        x?.project_id === project &&
        typeof x.id === 'string' &&
        x.id &&
        typeof x.name === 'string' &&
        optionalRows(x.members) &&
        optionalRows(x.flow_links),
    ) &&
    new Set(data.items.map((x) => x.id)).size === data.items.length
  );
}

export function selection(saved, target) {
  if (target) return { query: '', chip: 'Все', selected: target };
  return {
    query: typeof saved?.query === 'string' ? saved.query : '',
    chip: Object.hasOwn(filters, saved?.chip) ? saved.chip : 'Все',
    selected: typeof saved?.selected === 'string' ? saved.selected : '',
  };
}

export function routeHistory(data, id) {
  if (data?.connection_unit_id !== id || !Array.isArray(data.probes) || !optionalRows(data.probes))
    return null;
  return data.probes.filter((item) => typeof item.details?.path === 'string' && item.details.path);
}
