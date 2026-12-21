'use strict';

const { pollVisible } = require('./poll.cjs');

const { canReadAvailability } = require('./access.cjs');

const independent = (n) => n.management_mode === 'agentless';
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const ratio = (v) => count(v?.ok) && count(v?.total) && v.total > 0 && v.ok <= v.total;
const seconds = (at) => count(at) && at > 0 && at <= 8640000000000;
const iso = (at) => new Date(at * 1000).toISOString();
const array = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const relay = (n) => n.relay != null;
const port = (n) => count(n.relay?.port) && n.relay.port > 0 && n.relay.port <= 65535;
const limits = { nodes: 24, history: 30, peers: 12 };
const lifetime = 180000;
const paused = (n, view) => n.paused || view.scheduler === false;
const dates = {
  ru: new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' }),
  en: new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'medium' }),
};

function agentHint(n, t) {
  if (independent(n)) return t('Без агента', 'Agentless');
  if (n.has_agent === false) return t('Агент отсутствует', 'No agent');
  if (!n.live) return t('Нет связи', 'Offline');
  if (!n.capable) return t('Обновите агент', 'Update agent');
  if (relay(n))
    return port(n) ? 'Relay · TCP/' + n.relay.port : t('Мост не подтверждён', 'Relay not verified');
  if (!n.supported) return t('Нужны домен и публичный IP', 'Domain and public IP required');
  return n.host;
}

function status(n, view) {
  if (independent(n)) {
    const states = ['core', 'xray'].map((key) => availabilityReadingState(n, key, view));
    return ['incident', 'recovering', 'pending'].find((key) => states.includes(key)) || 'agentless';
  }
  if (paused(n, view)) return 'paused';
  if (n.stale) return 'stale';
  return ['ok', 'incident', 'pending'].includes(n.signal?.status) ? n.signal.status : 'unknown';
}

// Shared by the availability report and the node's overview. The confirmation
// counters belong to Core, including while a previous alarm is recovering.
function availabilityReadingState(n, key, view) {
  const v = n.sources?.[key];
  const saved = independent(n);
  if (saved && !v) return 'missing';
  if (paused(n, view)) return 'paused';
  if (
    key !== 'xray' &&
    ((key === 'core' ? view.https : view.peers) === false || (!saved && n.supported === false))
  )
    return 'off';
  if (!v) return 'missing';
  const age = Date.parse(view.now) - v.at * 1000;
  if (n.stale || v.stale || age < -60000 || (saved && age > lifetime)) return 'stale';
  if (!seconds(v.at) || !ratio(v) || !v.code || ['unknown', 'unsupported'].includes(v.code)) return 'unknown';
  const confirmed = Array.isArray(n.incident_sources)
    ? n.signal?.status === 'incident' && n.incident_sources.includes(key)
    : !saved;
  if (v.alarm && confirmed) return v.passed > 0 && v.ok === v.total ? 'recovering' : 'incident';
  if (saved && !Array.isArray(n.incident_sources)) return 'recorded';
  if (v.ok !== v.total || v.failed > 0) return 'pending';
  return v.code === 'ok' ? 'ok' : 'unknown';
}

function validResponse(data, project, id) {
  if (
    !text(data?.project) ||
    (project && data.project !== project) ||
    !Array.isArray(data.nodes) ||
    !(Date.parse(text(data.now)) > 0) ||
    typeof data.scheduler !== 'boolean' ||
    typeof data.https !== 'boolean' ||
    typeof data.peers !== 'boolean'
  )
    return false;
  if (id && (data.nodes.length !== 1 || data.nodes[0]?.id !== id)) return false;
  const ids = new Set();
  for (const n of data.nodes) {
    if (
      !text(n?.id) ||
      n.id === '.' ||
      n.id === '..' ||
      ids.has(n.id) ||
      (n.project_id && n.project_id !== data.project) ||
      ['name', 'host', 'ip', 'management_mode', 'updated_at'].some(
        (k) => n[k] != null && typeof n[k] !== 'string',
      ) ||
      ['stale', 'paused', 'has_agent', 'live', 'capable', 'supported'].some(
        (k) => n[k] != null && typeof n[k] !== 'boolean',
      ) ||
      ['history', 'daily', 'peer_ids', 'incident_sources'].some(
        (k) => n[k] != null && !Array.isArray(n[k]),
      ) ||
      (n.sources != null && (Array.isArray(n.sources) || typeof n.sources !== 'object'))
    )
      return false;
    ids.add(n.id);
  }
  return true;
}

