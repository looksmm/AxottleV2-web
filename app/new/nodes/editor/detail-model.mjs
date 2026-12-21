import { availabilityReadingState } from '../../../../components/new/operations/availability.cjs';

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
export function tabName(search) {
  const key = new URLSearchParams(search).get('tab');
  return key === 'availability' ? 'monitoring' : key || 'overview';
}

// Independent availability results and history survive a change to agentless.
export function supportsTab(node, key) {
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
    Array.isArray(data?.nodes) &&
    data.nodes.length === 1 &&
    node?.id === id &&
    (!data.project || data.project === project) &&
    (!node.project_id || node.project_id === project) &&
    (!node.management_mode || node.management_mode === mode) &&
    (!data.now || Number.isFinite(Date.parse(data.now)))
  );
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
    if (!n.agentless && (n.expectService || n.checked != null))
      add('Remnanode', n.service, n.checked, 'services');
    if (n.expectRW || n.snapshot != null) add('Remnawave', n.rw, n.snapshot, n.agentless ? null : 'services');
  }
  if (!health) return rows;
  const v = health.nodes?.find((row) => row.id === n.id);
  const directoryTime = typeof asOf === 'number' ? asOf : Date.parse(asOf);
  // A fresh directory can arrive before (or instead of) the next health report.
  // Age the cached result too, without modifying its historical samples.
  const recorded = Date.parse(health.now) || directoryTime;
  const now = Math.max(recorded, directoryTime || 0);
  const updated = Date.parse(v?.updated_at);
  const expired =
    v?.updated_at !== undefined
      ? !Number.isFinite(updated) || updated > recorded + 60000 || now - updated > 180000
      : now - recorded > 180000;
  for (const [key, name] of [
    ['core', t('HTTPS с панели', 'HTTPS from panel')],
    ['xray', t('Туннели Xray', 'Xray tunnels')],
  ]) {
    const r = v?.sources?.[key];
    if (n.agentless && !r) continue;
    // Tunnel probes are attributed to the actual ingress. A standby or
    // relay may have no Xray sample of its own.
    if (key === 'xray' && !r && (n.standby || n.isRelay || n.routed === false)) continue;
    const age = Number.isSafeInteger(r?.at) && r.at > 0 ? Math.floor(now / 1000 - r.at) : null;
    const off = health.scheduler === false || v?.paused || (key === 'core' && health.https === false);
    const unsupported = key === 'core' && v?.supported === false && !r;
    const stale =
      expired ||
      v?.stale ||
      r?.stale ||
      !Number.isFinite(age) ||
      r.at * 1000 > recorded + 60000 ||
      (n.agentless && now - r.at * 1000 > 180000);
    // Older reports did not expose per-source incident confirmation.
    const state = Array.isArray(v?.incident_sources) ? availabilityReadingState(v, key, health) : null;
    const valid =
      !off &&
      !stale &&
      (state
        ? ['ok', 'incident', 'pending', 'recovering'].includes(state)
        : Number.isSafeInteger(r?.total) &&
          r.total > 0 &&
          Number.isSafeInteger(r.ok) &&
          r.ok >= 0 &&
          r.ok <= r.total);
    const progress = valid && (state === 'pending' || state === 'recovering');
    const success = valid && (state ? state === 'ok' : r.ok === r.total && r.code === 'ok');
    let value;
    if (off) value = t('Отключено', 'Disabled');
    else if (unsupported) value = t('Нет цели HTTPS', 'No HTTPS target');
    else if (!valid) value = r?.total && stale ? t('Устарело', 'Stale') : t('Нет замера', 'No samples');
    else if (progress)
      value = state === 'recovering' ? t('Восстановление', 'Recovery') : t('Перепроверка', 'Rechecking');
    else if (key === 'xray') value = r.ok + t(' из ', ' of ') + r.total;
    else value = success ? t('Доступен', 'Reachable') : t('Сбой HTTPS', 'HTTPS failed');
    add(
      name,
      {
        label: value,
        tone: !valid ? 'muted' : progress ? 'warn' : success ? 'good' : 'bad',
        progress: progress ? state : null,
        source: key,
        incomplete: !off && !valid,
      },
      !Number.isFinite(age) || age < -60 ? null : Math.max(age, 0),
      'monitoring',
    );
  }
  return rows;
}

export function diagnosis(n, rows, t = ru, healthError = false) {
  const failed = rows.filter((r) => r.tone === 'bad');
  const primary = failed[0],
    issue = n.notices[0] || n.agent;
  if (primary) {
    const reasons = failed
      .slice(1)
      .map((r) =>
        r.source === 'xray'
          ? t('Проверки Xray прошли ', 'Xray checks passed · ') + r.label
          : r.name === 'Remnawave'
            ? t('Нет связи с Remnawave', 'Remnawave disconnected')
            : r.name + ' · ' + r.label,
      );
    if (primary.name === 'Remnanode' && failed.some((r) => r.source === 'xray')) {
      const probe = failed.find((r) => r.source === 'xray');
      return {
        tone: 'bad',
        title: 'Remnanode ' + primary.label.toLowerCase(),
        body:
          t('Успешных проверок Xray — ', 'Xray checks passed · ') +
          probe.label +
          '.' +
          (n.agent.tone === 'good' ? t(' Агент на связи.', ' Agent online.') : ''),
        tab: primary.tab,
      };
    }
    if (n.agent.tone === 'good') reasons.push(t('Агент на связи', 'Agent online'));
    return {
      tone: 'bad',
      title: primary.name + ' ' + primary.label.toLowerCase(),
      body: reasons.join('. ') || t('Проверьте результаты последнего опроса.', 'Check the latest results.'),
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
    tab: n.agentless ? null : n.isRelay ? 'relay' : n.missing ? 'agent' : 'services',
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
  const history = Array.isArray(health?.nodes) && health.nodes.find((row) => row?.id === id)?.history;
  const hist = Array.isArray(history) ? history.filter((entry) => Number.isFinite(entry?.at)) : [];
  const last = {};
  for (const r of hist.sort((a, b) => a.at - b.at)) {
    if (
      !['core', 'xray'].includes(r.source) ||
      r.stale ||
      !Number.isInteger(r.total) ||
      r.total < 1 ||
      !Number.isInteger(r.ok) ||
      r.ok < 0 ||
      r.ok > r.total
    )
      continue;
    const ok = r.code === 'ok' && r.ok === r.total;
    const prev = last[r.source];
    last[r.source] = ok;
    if (prev === ok || prev === undefined) continue;
    const name =
      r.source === 'core' ? t('HTTPS с панели', 'HTTPS from panel') : t('Туннели Xray', 'Xray tunnels');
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
