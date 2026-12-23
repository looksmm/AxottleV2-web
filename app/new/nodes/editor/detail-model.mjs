import {
  availabilityReadingState,
  statisticsOnly,
  orderedHistory,
  outcome,
  sourceLifetime,
} from '../../../../components/new/operations/availability.cjs';

const ru = (label, _english) => label;
export const channels = [
  {
    id: 'network',
    label: 'Сеть',
    axes: [
      ['rx', 'Приём'],
      ['tx', 'Передача'],
    ],
  },
  { id: 'cpu', label: 'CPU', axes: [['cpu', 'CPU']] },
  { id: 'memory', label: 'ОЗУ', axes: [['memory', 'ОЗУ']] },
  { id: 'disk', label: 'Диск', axes: [['disk', 'Диск']] },
];
export const timeLabel = (ms) =>
  new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
export const number = (value, t = ru) =>
  value.toLocaleString(t('ru-RU', 'en-GB'), { maximumFractionDigits: 2 });

export function diskWindow(data, hours) {
  const s = data?.storage;
  const now = Date.parse(data?.as_of);
  const at = Date.parse(s?.at);
  if (!s || data.hours !== hours || ![1, 6].includes(hours) || !Number.isFinite(now - at) ||
      at > now || now - at > hours * 3600000 || !Number.isSafeInteger(s.total) ||
      s.total <= 0 || !Number.isSafeInteger(s.used) || s.used < 0 || s.used > s.total) return null;
  const first = Date.parse(s.first_at);
  const comparable = s.stable === true && first >= now - hours * 3600000 && at - first >= 60000 &&
    Number.isSafeInteger(s.first_used) && s.first_used >= 0 && s.first_used <= s.total;
  return {
    at, first, total: s.total, free: s.total - s.used,
    stale: now - at > 900000,
    change: comparable ? s.used - s.first_used : null,
  };
}

export function diskSize(bytes, t = ru) {
  const units = [t('Б', 'B'), t('КиБ', 'KiB'), t('МиБ', 'MiB'), t('ГиБ', 'GiB'), t('ТиБ', 'TiB')];
  const i = Math.min(units.length - 1, Math.floor(Math.log2(Math.max(1, Math.abs(bytes))) / 10));
  return number(bytes / 1024 ** i, t) + ' ' + units[i];
}
export function tabName(search) {
  const key = new URLSearchParams(search).get('tab');
  return key === 'availability' ? 'monitoring' : key || 'overview';
}

// Independent availability results and history survive a change to agentless.
export function supportsTab(node, key) {
  if (node?.node_type === 'subscription' && ['services', 'warp', 'relay', 'site'].includes(key)) return false;
  if (key === 'monitoring' && node?.management_mode === 'axottle_managed' && node.node_type === 'bot_runner')
    return false;
  return (
    node?.management_mode !== 'agentless' || !['agent', 'metrics', 'services', 'warp', 'relay'].includes(key)
  );
}

export function showInstallStatus(node, active) {
  // Before registration a new node is still managed and an imported one is unmanaged.
  return active === 'overview' && node.management_mode !== 'agentless';
}

export function eventTarget(tab, sections, all) {
  const target = sections.some(([key]) => key === tab) ? tab : 'events';
  return all && target === 'events' ? null : target;
}

export function siteReasons(reasons, agentless) {
  return (reasons || []).filter(
    ({ code }) => !agentless || (!code?.startsWith('agent_') && code !== 'cdn_agent_required'),
  );
}

