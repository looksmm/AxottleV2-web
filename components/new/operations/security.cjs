'use strict';
const { pollVisible } = require('./poll.cjs');
function currentRuntime(policy, runtime, overviewNow) {
  if (!policy?.monitor?.enabled) return 'paused';
  const measured = Date.parse(runtime?.at);
  const reported = Date.parse(runtime?.now);
  const latest = Date.parse(overviewNow);
  const interval = policy.monitor.detector_interval_sec;
  const age = Math.max(reported, Number.isFinite(latest) ? latest : reported) - measured;
  return policy.revision != null && policy.revision === runtime?.revision &&
    Number.isFinite(interval) && interval > 0 && reported - measured >= -30000 &&
    age <= (interval + 60) * 1000 ? 'current' : 'stale';
}

const { SecurityEvents } = require('./events.cjs');
const { Guard, currentEgress, egressExpiry } = require('./guard.cjs');
const { Infrastructure } = require('./infrastructure.cjs');
const { ServiceRepair, readingExpires, reportClock } = require('./repair.cjs');
const { Readiness } = require('./readiness.cjs');

// securityNode.issues contains codes only. Priority is for the operator's review.
function securityFindings(t) {
  return {
    password: {
      priority: 'high',
      title: t('Вход по паролю SSH разрешён', 'SSH password login is allowed'),
      next: t(
        'Вручную проверьте вход по ключу и резервный доступ, чтобы не потерять связь с нодой.',
        'Manually verify key-based login and backup access to avoid locking yourself out.',
      ),
    },
    root: {
      priority: 'high',
      title: t('Прямой вход root по SSH разрешён', 'Direct SSH login as root is allowed'),
      next: t(
        'Согласуйте прямой вход root с администратором. Агент не проверяет исключения Match.',
        'Confirm direct root access with the administrator. The agent does not evaluate Match exceptions.',
      ),
    },
    ssh_unknown: {
      title: t('Нет данных о входе по паролю SSH', 'SSH password setting unknown'),
      next: t(
        'Проверьте PasswordAuthentication вручную. Агент не передал однозначное значение.',
        'Check PasswordAuthentication manually. The agent did not report a definite value.',
      ),
    },
    root_unknown: {
      title: t('Условия входа root неизвестны', 'Root login setting unknown'),
      next: t(
        'Проверьте PermitRootLogin вручную. В отчёте нет распознанного значения.',
        'Check PermitRootLogin manually. The report has no recognized value.',
      ),
    },
    ids_inactive: {
      title: t('Fail2ban и CrowdSec неактивны', 'Fail2ban and CrowdSec are inactive'),
      next: t(
        'Проверьте выбранную службу и её правило SSH. Панель не запускает службы блокировки без решения владельца.',
        'Check the selected service and its SSH rule. Starting a blocking service requires the owner’s decision.',
      ),
    },
    ids_unknown: {
      title: t('Неполные данные о службах защиты', 'Incomplete protection service data'),
      next: t(
        'Вручную проверьте службы, для которых нет данных.',
        'Manually check the services with missing data.',
      ),
    },
    incomplete: {
      title: t('Список сокетов неполный', 'Incomplete socket list'),
      next: t(
        'Сверьте список портов на ноде вручную. Агент не смог собрать все данные.',
        'Check listening ports on the node manually. The agent could not collect all socket data.',
      ),
    },
    smtp: {
      title: t('SMTP слушает TCP-порт 25', 'SMTP is listening on TCP port 25'),
      next: t(
        'Уточните, должна ли нода принимать почту. Внешняя доступность порта не проверялась.',
        'Confirm whether this node should receive mail. External reachability was not tested.',
      ),
    },
    udp: {
      title: t('Активен UDP Echo или Chargen', 'UDP Echo or Chargen is active'),
      next: t(
        'Выясните, какая служба отвечает и нужна ли она. Отчёт объединяет оба протокола.',
        'Check which service responds and whether it is needed. The report groups both protocols.',
      ),
    },
    dns: {
      title: t('DNS слушает UDP-порт 53', 'DNS is listening on UDP port 53'),
      next: t(
        'Сверьте роль DNS и разрешённые источники запросов. Локальный сокет не подтверждает доступ извне.',
        'Review the DNS role and allowed clients. A local socket does not confirm external access.',
      ),
    },
  };
}

const intervals = [0, 15, 30, 60, 180, 360];
const previousStates = ['pending', 'failed', 'timeout', 'invalid', 'stale', 'offline'];
const managedNode = (n) => n.management_mode == null || n.management_mode === 'axottle_managed';
const hasSchedule = (schedule) => !!schedule?.revision && intervals.includes(schedule.minutes);
const intervalLabel = (minutes, t) => minutes === 0 ? t('Вручную', 'Manual')
  : intervals.includes(minutes) ? t('Каждые ', 'Every ') + minutes + t(' мин', ' min') : t('Нет данных', 'No data');
const readOnlyChecks = (t) => t(
  'Только просмотр. Для запуска и настройки нужны права управления безопасностью и операций с нодами.',
  'Read only. Running and scheduling checks requires security management and node operations permissions.',
);
const noSchedule = (t) => t('Не удалось получить расписание. Обновите данные.', 'Schedule unavailable. Refresh the data.');
const emptyNodes = (hasInventory, t) => hasInventory
  ? t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.')
  : t('Список нод недоступен. Обновите данные.', 'Node list unavailable. Refresh the data.');

function checkBlock(n, t) {
  if (!n.node_id) return t('Нет идентификатора ноды.', 'Node ID unavailable.');
  if (n.online == null) return t('Связь с агентом не подтверждена.', 'Agent connectivity is unknown.');
  if (!n.online) return t('Дождитесь подключения агента.', 'Wait for the agent to reconnect.');
  if (['queued', 'verifying'].includes(n.recovery?.state) &&
      (!n.egress || ['unsupported', 'no_reference'].includes(n.egress)))
    return t('Дождитесь результата восстановления службы.', 'Wait for the service recovery result.');
  if (n.check_status === 'pending' || (previousStates.includes(n.check_status) && n.retry_status === 'queued'))
    return t('Дождитесь результата проверки ноды.', 'Wait for the node check to finish.');
  if (n.egress === 'pending') return t('Дождитесь сверки Egress Guard.', 'Wait for Egress Guard to finish.');
  // An agent without security.check can still check outbound rules.
  if ((!n.check_status || n.check_status === 'unsupported') &&
      (!n.egress || ['unsupported', 'no_reference'].includes(n.egress)))
    return t('Нет доступных проверок для этого агента.', 'No checks are available for this agent.');
}

