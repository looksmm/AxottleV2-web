'use strict';

const { useCoreClock } = require('./guard.cjs');

const text = (v) => (typeof v === 'string' && v.trim()) || '';
const validTime = (v) => typeof v === 'string' && v.includes('T') && Date.parse(v) > 0;
const rate = (v) => Number.isFinite(v) && v >= 0;
const count = (v) => Number.isSafeInteger(v) && v >= 0;
const validLimit = (value) => count(value) && value > 0;
const reached = (value, limit) => validLimit(limit) && value >= limit;
const inScope = (v, project) =>
  (v?.project == null || v.project === project) && (v?.project_id == null || v.project_id === project);
const normalize = (v) => text(v).toLowerCase().replaceAll('ё', 'е');
const pageSize = 12;

function records(source, key, project) {
  const items = source?.items === undefined ? source?.[key] : source?.items;
  if (
    !text(project) ||
    !source ||
    source.denied ||
    !inScope(source, project) ||
    !Array.isArray(items) ||
    !items.every((item) => text(item?.id) && inScope(item, project)) ||
    new Set(items.map((item) => item.id)).size !== items.length
  )
    return null;
  if (
    source.total !== undefined &&
    (!count(source.total) || source.total < items.length || (source.total > 0 && !items.length))
  )
    return null;
  if (
    key === 'overrides' &&
    items.some((row) => row.revoked_at != null || (row.state != null && row.state !== 'active'))
  )
    return null;
  return items;
}

// Keep a separate query and page size per list. Polling should not displace
// a user's choice or turn a local search into a request for another project.
function useList(React, ui, key, denied) {
  const { h, t } = ui;
  const [query, search] = React.useState('');
  const [filter, select] = React.useState('');
  const [limit, show] = React.useState(pageSize);
  React.useEffect(() => {
    if (denied) {
      search('');
      select('');
      show(pageSize);
    }
  }, [denied]);
  const needle = normalize(query);
  const heading = React.useRef(null);
  const jump = () => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  };
  function display(rows, label, describe, filters = []) {
    const active = query || filter;
    const rule = filters.find((f) => f.key === filter);
    const matches = rows.filter(
      (row) => (!rule || rule.include(row)) && (!needle || normalize(describe(row).join(' ')).includes(needle)),
    );
    const visible = matches.slice(0, limit);
    const summary = !matches.length
      ? t('Совпадений нет', 'No matches')
      : t('Показано ', 'Showing ') + visible.length + t(' из ', ' of ') + matches.length;
    const clear = () => {
      search('');
      select('');
      show(pageSize);
    };
    const more =
      matches.length > limit &&
      h(
        'button',
        { type: 'button', 'data-more': key, className: 'if-more', onClick: () => show(limit + pageSize) },
        t('Показать ещё · ', 'Show more · '),
        Math.min(pageSize, matches.length - limit),
      );
    const toolbar =
      (rows.length >= (key === 'nodes' ? 3 : 1) || active) &&
      h(
        'div',
        { className: 'if-tools sg-filter' },
        h('input', {
          type: 'search',
          value: query,
          placeholder: label,
          'aria-label': label,
          onChange: (e) => {
            search(e.target.value);
            show(pageSize);
          },
        }),
        filters.map(({ key, name, include }) => {
          const count = rows.filter(include).length;
          return h(
            'button',
            {
              type: 'button',
              key,
              'data-filter': key,
              'data-present': count > 0,
              'aria-pressed': filter === key,
              onClick: () => {
                select(filter === key ? '' : key);
                show(pageSize);
              },
            },
            name,
            ' · ',
            count,
          );
        }),
        h('span', { className: 'sg-note', role: 'status' }, summary),
        active && ui.btn(t('Сбросить', 'Clear'), clear),
      );
    return { visible, toolbar, more };
  }
  return { heading, jump, display };
}