// Slots are aligned with the server clock. Preserve missing minutes and
// individual missing counters even when another series has a reading.
export function chartWindow(data, hours, channel) {
  const count = 60 * hours;
  const stop = Math.floor(Date.parse(data?.as_of) / 60000);
  if (!Number.isFinite(stop) || data.hours !== hours || !Array.isArray(data.samples)) return null;
  const start = stop - count;
  const points = Array.from({ length: count + 1 }, (_, i) => ({ ms: (start + i) * 60000 }));
  for (const sample of data.samples) {
    const pt = points[Math.floor(Date.parse(sample?.at) / 60000) - start];
    if (!pt) continue;
    for (const [key] of channel.axes) {
      const value = sample[key];
      if (Number.isFinite(value) && value >= 0 && (channel.id === 'network' || value <= 100)) pt[key] = value;
    }
  }
  const values = points.flatMap((pt) => channel.axes.map(([key]) => pt[key]).filter(Number.isFinite));
  const peak = Math.max(0, ...values);
  const pow = 10 ** Math.floor(Math.log10(peak || 1));
  const max =
    channel.id === 'network' ? Math.max(0.04, [1, 2, 4, 8, 10].find((v) => v * pow >= peak) * pow) : 100;
  return { points, max, hasSamples: values.length > 0 };
}

export function segments(points, key, max) {
  const paths = [];
  let path;
  for (const [i, p] of points.entries()) {
    if (!Number.isFinite(p[key])) {
      path = null;
      continue;
    }
    if (!path) {
      path = [];
      paths.push(path);
    }
    path.push([(i * 600) / (points.length - 1), 160 * (1 - p[key] / max)]);
  }
  return paths;
}

export function validAvailability(data, id, project, mode) {
  const node = data?.nodes?.[0];
  return (
    !data?.error &&
    data?.ok !== false &&
    data?.success !== false &&
    Array.isArray(data?.nodes) &&
    data.nodes.length === 1 &&
    node?.id === id &&
    (!data.project || data.project === project) &&
    (!node.project_id || node.project_id === project) &&
    (!node.management_mode || node.management_mode === mode) &&
    ['scheduler', 'https', 'peers'].every((key) => data[key] == null || typeof data[key] === 'boolean') &&
    ['paused', 'stale', 'supported'].every((key) => node[key] == null || typeof node[key] === 'boolean') &&
    ['peer_ids', 'incident_sources', 'recovering_sources', 'partial_sources', 'history'].every(
      (key) => node[key] == null || Array.isArray(node[key]),
    ) &&
    (node.sources == null || (typeof node.sources === 'object' && !Array.isArray(node.sources))) &&
    (data.now === undefined || (typeof data.now === 'string' && Date.parse(data.now) > 0))
  );
}

// A source can expire while the directory refresh is pending. Keep one
// deadline for the card instead of a separate timer for every peer.
export function nextCheckExpiry(health, now) {
  const node = health?.nodes?.[0];
  if (!node || health.scheduler === false || node.paused || node.stale || !Number.isFinite(now))
    return Infinity;
  const recorded = Date.parse(health.now);
  const updated = node.updated_at === undefined ? recorded : Date.parse(node.updated_at);
  let deadline = Math.min(recorded, updated) + 180001;
  if (!(deadline > now)) return Infinity;
  const partialUntil = Date.parse(node.expires_at);
  if (node.signal?.status === 'partial' && partialUntil > now) deadline = Math.min(deadline, partialUntil);
  for (const [key, r] of Object.entries(node.sources || {})) {
    if (r?.stale || !Number.isSafeInteger(r?.at) || r.at <= 0) continue;
    const expires = r.at * 1000 + sourceLifetime(node, key, health) + 1;
    if (expires > now && expires < deadline) deadline = expires;
  }
  return deadline;
}