function useReport(React, api, project, id, forget) {
  const [report, setReport] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const refresh = React.useRef(null);
  const key = JSON.stringify([project, id]);
  React.useEffect(() => {
    const path = '/api/v1/health/availability' + (id ? '?node_id=' + encodeURIComponent(id) : '');
    let alive = true,
      pending,
      serverTime = 0,
      revoked = 0,
      received,
      tick,
      elapsed = 0;
    let snapshot, expiry;
    // Keep an independent deadline while the next GET is still pending. A
    // repeated server timestamp cannot restart either the row or source clock.
    function present() {
      clearTimeout(expiry);
      if (!alive || !snapshot) return;
      elapsed = Math.max(elapsed, performance.now() - tick, Date.now() - received);
      let nearest = Infinity;
      function expired(at) {
        const age = serverTime - at;
        if (!Number.isFinite(age) || age < -60000) return true;
        const remaining = lifetime - (Math.max(0, age) + elapsed);
        if (remaining < 0) return true;
        // A large inventory may contain hundreds of stamps a millisecond
        // apart. Update their badges together, at one-second resolution.
        nearest = Math.min(nearest, Math.ceil(remaining / 1000) * 1000 + 1);
        return false;
      }
      const nodes = snapshot.nodes.map((n) => {
        if (paused(n, snapshot) || n.stale) return n;
        if (snapshot.outdated || expired(Date.parse(n.updated_at))) return { ...n, stale: true };
        if (!independent(n)) return n;
        const sources = { ...n.sources };
        for (const k of ['core', 'xray']) {
          const v = sources[k];
          if (v && !v.stale && seconds(v.at) && expired(v.at * 1000)) sources[k] = { ...v, stale: true };
        }
        return { ...n, sources };
      });
      setReport({ key, view: { ...snapshot, nodes } });
      if (!document.hidden && nearest < Infinity) expiry = setTimeout(present, nearest);
    }
    const onVisible = () => {
      if (document.hidden) clearTimeout(expiry);
      else present();
    };
    function reject(error) {
      clearTimeout(expiry);
      snapshot = null;
      if (error === 'access' || error === 'missing') {
        revoked = serverTime;
        forget();
      }
      setReport({ key, error });
    }
    async function read() {
      if (!alive) return;
      setBusy(true);
      const start = Date.now(),
        started = performance.now();
      try {
        const view = await api.get(path, { timeout: 15000 });
        if (!alive) return;
        if (!validResponse(view, project, id)) return reject('invalid');
        const at = Date.parse(view.now);
        if (at <= revoked) return reject('access');
        if (at < serverTime) {
          if (!snapshot) return reject('invalid');
          snapshot = { ...snapshot, outdated: true };
        } else {
          if (at > serverTime) {
            // A response can spend an hour suspended after the server prepared it.
            // Carry forward the observed delay for this GET only, so a prompt
            // new read can correct an unrelated jump in the device clock.
            const wall = Date.now(),
              monotonic = performance.now();
            const duration = Math.max(0, wall - start, monotonic - started);
            const observed = serverTime ? Math.max(elapsed, wall - received, monotonic - tick) : 0;
            elapsed = Math.min(duration, Math.max(0, serverTime + observed - at));
            serverTime = at;
            received = wall - elapsed;
            tick = monotonic - elapsed;
          }
          snapshot = view;
        }
        present();
      } catch (e) {
        if (alive)
          reject([401, 403].includes(e?.status) ? 'access' : e?.status === 404 && id ? 'missing' : 'load');
      } finally {
        if (alive) setBusy(false);
      }
    }
    const load = () =>
      (pending ||= read().finally(() => {
        pending = null;
      }));
    refresh.current = load;
    document.addEventListener('visibilitychange', onVisible);
    const stop = pollVisible(load, 30000);
    return () => {
      alive = false;
      clearTimeout(expiry);
      snapshot = null;
      refresh.current = null;
      document.removeEventListener('visibilitychange', onVisible);
      stop();
    };
  }, [api, project, id]);
  const active = report?.key === key ? report : null;
  return { view: active?.view, error: active?.error, busy, reload: () => refresh.current?.() };
}

function description(v, t) {
  const unknown = t('Нет результата', 'No result');
  if (v?.code === 'unsupported') return t('Проверка недоступна', 'Check unavailable');
  if (!ratio(v)) return unknown;
  if (v.http >= 500) return t('Ошибка сервера', 'Server error');
  if (v.code === 'ok' && v.http >= 400) return t('Есть ответ', 'Response received');
  const labels = {
    ok: t('Успешно', 'Passed'),
    dns: t('Ошибка DNS', 'DNS failed'),
    dns_mismatch: t('DNS указывает на другой IP', 'DNS points to another IP'),
    certificate: t('Ошибка сертификата', 'Invalid certificate'),
    tcp: t('TCP недоступен', 'TCP failed'),
    tls_timeout: t('Тайм-аут TLS', 'TLS timeout'),
    tls: t('Ошибка TLS', 'TLS failed'),
    http: t('Ошибка HTTP', 'HTTP failed'),
    tunnel: t('Сбой туннеля', 'Tunnel failed'),
    failed: t('Сбой проверки', 'Check failed'),
  };
  return Object.hasOwn(labels, v.code) ? labels[v.code] : unknown;
}

function evidence(v, t) {
  if (v.evidence === 'zero')
    return t(
      'Агент дважды зафиксировал 0 входящих байт. Место потери данных неизвестно.',
      'The agent observed zero incoming bytes twice. The point of data loss is unknown.',
    );
  if (v.evidence === 'received')
    return t('Агент подтвердил получение данных.', 'The agent confirmed incoming data.');
  return t('Нет парного замера', 'No paired measurement');
}