function coverageState(policy, runtime, runtimeState, project, now) {
  if (policy?.denied || runtime?.denied) return 'denied';
  if (policy === undefined) return 'loading';
  if (!policy?.monitor || typeof policy.monitor.enabled !== 'boolean' || !text(project) || !inScope(policy, project))
    return 'error';
  if (!policy.monitor.enabled) return 'paused';
  if (runtime === undefined) return 'loading';
  if (!Array.isArray(runtime?.nodes) || !inScope(runtime, project)) return 'error';
  const ids = new Set();
  for (const n of runtime.nodes) {
    if (!text(n?.id) || ids.has(n.id)) return 'error';
    ids.add(n.id);
  }
  if (
    runtime.nodes.length &&
    runtime.nodes.every((n) => (n.project && n.project !== project) || (n.project_id && n.project_id !== project))
  )
    return 'error';
  // Core returns a zero Go time and an empty revision before the first run.
  if (runtime.revision === '' && /^0001-01-01T00:00:00/.test(runtime.at)) return 'waiting';
  if (!validTime(runtime.at) || !validTime(runtime.now) || !text(runtime.revision) || !text(policy.revision))
    return 'error';
  const interval = policy.monitor.detector_interval_sec;
  const age = now - Date.parse(runtime.at);
  if (![60, 120, 300].includes(interval) || !Number.isFinite(age)) return 'error';
  return runtimeState === 'current' &&
    policy.revision === runtime.revision &&
    Date.parse(runtime.at) <= Date.parse(runtime.now) + 30000 &&
    age >= -30000 &&
    age <= (interval + 60) * 1000
    ? 'current'
    : 'stale';
}

function observation(n, monitor) {
  // A node added since the last run gets a waiting placeholder. Its zero
  // connectivity fields do not represent an offline report.
  const waiting = !n.project && n.snapshot === 'waiting';
  const online = n.online === true && !waiting && !n.paused;
  const rates = online && n.rates === true && rate(n.peak_mbps);
  const window = rates && n.window === true && rate(n.mean_mbps);
  let snapshot = waiting
    ? 'waiting'
    : n.paused
      ? 'paused'
      : n.online === false
        ? 'offline'
        : !online
          ? 'unknown'
          : monitor.connections_enabled === false
            ? 'off'
            : monitor.connections_enabled === true &&
                ['ok', 'udp_only', 'unsupported', 'waiting', 'failed', 'incomplete'].includes(n.snapshot)
              ? n.snapshot
              : 'unknown';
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
  const alerts = values.filter((pair) => pair && reached(...pair)).length;
  const missingLimit = values.some((pair) => pair && !validLimit(pair[1]));
  const complete = rates && window && ['ok', 'off'].includes(snapshot) && !missingLimit;
  const quality = waiting
    ? 'waiting'
    : n.paused
      ? 'paused'
      : n.online === false
        ? 'offline'
        : complete
          ? 'complete'
          : 'partial';
  return { n, waiting, online, rates, window, snapshot, alerts, quality, missingLimit };
}