export function checkRows(n, health, asOf, t = ru) {
  const rows = [];
  function add(name, v, age, tab) {
    rows.push({ name, ...v, age, tab });
  }
  if (!n.agentless) add(t('Агент Axottle', 'Axottle agent'), n.agent, n.heartbeat, 'agent');
  if (n.isRelay && !n.agentless) {
    const backend = { nginx: 'Nginx Stream', systemd: 'systemd' }[n.relay?.backend] || t('Мост', 'Bridge');
    add([backend, n.relay?.target].filter(Boolean).join(' → '), n.service, n.checked, 'relay');
  } else {
    if (!n.agentless && n.expectService) add('Remnanode', n.service, n.checked, 'services');
    if (n.expectRW || n.snapshot != null) add('Remnawave', n.rw, n.snapshot, n.agentless ? null : 'services');
  }
  if (!health) return rows;
  const v = health.nodes?.find((row) => row.id === n.id);
  if (!v) return rows;
  const directoryTime = typeof asOf === 'number' ? asOf : Date.parse(asOf);
  // A fresh directory can arrive before (or instead of) the next health report.
  // Age the cached result too, without modifying its historical samples.
  const recorded = Date.parse(health.now) || directoryTime;
  const now = Math.max(recorded, directoryTime || 0);
  const updated = Date.parse(v?.updated_at);
  const expired =
    v.updated_at !== undefined
      ? !Number.isFinite(updated) || updated > recorded + 60000 || now - Math.min(updated, recorded) > 180000
      : now - recorded > 180000;
  const labels = {
    stale: t('Устарело', 'Stale'),
    unknown: t('Недостаточно данных', 'Insufficient data'),
    recorded: t('Сохранённый замер', 'Saved sample'),
    missing: t('Нет замера', 'No samples'),
    off: t('Отключено', 'Disabled'),
    paused: health.scheduler === false ? t('Отключено', 'Disabled') : t('На паузе', 'Paused'),
    pending: t('Перепроверка', 'Rechecking'),
    partial: t('Часть маршрутов', 'Some routes'),
    recovering: t('Восстановление', 'Recovery'),
  };
  function reading(key) {
    const r = v.sources?.[key];
    const state = availabilityReadingState(v, key, health, now);
    if (!r || ['off', 'paused'].includes(state)) return state;
    if (!Number.isFinite(now)) return 'unknown';
    if (expired || r.at * 1000 > recorded + 60000) return 'stale';
    // Before confirmation counters, legacy cards received just a sample
    // and no management mode. Keep the sample result for that format.
    if (!v.management_mode && !Array.isArray(v.incident_sources) && state === 'pending' && r.ok < r.total)
      return 'incident';
    return state;
  }
  function result(name, source, state, label, age) {
    const progress = ['pending', 'recovering'].includes(state);
    const tone = progress ? 'warn' : state === 'ok' ? 'good' : state === 'incident' ? 'bad' : 'muted';
    add(
      name,
      {
        label: label || labels[state],
        state,
        tone,
        source,
        progress: progress ? state : null,
        incomplete: tone === 'muted' && !['paused', 'off', 'partial'].includes(state),
      },
      age,
      'monitoring',
    );
  }
  const bridge = !n.agentless && v.relay != null;
  for (const [key, name] of [
    ['core', bridge ? t('HTTPS через мост', 'HTTPS via relay') : t('HTTPS с панели', 'HTTPS from panel')],
    ['xray', t('Туннели Xray', 'Xray tunnels')],
  ]) {
    const r = v.sources?.[key];
    if (n.agentless && (!r || (key === 'core' && r.revision?.startsWith?.('relay:')))) continue;
    if (key === 'xray' && (n.subscription || (!r && (n.standby || n.isRelay || n.routed === false)))) continue;
    const age = Number.isSafeInteger(r?.at) && r.at > 0 ? Math.floor(now / 1000 - r.at) : null;
    const state = reading(key);
    let value;
    if (state === 'off' && key === 'core' && health.https !== false)
      value = bridge
        ? t('Мост не подтверждён', 'Relay not verified')
        : t('Нет цели HTTPS', 'No HTTPS target');
    if (state === 'ok' || state === 'incident')
      value =
        key === 'xray'
          ? r.ok + t(' из ', ' of ') + r.total
          : state === 'ok'
            ? t('Доступен', 'Reachable')
            : t('Сбой HTTPS', 'HTTPS failed');
    result(name, key, state, value, !Number.isFinite(age) || age < -60 ? null : Math.max(age, 0));
  }
  // Aggregate peers on the card. The monitoring tab has the full list and
  // individual timestamps, so do not ascribe a single probe age to the set.
  if (
    !n.isRelay &&
    !n.agentless &&
    !bridge &&
    health.peers &&
    v.supported &&
    !v.paused &&
    health.scheduler !== false
  ) {
    const peers = new Set([...(v.peer_ids || []), ...Object.keys(v.sources || {})]);
    const states = [...peers].filter((key) => key && ![n.id, 'core', 'xray'].includes(key) && !statisticsOnly(v, key)).map(reading);
    if (states.length) {
      const state = ['incident', 'recovering', 'pending', 'partial', 'stale', 'unknown', 'missing', 'ok'].find((s) =>
        states.includes(s),
      );
      const failures = states.filter((s) => s === 'incident').length;
      const label = failures
        ? t('Сбой · ', 'Failed · ') + failures
        : state === 'ok'
          ? t('Успешно · ', 'Passed · ') + states.length
          : null;
      result(t('Проверки с других нод', 'Peer checks'), 'peers', state, label, null);
    }
  }
  return rows;
}