function securityStates(t) {
  return {
    ok: [t('Без замечаний', 'No findings'), 'ok'],
    review: [t('Замечания', 'Findings'), 'warn'],
    applied: [t('Правила совпадают', 'Rules match'), 'ok'],
    drift: [t('Правила расходятся', 'Rules differ'), 'crit'],
    no_reference: [t('Нет эталона', 'No reference'), 'idle',
      t('Сверка пропущена. Проверка не создаёт правил.', 'Comparison skipped. Checks do not create rules.')],
    missing: [t('Нет отчёта', 'No report'), 'idle',
      t('Нет результатов от этого агента.', 'No results from this agent.')],
    pending: [t('Ожидаем ответ', 'Pending'), 'muted',
      t('Задание уже отправлено.', 'A task has already been queued.')],
    offline: [t('Нет связи', 'Offline'), 'warn'],
    unsupported: [t('Агент не поддерживает проверку', 'Unsupported by agent'), 'idle'],
    stale: [t('Отчёт устарел', 'Stale report'), 'warn'],
    invalid: [t('Некорректный отчёт', 'Invalid report'), 'crit'],
    failed: [t('Ошибка проверки', 'Check failed'), 'crit'],
    timeout: [t('Время ожидания истекло', 'Timed out'), 'warn',
      t('Агент не ответил за 5 минут.', 'The agent did not respond within 5 minutes.')],
    unknown: [t('Нет данных', 'No data'), 'idle',
      t('Статус проверки неизвестен. Обновите данные.', 'Check status unavailable. Refresh the data.')],
  };
}

const initialFilter = { query: '', scope: 'all', limit: 24 };
function isPending(n) {
  return managedNode(n) && ([n.check_status, n.egress].includes('pending') ||
    ['queued', 'verifying'].includes(n.recovery?.state));
}

function filterNodes(nodes, filter, t) {
  const search = filter.query.trim().toLowerCase();
  const selected = search ? nodes.filter(n =>
    [n.node_name, n.node_id].some(value => String(value || '').toLowerCase().includes(search))) : nodes;
  const scopes = [
    ['all', t('Все ноды', 'All nodes'), () => true],
    ['review', t('Замечания', 'Findings'), n => n.check_status === 'review'],
    ['ssh', t('Вход по SSH', 'SSH access'), n => n.check_status === 'review' && Array.isArray(n.issues) &&
      n.issues.some(code => ['password', 'root', 'ssh_unknown', 'root_unknown'].includes(code))],
    ['blocked', t('Восстановление приостановлено', 'Recovery suspended'), n => n.recovery?.state === 'blocked'],
    ['pending', t('В работе', 'In progress'), isPending],
    ['missing', t('Нет актуального отчёта', 'No current report'), n =>
      !n.online || !['review', 'ok', 'pending'].includes(n.check_status)],
    ['egress', t('Расхождения Egress Guard', 'Egress Guard drift'), n => n.egress === 'drift'],
  ];
  const match = scopes.find(([id]) => id === filter.scope);
  return { scopes, selected, matches: match && filter.scope !== 'all' ? selected.filter(match[2]) : selected };
}

