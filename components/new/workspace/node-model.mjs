export const resources = [
  { key: 'cpu', name: 'CPU', warn: 75, critical: 90 },
  { key: 'memory', name: 'ОЗУ', warn: 80, critical: 90 },
  { key: 'disk', name: 'Диск', warn: 85, critical: 95 },
];
export const filters = [
  ['all', 'Все', () => true],
  ['routes', 'В маршрутах', (n) => n.routed],
  ['issues', 'Проблемы', (n) => n.problem],
  ['missing', 'Без свежих данных', (n) => n.missing],
  ['standby', 'Резерв', (n) => n.standby],
];
export const orders = [
  { value: 'issues', label: 'Сначала проблемы' },
  { value: 'name', label: 'По названию' },
  ...resources.map((r) => ({
    value: r.key,
    label: 'По ' + (r.key === 'disk' ? 'диску' : r.name),
  })),
];
// Watch uses separate deadlines for heartbeat, service and inspection results.
// Metric samples follow the 15 minute window used by Flow. The clock comes
// from this response, even if the operator's computer is in another time zone.
const ttl = { heartbeat: 120, service: 360, relay: 660, metrics: 900, snapshot: 180 };
const roleRU = {
  entry: 'Вход',
  transit: 'Выход',
  exit: 'Выход',
  utility: 'Служебная',
  relay: 'Ретранслятор',
};
const state = (tone, label) => ({ tone, label });
const unknown = (t) => state('muted', t('Нет данных', 'No data'));
const stale = (t) => state('muted', t('Устарело', 'Stale'));
export const metricLabel = (r, t) => t(r.name, { cpu: 'CPU', memory: 'RAM', disk: 'Disk' }[r.key]);
function age(evidence, when, delay = evidence.delay) {
  const seconds = (Date.parse(evidence.as_of) - Date.parse(when)) / 1000;
  // A timestamp outside the allowed skew at collection must never become
  // a valid observation by sitting in the browser for another minute.
  return !Number.isFinite(seconds) || seconds < -60 ? null : Math.floor(Math.max(0, seconds) + delay);
}
const recent = (elapsed, limit) => elapsed !== null && elapsed <= limit;
const ru = (label, _english) => label;
export function ago(seconds, t = ru) {
  if (seconds == null) return t('Нет замера', 'No samples');
  if (seconds < 60) return seconds + t(' с', ' s');
  if (seconds < 3600) return Math.floor(seconds / 60) + t(' мин', ' min');
  if (seconds < 86400) return Math.floor(seconds / 3600) + t(' ч', ' h');
  return Math.floor(seconds / 86400) + t(' дн.', ' d');
}
export function percent(value, t = ru) {
  if (value == null) return '—';
  if (value > 0 && value < 0.1) return t('<0,1%', '<0.1%');
  return value.toLocaleString(t('ru-RU', 'en-GB'), { maximumFractionDigits: 1 }) + '%';
}
function loads(evidence, t) {
  const m = evidence.metrics;
  const elapsed = age(evidence, m?.measured_at);
  const fresh =
    !evidence.unavailable &&
    recent(elapsed, ttl.metrics) &&
    recent(age(evidence, m?.received_at), ttl.metrics);
  const metrics = resources.map((r) => {
    const x = m?.[r.key];
    const value = fresh && Number.isFinite(x) && x >= 0 && x <= 100 ? x : null;
    return {
      ...r,
      name: metricLabel(r, t),
      value,
      tone: value >= r.critical ? 'bad' : value >= r.warn ? 'warn' : '',
    };
  });
  return { elapsed, metrics, fresh };
}
function agentStatus(row, e, t) {
  if (row.management_mode === 'unmanaged') return state('muted', t('Не управляется', 'Unmanaged'));
  const elapsed = age(e, e.heartbeat_at);
  if (
    e.unavailable ||
    e.delay > ttl.heartbeat ||
    (row.agent_status === 'online' &&
      elapsed > ttl.heartbeat &&
      recent(age(e, e.heartbeat_at, 0), ttl.heartbeat))
  )
    return { ...state('muted', t('Данные устарели', 'Outdated data')), stale: true };
  if (row.agent_status === 'offline' || (row.agent_status === 'online' && elapsed > ttl.heartbeat))
    return state('bad', t('Нет связи', 'Offline'));
  if (e.has_agent === false || row.agent_status === 'not_installed')
    return state('muted', t('Не установлен', 'Not installed'));
  if (row.agent_status === 'online' && recent(elapsed, ttl.heartbeat))
    return state('good', t('В сети', 'Online'));
  return state('muted', t('Нет отчёта', 'No report'));
}
function remnanode(e, t) {
  const report = e.remnanode;
  const elapsed = age(e, report?.at);
  if (e.unavailable || elapsed == null) return unknown(t);
  if (!recent(elapsed, ttl.service)) return stale(t);
  if (report.state === 'absent') return state('bad', t('Не установлен', 'Not installed'));
  if (report.state === 'activating') return state('muted', t('Запускается', 'Starting'));
  if (report.state === 'active') return state('good', t('Работает', 'Active'));
  return ['failed', 'inactive', 'exited', 'dead', 'stopped'].includes(report.state)
    ? state('bad', t('Остановлен', 'Stopped'))
    : unknown(t);
}
function snapshot(row, e, t) {
  if (row.remnawave_status === 'disabled') return state('muted', t('Отключена', 'Disabled'));
  const elapsed = age(e, row.remnawave_status_updated_at);
  if (e.unavailable || elapsed == null) return unknown(t);
  if (!recent(elapsed, ttl.snapshot)) return stale(t);
  if (row.remnawave_status === 'connected') return state('good', t('На связи', 'Connected'));
  if (row.remnawave_status !== 'disconnected') return unknown(t);
  return row.status === 'disabled' || row.traffic_status === 'disabled'
    ? state('muted', t('Отключена от трафика', 'Traffic disabled'))
    : state('bad', t('Нет связи', 'Offline'));
}

