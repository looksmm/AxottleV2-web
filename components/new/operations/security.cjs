'use strict';
const { pollVisible } = require('./poll.cjs');
function currentRuntime(policy, runtime) {
  if (!policy?.monitor?.enabled) return 'paused';
  const age = Date.parse(runtime?.now) - Date.parse(runtime?.at);
  return policy.revision === runtime?.revision &&
    age >= -30000 &&
    age <= (policy.monitor.detector_interval_sec + 60) * 1000
    ? 'current'
    : 'stale';
}

function Readiness({ React, api, project, manage, ui }) {
  const { h, t, card, row, stack, note, btn, badge, time } = ui;
  const [report, set] = React.useState(null),
    [busy, lock] = React.useState(false),
    [notice, notify] = React.useState(''),
    [inspections, show] = React.useState({}),
    [front, checked] = React.useState({});
  const base = '/api/v1/security/readiness';
  async function load() {
    const data = await api.get(base);
    if (!Array.isArray(data?.nodes)) throw Error(t('Нет отчёта. Обновите данные.', 'Could not load report.'));
    if (data.project !== project) throw Error(t('Проект изменился', 'Project changed'));
    set(data);
  }
  React.useEffect(() => {
    load().catch(() => notify(t('Нет отчёта. Обновите данные.', 'Could not load report.')));
  }, [project]);
  async function act(n, action, options = {}) {
    if (busy) return;
    lock(true);
    notify('');
    try {
      if (action === 'refresh') {
        await load();
        return;
      }
      const post = (op, fields = {}) => api.post(base, { project, node_id: n.id, action: op, ...fields });
      const data = await post(action, options);
      if (action === 'front' || action === 'ipv6') checked((old) => ({ ...old, [n.id + action]: data }));
      else if (action === 'inspect') show((old) => ({ ...old, [n.id]: data }));
      else if (action === 'region' || action === 'role') {
        await load();
        notify(
          n.name +
            ' · ' +
            (action === 'region'
              ? t('Проверка запущена. Обновите данные через минуту.', 'Check started. Refresh in a minute.')
              : t('Роль сохранена', 'Role saved')),
        );
      } else {
        show((old) => ({ ...old, [n.id]: null }));
        notify(n.name + ' · ' + t('Правила проверены', 'Rules verified'));
        const updated = await post('inspect');
        show((old) => ({ ...old, [n.id]: updated }));
      }
    } catch (e) {
      notify(
        (n?.name || '') +
          ' · ' +
          (e?.response?.data?.error || e?.message || t('Не удалось выполнить операцию', 'Operation failed')),
      );
    } finally {
      lock(false);
    }
  }
  const roles = {
    universal: t('Универсальная', 'Universal'),
    entry: t('Вход', 'Entry'),
    transit: t('Транзит', 'Relay'),
    exit: t('Выход', 'Exit'),
    standby: t('Резерв', 'Standby'),
  };
  const header = row(
    btn(t('Обновить данные', 'Refresh'), () => act(null, 'refresh'), busy),
    busy && note(t('Выполняется…', 'Working…')),
    notice && h('span', { role: 'status' }, notice),
  );
  if (!report) return stack(header);
  const names = Object.fromEntries(report.nodes.map(({ node: n }) => [n.id, n.name]));
  function sample(name, r) {
    if (!r || r.stale || r.total === 0)
      return note(name + ' · ' + t('нет свежего замера', 'no recent measurement'));
    return note(
      [
        name,
        r.code || '',
        r.total ? r.ok + '/' + r.total : '',
        r.tcp_ms ? 'TCP ' + r.tcp_ms + ' ms' : '',
        r.tls_ms ? 'TLS ' + r.tls_ms + ' ms' : '',
        r.http ? 'HTTP ' + r.http : '',
        r.at ? time(new Date(r.at * 1000).toISOString()) : '',
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  function host({ node: n, settings: d, region: g, iw, bad, total }) {
    const paths = n.state.sources || {},
      live = (s) => s && !s.stale && s.total > 0;
    const peers = Object.entries(paths).filter(([id]) => names[id]);
    const recent = peers.filter(([, r]) => live(r));
    const success = recent.filter(([, r]) => r.ok === r.total).length;
    const info = inspections[n.id],
      current = d.role,
      canEdit = report.edit;
    const labels = [n.ip, d.ipv6, n.host].filter(Boolean).join(' · ');
    const flags = [];
    if (current === 'standby') flags.push(roles.standby);
    if (n.paused) flags.push(t('Наблюдение приостановлено', 'Paused'));
    if (!n.live) flags.push(t('Агент недоступен', 'Agent offline'));
    if (!live(paths.core)) flags.push(t('Ожидаем HTTPS', 'Awaiting HTTPS'));
    else if (!paths.core.ok) flags.push(t('Сбой HTTPS', 'HTTPS failed'));
    if (recent.length && success !== recent.length)
      flags.push(t('Есть недоступные направления', 'Some paths unavailable'));
    if (!recent.length && report.nodes.length > 1)
      flags.push(t('Ожидаем проверки с нод', 'Waiting for peers'));
    if (!d.used) flags.push(t('Нет активного Flow', 'No active Flow'));
    if (d.used && (!live(paths.xray) || paths.xray.ok !== paths.xray.total))
      flags.push(t('Туннель не подтверждён', 'Tunnel unverified'));
    const check = (op, label, off = false) => manage && btn(label, () => act(n, op), busy || off);
    function confirm(op, target, ips) {
      const answer = window.prompt(
        n.name +
          ' · ' +
          target +
          '\n' +
          t('Для подтверждения введите название ноды', 'Enter the node name to confirm'),
      );
      if (answer === n.name) act(n, op, { confirm: answer, sources: ips });
    }
    const peersAPI = (info?.api_peers || []).join(', ');
    return h(
      'section',
      { key: n.id, className: 'sc-host' },
      row(
        h('strong', null, n.name),
        badge(roles[current]),
        badge(
          flags.length ? t('Проверить', 'Review') : t('Проверки пройдены', 'Checks passed'),
          flags.length ? 'warn' : 'ok',
        ),
        note(labels),
      ),
      flags.length > 0 && note(flags.join(' · ')),
      h(
        'div',
        { className: 'sc-details' },
        stack(
          h('strong', null, 'HTTPS · 443'),
          sample(t('Панель', 'Panel'), paths.core),
          sample('Xray', paths.xray),
          front[n.id + 'front'] && sample('IPv4', front[n.id + 'front']),
          front[n.id + 'ipv6'] && sample('IPv6', front[n.id + 'ipv6']),
        ),
        stack(
          h('strong', null, t('Доступ с нод', 'Peer paths') + ' · ' + success + '/' + recent.length),
          note(
            total
              ? t('Неудачные HTTPS за 24 ч, до 400 замеров', 'Failed HTTPS in 24 h, up to 400 samples') +
                  ' · ' +
                  bad +
                  '/' +
                  total +
                  ' (' +
                  ((100 * bad) / total).toFixed(1) +
                  '%)'
              : t('Нет истории', 'No history'),
          ),
          note(
            'IWTSY · ' +
              (iw
                ? iw.ok +
                  '/' +
                  iw.total +
                  ' · ' +
                  iw.status +
                  ' · ' +
                  time(new Date(iw.at * 1000).toISOString())
                : t('нет проверки 443', 'no measurement on 443')),
          ),
        ),
        stack(
          h('strong', null, t('Регион выхода', 'Exit region') + ' · ' + (d.country || '—')),
          note(
            Object.entries(g.codes || {})
              .map(([k, v]) => k + ' ' + (v || '—'))
              .join(' · ') || g.state,
          ),
          g.at && note(time(g.at)),
          g.mismatch && badge(t('Страны расходятся', 'Country mismatch'), 'warn'),
        ),
      ),
      row(
        check('front', 'HTTPS IPv4', n.paused),
        d.ipv6 && check('ipv6', 'HTTPS IPv6', n.paused),
        check('region', t('Проверить регион', 'Check region'), !n.live),
        check('inspect', t('Проверить доступы', 'Inspect access'), !n.live),
      ),
      h(
        'details',
        null,
        h('summary', null, t('Направления и роль в Flow', 'Paths and Flow role')),
        stack(
          ...peers.map(([id, r]) => h('div', { key: id }, sample(names[id], r))),
          canEdit &&
            row(
              h(
                'select',
                {
                  className: 'axo-input',
                  'aria-label': n.name + ' · Flow',
                  disabled: busy,
                  value: current,
                  onChange: (e) => act(n, 'role', { role: e.target.value, previous: current }),
                },
                Object.entries(roles).map(([k, v]) => h('option', { key: k, value: k }, v)),
              ),
              note(
                t(
                  'Роль предупреждает о несовместимом назначении при сборке. Действующие маршруты сохраняются.',
                  'Roles warn during compilation. Live routes stay unchanged.',
                ),
              ),
            ),
        ),
      ),
      info &&
        stack(
          row(
            badge(
              info.active ? 'UFW · ON' : info.allowed_api?.length ? 'nftables · API' : 'UFW · OFF',
              info.active || info.allowed_api?.length ? 'ok' : 'warn',
            ),
            note(
              'Remnanode ' +
                d.api_port +
                ' · ' +
                (peersAPI || t('нет подтверждённого источника', 'no verified source')),
            ),
            note(t('Открыты всем', 'Open to all') + ' · ' + ((info.open_rules || []).join(', ') || '—')),
          ),
          info.allowed_api?.length > 0 &&
            note((info.active ? 'UFW' : 'nftables') + ' · API · ' + info.allowed_api.join(', ')),
          info.active &&
            canEdit &&
            row(
              peersAPI &&
                info.open_rules?.includes(d.api_port + '/tcp') &&
                btn(
                  t('Ограничить API', 'Limit API'),
                  () => confirm('api', 'API ' + d.api_port + ' → ' + peersAPI, info.api_peers),
                  busy,
                ),
              info.open_rules?.includes(d.ssh_port + '/tcp') &&
                btn(
                  t('Ограничить SSH', 'Limit SSH'),
                  () => {
                    const ips = window.prompt(
                      t(
                        'IP через запятую. Включите все текущие SSH-подключения и IP Core.',
                        'Comma-separated IPs. Include all connected SSH clients and Core.',
                      ),
                    );
                    if (ips?.trim())
                      confirm('ssh', 'SSH ' + d.ssh_port + ' → ' + ips, ips.trim().split(/[\s,]+/));
                  },
                  busy,
                ),
              d.used &&
                info.free_1234 &&
                info.open_rules?.some((s) => s.startsWith('1234/')) &&
                btn(
                  t('Убрать разрешения 1234', 'Remove public 1234 rules'),
                  () =>
                    confirm(
                      'cleanup',
                      t(
                        'Снять общие разрешения TCP/UDP 1234, если они не нужны профилю',
                        'Remove unneeded public TCP/UDP 1234 rules',
                      ),
                    ),
                  busy,
                ),
            ),
        ),
    );
  }
  return card(
    t('Готовность нод', 'Node readiness'),
    t(
      'HTTPS, туннели, регион и доступ к управлению. Для IWTSY используются только выбранные ранее цели.',
      'HTTPS, tunnels, region and management access. IWTSY only uses previously selected targets.',
    ),
    header,
    ...report.nodes.map(host),
  );
}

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
        'Уточните у администратора, какую службу должна использовать эта нода.',
        'Ask the administrator which service this node should use.',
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

function canRunCheck(n) {
  if (!n.node_id || !n.online || [n.check_status, n.egress].includes('pending')) return false;
  // An agent without security.check can still check outbound rules.
  return n.check_status !== 'unsupported' || !['unsupported', 'no_reference'].includes(n.egress);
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
    unknown: [t('Нет данных', 'No data'), 'idle'],
  };
}

function nodeStatus({ nodes, schedule, canCheck, busy, check, change }, ui) {
  const { h, t, note, time, Button, StatusLabel, Card, states } = ui;
  const label = (text, tone) => h(StatusLabel, { tone }, text);
  const unknown = states.unknown[0];
  const service = (active) =>
    active === true ? t('Активна', 'Active') : active === false ? t('Неактивна', 'Inactive') : unknown;
  const findings = securityFindings(t);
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
        h('strong', null, item?.title || t('Неизвестное замечание', 'Unknown finding') + ' · ' + code),
        priority,
      ),
      code === 'ids_unknown' &&
        h('p', null, 'Fail2ban · ' + service(n.fail2ban) + ' / CrowdSec · ' + service(n.crowdsec)),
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
      ['Fail2ban', service(n.fail2ban)],
      ['CrowdSec', service(n.crowdsec)],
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

  function result(title, state, at, count) {
    const [text, tone, explanation] = Object.hasOwn(states, state) ? states[state] : states.unknown;
    const historical = ['offline', 'unsupported', 'no_reference'].includes(state);
    const stamp = at && Date.parse(at) > 0;
    return h(
      'div',
      { className: 'sc-result', 'data-state': state },
      h('dt', null, title),
      h('dd', null,
        label(state === 'review' && count ? text + ' · ' + count : text, tone),
        explanation && note(explanation),
        stamp
          ? note(historical && t('Последнее задание · ', 'Last task · '), h('time', { dateTime: at }, time(at)))
          : !explanation && note(historical
            ? t('Нет данных о прошлой проверке', 'No previous check data')
            : t('Время проверки неизвестно', 'Check time unavailable')),
        state === 'drift' && h(Button, {
          type: 'button', variant: 'outline', size: 'sm', onClick: () => change('egress'),
        }, t('Сверить правила', 'Compare rules')),
      ),
    );
  }

  function node(n) {
    const name = n.node_name || n.node_id;
    const issues = n.check_status === 'review' && Array.isArray(n.issues) ? n.issues : [];
    const resultsId = 'sc-results-' + n.node_id;
    const available = !!schedule?.revision && canRunCheck(n);
    return h(
      'article',
      { className: 'sc-node', key: n.node_id, 'data-node-id': n.node_id, 'aria-label': name },
      h(
        'header',
        null,
        h('div', { className: 'sc-node-name' },
          h('h3', null, name),
          n.online == null ? label(t('Нет данных о связи', 'Agent status unknown'), 'idle')
            : n.online ? label(t('Агент на связи', 'Agent online'), 'ok')
              : label(t('Нет связи с агентом', 'Agent offline'), 'warn'),
        ),
        canCheck && h(Button, {
          type: 'button',
          variant: 'outline',
          disabled: busy || !available,
          'aria-label': t('Проверить ноду ', 'Check node ') + name,
          'aria-describedby': available ? undefined : resultsId,
          onClick: () => check(n.node_id),
        }, t('Проверить', 'Check')),
      ),
      h(
        'dl',
        { className: 'sc-results', id: resultsId },
        result(t('Проверка ноды', 'Node check'), n.check_status, n.checked_at, issues.length),
        result('Egress Guard', n.egress, n.egress_at),
      ),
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
  const minutes = schedule?.minutes;
  const interval = minutes === 0 ? t('Вручную', 'Manual')
    : minutes > 0 ? t('Каждые ', 'Every ') + minutes + t(' мин', ' min') : unknown;
  return h(
    'section',
    { className: 'sc-nodes', 'aria-labelledby': 'sc-nodes-title' },
    h(
      Card,
      { padding: 'none', className: 'sc-nodes-head' },
      h('div', { className: 'sc-nodes-copy' },
        h('h2', { id: 'sc-nodes-title' }, t('Состояние нод', 'Node status')),
        note(t(
          'Агент проверяет SSH, службы и локальные сокеты. Egress Guard сверяет исходящие правила. Проверки не меняют настройки и не оценивают доступ из интернета.',
          'The agent checks SSH, services and local sockets. Egress Guard compares outbound rules. Checks do not change settings or test internet reachability.',
        )),
        !canCheck && note(t(
          'Только просмотр. Для запуска и настройки нужны права управления безопасностью и операций с нодами.',
          'Read only. Running and scheduling checks requires security management and node operations permissions.',
        )),
        !schedule?.revision && note(t(
          'Не удалось получить расписание. Обновите данные.',
          'Schedule unavailable. Refresh the data.',
        )),
      ),
      h('div', { className: 'sc-schedule' },
        h('div', null, note(t('Расписание проверок', 'Check schedule')), h('strong', null, interval)),
        h(Button, {
          type: 'button', variant: 'outline', disabled: busy || !schedule?.revision, onClick: () => change('policy'),
        }, canCheck ? t('Настроить', 'Configure') : t('О расписании', 'View schedule')),
      ),
    ),
    nodes.length
      ? h('div', { className: 'sc-node-grid' }, nodes.map(node))
      : note(t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.')),
  );
}

function SecurityCenter({ React, api, SectionIntro, Tabs, Badge, StatusLabel, Button, Card, Title, Traffic, Defense, lang }) {
  const h = React.createElement,
    ru = (lang || document.documentElement.lang).toLowerCase().startsWith('ru'),
    t = (r, e) => (ru ? r : e);
  const [data, set] = React.useState(null),
    [tab, go] = React.useState(() => new URLSearchParams(location.search).get('tab') || ''),
    [busy, lock] = React.useState(false),
    [failed, fail] = React.useState(false),
    [message, notify] = React.useState(''),
    [edit, choose] = React.useState(null),
    [query, search] = React.useState(''),
    [action, select] = React.useState(null),
    [why, reason] = React.useState('');
  const order = React.useRef(0);
  const base = '/api/v1/security/',
    ab = '/api/v1/abuse/';
  async function load(quick = false) {
    const seq = ++order.current;
    try {
      const view = await api.get(base + 'overview');
      if (!view?.project) throw Error();
      if (quick && view.abuse && data?.abuse && view.project === data.project) {
        if (seq === order.current) set((previous) => ({ ...previous, ...view }));
        return;
      }
      if (view.abuse) {
        const names = [
          'summary',
          'policy',
          'runtime',
          'incidents',
          'signals',
          'service-identities',
          'qos-overrides',
        ];
        await Promise.all(
          names.map(async (name) => {
            try {
              view[name] = await api.get(ab + name);
            } catch {
              view[name] = null;
            }
          }),
        );
      }
      if (seq === order.current) {
        set(view);
        fail(false);
      }
    } catch {
      if (seq === order.current) {
        fail(true);
        set(null);
      }
    }
  }
  const pending = !!data?.nodes?.some((n) => [n.check_status, n.egress].includes('pending'));
  React.useEffect(() => {
    const stop = pollVisible((first) => load(!first && pending), pending ? 3500 : 30000);
    return () => {
      ++order.current;
      stop();
    };
  }, [pending]);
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
    go(k);
    notify('');
    search('');
    select(null);
    reason('');
  };
  const ownerTab = tab === 'server' ? Defense : tab === 'traffic' ? Traffic : undefined;
  if (!data && ownerTab && failed)
    return stack(h(ownerTab), btn(t('К нодам', 'Back to nodes'), () => change('nodes')));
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
  const { schedule, summary, policy, runtime, can_view, can_check, abuse, project } = data;
  // The overview already limits its inventory to managed nodes and may omit the mode.
  const nodes = (data.nodes ?? []).filter((n) => n.management_mode == null || n.management_mode === 'axottle_managed');
  const runtimeState = policy ? currentRuntime(policy, runtime) : 'stale';
  const draft = edit?.project === project ? edit : null;
  const conflict = draft && draft.revision !== schedule?.revision;
  const labels = {
    ok: t('Без замечаний', 'No findings'),
    applied: t('Совпадает', 'Matches'),
    review: t('Есть замечания', 'Review'),
    offline: t('Нет связи', 'Offline'),
    pending: t('В очереди', 'Pending'),
    missing: t('Нет проверки', 'Not checked'),
    unsupported: t('Недоступно', 'Unsupported'),
    no_reference: t('Нет эталона', 'No reference'),
    stale: t('Устарело', 'Stale'),
    invalid: t('Неполный ответ', 'Invalid report'),
    failed: t('Ошибка', 'Failed'),
    timeout: t('Нет ответа', 'Timed out'),
    drift: t('Расхождение', 'Mismatch'),
  };
  const status = (v) =>
    badge(
      labels[v] || '—',
      ['ok', 'applied'].includes(v) ? 'ok' : ['drift', 'failed', 'invalid'].includes(v) ? 'crit' : 'warn',
    );
  async function write(type, args) {
    if (busy) return;
    ++order.current;
    lock(true);
    notify('');
    try {
      const request = { project, revision: schedule?.revision, ...args };
      if (type === 'schedule') {
        await api.patch(base + 'schedule', request);
        choose(null);
        notify(t('Расписание сохранено', 'Schedule saved'));
      } else if (type === 'close') {
        await api.post(ab + 'incidents/' + encodeURIComponent(action.id) + '/close', args);
        select(null);
        reason('');
        notify(t('Решение записано в журнал', 'Decision logged'));
      } else {
        const result = await api.post(base + 'check', request);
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
      notify(
        e.status === 409 || /409|changed/.test(e.message)
          ? t('Расписание изменилось. Обновите выбор.', 'The schedule changed. Reload your selection.')
          : t(
              'Действие не выполнено. Проверьте права и повторите.',
              'Could not complete the action. Check access and retry.',
            ),
      );
    } finally {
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
      current === 'nodes'
        ? !schedule?.revision || !nodes.some(canRunCheck)
        : !nodes.some((n) => n.online && n.check_status !== 'pending' && n.egress !== 'pending'),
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
    actions: !ownerTab && row(btn(t('Обновить', 'Refresh'), refreshed), can_check && checkAll()),
  });
  const metrics = h(
    Card,
    { padding: 'md' },
    h(
      'div',
      { className: 'sc-stats' },
      can_view &&
        stat(
          t('Агенты на связи', 'Online agents'),
          nodes.filter((n) => n.online).length + ' / ' + nodes.length,
          t('Активные управляемые ноды', 'Active managed nodes'),
        ),
      can_view &&
        stat(
          states.ok[0],
          checks.ok + ' / ' + nodes.length,
          t('Замечания · ', 'Review · ') + checks.review,
          t('Без отчёта · ', 'No report · ') + checks.missing,
          ...otherStates(checks, ['ok', 'review', 'missing']),
        ),
      can_view &&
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
          summary ? t('Сигналов за сутки · ', 'Signals over 24h · ') + summary.signals_24h : missing,
        ),
    ),
  );
  const rules = (items) =>
    items.map((r) =>
      row(
        h('strong', null, r.id),
        badge(r.protocol.toUpperCase()),
        note(r.ports.join(', ')),
        badge(r.action),
      ),
    );
  const host = (n) =>
    h(
      'div',
      { className: 'sc-host', key: n.node_id },
      h(
        'div',
        { className: 'sc-between' },
        row(
          h('strong', null, n.node_name),
          badge(n.online ? t('На связи', 'Online') : t('Нет связи', 'Offline'), n.online ? 'ok' : 'warn'),
        ),
        can_check &&
          btn(
            t('Проверить', 'Check'),
            () => write('check', { node_id: n.node_id }),
            !n.online || [n.check_status, n.egress].includes('pending'),
          ),
      ),
      stack(
        row(status(n.egress), note(time(n.egress_at))),
        n.rules?.length > 0 && note(t('Ожидаемые правила', 'Expected rules')),
        ...rules(n.rules || []),
        !n.rules?.length &&
          note(
            t(
              'Нет валидного задания для сравнения. Проверка не создаёт правила.',
              'No valid reference. Checks never create rules.',
            ),
          ),
        n.egress === 'drift' &&
          stack(
            note(t('На ноде обнаружены другие правила', 'Live rules differ')),
            n.observed?.length
              ? rules(n.observed)
              : note(
                  t(
                    'Совпадающий набор правил на ноде не подтверждён.',
                    'The expected rule set was not confirmed.',
                  ),
                ),
          ),
      ),
    );
  function hosts() {
    if (current === 'nodes')
      return nodeStatus(
        { nodes, schedule, canCheck: can_check, busy, check: (node_id) => write('check', { node_id }), change },
        { h, t, note, time, Button, StatusLabel, Card, states },
      );
    return card(
      'Egress Guard',
      t(
        'Агент читает цепочку OUTPUT в nftables. Core сверяет правила с последним заданием этой ноды. Транзит через FORWARD проверка не охватывает.',
        'The agent reads the nftables OUTPUT chain. Core compares it to this node’s last request. Forwarded traffic is outside the check.',
      ),
      row(
        badge(t('Расписание · ', 'Schedule · ') + mins(schedule.minutes)),
        btn(t('Настроить', 'Configure'), () => change('policy')),
      ),
      nodes.length
        ? nodes.map(host)
        : note(t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.')),
    );
  }
  function config() {
    return stack(
      can_view &&
        card(
          t('Расписание проверок', 'Check schedule'),
          t(
            'Только чтение. Автоматического изменения SSH, фаервола и доступа пользователей нет.',
            'Read only. SSH, firewall and user access are never changed automatically.',
          ),
          can_check
            ? row(
                ...[0, 15, 30, 60, 180, 360].map((m) =>
                  btn(
                    mins(m),
                    () => choose({ project, minutes: m, revision: schedule.revision }),
                    !!conflict,
                    (draft?.minutes ?? schedule.minutes) === m ? 'primary' : 'outline',
                  ),
                ),
              )
            : note(mins(schedule.minutes)),
          draft &&
            row(
              btn(
                t('Сохранить', 'Save'),
                () => write('schedule', { minutes: draft.minutes }),
                conflict || draft.minutes === schedule.minutes,
                'primary',
              ),
              btn(t('Сбросить', 'Reset'), () => choose(null)),
              conflict &&
                note(
                  t(
                    'Расписание изменено другим оператором. Сбросьте выбор.',
                    'Another operator changed the schedule. Reset your selection.',
                  ),
                ),
            ),
          note(
            t(
              'Отчёт устаревает через интервал проверки плюс 5 минут. В ручном режиме срок составляет 35 минут.',
              'Results expire after the interval plus 5 minutes, or after 35 minutes in manual mode.',
            ),
          ),
          !can_check &&
            note(
              t(
                'Для запуска нужны права управления безопасностью и операций с нодами.',
                'Requires security management and node operations.',
              ),
            ),
        ),
      abuse &&
        card(
          'Anti-abuse',
          policy
            ? t(
                'Пороговые значения создают инциденты для оператора. Автоматических санкций нет.',
                'Thresholds create incidents for review. No automatic sanctions.',
              )
            : missing,
          policy &&
            row(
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
  function infra() {
    const users = data['service-identities']?.items,
      limits = data['qos-overrides']?.overrides;
    return stack(
      card(
        t('Покрытие Anti-abuse', 'Anti-abuse coverage'),
        t('Источники данных по нодам', 'Node data sources'),
        runtimeState === 'current' && Array.isArray(runtime.nodes)
          ? runtime.nodes.map((n) =>
              row(
                h('strong', null, n.name),
                note(
                  n.paused
                    ? t('На паузе', 'Paused')
                    : !n.online
                      ? t('Нет связи', 'Offline')
                      : n.rates
                        ? t('Скорость измеряется', 'Rates available')
                        : t('Нет скорости', 'No rates'),
                ),
                badge(
                  {
                    ok: t('Соединения', 'Connections'),
                    udp_only: t('Только UDP', 'UDP only'),
                    unsupported: t('Нет conntrack', 'No conntrack'),
                    off: t('Выключено', 'Off'),
                    waiting: t('Ожидание', 'Waiting'),
                    incomplete: t('Неполный отчёт', 'Partial'),
                  }[n.snapshot] || n.snapshot,
                ),
              ),
            )
          : note(runtimeState === 'paused' ? t('Наблюдение выключено', 'Monitoring disabled') : missing),
      ),
      card(
        t('Служебные аккаунты', 'Service accounts'),
        t('Записи проекта в реестре панели', 'Project registry entries'),
        users?.length
          ? users.map((u) =>
              row(
                h('strong', null, u.username),
                note(u.service_role),
                badge(u.status),
                note(u.internal_squad_name),
              ),
            )
          : note(users ? t('Записей нет', 'No entries') : missing),
      ),
      card(
        t('Ограничения скорости', 'Rate limits'),
        t(
          'Активные записи QoS в панели. Проверка на агенте не выполняется.',
          'Active panel QoS records. Enforcement is not verified.',
        ),
        limits?.length
          ? limits.map((l) =>
              row(
                h('strong', null, l.user_username || '—'),
                note(l.rate_kbps + ' Kbps'),
                note(time(l.expires_at)),
              ),
            )
          : note(limits ? t('Записей нет', 'No entries') : missing),
      ),
    );
  }
  function events() {
    const signal = current === 'signals',
      group = signal ? data.signals : data.incidents;
    if (!Array.isArray(group?.items)) return card(missing, '', btn(t('Повторить', 'Retry'), load));
    const list = group.items.filter((i) =>
      [i.title, i.node_name, i.user_username, i.signal_type, i.summary, i.status]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
    const decisions = {
      resolved: t('Решён', 'Resolved'),
      false_positive: t('Ложное срабатывание', 'False positive'),
      open: t('Открыт', 'Open'),
    };
    const pick = (v) => {
      select(v);
      reason('');
    };
    return stack(
      row(
        h('input', {
          className: 'axo-input',
          placeholder: t('Поиск по событиям', 'Search events'),
          value: query,
          onChange: (e) => search(e.target.value),
        }),
        note(t('Показано · ', 'Showing · ') + list.length + ' / ' + group.total),
      ),
      !list.length && card(t('Событий нет', 'No events'), ''),
      ...list.map((i) => {
        const title =
          i.title ||
          {
            bandwidth_spike: t('Пик скорости', 'Peak rate'),
            bandwidth_sustained: t('Средняя скорость', 'Sustained rate'),
            udp_fanout: t('Назначения UDP', 'UDP destinations'),
            connection_count: t('Число соединений', 'Connections'),
            destination_ports: t('Порты назначения', 'Destination ports'),
            smtp_count: 'SMTP',
          }[i.signal_type] ||
          i.signal_type;
        return h(
          Card,
          { key: i.id, padding: 'md' },
          stack(
            h(Title, {
              title,
              description: [i.node_name, i.user_username, time(i.detected_at || i.opened_at)]
                .filter(Boolean)
                .join(' · '),
            }),
            signal
              ? note(
                  i.metric?.value != null
                    ? t('Значение · ', 'Value · ') +
                        Number(i.metric.value).toFixed(1) +
                        t('  ·  Порог · ', '  ·  Threshold · ') +
                        (i.threshold?.threshold ?? '—')
                    : i.source,
                )
              : stack(
                  row(
                    badge(decisions[i.status] || i.status, i.status === 'open' ? 'warn' : 'neutral'),
                    i.summary && note(i.summary),
                  ),
                  i.closed_reason && note(i.closed_reason),
                  i.evidence?.value != null &&
                    note(
                      t('Значение · ', 'Value · ') +
                        Number(i.evidence.value).toFixed(1) +
                        t('  ·  Порог · ', '  ·  Threshold · ') +
                        (i.evidence?.threshold ?? '—'),
                    ),
                  i.status === 'open' &&
                    group.can_manage &&
                    (action?.id === i.id
                      ? row(
                          h('input', {
                            className: 'axo-input',
                            placeholder: t('Причина решения', 'Reason'),
                            maxLength: 500,
                            value: why,
                            onChange: (e) => reason(e.target.value),
                          }),
                          btn(t('Отменить', 'Cancel'), () => pick(null)),
                          btn(
                            t('Подтвердить · ', 'Confirm · ') + decisions[action.status],
                            () => write('close', { reason: why.trim(), status: action.status }),
                            !why.trim(),
                            'primary',
                          ),
                        )
                      : row(
                          ...['resolved', 'false_positive'].map((k) =>
                            btn(decisions[k], () => pick({ id: i.id, status: k })),
                          ),
                        )),
                ),
          ),
        );
      }),
    );
  }
  return h(
    'div',
    { className: 'mx-auto sc-stack' },

    head,
    !ownerTab && metrics,
    h(
      'div',
      { style: { maxWidth: '100%', overflowX: 'auto' } },
      h(Tabs, { items: menu, value: current, onChange: change }),
    ),
    message && h('div', { role: 'status' }, message),
    current === 'server' && Defense ? h(Defense) : current === 'traffic' && Traffic ? h(Traffic) : current === 'readiness'
      ? h(Readiness, {
          key: project,
          React,
          api,
          manage: can_check,
          project,
          ui: { h, t, row, stack, btn, note, badge, time, card },
        })
      : current === 'policy'
        ? config()
        : current === 'infra'
          ? infra()
          : current === 'nodes' || current === 'egress'
            ? hosts()
            : events(),
  );
}
module.exports = { currentRuntime, Readiness, SecurityCenter };