function nodeStatus({ React, canAuthorize, save, nodes, hasInventory, schedule, canCheck, busy, checkAction, change, filter, update, clock }, ui) {
  const { h, t, note, time, Button, StatusLabel, Card, states } = ui;
  const label = (text, tone) => h(StatusLabel, { tone }, text);
  const unknown = states.unknown[0];
  // The agent checks the service and its command-line tool separately.
  // A missing executable in PATH is not proof that a package is absent.
  const service = (active, present, unit) => {
    if (unit === 'unknown') return t('Состояние не подтверждено', 'Status unconfirmed');
    if (active === true) return t('Активна', 'Active');
    const status = active === false ? t('Неактивна', 'Inactive') : unknown;
    if (present === true) return status + t(' · утилита найдена', ' · tool detected');
    if (present === false) return status + t(' · утилита не найдена', ' · tool not found');
    return status;
  };
  const findings = securityFindings(t);
  const titleOf = (code) => Object.hasOwn(findings, code)
    ? findings[code].title : t('Неизвестное замечание', 'Unknown finding') + ' · ' + code;
  const issueCodes = (list) => Array.isArray(list)
    ? [...new Set(list.filter((code) => typeof code === 'string' && code.trim()))] : [];
  function finding(n, code) {
    const item = Object.hasOwn(findings, code) ? findings[code] : null;
    const priority = !item
      ? label(t('Приоритет неизвестен', 'Unknown priority'), 'idle')
      : item.priority === 'high'
        ? label(t('Высокий приоритет', 'High priority'), 'crit')
        : label(t('Средний приоритет', 'Medium priority'), 'warn');
    return h(
      'li',
      { key: code, className: 'sc-finding', 'data-issue': code },
      h(
        'div',
        { className: 'sc-finding-top' },
        h('strong', null, titleOf(code)),
        priority,
      ),
      (code === 'ids_unknown' || code === 'ids_inactive') &&
        h('div', { className: 'sc-service-states' },
          h('span', null, 'Fail2ban · ' + service(n.fail2ban, n.fail2ban_present, n.fail2ban_unit)),
          h('span', null, 'CrowdSec · ' + service(n.crowdsec, n.crowdsec_present, n.crowdsec_unit)),
        ),
      note(item?.next || t(
        'Передайте код администратору. Для него нет описания в панели.',
        'Ask the administrator to review this code. The panel has no description for it.',
      )),
    );
  }
  function details(n) {
    const password = n.password_auth === 'yes' ? t('Разрешён', 'Allowed')
      : n.password_auth === 'no' ? t('Запрещён', 'Disabled') : unknown;
    const values = [
      [t('Пароль SSH', 'SSH password'), password],
      ['PermitRootLogin', n.permit_root_login || unknown],
      ['UFW', n.ufw === 'active' ? t('Активен', 'Active') : n.ufw === 'inactive' ? t('Неактивен', 'Inactive') : unknown],
      ['Fail2ban', service(n.fail2ban, n.fail2ban_present, n.fail2ban_unit)],
      ['CrowdSec', service(n.crowdsec, n.crowdsec_present, n.crowdsec_unit)],
    ];
    return h(
      'details',
      { className: 'sc-node-details' },
      h('summary', null, t('SSH и службы защиты', 'SSH and protection services')),
      h('dl', null, values.map(([key, value]) =>
        h('div', { key }, h('dt', null, key), h('dd', null, value)),
      )),
    );
  }

  function previousReport(report) {
    const codes = issueCodes(report?.issues);
    if (!codes.length) return null;
    const at = report.checked_at;
    return h(
      'div',
      { className: 'sc-last-report' },
      h('div', { className: 'sc-between' },
        h('strong', null, t('Предыдущие замечания', 'Previous findings')),
        note(Date.parse(at) > 0
          ? h('time', { dateTime: at }, time(at))
          : t('Время отчёта неизвестно', 'Report time unavailable')),
      ),
      note(t('Актуальность замечаний не подтверждена.', 'These findings have not been verified again.')),
      h('ul', null, codes.map((code) => h('li', { key: code }, titleOf(code)))),
    );
  }

  function retryStatus(value) {
    if (value !== 'queued' && value !== 'exhausted') return null;
    return h('div', { className: 'sc-retry', 'data-retry-status': value },
      value === 'queued'
        ? label(t('Автоматический повтор в очереди', 'Automatic retry queued'), 'muted')
        : label(t('Автоматический повтор не удался', 'Automatic retry failed'), 'warn'),
      value === 'exhausted' && note(t(
        'Панель не будет повторять проверку до следующего планового запуска.',
        'No more retries until the next scheduled check.',
      )),
    );
  }

  function result(title, state, at, { count, retry, previous } = {}) {
    const [text, tone, explanation] = Object.hasOwn(states, state) ? states[state] : states.unknown;
    const historical = ['offline', 'unsupported', 'no_reference'].includes(state);
    const stamp = Date.parse(at);
    const sameReport = previous && stamp === Date.parse(previous.checked_at);
    return h(
      'div',
      { className: 'sc-result', 'data-state': state },
      h('dt', null, title),
      h('dd', null,
        label(state === 'review' && count ? text + ' · ' + count : text, tone),
        retry,
        explanation && !(retry && state === 'pending') && note(explanation),
        stamp > 0
          ? !sameReport && note(historical && t('Последнее задание · ', 'Last task · '), h('time', { dateTime: at }, time(at)))
          : !explanation && !(historical && previous) && note(historical
            ? t('Нет данных о прошлой проверке', 'No previous check data')
            : t('Время проверки неизвестно', 'Check time unavailable')),
        state === 'drift' && h(Button, {
          type: 'button', variant: 'outline', size: 'sm', onClick: () => change('egress'),
        }, t('Сверить правила', 'Compare rules')),
      ),
    );
  }

  function node(n, index) {
    const { name, button, reason } = checkAction(n, index);
    const issues = n.check_status === 'review' ? issueCodes(n.issues) : [];
    const showPrevious = previousStates.includes(n.check_status);
    const history = showPrevious && previousReport(n.last_report);
    return h(
      'article',
      { className: 'sc-node', key: n.node_id || index, 'data-node-id': n.node_id, 'aria-label': name },
      h(
        'header',
        null,
        h('div', { className: 'sc-node-name' },
          h('h3', null, name),
          n.online == null ? label(t('Нет данных о связи', 'Agent status unknown'), 'idle')
            : n.online ? label(t('Агент на связи', 'Agent online'), 'ok')
              : label(t('Нет связи с агентом', 'Agent offline'), 'warn'),
        ),
        button,
      ),
      reason,
      h(
        'dl',
        { className: 'sc-results', id: 'sc-results-' + (n.node_id || index) },
        result(t('Проверка ноды', 'Node check'), n.check_status, n.checked_at, {
          count: issues.length,
          retry: showPrevious && retryStatus(n.retry_status),
          previous: history && n.last_report,
        }),
        result('Egress Guard', n.egress, n.egress_at),
      ),
      history,
      n.recovery && h(ServiceRepair, {
        key: n.node_id, React, n, schedule, canAuthorize, busy, save, t, Button, clock,
      }),
      issues.length > 0 && h(
        'ul',
        { className: 'sc-findings', role: 'list', 'aria-label': t('Замечания', 'Findings') },
        issues.map((code) => finding(n, code)),
      ),
      n.check_status === 'review' && !issues.length &&
        note(t('В отчёте нет списка замечаний. Нужна повторная проверка.', 'Findings missing from the report. Run a new check.')),
      ['ok', 'review'].includes(n.check_status) && details(n),
    );
  }
  const { scopes, selected, matches } = filterNodes(nodes, filter, t);
  const active = filter.scope !== 'all' || filter.query !== '';
  return h(
    'section',
    { className: 'sc-nodes', 'aria-labelledby': 'sc-nodes-title' },
    h(
      Card,
      { padding: 'none', className: 'sc-nodes-head' },
      h('div', { className: 'sc-nodes-copy' },
        h('h2', { id: 'sc-nodes-title' }, t('Состояние нод', 'Node status')),
        note(t(
          'Здесь видны настройки SSH, службы и локальные порты. Агент не меняет способ входа.',
          'Review SSH settings, services and local ports. The agent leaves login methods unchanged.',
        )),
        !canCheck && note(readOnlyChecks(t)),
        !hasSchedule(schedule) && note(noSchedule(t)),
      ),
      h('div', { className: 'sc-schedule' },
        h('div', null, note(t('Расписание проверок', 'Check schedule')), h('strong', null, intervalLabel(schedule?.minutes, t))),
        h(Button, {
          type: 'button', variant: 'outline', disabled: busy || !hasSchedule(schedule), onClick: () => change('policy'),
        }, canCheck ? t('Настроить', 'Configure') : t('О расписании', 'View schedule')),
      ),
    ),
    hasInventory && (nodes.length >= 3 || active) && h('div', { className: 'sc-filters' },
      h('input', { type: 'search', value: filter.query,
        'aria-label': t('Поиск ноды', 'Find node'), placeholder: t('Название или ID ноды', 'Node name or ID'),
        onChange: e => update({ ...filter, query: e.target.value, limit: initialFilter.limit }) }),
      h('select', { value: filter.scope, 'aria-label': t('Состояние проверки', 'Check status'),
        onChange: e => update({ ...filter, scope: e.target.value, limit: initialFilter.limit }) },
        scopes.map(([id, title, match]) => h('option', { key: id, value: id },
          title + ' · ' + selected.filter(match).length))),
      active && h(Button, { type: 'button', variant: 'outline', onClick: () => update(initialFilter) },
        t('Сбросить фильтры', 'Clear filters')),
    ),
    matches.length
      ? h('div', { className: 'sc-node-grid' }, matches.slice(0, filter.limit).map(node))
      : hasInventory && nodes.length ? h('div', { role: 'status' }, t('Подходящих нод нет.', 'No matching nodes.'))
      : note(emptyNodes(hasInventory, t)),
    matches.length > filter.limit && h(Button, {
      variant: 'outline', type: 'button', onClick: () => update({ ...filter, limit: filter.limit + initialFilter.limit }),
    }, t('Показать ещё · ', 'Show more · ') + (matches.length - filter.limit)),
  );
}