// Only the directory carries this permission-scoped summary. A healthy agent
// says nothing about the path a client uses. Do not fetch a report per node.
function availabilityNotice(report, asOf, now, t) {
  if (!['incident', 'pending', 'recovering'].includes(report?.status)) return null;
  const updated = Date.parse(report.updated_at);
  const end = Date.parse(report.expires_at);
  const expires = Math.min(end, updated + 180000);
  if (!(updated > 0) || !(end > 0) || !(asOf > 0) || updated > asOf + 60000 || Math.max(asOf, now) >= expires)
    return {
      ...state('muted', t('Замер устарел', 'Stale check')),
      reason: t(
        'Нет свежего подтверждения доступности ноды.',
        'Node availability has not been confirmed recently.',
      ),
      availability: 'stale',
    };
  const labels = {
    incident: [
      t('Сбой доступности', 'Availability incident'),
      t(
        'Проверки доступности подтвердили сбой. Откройте отчёт, чтобы увидеть источник.',
        'Availability checks confirmed a problem. Open the report to see which check failed.',
      ),
    ],
    pending: [
      t('Перепроверка', 'Rechecking'),
      t(
        'Доступность перепроверяется. Сбой пока не подтверждён.',
        'Availability is being rechecked. A failure has not been confirmed.',
      ),
    ],
    recovering: [
      t('Восстановление', 'Recovering'),
      t(
        'Повторная проверка прошла. Ждём подтверждения восстановления доступности.',
        'A check passed. Waiting for confirmation that availability has recovered.',
      ),
    ],
  };
  const [label, reason] = labels[report.status];
  return {
    ...state(report.status === 'incident' ? 'bad' : 'warn', label),
    reason,
    availability: report.status,
    expires,
  };
}
function inspect(e, t) {
  const r = e.relay;
  if (!r) return unknown(t);
  if (r.state === 'disabled') return state('muted', t('Отключён', 'Disabled'));
  if (r.state !== 'verified') return state('muted', t('Настраивается', 'Configuring'));
  if (e.unavailable) return unknown(t);
  if (r.observation === 'pending') return state('muted', t('Ожидаем ответ', 'Pending'));
  if (r.observation === 'stale') return stale(t);
  if (r.observation != null && r.observation !== 'fresh') return unknown(t);
  const elapsed = age(e, r.checked_at);
  if (elapsed == null) return unknown(t);
  if (!recent(elapsed, ttl.relay)) return stale(t);
  if (r.verified === true) return state('good', t('Мост доступен', 'Bridge reachable'));
  return r.verified === false ? state('bad', t('Сбой моста', 'Bridge failed')) : unknown(t);
}
function diagnose(n, t) {
  const { agent, rw, service, isRelay, metrics, managed, disabled, standby, missing } = n;
  const notices = [];
  const add = (tone, label, reason) => notices.push({ tone, label, reason });
  if (agent.tone === 'bad')
    add(
      'bad',
      t('Нет связи', 'Offline'),
      t(
        'Нет связи с агентом. Проверьте службу axottle-agent и связь с панелью.',
        'Check the axottle-agent service and its connection to the panel.',
      ),
    );
  if ((n.expectService || n.expectRelay) && service.tone === 'bad')
    add(
      'bad',
      isRelay ? t('Сбой моста', 'Bridge failed') : t('Сбой службы', 'Service failed'),
      isRelay
        ? t(
            'Проверка ретранслятора не прошла. Проверьте службу и целевой мост.',
            'Relay check failed. Check the service and target bridge.',
          )
        : 'Remnanode ' +
            service.label.toLowerCase() +
            t(
              '. Проверьте журнал контейнера и состояние входа.',
              '. Check the container log and inbound status.',
            ),
    );
  if (!disabled && rw.tone === 'bad')
    add(
      'bad',
      t('Сбой Remnawave', 'Remnawave failed'),
      t('Remnawave потеряла связь с нодой.', 'Remnawave lost contact with the node.'),
    );
  if (n.availability) notices.push(n.availability);
  for (const r of metrics)
    if (r.tone)
      add(
        r.tone,
        r.name + ' ' + percent(r.value, t),
        `${r.name} · ${t('занято', 'used')} ${percent(r.value, t)}. ${t('Порог', 'Threshold')} ${r.tone === 'bad' ? r.critical : r.warn}%.`,
      );
  if (disabled)
    add(
      'muted',
      t('Отключена', 'Disabled'),
      t('Нода отключена от трафика.', 'Traffic is disabled on this node.'),
    );
  else if (n.draining)
    add(
      'muted',
      t('Вывод из трафика', 'Draining'),
      t('Нода выводится из трафика.', 'Traffic on this node is draining.'),
    );
  if (managed && agent.tone === 'muted')
    add(
      'muted',
      agent.label,
      agent.stale
        ? t(
            'Обновите данные ноды, чтобы проверить связь с агентом.',
            'Refresh the node to check agent connectivity.',
          )
        : t('Агент ещё не подтвердил связь с панелью.', 'The agent has not confirmed connectivity yet.'),
    );
  if (!agent.stale && n.elapsed != null && !n.fresh)
    add(
      'muted',
      t('Замер устарел', 'Stale metrics'),
      t(
        'Последний замер нагрузки устарел. Проверьте отправку метрик агентом.',
        'The latest sample is stale. Check agent reporting.',
      ),
    );
  else if (missing && agent.tone === 'good')
    add(
      'muted',
      n.fresh ? t('Неполный замер', 'Partial metrics') : t('Нет замера', 'No samples'),
      t('Нет свежих данных по ресурсам — ', 'Missing recent data for ') +
        metrics
          .filter((r) => r.value === null)
          .map((r) => r.name)
          .join(', ') +
        '.',
    );
  if (n.expectRelay && !disabled && n.relay?.observation === 'pending' && agent.tone === 'good')
    add(
      'muted',
      service.label,
      t('Проверка моста в очереди или выполняется.', 'Bridge check queued or running.'),
    );
  else if (!disabled && (n.expectRelay || n.expectService) && service.tone === 'muted')
    add(
      'muted',
      isRelay ? t('Нет проверки', 'No recent check') : t('Нет отчёта', 'No report'),
      isRelay
        ? t('Нет свежей проверки моста.', 'No recent bridge check.')
        : t('Нет свежего отчёта Remnanode.', 'No recent Remnanode report.'),
    );
  if (!disabled && n.expectRW && rw.tone === 'muted')
    add(
      'muted',
      t('Нет проверки', 'No recent check'),
      t('Нет свежих данных о связи с Remnawave.', 'No recent Remnawave connectivity data.'),
    );
  if (!notices.length && !n.agentless) {
    if (isRelay && service.tone === 'good')
      add(
        'good',
        t('Мост доступен', 'Bridge reachable'),
        t('Ретранслятор прошёл проверку моста.', 'The relay passed the bridge check.'),
      );
    else if (!managed && agent.tone === 'muted')
      add(
        rw.tone,
        rw.label,
        rw.tone === 'good'
          ? t(
              'Связь подтверждена Remnawave. Замеры нагрузки от агента недоступны.',
              'Remnawave confirmed connectivity. Agent metrics are unavailable.',
            )
          : t(
              'Агент не установлен. Нет подтверждения связи с Remnawave.',
              'No agent is installed. Remnawave connectivity is unconfirmed.',
            ),
      );
    else if (n.subscription)
      add(
        'good',
        t('Агент в сети', 'Agent online'),
        t(
          'Состояние сервера и ссылок проверяется в разделе «Выдача подписок».',
          'Check server and link status in Subscription delivery.',
        ),
      );
    else if (standby)
      add('good', t('В резерве', 'Standby'), t('Нода находится в резерве.', 'The node is on standby.'));
    else if (!n.expectService && !n.expectRW)
      add(
        'good',
        t('Агент в сети', 'Agent online'),
        t(
          'Агент отвечает. Входы Remnawave не назначены.',
          'The agent is online. No Remnawave inbounds assigned.',
        ),
      );
    else
      add(
        'good',
        t('В норме', 'Healthy'),
        t('Последние проверки служб прошли.', 'Recent service checks passed.'),
      );
  }
  const rank = { bad: 0, warn: 1, muted: 2, good: 3 };
  notices.sort((a, b) => rank[a.tone] - rank[b.tone]);
  return notices;
}
const countries = new Map();
function countryLabel(code, lang) {
  if (!/^[a-z]{2}$/.test(code) || code === 'zz' || typeof Intl.DisplayNames !== 'function') return;
  if (!countries.has(lang))
    countries.set(lang, new Intl.DisplayNames(lang, { type: 'region', fallback: 'none' }));
  return countries.get(lang).of(code.toUpperCase());
}

