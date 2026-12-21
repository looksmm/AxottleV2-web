'use strict';

const { useCoreClock, useNodeFilter } = require('./guard.cjs');

const text = v => typeof v === 'string' && v.trim() || '';
const validTime = v => typeof v === 'string' && Date.parse(v) > 0;
const rate = v => Number.isFinite(v) && v >= 0;
const count = v => Number.isSafeInteger(v) && v >= 0;
const reached = (value, limit) => rate(limit) && limit > 0 && value >= limit;

function coverageState(policy, runtime, runtimeState, project, now) {
  if (policy === undefined) return 'loading';
  if (!policy?.monitor || typeof policy.monitor.enabled !== 'boolean' ||
      (policy.project && policy.project !== project)) return 'error';
  if (!policy.monitor.enabled) return 'paused';
  if (runtime === undefined) return 'loading';
  if (!Array.isArray(runtime?.nodes) || (runtime.project && runtime.project !== project)) return 'error';
  const ids = new Set();
  for (const n of runtime.nodes) {
    if (!text(n?.id) || ids.has(n.id)) return 'error';
    ids.add(n.id);
  }
  if (runtime.nodes.length && runtime.nodes.every(n => n.project && n.project !== project)) return 'error';
  // Core returns a zero Go time and an empty revision before the first run.
  if (!runtime.revision && !validTime(runtime.at)) return 'waiting';
  if (!validTime(runtime.at) || !validTime(runtime.now) || !runtime.revision) return 'error';
  const interval = policy.monitor.detector_interval_sec;
  const age = now - Date.parse(runtime.at);
  if (!Number.isFinite(interval) || interval <= 0 || !Number.isFinite(age)) return 'error';
  return runtimeState === 'current' && policy.revision === runtime.revision &&
    age >= -30000 && age <= (interval + 60) * 1000 ? 'current' : 'stale';
}

function observation(n, monitor) {
  // A node added since the last run gets a waiting placeholder. Its zero
  // connectivity fields do not represent an offline report.
  const waiting = !n.project && n.snapshot === 'waiting';
  const online = n.online === true && !waiting && !n.paused;
  const rates = online && n.rates === true && rate(n.peak_mbps);
  const window = rates && n.window === true && rate(n.mean_mbps);
  let snapshot = waiting ? 'waiting' : n.paused ? 'paused' : n.online === false ? 'offline'
    : !online ? 'unknown' : monitor.connections_enabled === false ? 'off' : n.snapshot;
  const c = n.counts;
  if (snapshot === 'ok' || snapshot === 'udp_only') {
    const other = [c?.tcp_udp_count, c?.unique_ports, c?.smtp_count];
    if (!count(c?.udp_dest_fanout) || c.partial || (snapshot === 'ok' && !other.every(count))) snapshot = 'incomplete';
    // Core reports udp_only if any counter is absent. Its detector still
    // evaluates the individual counters supplied by the agent.
    else if (snapshot === 'udp_only' && other.some(count)) snapshot = 'limited';
  }
  const measured = ['ok', 'udp_only', 'limited'].includes(snapshot);
  const values = [
    rates && [n.peak_mbps, monitor.peak_mbps],
    window && [n.mean_mbps, monitor.sustained_mbps],
    measured && [c.udp_dest_fanout, monitor.udp_dest_fanout],
    measured && count(c.tcp_udp_count) && [c.tcp_udp_count, monitor.connection_count],
    measured && count(c.unique_ports) && [c.unique_ports, monitor.unique_ports],
    measured && count(c.smtp_count) && [c.smtp_count, monitor.smtp_count],
  ];
  const alerts = values.filter(pair => pair && reached(...pair)).length;
  return { n, waiting, online, rates, window, snapshot, alerts };
}