function SecurityCenter({ React, api, SectionIntro, Tabs, Badge, StatusLabel, Button, Card, Title, Traffic, Defense, lang,
  project: expectedProject, sessionCanCheck, sessionOwner, canViewAbuse, sessionViewEvents, sessionManageEvents }) {
  const h = React.createElement,
    ru = (lang || document.documentElement.lang).toLowerCase().startsWith('ru'),
    t = (r, e) => (ru ? r : e);
  const [data, set] = React.useState(null),
    [tab, go] = React.useState(() => new URLSearchParams(location.search).get('tab') || ''),
    [busy, lock] = React.useState(false),
    [failed, fail] = React.useState(false),
    [message, notify] = React.useState(''),
    [edit, choose] = React.useState(null),
    [selection, select] = React.useState(null);
  const target = React.useRef(tab);
  const requests = React.useRef(new Map());
  const viewEvents = canViewAbuse !== false && sessionViewEvents !== false;
  const manageEvents = viewEvents && sessionManageEvents !== false;
  const eventAccess = React.useRef({ view: viewEvents, manage: manageEvents });
  const eventSession = eventAccess.current;
  const order = React.useRef(0);
  const inFlight = React.useRef(null);
  const lastFull = React.useRef(null);
  const recoveryClock = React.useRef(null);
  const fullInterval = 30000;
  const base = '/api/v1/security/',
    ab = '/api/v1/abuse/';
  // The summary is shared by the tab badge and overview. Other lists are
  // fetched only for their own tab. A slow list must not block node polling.
  function sections(view) {
    if (!view.abuse || !eventAccess.current.view) return [];
    const key = target.current;
    if (key === 'infra') return ['summary', 'policy', 'runtime', 'service-identities', 'qos-overrides'];
    if (key === 'policy') return ['summary', 'policy', 'runtime'];
    if (key === 'signals') return ['summary', 'signals'];
    if (key === 'cases' || (!view.can_view && !Defense && !Traffic)) return ['summary', 'incidents'];
    return ['summary'];
  }
  function restrictIncidents(view) {
    if ((!eventAccess.current.manage || view.can_manage_incidents === false) && view.incidents?.can_manage)
      return { ...view, incidents: { ...view.incidents, can_manage: false } };
    return view;
  }
  function denyEvents() {
    // Pending registry and event reads share the same project access.
    // Invalidate all of them before any late reply can restore old data.
    requests.current.clear();
    eventAccess.current = { ...eventAccess.current };
    const denied = { denied: true, can_manage: false };
    set(prev => !prev?.abuse || prev.project !== expectedProject ? prev : {
      ...prev, summary: null, signals: denied, incidents: denied,
      policy: null, runtime: denied, 'service-identities': denied, 'qos-overrides': denied,
      eventsAccess: (prev.eventsAccess || 0) + 1,
    });
  }
  function loadDetails(view, names) {
    const project = view.project;
    for (const name of names) {
      // Preserve a pending permission response across refreshes on the same tab.
      // Auth, project, tab and write transitions invalidate outstanding reads.
      if (requests.current.has(name)) continue;
      const token = {};
      requests.current.set(name, token);
      const events = name === 'signals' || name === 'incidents';
      const compact = events || name === 'runtime' || name === 'service-identities' || name === 'qos-overrides';
      const apply = (value, denied = false) => {
        if (requests.current.get(name) !== token) return;
        requests.current.delete(name);
        set(prev => {
          if (!prev?.abuse || prev.project !== project) return prev;
          const next = { ...prev, [name]: value };
          if (denied && events) next.eventsAccess = (prev.eventsAccess || 0) + 1;
          return restrictIncidents(next);
        });
      };
      // Older servers omit project and still return the legacy list shape.
      api.get(ab + name + (compact ? '?view=items' : ''), { timeout: 20000 }).then(result => {
        if (compact && result?.project != null && result.project !== project) apply(null, true);
        else apply(result ?? null);
      }, err => {
        if (requests.current.get(name) !== token) return;
        if ([401, 403].includes(err?.status)) denyEvents();
        else apply(null);
      });
    }
  }
  async function load(quick = false) {
    if (inFlight.current) {
      // A manual refresh can reuse the pending overview and still reload Anti-abuse.
      if (inFlight.current === 'quick' && quick !== true) inFlight.current = 'full';
      return;
    }
    inFlight.current = quick === true ? 'quick' : 'full';
    const seq = ++order.current;
    const started = Date.now();
    const monotonic = performance.now();
    try {
      const view = { ...await api.get(base + 'overview', { timeout: 20000 }) };
      if (seq !== order.current) return;
      if (!view?.project || view.project !== expectedProject) throw Error();
      view.clock = reportClock(view.now, started, monotonic, recoveryClock.current);
      if (view.clock) recoveryClock.current = view.clock;
      if (!view.can_view) {
        select(null);
        delete view.nodes;
        delete view.schedule;
        view.can_check = false;
      }
      if (!view.can_check || (data && view.project !== data.project)) choose(null);
      const names = sections(view);
      const sameProject = data?.abuse && view.abuse && data.project === view.project;
      if (!sameProject) requests.current.clear();
      // Apply rights and the current node list before optional requests return.
      set(previous => {
        if (!sameProject || !previous?.abuse || previous.project !== view.project) return view;
        const keep = Object.fromEntries(names.map(name => [name, previous[name]]));
        const lost = view.can_manage_incidents === false && previous.can_manage_incidents !== false;
        const eventsAccess = (previous.eventsAccess || 0) + (lost ? 1 : 0);
        return restrictIncidents({ ...view, ...keep, eventsAccess });
      });
      fail(false);
      if (inFlight.current === 'quick' && sameProject &&
          Array.isArray(view.nodes) && view.nodes.some(isPending)) return;
      lastFull.current = Date.now();
      loadDetails(view, names);
    } catch (error) {
      if (seq === order.current) {
        if ([401, 403].includes(error?.status)) { choose(null); select(null); }
        requests.current.clear();
        lastFull.current = null;
        fail(true);
        // Keep only the component identity on a temporary outage. Hide all
        // protected data, and unmount the decision form on revoked access.
        set(previous => previous?.abuse && target.current === 'cases' &&
          (error?.status >= 500 || error?.name === 'TimeoutError' || error instanceof TypeError)
          ? { project: previous.project, abuse: true, eventsAccess: previous.eventsAccess,
              incidents: null, outage: true }
          : null);
      }
    } finally {
      if (seq === order.current) inFlight.current = null;
    }
  }
  const hasInventory = Array.isArray(data?.nodes);
  React.useEffect(() => {
    const previous = eventAccess.current;
    if (previous.view === viewEvents && previous.manage === manageEvents) return;
    eventAccess.current = { view: viewEvents, manage: manageEvents };
    if (!viewEvents) {
      denyEvents();
      return;
    }
    if (!manageEvents) set(prev => prev?.abuse ? restrictIncidents(prev) : prev);
    if (!previous.view || manageEvents) {
      requests.current.delete('incidents');
      load();
    }
  }, [viewEvents, manageEvents]);
  // Use one point in time for the overview, tab count, filters and node cards.
  const comparedAt = data?.clock?.() ?? Date.parse(data?.now);
  const minutes = data?.schedule?.revision ? data.schedule.minutes : null;
  const nodes = hasInventory ? data.nodes.filter(managedNode).map(n => {
    const egress = currentEgress(n, comparedAt, minutes);
    return egress === n.egress ? n : { ...n, egress };
  }) : [];
  const pending = nodes.some(isPending);
  React.useEffect(() => {
    const hiddenAtStart = document.hidden;
    const stop = pollVisible((first) => {
      // Suppress a duplicate immediate read only when already visible.
      if (first && !hiddenAtStart && (data || failed)) return;
      // Pending checks speed up the overview only. Keep incidents and
      // signals current even if some node stays pending indefinitely.
      const age = Date.now() - lastFull.current;
      return load(pending && lastFull.current != null && age >= 0 && age < fullInterval);
    }, pending ? 3500 : fullInterval);
    // The overview can change cadence while its incident requests are
    // still pending. Keep this read alive until completion or a write.
    return stop;
  }, [pending, data?.project, data?.abuse]);
  // One timer for the page. A pending GET must not extend consent when
  // the tab has been suspended longer than the report's validity window.
  const [, expire] = React.useState(0);
  React.useEffect(() => {
    if (!data?.clock || !Array.isArray(data.nodes)) return;
    const deadlines = [];
    for (const n of data.nodes) {
      if (!managedNode(n)) continue;
      const end = egressExpiry(n, minutes);
      if (Number.isFinite(end)) deadlines.push(end + 1);
      if (n.recovery && (!tab || tab === 'nodes')) {
        for (const at of [readingExpires(n), Date.parse(n.recovery.cooldown_until)])
          if (Number.isFinite(at)) deadlines.push(at);
      }
    }
    deadlines.sort((a, b) => a - b);
    if (!deadlines.length) return;
    let timer;
    function scheduleExpiry() {
      clearTimeout(timer);
      const now = data.clock();
      const next = deadlines.find(at => at > now);
      if (next) timer = setTimeout(tick, Math.min(86400000, next - now + 1));
    }
    function tick() {
      if (document.hidden) return;
      expire(v => v + 1);
      scheduleExpiry();
    }
    scheduleExpiry();
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, [data?.clock, data?.nodes, minutes, tab]);
  const row = (...children) => h('div', { className: 'sc-row' }, ...children);
  const stack = (...children) => h('div', { className: 'sc-stack' }, ...children);
  const note = (...children) => h('div', { className: 'sc-note' }, ...children);
  const card = (title, description, ...body) =>
    h(Card, { padding: 'md' }, stack(h(Title, { title, description }), ...body));
  const btn = (label, onClick, disabled = false, variant = 'outline') =>
    h(Button, { type: 'button', onClick, variant, disabled: busy || disabled }, label);
  const badge = (text, tone = 'neutral') => h(Badge, { tone, size: 'sm' }, text);
  const time = (d) =>
    d && Date.parse(d) > 0
      ? new Date(d).toLocaleString(ru ? 'ru-RU' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })
      : '—';
  const missing = t('Не удалось получить данные', 'Could not load data');
  const change = (k) => {
    const url = new URL(location.href);
    url.searchParams.set('tab', k);
    history.replaceState(history.state, '', url);
    if (target.current === k && tab === k) return;
    target.current = k;
    go(k);
    notify('');
    if (!data?.abuse || inFlight.current === 'write') return;
    for (const name of requests.current.keys()) if (name !== 'summary') requests.current.delete(name);
    // Discard the previous tab's lists. The shared summary remains visible.
    const names = sections(data);
    set(prev => {
      if (!prev || prev.project !== data.project) return prev;
      const next = { ...prev };
      for (const name of ['policy', 'runtime', 'service-identities', 'qos-overrides', 'incidents', 'signals'])
        delete next[name];
      return next;
    });
    loadDetails(data, data.summary == null ? names : names.slice(1));
  };
  // The owner view moves between sibling positions when the project overview fails.
  const ownerView = (key) => {
    const View = key === 'server' ? Defense : key === 'traffic' ? Traffic : undefined;
    return View && h(View, { key });
  };
  if (!data && failed) {
    const owner = ownerView(tab);
    if (owner) return stack(owner, btn(t('К нодам', 'Back to nodes'), () => change('nodes')));
  }
  if (!data)
    return card(
      t('Безопасность', 'Security'),
      failed
        ? t(
            'Данные недоступны. Проверьте права на проект и повторите запрос.',
            'Data unavailable. Check your project permissions and retry.',
          )
        : t('Загрузка…', 'Loading…'),
      failed && btn(t('Повторить', 'Retry'), load),
    );
  const { schedule, summary, policy, runtime, can_view, project } = data;
  const abuse = data.abuse && viewEvents;
  const can_check = sessionCanCheck === true && can_view === true && data.can_check === true;
  const canAuthorize = sessionOwner === true && can_check && data.can_authorize_recovery === true;
  const runtimeState = policy ? currentRuntime(policy, runtime, data.now) : 'stale';
  const draft = can_check && edit?.project === project ? edit : null;
  const conflict = !!draft && (draft.conflict || draft.revision !== schedule?.revision);
  async function write(type, args, incidentID) {
    if (busy || inFlight.current === 'write') return false;
    if (type !== 'close' && (!can_check || (type === 'recovery' && !canAuthorize))) return false;
    if (type === 'close' && (!manageEvents || eventSession !== eventAccess.current || !eventSession.manage ||
        data.can_manage_incidents === false ||
        data.incidents?.can_manage !== true || current !== 'cases' || target.current !== tab ||
        !data.incidents.items?.some(i => i.id === incidentID && i.status === 'open'))) return false;
    ++order.current;
    requests.current.clear();
    inFlight.current = 'write';
    lock(true);
    notify('');
    try {
      const request = { project, revision: schedule?.revision, ...args };
      const options = { timeout: 20000 };
      const changedRevision = value => typeof value === 'string' && value.trim() && value !== request.revision;
      if (type === 'recovery') {
        const saved = await api.patch(base + 'recovery', request, options);
        if (saved?.ok !== true || !changedRevision(saved.revision)) {
          notify(t('Сервер не подтвердил разрешение. Сверьте состояние службы.',
            'Authorization unconfirmed. Check the service status.'));
          return false;
        }
        notify(args.service
          ? t('Восстановление разрешено', 'Recovery authorized')
          : t('Разрешение отозвано', 'Permission revoked'));
        return true;
      }
      if (type === 'schedule') {
        const saved = await api.patch(base + 'schedule', request, options);
        if (saved?.schedule?.minutes !== request.minutes || !changedRevision(saved.schedule.revision)) {
          notify(t('Сервер не подтвердил расписание. Сверьте действующий интервал.',
            'Schedule unconfirmed. Check the active interval.'));
          return false;
        }
        choose(null);
        notify(t('Расписание сохранено', 'Schedule saved'));
      } else if (type === 'close') {
        const saved = await api.post(ab + 'incidents/' + encodeURIComponent(incidentID) + '/close', args, options);
        if (saved?.ok !== true || saved.id !== incidentID || saved.status !== args.status) {
          notify(t('Сервер не подтвердил решение. Проверьте статус инцидента.',
            'Decision unconfirmed. Check the incident status.'));
          return false;
        }
        notify(t('Решение записано в журнал', 'Decision logged'));
        return true;
      } else {
        const result = await api.post(base + 'check', request, options);
        if (!Number.isSafeInteger(result?.queued) || result.queued < 0 ||
            result.schedule?.revision !== request.revision || result.schedule.minutes !== schedule.minutes) {
          notify(t('Запуск не подтверждён. Сверьте состояние проверок.', 'Request unconfirmed. Check the task status.'));
          return false;
        }
        notify(
          result.queued
            ? t('Заданий отправлено · ', 'Tasks queued · ') + result.queued
            : t(
                'Новых заданий нет. Проверьте связь с агентами или повторите через минуту.',
                'No new tasks. Check agent availability or retry in one minute.',
              ),
        );
      }
    } catch (e) {
      const changed = e.status === 409;
      if ([401, 403].includes(e.status) && type !== 'close') {
        choose(null);
        set(prev => prev && { ...prev, can_check: false, can_authorize_recovery: false });
      }
      if (type === 'recovery') {
        notify(changed
          ? t('Состояние службы или разрешение изменилось. Проверьте свежий отчёт.',
              'Service state or authorization changed. Check the latest report.')
          : t('Не удалось изменить разрешение. Проверьте права владельца и связь.',
              'Could not change authorization. Check owner access and connectivity.'));
        return false;
      }
      if (type === 'close') {
        if ([401, 403].includes(e.status)) {
          set(prev => prev && { ...prev, incidents: null, eventsAccess: (prev.eventsAccess || 0) + 1 });
        }
        notify(e.status === 404 || changed
          ? t('Инцидент изменился или больше недоступен.', 'Incident changed or no longer available.')
          : t('Решение не сохранено. Проверьте права и связь.', 'Decision not saved. Check access and connectivity.'));
        return false;
      }
      if (type === 'schedule' && changed) choose({ ...draft, conflict: true });
      else notify(
        changed
          ? t('Расписание изменилось. Обновите выбор.', 'The schedule changed. Reload your selection.')
          : t(
              'Действие не выполнено. Проверьте права и повторите.',
              'Could not complete the action. Check access and retry.',
            ),
      );
    } finally {
      inFlight.current = null;
      await load();
      lock(false);
    }
  }
  const refreshed = () => {
    notify('');
    load();
  };
  const states = securityStates(t);
  function countStates(field) {
    const counts = Object.fromEntries(Object.keys(states).map((state) => [state, 0]));
    for (const node of nodes) {
      const state = node[field];
      counts[Object.hasOwn(states, state) ? state : 'unknown']++;
    }
    return counts;
  }
  const checks = countStates('check_status');
  const guard = countStates('egress');
  const otherStates = (counts, shown) => Object.entries(counts)
    .filter(([state, count]) => count > 0 && !shown.includes(state))
    .map(([state, count]) => states[state][0] + ' · ' + count);
  const menu = [];
  const add = (value, label, count) =>
    menu.push({ value, label, badge: count ? badge(count, 'warn') : undefined });
  if (can_view) add('nodes', t('Ноды', 'Nodes'));
  if (Defense) add('server', t('Сервер и SSH', 'Server and SSH'));
  if (Traffic) add('traffic', t('Трафик панели', 'Panel traffic'));
  if (can_view) {
    add('readiness', t('Готовность', 'Readiness'));
    add('egress', 'Egress Guard', guard.drift);
  }
  if (abuse) {
    add('cases', t('Инциденты', 'Incidents'), summary?.open_incidents);
    add('signals', t('Сигналы', 'Signals'));
    add('infra', t('Инфраструктура', 'Infrastructure'));
  }
  add('policy', t('Настройки', 'Settings'));
  const current = menu.some((m) => m.value === tab) ? tab : menu[0].value;
  const ownerTab = ownerView(current);
  const mins = (v) => (v ? v + t(' мин', ' min') : t('Вручную', 'Manual'));
  const stat = (label, value, ...descriptions) =>
    h(
      'div',
      { className: 'sc-stat' },
      note(label),
      h('strong', { className: 'text-2xl' }, value),
      ...descriptions.map((description) => note(description)),
    );
  const checkAll = () =>
    btn(
      t('Проверить все', 'Check all'),
      () => write('check', {}),
      !hasSchedule(schedule) || !nodes.some((n) => !checkBlock(n, t)),
      'primary',
    );
  const icons = {
    nodes: 'server', server: 'shield', traffic: 'pulse', readiness: 'book', egress: 'network',
    cases: 'folder', signals: 'pulse', infra: 'server', policy: 'settings',
  };
  const head = h(SectionIntro, {
    title: t('Безопасность', 'Security'),
    art: icons[current], compact: true,
    description: menu.find((m) => m.value === current)?.label,
    actions: !ownerTab && current !== 'readiness' && row(btn(t('Обновить', 'Refresh'), refreshed), can_check && ['nodes', 'egress'].includes(current) && checkAll()),
  });
  const showNodeMetrics = can_view && hasInventory;
  const metrics = (showNodeMetrics || abuse) && h(
    Card,
    { padding: 'md' },
    h(
      'div',
      { className: 'sc-stats' },
      showNodeMetrics &&
        stat(
          t('Агенты на связи', 'Online agents'),
          nodes.filter((n) => n.online).length + ' / ' + nodes.length,
          t('Активные управляемые ноды', 'Active managed nodes'),
        ),
      showNodeMetrics &&
        stat(
          states.ok[0],
          checks.ok + ' / ' + nodes.length,
          t('Замечания · ', 'Review · ') + checks.review,
          t('Без отчёта · ', 'No report · ') + checks.missing,
          ...otherStates(checks, ['ok', 'review', 'missing']),
        ),
      showNodeMetrics &&
        stat(
          'Egress Guard',
          guard.applied + ' / ' + nodes.length,
          t('Ноды с совпадающими правилами', 'Nodes with matching rules'),
          ...otherStates(guard, ['applied']),
        ),
      abuse &&
        stat(
          t('Открытые инциденты', 'Open incidents'),
          summary?.open_incidents ?? '—',
          summary === undefined ? t('Загрузка…', 'Loading…') : Number.isSafeInteger(summary?.signals_24h)
            ? t('Сигналов за сутки · ', 'Signals over 24h · ') + summary.signals_24h : missing,
        ),
    ),
  );
  function checkAction(n, index) {
    const name = n.node_name || n.node_id || t('Нода без имени', 'Unnamed node');
    if (!can_check) return { name };
    const reasonId = 'sc-check-reason-' + (n.node_id || index);
    const blocked = busy ? t('Дождитесь завершения операции.', 'Wait for the current operation to finish.')
      : !hasSchedule(schedule) ? t('Для запуска нужно загрузить расписание.', 'Load the schedule before running checks.')
        : checkBlock(n, t);
    return {
      name,
      button: h(Button, {
        type: 'button', variant: 'outline', disabled: !!blocked,
        'aria-label': t('Проверить ноду ', 'Check node ') + name,
        'aria-describedby': blocked ? reasonId : undefined,
        onClick: blocked ? undefined : () => write('check', { node_id: n.node_id }),
      }, t('Проверить', 'Check')),
      reason: blocked && h('div', { className: 'sc-check-reason', id: reasonId },
        t('Проверить сейчас нельзя. ', 'Check unavailable. ') + blocked,
      ),
    };
  }
  function scheduleEditor() {
    const ready = hasSchedule(schedule);
    const selected = draft?.minutes ?? schedule?.minutes;
    const pick = (minutes) => {
      notify('');
      choose(minutes === schedule.minutes ? null : { project, minutes, revision: schedule.revision });
    };
    return h(
      Card,
      { padding: 'none', className: 'sc-schedule-editor', role: 'region', 'aria-labelledby': 'sc-schedule-title' },
      h('div', { className: 'sc-nodes-copy' },
        h('h2', { id: 'sc-schedule-title' }, t('Расписание проверок', 'Check schedule')),
        note(t(
          'Агент проверяет ноду и сверяет правила Egress Guard. Проверки не меняют SSH, службы и сетевые правила.',
          'The agent checks the node and compares Egress Guard rules. Checks never change SSH, services or network rules.',
        )),
        !can_check && note(readOnlyChecks(t)),
      ),
      ready ? h('div', { className: 'sc-schedule-summary', 'aria-live': 'polite' },
        h('div', { className: 'sc-schedule-current' },
          note(t('Действует', 'Active')), h('strong', null, intervalLabel(schedule.minutes, t)),
        ),
        draft && h('div', { className: 'sc-schedule-draft' },
          note(t('Не сохранено', 'Unsaved')), h('strong', null, intervalLabel(draft.minutes, t)),
        ),
      ) : note(noSchedule(t)),
      ready && can_check && h('div', {
        className: 'sc-intervals', role: 'group', 'aria-label': t('Интервал проверок', 'Check interval'),
      }, intervals.map((m) => h(Button, {
        key: m, type: 'button', size: 'sm', 'aria-pressed': selected === m,
        variant: selected === m ? 'primary' : 'outline',
        disabled: busy || conflict, onClick: () => pick(m),
      }, mins(m)))),
      ready && conflict && h('div', { className: 'sc-schedule-conflict', role: 'alert' },
        h(StatusLabel, { tone: 'warn' }, t('Расписание изменилось', 'Schedule changed')),
        note(t(
          'Другой оператор изменил расписание. Сбросьте выбор и проверьте действующий интервал.',
          'Another operator changed the schedule. Reset your selection and check the active interval.',
        )),
      ),
      ready && draft && h('div', { className: 'sc-schedule-actions' },
        btn(t('Сохранить', 'Save'), () => write('schedule', { minutes: draft.minutes }), conflict, 'primary'),
        btn(t('Сбросить', 'Reset'), () => pick(schedule.minutes)),
      ),
      h('div', { className: 'sc-schedule-limits' },
        note(t(
          'При включённом расписании панель может один раз повторить неудачную проверку ноды. Автоповтора сверки Egress Guard нет.',
          'With a schedule enabled, the panel can retry a failed node check once. Egress Guard comparisons are never retried automatically.',
        )),
        note(t(
          'Ручной запуск доступен раз в минуту. Ответ агента ждём 5 минут.',
          'Manual checks are limited to once a minute. The agent has 5 minutes to respond.',
        )),
        note(t(
          'Отчёт устаревает через интервал проверки плюс 5 минут. В ручном режиме срок составляет 35 минут.',
          'Results expire after the interval plus 5 minutes, or after 35 minutes in manual mode.',
        )),
      ),
    );
  }
  function config() {
    return stack(
      can_view ? scheduleEditor() : note(t(
        'Для просмотра расписания нужен доступ к нодам и разделу безопасности.',
        'Viewing the schedule requires access to nodes and security.',
      )),
      abuse &&
        card(
          'Anti-abuse',
          policy
            ? t(
                'Пороговые значения создают инциденты для оператора. Автоматических санкций нет.',
                'Thresholds create incidents for review. No automatic sanctions.',
              )
            : policy === undefined ? t('Загрузка…', 'Loading…') : missing,
          policy &&
            h('div', { className: 'sc-schedule-summary' },
              badge(
                runtimeState === 'current'
                  ? t('Наблюдение работает', 'Monitoring active')
                  : runtimeState === 'paused'
                    ? t('Отключено', 'Disabled')
                    : t('Нет свежих данных', 'Stale'),
                runtimeState === 'current' ? 'ok' : 'warn',
              ),
              note(t('Последний цикл · ', 'Last cycle · ') + time(runtime?.at)),
              note(
                'Telegram · ' +
                  (!policy.monitor?.telegram_alerts_enabled
                    ? t('Выключен', 'Disabled')
                    : runtime?.telegram_ready
                      ? t('Готов', 'Ready')
                      : t('Недоступен', 'Unavailable')),
              ),
            ),
          btn(t('Открыть настройки Anti-abuse', 'Anti-abuse settings'), () =>
            location.assign('/new/settings?tab=antiabuse'),
          ),
        ),
    );
  }
  const ui = { h, t, badge, btn, card, time, note, row, stack, Title, Card, Button, missing };
  function content() {
    if (ownerTab) return ownerTab;
    switch (current) {
      case 'nodes':
        return nodeStatus({
          React, nodes, hasInventory, schedule, canCheck: can_check, busy, checkAction, change,
          filter: selection?.project === project ? selection : initialFilter,
          update: filter => select({ ...filter, project }),
          canAuthorize, clock: data.clock,
          save: args => write('recovery', args),
        }, { h, t, note, time, Button, StatusLabel, Card, states });
      case 'readiness':
        return h(Readiness, { key: project, React, api, manage: can_check, project, ui });
      case 'policy':
        return config();
      case 'infra':
        return h(Infrastructure, { key: project, React, data, runtimeState, reload: refreshed, ui });
      case 'egress':
        return h(Guard, { key: project, React, now: data.now, clock: data.clock, nodes, hasInventory, checkAction, schedule, canCheck: can_check, change, ui });
      case 'signals':
      case 'cases':
        return h(SecurityEvents, {
          key: JSON.stringify([project, current, data.eventsAccess || 0]),
          React, busy, api, project, onDenied: () => { if (target.current === 'signals') denyEvents(); },
          signal: current === 'signals', group: current === 'signals' ? data.signals :
            !manageEvents && data.incidents?.can_manage ? { ...data.incidents, can_manage: false } : data.incidents,
          onClose: (id, args) => write('close', args, id), reload: refreshed, ui,
        });
    }
  }
  if (data.outage) return h('div', { className: 'mx-auto sc-stack' }, content());
  return h(
    'div',
    { className: 'mx-auto sc-stack' },

    head,
    h(
      'div',
      { className: 'sc-tabs' },
      h(Tabs, { items: menu, value: current, onChange: change, label: t('Безопасность', 'Security') }),
    ),
    !ownerTab && metrics && h('details', { className: 'sc-summary' },
      h('summary', null, t('Сводка проекта', 'Project overview'),
        showNodeMetrics && h('span', null, t('Замечания · ', 'Review · ') + checks.review),
        abuse && h('span', null, t('Инциденты · ', 'Incidents · ') + (summary?.open_incidents ?? '—'))),
      metrics,
    ),
    message && h('div', { role: 'status' }, message),
    content(),
  );
}
module.exports = { currentRuntime, Readiness, SecurityCenter };