export function nodeRow(row, canViewFlows, lang = 'ru', now = 0, unavailable = false, canMonitor = false) {
  const t = (ru, en) => (lang === 'en' ? en : ru);
  const asOf = Date.parse(row.directory?.as_of);
  const delay = Number.isFinite(asOf) ? Math.max(0, now - asOf) / 1000 : 0;
  const e = { ...row.directory, delay, unavailable },
    isRelay = row.node_type === 'relay',
    subscription = row.node_type === 'subscription';
  const managed = row.management_mode === 'axottle_managed';
  const agentless = row.management_mode === 'agentless';
  // A mode change can leave previous agent observations in the directory.
  const observations = agentless ? {} : e;
  const expectRelay = isRelay && !agentless;
  const links = canViewFlows && Array.isArray(row.flows) ? row.flows.filter((f) => f?.id) : [];
  const flows = [...new Map(links.map((f) => [f.id, f])).values()];
  const roleNames = t(roleRU, {
    entry: 'Entry',
    transit: 'Exit',
    exit: 'Exit',
    utility: 'Utility',
    relay: 'Relay',
  });
  const roles = [...new Set(links.map((f) => roleNames[f.role]).filter(Boolean))];
  const agent = agentless
    ? {
        tone: 'idle',
        label: t('Без агента', 'Agentless'),
        reason: t('Без агента по выбору владельца', 'Agentless by owner choice'),
      }
    : agentStatus(row, e, t);
  const rw = expectRelay || subscription ? unknown(t) : snapshot(row, e, t);
  const disabled =
    row.traffic_status === 'disabled' ||
    row.status === 'disabled' ||
    (expectRelay ? e.relay?.state === 'disabled' : !subscription && row.remnawave_status === 'disabled');
  const draining = row.traffic_status === 'draining';
  const standby = !subscription && !disabled && !draining && row.traffic_status === 'standby' && !flows.length;
  const routed = flows.length > 0 || row.in_use === true;
  const expectRW = !subscription && !expectRelay && Boolean(row.remnawave_node_id);
  const expectService =
    !subscription && !isRelay && managed && Boolean(expectRW || routed || (e.remnanode && e.remnanode.state !== 'absent'));
  const relay = isRelay ? e.relay : null;
  const service = isRelay
    ? inspect(observations, t)
    : expectService
      ? remnanode(observations, t)
      : unknown(t);
  const { metrics, elapsed, fresh } = loads(observations, t);
  const missing = !agentless && metrics.some((r) => r.value == null);
  const code = String(row.country_code || row.location?.country_code || '').toLowerCase();
  const name = row.display_name || row.name || row.id;
  const provider = typeof row.location?.provider === 'string' ? row.location.provider : '';
  const city = row.city || (typeof row.location?.city === 'string' ? row.location.city : '');
  const supplied =
    row.country_name || (typeof row.location?.country_name === 'string' && row.location.country_name);
  const geo =
    countryLabel(code, lang) ||
    supplied ||
    code.toUpperCase() ||
    (lang === 'ru' ? 'Страна неизвестна' : 'Unknown country');
  const role =
    subscription
      ? t('Сервер подписок (SUB)', 'Subscription server (SUB)')
      : row.node_type === 'bot_runner'
        ? t('Только боты', 'Bots only')
        : isRelay
          ? t('Ретранслятор', 'Relay')
          : roles.join(' / ') ||
            (standby
              ? t('Резерв', 'Standby')
              : roleNames[row.node_type] ||
                (routed ? t('В трафике', 'Serving traffic') : t('Не назначена', 'Unassigned')));
  const n = {
    id: row.id,
    project: row.project_id,
    active: row.status === 'active',
    availability:
      canMonitor && !unavailable && managed && row.status === 'active' && row.node_type !== 'bot_runner'
        ? availabilityNotice(row.availability, asOf, now, t)
        : null,
    name,
    ip: row.ip,
    domain: row.domain,
    description: row.notes || row.description,
    code,
    provider,
    city,
    geo,
    role,
    agent,
    rw,
    service,
    expectRelay,
    expectService,
    expectRW,
    managed,
    agentless,
    isRelay,
    subscription,
    relay,
    flows,
    disabled,
    standby,
    draining,
    routed,
    metrics,
    elapsed,
    missing,
    fresh,
    heartbeat: age(e, observations.heartbeat_at),
    checked: age(e, isRelay ? observations.relay?.checked_at : observations.remnanode?.at),
    snapshot: subscription ? null : age(e, row.remnawave_status_updated_at),
  };
  n.search = [
    name,
    row.name,
    row.ip,
    row.domain,
    code,
    geo,
    supplied || '',
    city,
    provider,
    role,
    relay?.target,
    ...flows.map((f) => f.name),
  ]
    .join(' ')
    .toLocaleLowerCase('ru');
  n.notices = diagnose(n, t);
  n.status = n.notices[0] || n.agent;
  n.problem = ['bad', 'warn'].includes(n.status.tone);
  return n;
}
export function agentCounts(rows) {
  const expected = rows.filter((n) => n.active && n.managed);
  return { online: expected.filter((n) => n.agent.tone === 'good').length, total: expected.length };
}