function Infrastructure({ React, data, runtimeState, reload, ui }) {
  const { h, t, badge, btn, time } = ui;
  const { policy, runtime, project } = data;
  const serverNow = useCoreClock(
    React,
    validTime(data.now) ? data.now : undefined,
    !runtime?.denied && inScope(runtime, project) && validTime(runtime?.now) ? runtime.now : undefined,
  );
  const state = coverageState(policy, runtime, runtimeState, project, serverNow);
  const monitor = policy?.monitor;
  const number = new Intl.NumberFormat(t('ru-RU', 'en-GB'), { maximumFractionDigits: 3 }).format;
  const users = data['service-identities'];
  const limits = data['qos-overrides'];
  const accounts = records(users, 'service_identities', project);
  const overrides = records(limits, 'overrides', project);
  const nodeList = useList(React, ui, 'nodes', state === 'denied');
  const accountList = useList(React, ui, 'accounts', users?.denied);
  const qosList = useList(React, ui, 'qos', limits?.denied);
  // The shared clock renders at ten-second intervals. Re-render at the exact
  // evidence/expiry boundary when it falls before the next regular tick.
  const [, expire] = React.useState(0);
  React.useEffect(() => {
    if (!Number.isFinite(serverNow)) return;
    let next =
      state === 'current' ? Date.parse(runtime.at) + (monitor.detector_interval_sec + 60) * 1000 + 1 : Infinity;
    for (const row of overrides || []) {
      if (!validTime(row.expires_at)) continue;
      const end = Date.parse(row.expires_at);
      if (end > serverNow && end < next) next = end;
    }
    if (next - serverNow > 10000) return;
    const timer = setTimeout(() => expire((tick) => tick + 1), Math.max(1, Math.ceil(next - serverNow)));
    return () => clearTimeout(timer);
  }, [state, serverNow, runtime, monitor, overrides]);
  const nodes =
    state !== 'current'
      ? []
      : runtime.nodes
          .filter(
            (n) =>
              (!n.management_mode || n.management_mode === 'axottle_managed') &&
              (!n.project || n.project === project) &&
              (!n.project_id || n.project_id === project),
          )
          .map((n) => observation(n, monitor));
  const names = new Map(nodes.map(({ n }) => [n.id, n.name]));
  const { toolbar, visible, more } = nodeList.display(
    nodes,
    t('Название или ID ноды', 'Node name or ID'),
    ({ n }) => [text(n.name), n.id],
    [
      { key: 'threshold', name: t('Достигнут порог', 'Threshold reached'), include: (row) => row.alerts > 0 },
      {
        key: 'partial',
        name: t('Неполные данные', 'Missing data'),
        include: (row) => ['partial', 'waiting'].includes(row.quality),
      },
      { key: 'offline', name: t('Нет связи', 'Offline'), include: (row) => row.quality === 'offline' },
    ],
  );
  const descriptions = {
    paused: t(
      'Наблюдение выключено. Новые замеры Anti-abuse не выполняются.',
      'Monitoring is off. Anti-abuse is not collecting new samples.',
    ),
    loading: t('Загружаем состояние наблюдения…', 'Loading monitoring status…'),
    denied: t('Доступ к отчёту закрыт.', 'Report access denied.'),
    error: t(
      'Не удалось получить настройки или отчёт. Проверьте права и связь с Core.',
      'Settings or report unavailable. Check access and Core connectivity.',
    ),
    waiting: t('Ожидаем первый отчёт по проекту.', 'Waiting for the first project report.'),
    stale:
      Date.parse(runtime?.at) > Date.parse(runtime?.now) + 30000
        ? t(
            'Время замера опережает часы Core. Дождитесь согласованного отчёта.',
            'The sample is ahead of Core time. Wait for a consistent report.',
          )
        : runtime?.revision === policy?.revision
          ? t(
              'Отчёт устарел. Для оценки покрытия нужен свежий замер.',
              'Report is stale. A fresh sample is needed to assess coverage.',
            )
          : t(
              'Настройки изменились. Ждём замер по новым порогам.',
              'Settings changed. Waiting for a sample using the new thresholds.',
            ),
  };
  const snapshots = {
    ok: [t('Все счётчики соединений', 'All connection counters'), 'ok'],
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
    // Rounding near a threshold must not make a value below the limit
    // look like it was reached.
    const near = validLimit(limit) && value !== limit && number(value) === number(limit);
    const shown = near
      ? (value < limit ? '< ' : '> ') + number(limit)
      : value > 0 && number(value) === number(0)
        ? '< ' + number(0.001)
        : number(value);
    return h(
      'div',
      { key: label, 'data-threshold': hit },
      h('dt', null, label),
      h(
        'dd',
        null,
        shown,
        unit,
        h(
          'span',
          null,
          validLimit(limit)
            ? [t('Порог · ', 'Threshold · '), number(limit), unit]
            : t('Порог неизвестен', 'Unknown threshold'),
        ),
      ),
    );
  }
  function node({ n, waiting, online, rates, window, snapshot, alerts, quality, missingLimit }) {
    const state = Object.hasOwn(snapshots, snapshot) ? snapshot : 'unknown';
    const c = n.counts;
    const mbps = t(' Мбит/с', ' Mbps');
    const measured = ['ok', 'udp_only', 'limited'].includes(state);
    const reasons = {
      limited: t(
        'Агент прислал часть счётчиков. Пороги проверены только для полученных значений.',
        'The agent supplied partial counters. Only reported values were compared.',
      ),
      udp_only: t(
        'Получен только счётчик UDP. Остальные соединения не оценены.',
        'Only the UDP counter is available. Other connections were not assessed.',
      ),
      waiting: t('Агент ещё не прислал данные о соединениях.', 'The agent has not reported connections yet.'),
      incomplete: t(
        'Отчёт о соединениях неполный. Его значения исключены из сравнения.',
        'The connection report is incomplete. Its values were excluded from comparison.',
      ),
      failed: t(
        'Задача сбора соединений завершилась ошибкой. Проверьте задачи ноды.',
        'Connection collection failed. Check node tasks.',
      ),
      unsupported: t(
        'Агенту недоступна таблица соединений. Данные о скорости проверяются отдельно.',
        'The connection table is unavailable to the agent. Rates are checked separately.',
      ),
      unknown: t(
        'Состояние счётчиков неизвестно. Дождитесь свежего отчёта.',
        'Connection counters unknown. Wait for a new report.',
      ),
    };
    const reason = waiting
      ? t(
          'Нода добавлена после замера. Связь ещё не проверена.',
          'Added since the last sample. Connectivity is not yet known.',
        )
      : n.paused
        ? t('Сигналы этой ноды временно исключены.', 'Alerts for this node are temporarily suppressed.')
        : !online
          ? t('Дождитесь свежего отчёта агента.', 'Wait for a new agent report.')
          : reasons[state] ||
            (!rates
              ? t(
                  'Свежих данных о скорости нет. Проверьте отправку метрик агентом.',
                  'No recent rates. Check that the agent is reporting metrics.',
                )
              : !window &&
                t(
                  'Пока доступен только пик скорости. Для среднего требуется полное окно наблюдения.',
                  'Only the peak rate is available. The average requires a full measurement window.',
                ));
    return h(
      'article',
      {
        key: n.id,
        className: 'if-node sg-panel sg-stack',
        'data-node-id': n.id,
        'data-snapshot': state,
        'data-alerts': alerts,
        'data-quality': quality,
      },
      h(
        'header',
        { className: 'sg-line' },
        h(
          'div',
          { className: 'if-title' },
          h('h3', null, text(n.name) || n.id),
          text(n.name) && n.name !== n.id && h('span', { className: 'sg-note' }, n.id),
        ),
        h(
          'div',
          { className: 'sg-group' },
          alerts > 0 && h('span', { className: 'if-hit' }, t('Достигнуто порогов · ', 'Thresholds reached · '), alerts),
          badge(...snapshots[state]),
        ),
      ),
      reason && h('p', { className: 'if-reason' }, reason),
      missingLimit &&
        h(
          'p',
          { className: 'if-reason' },
          t('Для части замеров нет корректного порога.', 'Some readings have no valid threshold.'),
        ),
      online &&
        h(
          'div',
          { className: 'if-readings' },
          h(
            'section',
            { className: 'if-rates' },
            h('h4', null, t('Скорость', 'Rates')),
            h(
              'dl',
              { className: 'if-facts' },
              rates
                ? metric(t('Пик', 'Peak'), n.peak_mbps, monitor.peak_mbps, mbps)
                : field(t('Пик', 'Peak'), t('Нет свежих замеров', 'No recent samples')),
              rates &&
                (window
                  ? metric(t('Среднее за 5 мин', '5-minute mean'), n.mean_mbps, monitor.sustained_mbps, mbps)
                  : field(t('Среднее за 5 мин', '5-minute mean'), t('Недостаточно замеров', 'Insufficient samples'))),
            ),
          ),
          measured &&
            h(
              'section',
              { className: 'if-counts' },
              h('h4', null, t('Соединения', 'Connections')),
              h(
                'dl',
                { className: 'if-facts' },
                metric(
                  t('Пары адреса и порта UDP', 'UDP destination pairs'),
                  c.udp_dest_fanout,
                  monitor.udp_dest_fanout,
                ),
                count(c.tcp_udp_count) &&
                  metric(
                    t('Соединения TCP и UDP', 'TCP and UDP connections'),
                    c.tcp_udp_count,
                    monitor.connection_count,
                  ),
                count(c.unique_ports) &&
                  metric(t('Порты назначения', 'Destination ports'), c.unique_ports, monitor.unique_ports),
                count(c.smtp_count) &&
                  metric(t('Соединения SMTP', 'SMTP connections'), c.smtp_count, monitor.smtp_count),
              ),
            ),
        ),
    );
  }
  function coverage() {
    const total = (predicate) => nodes.filter(predicate).length + ' / ' + nodes.length;
    const age = Math.max(0, Math.floor((serverNow - Date.parse(runtime?.at)) / 1000));
    const sample =
      (state === 'current' || state === 'stale') &&
      validTime(runtime?.at) &&
      h(
        'div',
        { className: 'if-timer' },
        h('time', { dateTime: runtime.at }, t('Последний замер', 'Last sample'), ' · ', time(runtime.at)),
        Number.isFinite(age) &&
          Date.parse(runtime.at) <= Date.parse(runtime.now) + 30000 &&
          h(
            'span',
            null,
            t('Возраст · ', 'Age · '),
            age < 60 ? number(age) + t(' с', ' s') : number(Math.floor(age / 60)) + t(' мин', ' min'),
          ),
        h('span', null, t('Интервал · ', 'Interval · '), monitor.detector_interval_sec / 60, t(' мин', ' min')),
      );
    return h(
      'section',
      { className: 'sg-card', 'data-coverage': state },
      h(
        'header',
        { className: 'sg-line' },
        h(
          'h2',
          { tabIndex: -1, ref: nodeList.heading, className: 'if-anchor' },
          t('Покрытие Anti-abuse', 'Anti-abuse coverage'),
        ),
        state !== 'denied' &&
          policy?.can_manage === true &&
          inScope(policy, project) &&
          h('a', { href: '/new/settings?tab=antiabuse' }, t('Настройки Anti-abuse', 'Anti-abuse settings')),
      ),
      state !== 'current'
        ? h(
            'div',
            { className: 'if-context sg-line', role: ['error', 'denied'].includes(state) ? 'alert' : 'status' },
            h('p', null, descriptions[state]),
            sample,
            ['error', 'stale', 'denied'].includes(state) && retry(),
          )
        : h(
            'div',
            { className: 'sg-stack' },
            h(
              'div',
              { className: 'sg-line' },
              sample,
              monitor.telegram_alerts_enabled === true &&
                badge(
                  runtime.telegram_ready === true
                    ? t('Telegram готов', 'Telegram ready')
                    : t('Telegram не подтверждён', 'Telegram unconfirmed'),
                  runtime.telegram_ready === true ? 'ok' : 'warn',
                ),
            ),
            nodes.length
              ? h(
                  'dl',
                  { className: 'sg-stats' },
                  field(
                    t('Скорость', 'Rates'),
                    total((v) => v.rates),
                  ),
                  field(
                    t('Полные 5 минут', 'Full 5-minute window'),
                    total((v) => v.window),
                  ),
                  field(
                    t('Все соединения', 'Full connection data'),
                    monitor.connections_enabled === false ? t('Выкл.', 'Off') : total((v) => v.snapshot === 'ok'),
                  ),
                  field(
                    t('Часть счётчиков', 'Partial counters'),
                    monitor.connections_enabled === false
                      ? t('Выкл.', 'Off')
                      : total((v) => ['limited', 'udp_only'].includes(v.snapshot)),
                  ),
                )
              : h('p', null, t('Нет управляемых нод в проекте.', 'No managed nodes in this project.')),
            policy.mode === 'report_only' &&
              h(
                'p',
                { className: 'sg-note' },
                t(
                  'Оценивается нагрузка ноды. Превышение порога требует проверки и не блокирует пользователей.',
                  'Thresholds apply to the entire node. Alerts require review and do not block users.',
                ),
              ),
            toolbar,
            visible.map(node),
            more,
          ),
    );
  }
  const unknown = t('Нет данных', 'Unknown');
  function account(u, index) {
    const active = u.status === 'active';
    return h(
      'article',
      { className: 'if-record sg-stack', key: u.id || index, 'data-record': u.id },
      h(
        'div',
        { className: 'sg-line' },
        h('h3', null, text(u.username) || text(u.id) || t('Без имени', 'Unnamed')),
        badge(
          active
            ? t('Активен', 'Active')
            : u.status === 'inactive'
              ? t('Неактивен', 'Inactive')
              : text(u.status) || unknown,
          active ? 'ok' : 'neutral',
        ),
      ),
      h(
        'dl',
        { className: 'if-facts' },
        field(t('Служебная роль', 'Service role'), text(u.service_role) || t('Не указана', 'Unspecified')),
        field(t('Класс', 'Identity class'), text(u.identity_class) || unknown),
        field(t('Группа', 'Squad'), text(u.internal_squad_name) || t('Не указана', 'Unspecified')),
        field(
          t('Исключён из автоматических действий', 'Exempt from automatic actions'),
          u.protected_from_auto_actions === true
            ? t('Да', 'Yes')
            : u.protected_from_auto_actions === false
              ? t('Нет', 'No')
              : unknown,
        ),
      ),
    );
  }
  function qos(item, index) {
    const end = item.expires_at;
    const confirmedTime = Number.isFinite(serverNow);
    const expired = validTime(end) && confirmedTime && Date.parse(end) <= serverNow;
    const expiredLabel = t('Срок истёк', 'Expired');
    const speed =
      count(item.rate_kbps) && item.rate_kbps > 0 ? number(item.rate_kbps) + t(' кбит/с', ' Kbps') : unknown;
    return h(
      'article',
      { className: 'if-record sg-stack', key: item.id || index, 'data-record': item.id, 'data-expired': expired },
      h(
        'div',
        { className: 'sg-line' },
        h(
          'h3',
          null,
          text(item.user_username) || text(item.user_uuid) || t('Правило · ', 'Rule · ') + (text(item.id) || unknown),
        ),
        badge(speed, expired ? 'neutral' : 'info'),
      ),
      h(
        'dl',
        { className: 'if-facts' },
        field(
          t('Нода', 'Node'),
          text(item.node_name) || text(names.get(item.node_id)) || text(item.node_id) || unknown,
        ),
        field(
          t('Срок действия', 'Expires'),
          end === null
            ? t('Без срока', 'No expiry')
            : validTime(end)
              ? h(
                  'time',
                  { dateTime: end },
                  expired && expiredLabel + ' · ',
                  time(end),
                  !confirmedTime && t(' · Срок не подтверждён', ' · Expiry unconfirmed'),
                )
              : unknown,
        ),
      ),
    );
  }
  function registry(key, source, values, title, description, item, list, searchTitle, fields) {
    const partial = values && source.total > values.length;
    const { toolbar, visible, more } = list.display(values || [], searchTitle, fields);
    return h(
      'section',
      { className: 'sg-card', 'data-registry': key },
      h(
        'header',
        { className: 'sg-line' },
        h('h2', { tabIndex: -1, ref: list.heading, className: 'if-anchor' }, title),
        values && badge(partial ? values.length + ' / ' + source.total : values.length),
      ),
      h('p', { className: 'sg-note' }, description),
      partial &&
        h(
          'p',
          { className: 'if-scope' },
          t('Загружено ', 'Loaded '),
          values.length,
          t(' из ', ' of '),
          source.total,
          t('. Поиск только среди загруженных записей.', '. Search covers loaded entries only.'),
        ),
      source === undefined
        ? h('p', { role: 'status' }, t('Загружаем записи…', 'Loading entries…'))
        : !values
          ? h(
              'div',
              { className: 'sg-line', role: 'alert' },
              h(
                'p',
                null,
                source?.denied
                  ? t('Доступ к реестру закрыт.', 'Registry access denied.')
                  : t('Реестр недоступен. Проверьте доступ к проекту.', 'Registry unavailable. Check project access.'),
              ),
              retry(),
            )
          : !values.length
            ? h('p', null, t('Записей нет', 'No entries'))
            : h('div', { className: 'if-records' }, toolbar, visible.map(item), more),
    );
  }
  const jump = (key, list, label) => h('button', { type: 'button', 'data-jump': key, onClick: list.jump }, label);
  return h(
    'section',
    { className: 'sg-root', 'data-infrastructure': true },
    h(
      'nav',
      { className: 'if-nav', 'aria-label': t('Разделы инфраструктуры', 'Infrastructure sections') },
      jump('nodes', nodeList, t('Ноды', 'Nodes')),
      jump('accounts', accountList, t('Служебные аккаунты', 'Service accounts')),
      jump('qos', qosList, t('Ограничения скорости', 'Rate limits')),
    ),
    coverage(),
    h(
      'div',
      { className: 'if-pair' },
      registry(
        'accounts',
        users,
        accounts,
        t('Служебные аккаунты', 'Service accounts'),
        t(
          'До 100 последних записей проекта. Роль и исключения взяты из реестра.',
          'Up to 100 recent project entries. Roles and exemptions come from the registry.',
        ),
        account,
        accountList,
        t('Логин, роль или группа', 'Login, role or squad'),
        (u) => [u.id, u.username, u.user_uuid, u.identity_class, u.service_role, u.internal_squad_name].map(text),
      ),
      registry(
        'qos',
        limits,
        overrides,
        t('Ограничения скорости', 'Rate limits'),
        t(
          'Записи QoS в панели. Применение на агенте не проверяется.',
          'Panel QoS records. Enforcement on the agent is not verified.',
        ),
        qos,
        qosList,
        t('Пользователь или нода', 'User or node'),
        (u) => [u.id, u.user_username, u.user_uuid, u.node_id, u.node_name, names.get(u.node_id)].map(text),
      ),
    ),
  );
}

module.exports = { Infrastructure };