function providerReport(n, history, t) {
  const ms = (x) => (count(x) ? x + ' ms' : '—');
  const lines = [
    t('Диагностика HTTPS', 'HTTPS diagnostics'),
    t('Текущий адрес', 'Current address') +
      ' · ' +
      [n.host, n.ip, port(n) && 'TCP/' + n.relay.port].filter(Boolean).join(' · '),
    t('Время UTC. Только проверки с сервера панели.', 'UTC. Only HTTPS checks from the panel.'),
  ];
  for (const v of history.slice(0, 50)) {
    const target = text(v.revision).startsWith('relay:') ? 'Relay' : 'TCP/443';
    lines.push(
      [
        iso(v.at),
        target,
        text(v.client).replace(/[\r\n]+/g, ' ') || '—',
        description(v, t),
        'DNS ' + ms(v.dns_ms),
        'TCP ' + ms(v.tcp_ms),
        'TLS ' + ms(v.tls_ms),
        'HTTP ' + (v.http || '—'),
        t('TLS отправлено / получено', 'TLS sent / read') +
          ' ' +
          (v.sent ?? '—') +
          ' / ' +
          (v.read ?? '—') +
          ' B',
        evidence(v, t),
      ].join(' · '),
    );
  }
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
  link.href = url;
  link.download = 'HTTPS-' + (n.host || n.id) + '.txt';
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

function reason(n, state, view, t) {
  if (state === 'paused')
    return view.scheduler
      ? t('Для этой ноды действует пауза мониторинга.', 'Monitoring is paused for this node.')
      : t('Расписание отключено для всего проекта.', 'Scheduled checks are off for this project.');
  if (state === 'stale')
    return Date.parse(n.updated_at) > 0
      ? t(
          'Сводка устарела. Текущее состояние неизвестно.',
          'The summary is stale. Current status is unknown.',
        )
      : t('Панель ещё не получала сводку.', 'The panel has not received a summary yet.');
  if (state === 'pending')
    return t(
      'Сбой пока не подтверждён. Нужен следующий замер.',
      'The failure needs another measurement for confirmation.',
    );
  if (relay(n) && !port(n))
    return t('Для проверки нужен подтверждённый TCP-мост.', 'A verified TCP bridge is required.');
  if (view.https && n.supported === false)
    return t('Для HTTPS нужны домен и публичный IP.', 'HTTPS requires a domain and a public IP address.');
  if (state === 'unknown')
    return t(
      'Свежих результатов для общей оценки недостаточно.',
      'There are not enough recent results to assess availability.',
    );
  return '';
}

const sourceGroup = (key) => (key === 'core' || key === 'xray' ? key : 'peers');
function orderedHistory(n, now) {
  return array(n.history)
    .filter((v) => {
      if (!text(v?.source) || !seconds(v.at) || v.at > now + 60) return false;
      if (v.source === 'xray') return true;
      const bridge = text(v.revision).startsWith('relay:');
      if (independent(n)) return v.source === 'core' && !bridge;
      return !relay(n) || (v.source === 'core' && bridge);
    })
    .sort((a, b) => b.at - a.at);
}

function outcome(v) {
  if (!ratio(v) || !text(v.code) || ['unknown', 'unsupported'].includes(v.code)) return 'unknown';
  return v.ok === v.total ? 'passed' : 'failed';
}

function Availability({ React, api, SectionIntro, Button, project, lang, id = '', canViewHealth = true }) {
  const h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => (ru ? r : e);
  const [criteria, setCriteria] = React.useState(null);
  const [downloadFailed, failDownload] = React.useState(false);
  const { view, error, busy, reload } = useReport(React, api, project, id, () => {
    setCriteria(null);
    failDownload(false);
  });
  const owner = JSON.stringify([project, id]);
  const selected = owner === criteria?.owner ? criteria : {};
  const {
    query = '',
    filter = '',
    order = '',
    scope = '',
    sourceFilter = '',
    resultFilter = '',
    nodeLimit = limits.nodes,
    historyLimit = limits.history,
    peerQuery = '',
    peerLimit = limits.peers,
  } = selected;
  const change = (patch) =>
    setCriteria((previous) => ({
      ...(previous?.owner === owner ? previous : {}),
      owner,
      ...(('query' in patch || 'filter' in patch || 'scope' in patch || 'order' in patch) && {
        nodeLimit: limits.nodes,
      }),
      ...(('sourceFilter' in patch || 'resultFilter' in patch) && { historyLimit: limits.history }),
      ...('peerQuery' in patch && { peerLimit: limits.peers }),
      ...patch,
    }));
  const heading = t('Доступность', 'Availability');
  const root = (...children) =>
    h('div', { className: 'av-root', 'data-view': id ? 'detail' : 'list' }, ...children);
  const line = (...children) => h('div', { className: 'av-line' }, ...children);
  const group = (...children) => h('div', { className: 'av-group' }, ...children);
  const note = (...children) => h('div', { className: 'av-note' }, ...children);
  const chip = (state, value) => h('span', { className: 'av-chip', 'data-state': state }, value);
  const button = (label, onClick, disabled = false) =>
    h(Button, { type: 'button', variant: 'outline', disabled, onClick }, label);
  const pick = (className, title, value, options, choose) =>
    h(
      'label',
      { className: 'av-pick' },
      title,
      h(
        'select',
        { className, value, onChange: (e) => choose(e.target.value) },
        options.map(([key, label]) => h('option', { key, value: key }, label)),
      ),
    );
  const refresh = button(error ? t('Повторить', 'Retry') : t('Обновить', 'Refresh'), reload, busy);
  if (error) {
    const reasons = {
      access: t(
        'Недостаточно прав для просмотра нод и доступности.',
        'Permission to view nodes and availability is required.',
      ),
      missing: t('Нода недоступна в этом проекте.', 'This node is unavailable in this project.'),
      invalid: t(
        'Ответ не соответствует выбранному проекту или ноде.',
        'The report does not match the selected project or node.',
      ),
      load: t('Не удалось получить результаты проверок.', 'Could not load check results.'),
    };
    return root(
      h(
        'section',
        { className: 'av-card av-error', role: 'alert' },
        h('h2', null, heading),
        line(reasons[error], refresh),
      ),
    );
  }
  if (!view)
    return root(
      h('div', { className: 'av-card', role: 'status' }, t('Получаем результаты…', 'Loading results…')),
    );

  const stamp = (at) => {
    const ms = typeof at === 'string' ? Date.parse(at) : seconds(at) ? at * 1000 : NaN;
    return ms > 0
      ? h('time', { dateTime: new Date(ms).toISOString() }, dates[ru ? 'ru' : 'en'].format(ms))
      : '—';
  };
  const labels = {
    ok: t('Доступна', 'Available'),
    incident: t('Сбой', 'Incident'),
    pending: t('Перепроверка', 'Rechecking'),
    stale: t('Нет свежих данных', 'No fresh data'),
    unknown: t('Недостаточно данных', 'Insufficient data'),
    paused: t('Пауза', 'Paused'),
    agentless: t('Без агента', 'Agentless'),
    off: t('Отключено', 'Disabled'),
    missing: t('Нет замера', 'No sample'),
    recovering: t('Восстановление', 'Recovering'),
    recorded: t('Сохранённый замер', 'Saved sample'),
  };
  const label = (key) =>
    key === 'core'
      ? t('HTTPS с панели', 'Panel HTTPS')
      : key === 'xray'
        ? 'Xray'
        : text(view.names?.[key]) || t('Прежняя нода', 'Previous node');
  const schedule = view.scheduler ? t('По расписанию', 'Scheduled') : t('Проверки на паузе', 'Checks paused');
  const dataTime = note(t('Ответ панели · ', 'Panel response · '), stamp(view.now));
  const checkLink =
    canViewHealth && h('a', { href: '/new/settings?tab=health' }, t('Настройки Health', 'Health settings'));
  const outdated =
    view.outdated &&
    h(
      'p',
      { role: 'alert', className: 'av-outdated' },
      t(
        'Панель вернула более ранние данные. Сводка устарела.',
        'The panel returned an older response. The summary is stale.',
      ),
    );
  const incidentKeys = (n) =>
    array(n.incident_sources).filter(
      (k) =>
        text(k) &&
        (!independent(n) ||
          (sourceGroup(k) !== 'peers' &&
            ['incident', 'recovering'].includes(availabilityReadingState(n, k, view)))),
    );
  const signalDetail = (n, state) => {
    if (!['incident', 'recovering'].includes(state)) return null;
    const sources = incidentKeys(n);
    return group(
      seconds(n.signal?.since) &&
        n.signal.since <= Date.parse(view.now) / 1000 + 60 &&
        note(t('С ', 'Since '), stamp(n.signal.since)),
      sources.length > 0 &&
        h(
          'strong',
          { className: 'av-alarm' },
          sources.slice(0, 4).map(label).join(' · ') +
            (sources.length > 4 ? ' +' + (sources.length - 4) : ''),
        ),
    );
  };
  const signal = (n) => {
    const state = status(n, view);
    return group(
      independent(n) && state !== 'agentless' && chip('agentless', labels.agentless),
      chip(state, labels[state]),
      signalDetail(n, state),
    );
  };
  const identity = (n) =>
    [
      n.host,
      n.ip,
      relay(n) && (port(n) ? 'Relay · TCP/' + n.relay.port : t('Мост не подтверждён', 'Relay not verified')),
    ]
      .filter(Boolean)
      .join(' · ');
  const metric = (key, title, value) => h('div', { key }, h('dt', null, title), h('dd', null, value));
  const countText = (v) => v.ok + ' / ' + v.total;
  if (!id) {
    const nodes = view.nodes.filter((n) => !independent(n));
    const categories = {
      ok: t('Доступны', 'Available'),
      incident: t('Сбои', 'Incidents'),
      pending: labels.pending,
      unknown: t('Нет данных', 'No data'),
      paused: labels.paused,
    };
    const counts = Object.fromEntries(Object.keys(categories).map((k) => [k, 0]));
    const needle = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = [];
    for (const n of nodes) {
      const state = status(n, view);
      const group = state === 'stale' ? 'unknown' : state;
      counts[group]++;
      if (filter && group !== filter) continue;
      const alarms = state === 'incident' ? incidentKeys(n) : [];
      const agent = n.has_agent === false || n.live === false || n.capable === false;
      if (
        scope &&
        !{
          relay: relay(n),
          agent,
          stale: state === 'stale',
          xray: alarms.includes('xray'),
          core: alarms.includes('core'),
          peers: alarms.some((k) => k !== 'core' && k !== 'xray'),
        }[scope]
      )
        continue;
      if (needle.length) {
        const words = [n.name, n.id, identity(n), labels[state], ...alarms, ...alarms.map(label)]
          .join(' ')
          .toLowerCase();
        if (!needle.every((q) => words.includes(q))) continue;
      }
      matches.push({ n, state, agent });
    }
    const rank = { incident: 0, pending: 1, stale: 2, unknown: 3, paused: 4, ok: 5 };
    if (order === 'attention') matches.sort((a, b) => rank[a.state] - rank[b.state]);
    if (order === 'oldest')
      matches.sort((a, b) => (Date.parse(a.n.updated_at) || 0) - (Date.parse(b.n.updated_at) || 0));
    if (order === 'name')
      matches.sort((a, b) => (a.n.name || a.n.id).localeCompare(b.n.name || b.n.id, lang, { numeric: true }));
    const on = (flag) => (!view.scheduler ? labels.paused : flag ? t('Включено', 'On') : labels.off);
    const visible = matches.slice(0, nodeLimit);
    const countLabel =
      visible.length < matches.length ? visible.length + ' / ' + matches.length : matches.length;
    return root(
      h(SectionIntro, {
        compact: true,
        title: heading,
        art: 'pulse',
        context: schedule,
        description: t(
          'HTTPS проверяет ответ сервера. Xray показывает, работают ли туннели Flow.',
          'HTTPS checks server responses. Xray checks Flow tunnels.',
        ),
        actions: group(refresh, checkLink),
      }),
      h(
        'section',
        { className: 'av-card av-overview' },
        line(h('h2', null, t('Управляемые ноды', 'Managed nodes') + ' · ' + nodes.length), dataTime),
        outdated,
        nodes.length > 0 &&
          h(
            'div',
            {
              className: 'av-stats',
              role: 'group',
              'aria-label': t('Фильтр по состоянию', 'Filter by status'),
            },
            Object.entries(categories).map(([key, title]) =>
              h(
                'button',
                {
                  key,
                  type: 'button',
                  'data-state': key,
                  'data-active': counts[key] > 0,
                  'aria-pressed': filter === key,
                  onClick: () => change({ filter: filter === key ? '' : key }),
                },
                h('span', null, title),
                h('strong', null, counts[key]),
              ),
            ),
          ),
        h(
          'dl',
          { className: 'av-checks' },
          metric('core', label('core'), on(view.https)),
          metric('peers', t('HTTPS между нодами', 'Peer HTTPS'), on(view.peers)),
          metric('pair', t('Парная проверка TLS', 'Paired TLS check'), on(view.https && view.pair)),
        ),
        !nodes.length
          ? h(
              'div',
              { className: 'av-empty' },
              h(
                'strong',
                null,
                t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.'),
              ),
              note(
                t(
                  'История независимых проверок нод без агента хранится в их карточках.',
                  'Independent results for agentless nodes are available in their node records.',
                ),
              ),
              h('a', { href: '/new/nodes' }, t('К списку нод', 'Open nodes')),
            )
          : h(
              'div',
              { className: 'av-filters' },
              h(
                'label',
                { className: 'av-search' },
                t('Поиск ноды', 'Find a node'),
                h('input', {
                  type: 'search',
                  placeholder: t('Имя, домен или ID', 'Name, domain or ID'),
                  value: query,
                  onChange: (e) => change({ query: e.target.value }),
                }),
              ),
              pick(
                'av-scope',
                t('Условие', 'Filter'),
                scope,
                [
                  ['', t('Все ноды', 'All nodes')],
                  ['xray', t('Сбой Xray', 'Xray incident')],
                  ['core', t('Сбой HTTPS с панели', 'Panel HTTPS incident')],
                  ['peers', t('Сбой с других нод', 'Peer incident')],
                  ['stale', labels.stale],
                  ['relay', t('Ретрансляторы', 'Relays')],
                  ['agent', t('Агент недоступен', 'Agent unavailable')],
                ],
                (v) => change({ scope: v }),
              ),
              pick(
                'av-order',
                t('Порядок', 'Order'),
                order,
                [
                  ['', t('Как в отчёте', 'Report order')],
                  ['attention', t('Сначала сбои', 'Incidents first')],
                  ['oldest', t('Давние сводки', 'Oldest summaries')],
                  ['name', t('По названию', 'Name')],
                ],
                (v) => change({ order: v }),
              ),
            ),
        nodes.length > 0 &&
          line(
            h('span', { role: 'status' }, t('Показано · ', 'Showing · ') + countLabel),
            filter || query || scope || order
              ? button(t('Сбросить', 'Clear'), () => setCriteria(null))
              : note(t('Автообновление каждые 30 с', 'Refreshes every 30 s')),
          ),
        nodes.length > 0 &&
          !matches.length &&
          h(
            'div',
            { className: 'av-empty' },
            t('Нет совпадений. Измените условия поиска.', 'No matches. Change your filters.'),
          ),
      ),
      visible.length > 0 &&
        h(
          'div',
          { className: 'av-nodes' },
          visible.map(({ n, state, agent }) => {
            const why = reason(n, state, view, t);
            return h(
              'article',
              { key: n.id, className: 'av-card av-node', 'data-state': state, 'data-node-id': n.id },
              h(
                'header',
                null,
                line(h('h3', null, n.name || n.id), chip(state, labels[state])),
                note(identity(n) || n.id),
              ),
              h(
                'div',
                { className: 'av-reason' },
                signalDetail(n, state),
                why && note(why),
                agent && note(t('Агент · ', 'Agent · '), agentHint(n, t)),
              ),
              line(
                note(t('Сводка · ', 'Summary · '), stamp(n.updated_at)),
                h(
                  'a',
                  {
                    href: '/new/nodes/' + encodeURIComponent(n.id) + '?tab=monitoring',
                    'aria-label': t('Проверки и история · ', 'Checks and history · ') + (n.name || n.id),
                  },
                  t('Проверки и история', 'Checks and history'),
                ),
              ),
            );
          }),
        ),
      visible.length < matches.length &&
        h(
          Button,
          {
            type: 'button',
            variant: 'outline',
            className: 'av-more-nodes',
            onClick: () => change({ nodeLimit: nodeLimit + limits.nodes }),
          },
          t('Показать ещё · ', 'Show more · ') + Math.min(matches.length - visible.length, limits.nodes),
        ),
    );
  }

  const n = view.nodes[0];
  const saved = independent(n);
  const sources = n.sources || {};
  const history = orderedHistory(n, Date.parse(view.now) / 1000);
  const filtered = history.filter(
    (v) =>
      (!sourceFilter || sourceGroup(v.source) === sourceFilter) &&
      (!resultFilter || outcome(v) === resultFilter),
  );
  const recent = filtered.slice(0, historyLimit);
  const coreChecks = history.filter(
    (v) =>
      v.source === 'core' &&
      (ratio(v) || (v.total === 0 && v.ok === 0 && ['unknown', 'unsupported'].includes(v.code))),
  );
  const download = () => {
    try {
      providerReport(n, coreChecks, t);
      failDownload(false);
    } catch {
      failDownload(true);
    }
  };
  const ms = (x) => (count(x) ? x + t(' мс', ' ms') : '—');
  function source(key) {
    const v = sources[key];
    const xray = key === 'xray';
    const panel = key === 'core';
    const state = availabilityReadingState(n, key, view);
    const valid = ratio(v);
    const measured = v && seconds(v.at);
    const confirmation = state === 'pending' && count(v.failed) && v.failed > 0 && v.failed < view.confirm;
    const recovery = state === 'recovering' && count(v.passed) && v.passed < view.recover;
    const title =
      state === 'ok'
        ? description(v, t)
        : state === 'off' && view.https && !n.supported
          ? t('Цель недоступна для проверки', 'Ineligible target')
          : labels[state];
    return h(
      'article',
      { key, className: 'av-source', 'data-source': key, 'data-state': state },
      line(h('h3', null, label(key)), chip(state, title)),
      measured &&
        line(
          note(
            ['stale', 'off', 'paused'].includes(state)
              ? t('Прошлый замер · ', 'Previous sample · ')
              : t('Замер · ', 'Sample · '),
            stamp(v.at),
          ),
          state !== 'ok' && h('strong', null, description(v, t)),
        ),
      confirmation &&
        note(t('Подтверждения сбоя · ', 'Failure confirmations · '), v.failed, ' / ', view.confirm),
      recovery &&
        note(
          t('Подтверждения восстановления · ', 'Recovery confirmations · '),
          v.passed,
          ' / ',
          view.recover,
        ),
      measured &&
        valid &&
        (xray
          ? h(
              'dl',
              { className: 'av-facts' },
              metric('paths', t('Успешные пути', 'Passing paths'), countText(v)),
              metric(
                'flows',
                t('Затронуто Flow', 'Affected Flows'),
                count(v.flows) ? v.flows : v.ok === v.total ? 0 : '—',
              ),
            )
          : h(
              'dl',
              { className: 'av-facts' },
              metric('dns', 'DNS', ms(v.dns_ms)),
              metric('tcp', 'TCP', ms(v.tcp_ms)),
              metric('tls', 'TLS', ms(v.tls_ms)),
              metric('http', 'HTTP', count(v.http) && v.http ? v.http : '—'),
            )),
      measured &&
        valid &&
        v.code === 'ok' &&
        v.http === 403 &&
        note(
          t(
            'Сервер ответил, но запретил доступ к странице.',
            'The server responded but denied access to the page.',
          ),
        ),
      panel &&
        measured &&
        valid &&
        h(
          'details',
          { className: 'av-tls' },
          h('summary', null, t('Обмен TLS', 'TLS exchange')),
          h(
            'dl',
            { className: 'av-facts' },
            metric('sent', t('Отправлено', 'Sent'), count(v.sent) ? v.sent + ' B' : '—'),
            metric('read', t('Получено', 'Read'), count(v.read) ? v.read + ' B' : '—'),
            metric('hello', 'ServerHello', v.server_hello ? t('Получен', 'Received') : '—'),
          ),
          note(evidence(v, t)),
        ),
      panel &&
        !saved &&
        n.supported === false &&
        !relay(n) &&
        note(t('Для HTTPS нужны домен и публичный IP.', 'HTTPS requires a domain and a public IP address.')),
      panel &&
        !saved &&
        view.https &&
        n.supported &&
        !relay(n) &&
        view.pair &&
        (!n.capable || !n.live) &&
        note(t('Двусторонняя проверка TLS сейчас недоступна.', 'Paired TLS checking is unavailable.')),
      xray &&
        !measured &&
        !saved &&
        note(t('Здесь появятся результаты проверок туннелей Flow.', 'Flow tunnel checks appear here.')),
    );
  }

  const peerIDs = new Set([...array(n.peer_ids), ...Object.keys(sources)].filter((k) => text(k)));
  peerIDs.delete('core');
  peerIDs.delete('xray');
  peerIDs.delete(id);
  const peerPriority = {
    incident: 0,
    pending: 1,
    recovering: 2,
    stale: 3,
    unknown: 4,
    missing: 5,
    ok: 6,
    off: 7,
    paused: 8,
  };
  const peerList = [...peerIDs]
    .filter(
      (k) =>
        !peerQuery.trim() || [k, label(k)].join(' ').toLowerCase().includes(peerQuery.trim().toLowerCase()),
    )
    .map((k) => ({ key: k, rank: peerPriority[availabilityReadingState(n, k, view)] }))
    .sort((a, b) => a.rank - b.rank);
  const peers =
    !saved &&
    !relay(n) &&
    h(
      'section',
      { className: 'av-card av-peers' },
      line(
        h('h2', null, t('Проверки с других нод', 'Peer measurements')),
        (!view.peers || paused(n, view)) && chip('off', paused(n, view) ? labels.paused : labels.off),
      ),
      note(
        !view.peers
          ? t('Проверки между нодами выключены в Health.', 'Peer checks are disabled in Health.')
          : !n.supported
            ? t('Эта цель недоступна для HTTPS-проверок.', 'This target is not eligible for HTTPS checks.')
            : t(
                'Агенты проверяют HTTPS на порту 443, включая имя сервера и сертификат.',
                'Agents check HTTPS on port 443, including the hostname and certificate.',
              ),
      ),
      view.peers &&
        n.supported &&
        !paused(n, view) &&
        !peerIDs.size &&
        note(t('Сейчас нет подходящих нод для замера.', 'No eligible peers right now.')),
      (peerIDs.size > limits.peers || peerQuery) &&
        line(
          h(
            'label',
            { className: 'av-search av-peer-search' },
            t('Источник проверки', 'Peer node'),
            h('input', {
              type: 'search',
              placeholder: t('Название или ID', 'Name or ID'),
              value: peerQuery,
              onChange: (e) => change({ peerQuery: e.target.value }),
            }),
          ),
          group(
            h('span', { role: 'status' }, Math.min(peerList.length, peerLimit), ' / ', peerList.length),
            peerQuery && button(t('Очистить', 'Reset'), () => change({ peerQuery: '' })),
          ),
        ),
      peerQuery &&
        !peerList.length &&
        h('div', { className: 'av-empty' }, t('Нет совпадений.', 'No matches.')),
      peerList.length > 0 &&
        h(
          'div',
          { className: 'av-sources' },
          peerList.slice(0, peerLimit).map(({ key }) => source(key)),
        ),
      peerList.length > peerLimit &&
        h(
          Button,
          {
            className: 'av-more-peers',
            type: 'button',
            variant: 'outline',
            onClick: () => change({ peerLimit: peerLimit + limits.peers }),
          },
          t('Ещё источники', 'More peers'),
        ),
    );

  const days = count(view.days) && view.days > 0 && view.days <= 90 ? view.days : 0;
  const today = Math.floor(Date.parse(view.now) / 86400000);
  function chart(key, title) {
    const entries = new Map(
      array(n.daily)
        .filter(
          (v) => v?.source === key && count(v.day) && ratio(v) && v.day > today - days && v.day <= today,
        )
        .map((v) => [v.day, v]),
    );
    if (!entries.size) return null;
    const values = [...entries.values()];
    const sum = (name) => values.reduce((total, v) => total + v[name], 0);
    const percent = (v) => ((100 * v.ok) / v.total).toFixed(1).replace('.', ru ? ',' : '.') + '%';
    const overall = { ok: sum('ok'), total: sum('total') };
    const dates = Array.from({ length: days }, (_, i) => {
      const day = today - days + 1 + i;
      const v = entries.get(day);
      const date = new Date(day * 86400000).toISOString().slice(0, 10);
      const value = v ? countText(v) + ' · ' + percent(v) : labels.missing;
      return { date, value, v };
    });
    return h(
      'article',
      { className: 'av-chart', 'data-source': key, key },
      line(h('h3', null, title), group(h('strong', null, percent(overall)), note(countText(overall)))),
      h(
        'div',
        { className: 'av-bars', 'aria-hidden': true },
        dates.map(({ date, value, v }) =>
          h(
            'span',
            { key: date, title: date + ' · ' + value, 'data-known': !!v },
            v && h('span', { style: { height: (100 * v.ok) / v.total + '%' } }),
          ),
        ),
      ),
      line(note(dates[0].date), days > 1 && note(dates.at(-1).date)),
      note(t('Дней с замерами · ', 'Days with samples · '), entries.size, ' / ', days),
      h(
        'details',
        null,
        h('summary', null, t('По дням', 'Daily breakdown')),
        h(
          'ul',
          { className: 'av-log', tabIndex: 0, 'aria-label': title },
          dates
            .slice()
            .reverse()
            .map(({ date, value }) =>
              h('li', { key: date }, line(h('time', { dateTime: date }, date), value)),
            ),
        ),
      ),
    );
  }
  const charts = [
    chart('core', label('core')),
    !saved && chart('peers', t('HTTPS между нодами', 'Peer HTTPS')),
    chart('xray', 'Xray'),
  ].filter(Boolean);
  return root(
    h(
      'section',
      { className: 'av-card av-target', 'data-mode': n.management_mode, 'data-state': status(n, view) },
      line(h('h2', null, heading + ' · ' + (n.name || id)), signal(n)),
      identity(n) && note(identity(n)),
      outdated,
      !saved &&
        reason(n, status(n, view), view, t) &&
        h('div', { className: 'av-reason' }, note(reason(n, status(n, view), view, t))),
      saved
        ? note(
            t(
              'Нода работает без агента. Здесь сохранены независимые замеры панели и Xray.',
              'This node operates without an agent. Saved panel and Xray measurements are shown here.',
            ),
          )
        : line(
            group(
              chip('schedule', schedule),
              n.updated_at && note(t('Сводка · ', 'Summary · '), stamp(n.updated_at)),
            ),
            checkLink,
          ),
      line(
        group(refresh, coreChecks.length > 0 && button(t('Отчёт для хостера', 'Provider report'), download)),
        dataTime,
      ),
      downloadFailed &&
        h('p', { role: 'alert' }, t('Не удалось скачать отчёт.', 'Could not download the report.')),
      h('div', { className: 'av-sources' }, source('core'), source('xray')),
    ),
    peers,
    h(
      'section',
      { className: 'av-card av-history' },
      line(
        h('h2', null, t('История доступности', 'Availability history')),
        days > 0 && note(t('Дней · ', 'Days · '), days, ' · UTC'),
      ),
      charts.length > 0 &&
        note(
          t(
            'Зелёный показывает долю успешных проверок за день, красный — неудачных. Серый означает отсутствие замеров.',
            'Green shows successful checks each day, red shows failures and gray marks days without measurements.',
          ),
        ),
      charts,
      !charts.length &&
        h(
          'div',
          { className: 'av-empty' },
          history.length
            ? t('За этот период нет замеров для графика.', 'There are no chart samples for this period.')
            : t('Нет сохранённых замеров.', 'No saved measurements.'),
        ),
      history.length > 0 &&
        h(
          'details',
          { className: 'av-recent' },
          h('summary', null, t('Последние проверки · ', 'Recent checks · '), history.length),
          h(
            'div',
            { className: 'av-filters' },
            pick(
              'av-history-source',
              t('Источник', 'Source'),
              sourceFilter,
              [
                ['', t('Все источники', 'All sources')],
                ['core', label('core')],
                ['xray', 'Xray'],
                ...(!saved && !relay(n) ? [['peers', t('Другие ноды', 'Other nodes')]] : []),
              ],
              (v) => change({ sourceFilter: v }),
            ),
            pick(
              'av-history-outcome',
              t('Результат', 'Result'),
              resultFilter,
              [
                ['', t('Все результаты', 'All results')],
                ['failed', t('С ошибками', 'Failed')],
                ['passed', t('Успешные', 'Passed')],
                ['unknown', t('Нет результата', 'No result')],
              ],
              (v) => change({ resultFilter: v }),
            ),
          ),
          line(
            h(
              'span',
              { className: 'av-note', role: 'status' },
              t('Показано · ', 'Showing · '),
              recent.length,
              ' / ',
              filtered.length,
              t(' · Местное время', ' · Local time'),
            ),
            (sourceFilter || resultFilter) &&
              h(
                Button,
                {
                  className: 'av-clear-history',
                  variant: 'outline',
                  type: 'button',
                  onClick: () => change({ sourceFilter: '', resultFilter: '' }),
                },
                t('Сбросить', 'Clear'),
              ),
          ),
          !recent.length
            ? h(
                'p',
                { className: 'av-empty' },
                t('Нет совпадений. Измените фильтры.', 'No matches. Change your filters.'),
              )
            : h(
                'ul',
                { className: 'av-log', tabIndex: 0, 'aria-label': t('Последние проверки', 'Recent checks') },
                recent.map((v) =>
                  h(
                    'li',
                    { key: v.at + '/' + v.source, 'data-result': outcome(v), 'data-source': v.source },
                    line(h('strong', null, label(v.source)), stamp(v.at)),
                    line(
                      chip(
                        { passed: 'ok', failed: 'incident', unknown: 'unknown' }[outcome(v)],
                        description(v, t),
                      ),
                      ratio(v) && note(countText(v)),
                      count(v.http) && v.http > 0 && note('HTTP ' + v.http),
                    ),
                    v.evidence && note(evidence(v, t)),
                  ),
                ),
              ),
          recent.length < filtered.length &&
            h(
              Button,
              {
                type: 'button',
                variant: 'outline',
                className: 'av-more-history',
                onClick: () => change({ historyLimit: historyLimit + limits.history }),
              },
              t('Показать ещё · ', 'Show more · ') +
                Math.min(filtered.length - recent.length, limits.history),
            ),
        ),
    ),
  );
}

module.exports = { Availability, canReadAvailability, agentHint, availabilityReadingState };