export function diagnosis(n, rows, t = ru, healthError = false) {
  const failed = rows.filter((r) => r.tone === 'bad');
  const primary = failed[0],
    issue = n.notices[0] || n.agent;
  if (primary) {
    let title = primary.name + ' ' + primary.label.toLowerCase();
    const reasons = [];
    if (primary.tab === 'agent') {
      title = t('Нет связи с агентом Axottle', 'Axottle agent offline');
      reasons.push(
        t(
          'Панель не получает свежих отчётов. Проверьте службу агента и связь с панелью',
          'No recent reports. Check the agent service and its connection to the panel',
        ),
      );
    }
    if (primary.source === 'xray')
      reasons.push(t('Как минимум один запрос через Xray не прошёл', 'One or more requests through Xray failed'));
    if (primary.source === 'core') {
      title = primary.name + ' · ' + primary.label;
      reasons.push(t('Проверьте цель HTTPS и сертификат', 'Check the HTTPS target and certificate'));
    }
    for (const r of rows) {
      if (r === primary) continue;
      if (r.source === 'xray' && (r.state === 'ok' || r.state === 'incident'))
        reasons.push(t('Успешных проверок Xray · ', 'Xray checks passed · ') + r.label);
      else if (r.tone === 'bad' || (r.source === 'core' && r.state === 'ok'))
        reasons.push(r.name + ' · ' + r.label);
    }
    if (!n.agentless && n.agent.tone === 'good') reasons.push(t('Агент на связи', 'Agent online'));
    return {
      tone: 'bad',
      title,
      body: reasons.length
        ? reasons.join('. ') + '.'
        : t('Проверьте результаты последнего опроса.', 'Check the latest results.'),
      tab: primary.tab,
    };
  }
  if (n.metrics.some((m) => m.tone) && ['bad', 'warn'].includes(issue.tone))
    return { tone: issue.tone, title: issue.label, body: issue.reason, tab: 'metrics' };
  const pending = rows.filter((r) => r.progress);
  if (pending.length) {
    const recovering = pending.some((r) => r.progress === 'recovering');
    return {
      tone: 'warn',
      title: recovering
        ? t('Восстановление не подтверждено', 'Recovery unconfirmed')
        : t('Сбой не подтверждён', 'Failure unconfirmed'),
      body: pending.map((r) => r.name + ' · ' + r.label.toLowerCase()).join('. '),
      tab: 'monitoring',
    };
  }
  const incomplete = rows.filter((r) => r.incomplete);
  if (incomplete.length && (issue.tone === 'good' || issue.tone === 'idle'))
    return {
      tone: 'muted',
      title: t('Проверки неполны', 'Incomplete checks'),
      body: incomplete.map((r) => r.name + ' · ' + r.label.toLowerCase()).join('. '),
      tab: 'monitoring',
    };
  if (healthError && issue.tone === 'good')
    return {
      tone: 'muted',
      title: t('Проверки неполны', 'Incomplete checks'),
      body: t(
        'Доступность ноды не подтверждена. Обновите результаты проверок.',
        'Node availability is unconfirmed. Refresh the check results.',
      ),
      tab: 'monitoring',
    };
  if (n.agentless && !n.notices.length)
    return {
      tone: n.agent.tone,
      title: n.agent.label,
      body: t(
        'По выбору владельца панель не ждёт отчётов о связи, нагрузке и службах.',
        'The owner disabled reporting for heartbeats, resource usage and services.',
      ),
      tab: null,
    };
  return {
    tone: issue.tone,
    title: issue.label,
    body: issue.reason,
    tab: n.agentless ? null : n.isRelay ? 'relay' : n.missing || n.subscription ? 'agent' : 'services',
  };
}