export function agentModeTarget(n, project, can) {
  if (!n.active || !n.id || !project || n.project !== project) return null;
  if (!can('nodes.view') || !can('nodes.edit') || !can('nodes.operate')) return null;
  if (n.managed) return 'agentless';
  if (n.agentless) return 'axottle_managed';
  return null;
}

export async function changeAgentMode(request, n, project, can, target) {
  if (!target || target !== agentModeTarget(n, project, can))
    throw new Error('Смена режима для этой ноды недоступна. Обновите список.');
  const result = await request('nodes/' + encodeURIComponent(n.id) + '/agent-mode', {
    method: 'POST',
    project,
    body: { management_mode: target },
  });
  if (result?.ok !== true || result.management_mode !== target)
    throw new Error('Панель не подтвердила смену режима. Проверьте состояние ноды в списке.');
}

const collate = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
export function selectNodes(rows, view) {
  const term = view.query.trim().toLocaleLowerCase('ru');
  const matches = rows.filter((n) =>
    view.flow ? n.flows.some((f) => f.id === view.flow) : n.search.includes(term),
  );
  const groups = filters.map(([id, label, match]) => ({ id, label, items: matches.filter(match) }));
  const chosen = groups.find((g) => g.id === view.filter) || groups[0];
  const metric = resources.findIndex((r) => r.key === view.order);
  const rank = (n) =>
    n.status.tone === 'bad' ? 0 : n.status.tone === 'warn' ? 1 : n.missing ? 2 : n.standby ? 4 : 3;
  const display = chosen.items.sort((a, b) => {
    const diff =
      metric >= 0
        ? (b.metrics[metric].value ?? -1) - (a.metrics[metric].value ?? -1)
        : view.order === 'issues'
          ? rank(a) - rank(b)
          : 0;
    return diff || collate.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
  return { groups, display };
}