function Infrastructure({ React, data, runtimeState, reload, ui }) {
  const { h, t, badge, btn, time } = ui;
  const { policy, runtime, project } = data;
  const serverNow = useCoreClock(React, data.now, runtime?.now);
  const state = coverageState(policy, runtime, runtimeState, project, serverNow);
  const monitor = policy?.monitor;
  const number = new Intl.NumberFormat(t('ru-RU', 'en-GB'), { maximumFractionDigits: 2 }).format;
  const nodes = state !== 'current' ? [] : runtime.nodes
    .filter(n => n.management_mode !== 'agentless' && (!n.project || n.project === project))
    .map(n => observation(n, monitor));
  const names = new Map(nodes.map(({ n }) => [n.id, n.name]));
  const { toolbar, matches } = useNodeFilter(React, ui, nodes, t('Достигнут порог', 'Threshold reached'),
    ({ n }) => [n.name, n.id].join(' '), row => row.alerts > 0);
  const descriptions = {
    paused: t('Наблюдение выключено. Новые замеры Anti-abuse не выполняются.',
      'Monitoring is off. Anti-abuse is not collecting new samples.'),
    loading: t('Загружаем состояние наблюдения…', 'Loading monitoring status…'),
    error: t('Не удалось получить настройки или отчёт. Проверьте права и связь с Core.',
      'Settings or report unavailable. Check access and Core connectivity.'),
    waiting: t('Ожидаем первый отчёт по проекту.', 'Waiting for the first project report.'),
    stale: runtime?.revision === policy?.revision
      ? t('Отчёт устарел. Для оценки покрытия нужен свежий замер.', 'Report is stale. A fresh sample is needed to assess coverage.')
      : t('Настройки изменились. Ждём замер по новым порогам.', 'Settings changed. Waiting for a sample using the new thresholds.'),
  };
  const snapshots = {
    ok: [t('Полный отчёт', 'Complete report'), 'ok'],
    udp_only: [t('Только UDP', 'UDP only'), 'warn'],
    limited: [t('Часть счётчиков', 'Partial counters'), 'warn'],
    unsupported: [t('Нет доступа к conntrack', 'Conntrack unavailable'), 'warn'],
    off: [t('Сбор соединений выключен', 'Connection checks off'), 'neutral'],
    waiting: [t('Ожидаем замер', 'Awaiting sample'), 'info'],
    failed: [t('Ошибка агента', 'Agent error'), 'crit'],
    incomplete: [t('Неполный отчёт', 'Incomplete report'), 'warn'],
    paused: [t('Наблюдение на паузе', 'Monitoring paused'), 'neutral'],
    offline: [t('Нет связи', 'Offline'), 'warn'],
    unknown: [t('Состояние не подтверждено', 'Status unconfirmed'), 'neutral'],
  };
  const retry = () => btn(t('Повторить', 'Retry'), () => reload());
  function field(name, value) {
    return h('div', { key: name }, h('dt', null, name), h('dd', null, value));
  }
  function metric(label, value, limit, unit = '') {
    const hit = reached(value, limit);
    return h('div', { key: label, 'data-threshold': hit },
      h('dt', null, label), h('dd', null, number(value), unit,
        hit && h('span', null, t('Порог · ', 'Threshold · '), number(limit), unit)));
  }
  function node({ n, waiting, online, rates, window, snapshot, alerts }) {
    const state = Object.hasOwn(snapshots, snapshot) ? snapshot : 'unknown';
    const c = n.counts;
    const mbps = t(' Мбит/с', ' Mbps');
    const measured = ['ok', 'udp_only', 'limited'].includes(state);
    return h('article', { key: n.id, className: 'if-node sg-panel sg-stack', 'data-node-id': n.id, 'data-snapshot': state, 'data-alerts': alerts },
      h('header', { className: 'sg-line' },
        h('h3', null, text(n.name) || n.id),
        h('div', { className: 'sg-group' },
          alerts > 0 && h('span', { className: 'if-hit' },
            t('Достигнуто порогов · ', 'Thresholds reached · '), alerts),
          badge(...snapshots[state]))),
      !online ? h('p', { className: 'sg-note' },
        waiting ? t('Нода добавлена после замера. Связь ещё не проверена.', 'Added since the last sample. Connectivity is not yet known.')
          : n.paused ? t('Сигналы этой ноды временно исключены.', 'Alerts for this node are temporarily suppressed.')
          : t('Дождитесь свежего отчёта агента.', 'Wait for a new agent report.')) :
      h('div', { className: 'sg-stack' },
        h('dl', { className: 'if-facts' },
          rates ? metric(t('Пик', 'Peak'), n.peak_mbps, monitor.peak_mbps, mbps)
            : field(t('Скорость', 'Rate'), t('Нет свежих замеров', 'No recent samples')),
          rates && (window ? metric(t('Среднее за 5 мин', '5-minute mean'), n.mean_mbps, monitor.sustained_mbps, mbps)
            : field(t('Среднее за 5 мин', '5-minute mean'), t('Недостаточно замеров', 'Insufficient samples'))),
          measured && metric(t('Пары адреса и порта UDP', 'UDP destination pairs'), c.udp_dest_fanout, monitor.udp_dest_fanout),
          measured && count(c.tcp_udp_count) && metric(t('Соединения TCP и UDP', 'TCP and UDP connections'), c.tcp_udp_count, monitor.connection_count),
          measured && count(c.unique_ports) && metric(t('Порты назначения', 'Destination ports'), c.unique_ports, monitor.unique_ports),
          measured && count(c.smtp_count) && metric(t('Соединения SMTP', 'SMTP connections'), c.smtp_count, monitor.smtp_count)),
        (state === 'failed' || state === 'incomplete' || state === 'unsupported') &&
          h('p', { className: 'sg-note' }, t('Проверьте задачи агента и доступ к таблице соединений.',
            'Check agent tasks and access to the connection table.'))));
  }
  function coverage() {
    const total = predicate => nodes.filter(predicate).length + ' / ' + nodes.length;
    return h('section', { className: 'sg-card', 'data-coverage': state },
      h('header', { className: 'sg-line' },
        h('h2', null, t('Покрытие Anti-abuse', 'Anti-abuse coverage')),
        policy?.can_manage === true && (!policy.project || policy.project === project) && h('a', { href: '/new/settings?tab=antiabuse' },
          t('Настройки Anti-abuse', 'Anti-abuse settings'))),
      state !== 'current' ? h('div', { className: 'sg-line', role: state === 'error' ? 'alert' : 'status' },
        h('p', null, descriptions[state]),
        state === 'stale' && validTime(runtime?.at) && h('time', { dateTime: runtime.at },
          t('Последний замер', 'Last sample'), ' · ', time(runtime.at)),
        ['error', 'stale'].includes(state) && retry())
        : h('div', { className: 'sg-stack' },
          h('div', { className: 'sg-line' },
            h('time', { dateTime: runtime.at }, t('Замер', 'Sample'), ' · ', time(runtime.at)),
            monitor.telegram_alerts_enabled && badge(runtime.telegram_ready === true
              ? t('Telegram готов', 'Telegram ready') : t('Telegram не подтверждён', 'Telegram unconfirmed'),
            runtime.telegram_ready === true ? 'ok' : 'warn')),
          nodes.length ? h('dl', { className: 'sg-stats' },
            field(t('Скорость', 'Rates'), total(v => v.rates)),
            field(t('Полные 5 минут', 'Full 5-minute window'), total(v => v.window)),
            field(t('Все соединения', 'Full connection data'), total(v => v.snapshot === 'ok')),
            field(t('Часть счётчиков', 'Partial counters'), total(v => ['limited', 'udp_only'].includes(v.snapshot))))
            : h('p', null, t('Нет управляемых нод в проекте.', 'No managed nodes in this project.')),
          policy.mode === 'report_only' && h('p', { className: 'sg-note' },
            t('Оценивается нагрузка ноды. Превышение порога требует проверки и не блокирует пользователей.',
              'Thresholds apply to the entire node. Alerts require review and do not block users.')),
          toolbar, matches.map(node)));
  }
  const unknown = t('Нет данных', 'Unknown');
  function account(u, index) {
    const active = u.status === 'active';
    return h('article', { className: 'if-record sg-stack', key: u.id || index },
      h('div', { className: 'sg-line' },
        h('h3', null, text(u.username) || text(u.id) || t('Без имени', 'Unnamed')),
        badge(active ? t('Активен', 'Active') : u.status === 'inactive' ? t('Неактивен', 'Inactive') : text(u.status) || unknown, active ? 'ok' : 'neutral')),
      h('dl', { className: 'if-facts' },
        field(t('Служебная роль', 'Service role'), text(u.service_role) || t('Не указана', 'Unspecified')),
        field(t('Класс', 'Identity class'), text(u.identity_class) || unknown),
        field(t('Группа', 'Squad'), text(u.internal_squad_name) || t('Не указана', 'Unspecified')),
        field(t('Исключён из автоматических действий', 'Exempt from automatic actions'),
          u.protected_from_auto_actions === true ? t('Да', 'Yes') : u.protected_from_auto_actions === false ? t('Нет', 'No') : unknown)));
  }
  function qos(item, index) {
    const end = item.expires_at;
    const expired = validTime(end) && Date.parse(end) <= serverNow;
    const expiredLabel = t('Срок истёк', 'Expired');
    const speed = count(item.rate_kbps) && item.rate_kbps > 0 ? number(item.rate_kbps) + t(' кбит/с', ' Kbps') : unknown;
    return h('article', { className: 'if-record sg-stack', key: item.id || index },
      h('div', { className: 'sg-line' },
        h('h3', null, text(item.user_username) || t('Правило · ', 'Rule · ') + (text(item.id) || unknown)),
        badge(speed)),
      h('dl', { className: 'if-facts' },
        field(t('Нода', 'Node'), text(names.get(item.node_id)) || text(item.node_id) || unknown),
        field(t('Срок действия', 'Expires'),
          end === null ? t('Без срока', 'No expiry') : validTime(end)
            ? h('time', { dateTime: end }, expired && expiredLabel + ' · ', time(end)) : unknown)));
  }
  function registry(key, source, values, title, description, item) {
    const valid = Array.isArray(values) && (!source.project || source.project === project) &&
      values.every(v => text(v?.id) && (!v.project_id || v.project_id === project)) &&
      new Set(values.map(v => v.id)).size === values.length;
    return h('section', { className: 'sg-card', 'data-registry': key },
      h('header', { className: 'sg-line' }, h('h2', null, title), valid && badge(values.length)),
      h('p', { className: 'sg-note' }, description),
      source === undefined ? h('p', { role: 'status' }, t('Загружаем записи…', 'Loading entries…'))
        : !valid ? h('div', { className: 'sg-line', role: 'alert' },
          h('p', null, t('Реестр недоступен. Проверьте доступ к проекту.', 'Registry unavailable. Check project access.')), retry())
        : !values.length ? h('p', null, t('Записей нет', 'No entries'))
        : h('div', { className: 'if-records' }, values.map(item)));
  }
  const users = data['service-identities'];
  const limits = data['qos-overrides'];
  return h('section', { className: 'sg-root', 'data-infrastructure': true },
    coverage(),
    h('div', { className: 'if-pair' },
      registry('accounts', users, users?.items, t('Служебные аккаунты', 'Service accounts'),
        t('До 100 последних записей проекта. Роль и исключения взяты из реестра.',
          'Up to 100 recent project entries. Roles and exemptions come from the registry.'), account),
      registry('qos', limits, limits?.overrides ?? limits?.items, t('Ограничения скорости', 'Rate limits'),
        t('Записи QoS в панели. Применение на агенте не проверяется.',
          'Panel QoS records. Enforcement on the agent is not verified.'), qos)));
}

module.exports = { Infrastructure };