export function timeline(events, health, id, t = ru) {
  const items = (Array.isArray(events) ? events : [])
    .filter((ev) => ev && (!ev.node_id || ev.node_id === id))
    .map((ev) => ({
      key: 'e' + ev.id,
      at: Date.parse(ev.created_at),
      label: ev.message || ev.title || ev.kind,
      tone:
        ev.kind === 'remnanode.state' && ev.details?.to === 'active'
          ? 'good'
          : ['error', 'critical', 'crit'].includes(ev.severity)
            ? 'bad'
            : ['warn', 'warning'].includes(ev.severity)
              ? 'warn'
              : 'muted',
      tab: ev.kind === 'remnanode.state' ? 'services' : 'events',
      marker:
        ev.kind === 'remnanode.state'
          ? ev.details?.to === 'active'
            ? t('Запуск', 'Start')
            : t('Остановка', 'Stop')
          : null,
    }));
  // Watch history contains samples, not incident changes.
  const node = Array.isArray(health?.nodes) && health.nodes.find((row) => row?.id === id);
  const history = node ? orderedHistory(node, Date.parse(health.now) / 1000) : [];
  const last = {};
  for (const r of history.reverse()) {
    if (!['core', 'xray'].includes(r.source) || r.stale || outcome(r) === 'unknown') continue;
    const ok = outcome(r) === 'passed';
    const prev = last[r.source];
    last[r.source] = ok;
    if (prev === ok || prev === undefined) continue;
    const name =
      r.source === 'xray'
        ? t('Туннели Xray', 'Xray tunnels')
        : node.relay
          ? t('HTTPS через мост', 'HTTPS via relay')
          : t('HTTPS с панели', 'HTTPS from panel');
    items.push({
      key: r.source + r.at,
      at: r.at * 1000,
      tone: ok ? 'good' : 'bad',
      tab: 'monitoring',
      label:
        name + ' · ' + (ok ? t('проверка пройдена', 'check passed') : r.ok + t(' из ', ' of ') + r.total),
      marker: ok ? t('Восстановление', 'Recovery') : t('Сбой проверки', 'Check failed'),
    });
  }
  return items
    .filter((e) => Number.isFinite(e.at) && typeof e.label === 'string')
    .sort((a, b) => b.at - a.at);
}

function siteAge(site, now) {
  const start = Date.parse(site.metadata?.last_install_scheduled_at || site.updated_at || site.created_at);
  return Number.isFinite(start) ? Math.max(0, now - start) : null;
}
export function siteDelay(site, now = Date.now()) {
  const age = siteAge(site, now);
  return age === null || age >= 720000 ? 30000 : age >= 120000 ? 12000 : 4000;
}
export function siteWait(site, now = Date.now(), t = ru) {
  const age = siteAge(site, now);
  if (age === null)
    return t('Нет времени старта. Проверьте задачу агента', 'No start time. Check the agent task');
  return (
    (age >= 720000
      ? t('Подтверждение задерживается. Откройте задачу агента', 'Confirmation overdue. Open the agent task')
      : t('Ожидаем подтверждения агента', 'Waiting for agent confirmation')) +
    ' · ' +
    Math.floor(age / 60000) +
    t(' мин ', ' min ') +
    (Math.floor(age / 1000) % 60) +
    t(' с', ' s')
  );
}

export function taskFilter(search) {
  const status = new URLSearchParams(search).get('status');
  return ['pending', 'leased', 'running', 'failed', 'succeeded', 'canceled'].includes(status) ? status : '';
}
export function taskRows(result, node, id, status) {
  const tasks = id ? [result] : result?.tasks;
  if (
    !Array.isArray(tasks) ||
    !tasks.every(
      (r) =>
        r?.node_id === node &&
        (!id || r.id === id) &&
        (id || !status || status === r.status) &&
        typeof r.status === 'string' &&
        typeof r.kind === 'string' &&
        typeof r.id === 'string' &&
        r.id,
    )
  )
    throw Error();
  return tasks;
}
