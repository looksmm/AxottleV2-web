'use strict';

const { pollVisible } = require('./poll.cjs');
const { observationTimes } = require('./settings-response.cjs');

const { canReadAvailability } = require('./access.cjs');

const independent = (n) => n.management_mode === 'agentless';
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const ratio = (v) => count(v?.ok) && count(v?.total) && v.total > 0 && v.ok <= v.total;
const seconds = (at) => count(at) && at > 0 && at <= 8640000000000;
const iso = (at) => new Date(at * 1000).toISOString();
const array = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const relay = (n) => n.relay != null;
const port = (n) =>
  count(n.relay?.port) && (n.relay.port === 443 || n.relay.port >= 1024) && n.relay.port <= 65535;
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

// A healthy HTTPS endpoint and a recent heartbeat describe different things.
// On older Core versions live is the only evidence, valid at response time.
function agentState(n, view) {
  if (independent(n)) return 'agentless';
  if (view.aged) return 'unknown';
  if (n.has_agent === false) return 'missing';
  if (n.live === false) return 'offline';
  if (n.heartbeatExpired) return 'unknown';
  if (n.live !== true) return 'unknown';
  return n.capable === false ? 'outdated' : 'online';
}

// Only Core can distinguish an isolated peer failure from a general outage.
// The list intentionally omits readings. Never infer this from path counts.
function partialPeers(n, view) {
  if (
    n.signal?.status !== 'partial' ||
    n.stale ||
    paused(n, view) ||
    independent(n) ||
    relay(n) ||
    !view.peers ||
    n.supported === false
  )
    return [];
  return array(n.partial_sources).filter((k) => text(k) && k !== n.id && sourceGroup(k) === 'peers');
}

function statisticsOnly(n, key) {
  return key !== 'core' && key !== 'xray' && array(n.signal?.statistics?.sources).includes(key);
}

function status(n, view) {
  if (independent(n)) {
    const states = ['core', 'xray'].map((key) => availabilityReadingState(n, key, view));
    return ['incident', 'recovering', 'pending'].find((key) => states.includes(key)) || 'agentless';
  }
  if (paused(n, view)) return 'paused';
  if (n.stale || n.partialExpired) return 'stale';
  const alarms = activeAlarms(n, view);
  if (alarms.length) {
    const recovering = array(n.recovering_sources);
    return alarms.every((key) =>
      n.sources ? availabilityReadingState(n, key, view) === 'recovering' : recovering.includes(key),
    )
      ? 'recovering'
      : 'incident';
  }
  const partial = partialPeers(n, view);
  const keys = Object.keys(n.sources || {}).filter((key) => !statisticsOnly(n, key));
  if (partial.length && !keys.length) return 'partial';
  if (n.sources) {
    const states = keys.map((key) => availabilityReadingState(n, key, view));
    if (states.includes('pending')) return 'pending';
    // A third, stale peer must not invalidate two fresh, independent origins.
    // A passing Xray tunnel alone cannot establish HTTPS reachability.
    if (
      partial.length &&
      states.includes('partial') &&
      keys.some((key, i) => key !== 'xray' && key !== n.id && states[i] === 'ok')
    )
      return 'partial';
    if (states.includes('stale')) return 'stale';
    if (!states.includes('ok') || states.includes('unknown') || n.signal?.status === 'incident')
      return 'unknown';
  }
  if (
    n.signal?.status === 'incident' &&
    (array(n.incident_sources).length || Array.isArray(n.recovering_sources))
  )
    return 'unknown';
  if (relay(n) && !port(n) && n.signal?.status === 'ok') return 'unknown';
  return ['ok', 'incident', 'pending'].includes(n.signal?.status) ? n.signal.status : 'unknown';
}

function activeAlarms(n, view) {
  if (n.signal?.status !== 'incident' || n.stale || paused(n, view)) return [];
  const keys = Array.isArray(n.incident_sources) ? n.incident_sources : Object.keys(n.sources || {});
  return keys.filter((key) => {
    if (!text(key) || key === n.id || statisticsOnly(n, key)) return false;
    if (key === 'core' && (!view.https || n.supported === false || (relay(n) && !port(n)))) return false;
    if (sourceGroup(key) === 'peers' && (!view.peers || independent(n) || relay(n))) return false;
    return !n.sources || ['incident', 'recovering'].includes(availabilityReadingState(n, key, view));
  });
}

// A peer is the origin of the HTTPS check. Group by origin ID, never by
// display name or geography. The target may be reachable from other origins.
function failedOrigins(n, view) {
  const recovering = new Set(array(n.recovering_sources));
  return new Set(
    activeAlarms(n, view).filter(
      (key) =>
        sourceGroup(key) === 'peers' &&
        !recovering.has(key) &&
        (!n.sources || availabilityReadingState(n, key, view) === 'incident') &&
        Object.hasOwn(view.names || {}, key) &&
        text(view.names[key]),
    ),
  );
}

function sourceLifetime(n, key, view) {
  const ttl = view.source_ttl?.[sourceGroup(key)];
  // SDK ttl compares integral Unix seconds. Independent readings have an
  // additional exact three-minute cap even when the policy permits longer.
  const limit = count(ttl) && ttl > 0 ? (ttl + 1) * 1000 - 1 : Infinity;
  return independent(n) ? Math.min(lifetime, limit) : limit;
}

// Shared by the availability report and the node's overview. The confirmation
// counters belong to Core, including while a previous alarm is recovering.
function availabilityReadingState(n, key, view, now = Date.parse(view.now)) {
  const v = n.sources?.[key];
  const saved = independent(n);
  if (saved && !v) return 'missing';
  if (paused(n, view)) return 'paused';
  if (
    key !== 'xray' &&
    ((key === 'core' ? view.https : view.peers) === false ||
      (!saved && n.supported === false) ||
      (key === 'core' && relay(n) && !port(n)) ||
      (key !== 'core' && (saved || relay(n))))
  )
    return 'off';
  if (!v) return 'missing';
  if (!seconds(v.at)) return 'unknown';
  const age = now - v.at * 1000;
  if (n.stale || v.stale || age < -60000 || age > sourceLifetime(n, key, view)) return 'stale';
  if (statisticsOnly(n, key)) return 'statistics';
  if (!ratio(v) || !text(v.code) || ['unknown', 'unsupported'].includes(v.code)) return 'unknown';
  if (
    n.signal?.status === 'partial' &&
    key !== n.id &&
    sourceGroup(key) === 'peers' &&
    array(n.partial_sources).includes(key)
  ) {
    if (n.partialExpired || (n.expires_at !== undefined && !(Date.parse(n.expires_at) > now))) return 'stale';
    return 'partial';
  }
  const confirmed = Array.isArray(n.incident_sources)
    ? n.signal?.status === 'incident' && n.incident_sources.includes(key)
    : !saved;
  if (v.alarm && confirmed) {
    if (v.ok !== v.total) return 'incident';
    return v.passed > 0 && v.code === 'ok' && !(v.http >= 500) ? 'recovering' : 'unknown';
  }
  if (saved && !Array.isArray(n.incident_sources)) return 'recorded';
  if (v.ok !== v.total || v.failed > 0) return 'pending';
  return !v.alarm && v.code === 'ok' && !(v.http >= 500) ? 'ok' : 'unknown';
}

function validResponse(data, project, id) {
  if (
    !text(data?.project) ||
    data.error ||
    data.ok === false ||
    data.success === false ||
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
      ['history', 'daily', 'peer_ids', 'incident_sources', 'recovering_sources', 'partial_sources'].some(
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
      revoked = 0;
    const observations = { current: null };
    let wall = Date.now(),
      mono = performance.now(),
      elapsed = 0;
    function localTime() {
      const current = Date.now(),
        tick = performance.now();
      elapsed += Math.max(0, current - wall, tick - mono);
      wall = current;
      mono = tick;
      return elapsed;
    }
    let snapshot, expiry;
    // Keep an independent deadline while the next GET is still pending. A
    // repeated server timestamp cannot restart either the row or source clock.
    function present() {
      clearTimeout(expiry);
      if (!alive || !snapshot) return;
      const local = localTime();
      let nearest = Infinity;
      function expired(key, limit = lifetime) {
        const origin = snapshot.origins[key];
        if (!Number.isFinite(origin)) return true;
        const remaining = limit - (local - origin);
        if (remaining < 0) return true;
        // A large inventory may contain hundreds of stamps a millisecond
        // apart. Update their badges together, at one-second resolution.
        nearest = Math.min(nearest, Math.ceil(remaining / 1000) * 1000 + 1);
        return false;
      }
      const aged = snapshot.outdated || expired('response');
      const nodes = snapshot.nodes.map((n) => {
        if (n.live && n.heartbeat_at !== undefined && expired('heartbeat:' + n.id, 120000))
          n = { ...n, heartbeatExpired: true };
        if (paused(n, snapshot) || n.stale) return n;
        if (aged || expired('node:' + n.id))
          return { ...n, stale: true };
        // Partial status also depends on the successful HTTPS origin. Retire
        // the summary at its deadline while keeping independent readings.
        if ((!id || n.signal?.status === 'partial') && n.expires_at !== undefined) {
          const deadline = Date.parse(text(n.expires_at)) - Math.min(serverTime, Date.parse(n.updated_at)) - 1;
          if (!Number.isFinite(deadline) || expired('node:' + n.id, deadline)) {
            if (!id) return { ...n, stale: true };
            n = { ...n, partialExpired: true };
          }
        }
        if (!id) {
          if (!n.path_counts) return n;
          const until = Date.parse(text(n.path_counts.expires_at));
          const limit = until - Math.min(serverTime, Date.parse(n.updated_at)) - 1;
          return Number.isFinite(limit) && !expired('node:' + n.id, Math.min(lifetime, limit))
            ? n
            : { ...n, path_counts: null };
        }
        const sources = { ...n.sources };
        if (independent(n) && text(sources.core?.revision).startsWith('relay:')) delete sources.core;
        for (const [k, v] of Object.entries(sources)) {
          if (v && !v.stale && seconds(v.at) && expired('source:' + k, sourceLifetime(n, k, snapshot)))
            sources[k] = { ...v, stale: true };
        }
        return { ...n, sources };
      });
      setReport({ key, view: { ...snapshot, nodes, aged } });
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
      const start = localTime();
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
          // A new server time alone cannot renew old measurements. Only a
          // detail response carries sources and is scoped to exactly one node.
          const samples = { response: at };
          for (const n of view.nodes) {
            samples['node:' + n.id] = Date.parse(n.updated_at);
            if (n.heartbeat_at) {
              const heartbeat = Date.parse(text(n.heartbeat_at));
              if (heartbeat <= at + 30000) samples['heartbeat:' + n.id] = heartbeat;
            }
            if (id)
              for (const [k, v] of Object.entries(n.sources || {})) {
                if (seconds(v?.at)) samples['source:' + k] = v.at * 1000;
              }
          }
          const { origins } = observationTimes(observations, at, start, samples);
          serverTime = at;
          snapshot = { ...view, origins };
        }
        present();
      } catch (e) {
        if (alive)
          reject(
            [401, 403].includes(e?.status ?? e?.statusCode)
              ? 'access'
              : (e?.status ?? e?.statusCode) === 404 && id
                ? 'missing'
                : 'load',
          );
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
  if (v.code === 'ok' && v.ok < v.total) return t('Сбой проверки', 'Check failed');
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
    return !n.stale
      ? t(
          'Срок действия замера истёк. Нужен свежий результат.',
          'A measurement has expired. A fresh result is needed.',
        )
      : Date.parse(n.updated_at) > 0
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
  if (state === 'partial')
    return t(
      'HTTPS отвечает из другой точки. Отдельные маршруты не прошли проверку или восстанавливаются.',
      'HTTPS responded from another location. Some routes failed a check or are recovering.',
    );
  if (state === 'recovering')
    return t(
      'Есть успешный замер. Ждём подтверждения восстановления.',
      'A check passed. Waiting for recovery confirmation.',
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
      return relay(n) ? v.source === 'core' && bridge : !bridge;
    })
    .sort((a, b) => b.at - a.at);
}

function outcome(v) {
  if (!ratio(v) || !text(v.code) || ['unknown', 'unsupported'].includes(v.code)) return 'unknown';
  if (v.ok < v.total) return 'failed';
  return v.code === 'ok' && !(v.http >= 500) ? 'passed' : 'unknown';
}

function Availability({
  React,
  api,
  SectionIntro,
  Button,
  project,
  lang,
  id = '',
  canViewHealth = true,
  AvailabilityScope,
  NotificationMutes,
  canManageMutes = false,
}) {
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
    origin = '',
    expandOrigins = false,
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
      ...(('query' in patch ||
        'filter' in patch ||
        'scope' in patch ||
        'order' in patch ||
        'origin' in patch) && {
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
  if (!view && (!error || busy))
    return root(
      h('div', { className: 'av-card', role: 'status' }, t('Получаем результаты…', 'Loading results…')),
    );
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
    statistics: t('Только статистика', 'Statistics only'),
    partial: t('Часть маршрутов', 'Some routes'),
    stale: t('Нет свежих данных', 'No fresh data'),
    unknown: t('Недостаточно данных', 'Insufficient data'),
    paused: t('Пауза', 'Paused'),
    agentless: t('Без агента', 'Agentless'),
    off: t('Отключено', 'Disabled'),
    missing: t('Нет замера', 'No sample'),
    recovering: t('Восстановление', 'Recovering'),
    recorded: t('Сохранённый замер', 'Saved sample'),
  };
  const label = (key, node = id && view.nodes[0]) =>
    key === 'core'
      ? node && relay(node)
        ? t('HTTPS через мост', 'HTTPS via relay')
        : t('HTTPS с панели', 'Panel HTTPS')
      : key === 'xray'
        ? 'Xray'
        : text(view.names?.[key]) || t('Прежняя нода', 'Previous node');
  const schedule = view.scheduler ? t('По расписанию', 'Scheduled') : t('Проверки на паузе', 'Checks paused');
  const dataTime = note(t('Ответ панели · ', 'Panel response · '), stamp(view.now));
  const agentLabels = {
    missing: t('Не зарегистрирован', 'Not registered'),
    offline: t('Нет связи', 'Offline'),
    online: t('На связи', 'Online'),
    outdated: t('На связи, проверки не поддерживаются', 'Online, checks not supported'),
    unknown: t('Нет свежих данных', 'No fresh data'),
  };
  const agentStatus = (n) => {
    if (independent(n)) return null;
    const state = agentState(n, view);
    const tone = { online: 'ok', outdated: 'pending', offline: 'pending' }[state] || 'unknown';
    const measured =
      n.heartbeat_at &&
      Date.parse(n.heartbeat_at) > 0 &&
      Date.parse(n.heartbeat_at) <= Date.parse(view.now) + 30000;
    return h(
      'div',
      { className: 'av-agent', 'data-agent-state': state },
      note(t('Агент', 'Agent')),
      chip(tone, agentLabels[state]),
      id &&
        measured &&
        state !== 'missing' &&
        note(t('Последний отклик · ', 'Last heartbeat · '), stamp(n.heartbeat_at)),
    );
  };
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
  const incidentKeys = (n) => activeAlarms(n, view);
  const signalDetail = (n, state) => {
    if (!['incident', 'recovering', 'partial'].includes(state)) return null;
    const summary = (keys) =>
      keys
        .slice(0, 4)
        .map((key) => label(key, n))
        .join(' · ') + (keys.length > 4 ? ' +' + (keys.length - 4) : '');
    if (state === 'partial')
      return note(t('HTTPS с нод · ', 'HTTPS from peers · '), summary(partialPeers(n, view)));
    const sources = incidentKeys(n);
    const recovering =
      state === 'incident'
        ? sources.filter((key) =>
            n.sources
              ? availabilityReadingState(n, key, view) === 'recovering'
              : array(n.recovering_sources).includes(key),
          )
        : [];
    const confirmed = new Set(recovering);
    const main = sources.filter((key) => !confirmed.has(key));
    return group(
      seconds(n.signal?.since) &&
        n.signal.since <= Date.parse(view.now) / 1000 + 60 &&
        note(t('С ', 'Since '), stamp(n.signal.since)),
      main.length > 0 &&
        h(
          'strong',
          { className: 'av-alarm' },
          !id && main.some((key) => sourceGroup(key) === 'peers')
            ? [
                summary(main.filter((key) => sourceGroup(key) !== 'peers')),
                t('HTTPS с нод · ', 'HTTPS from peers · ') +
                  summary(main.filter((key) => sourceGroup(key) === 'peers')),
              ]
                .filter(Boolean)
                .join(' · ')
            : summary(main),
        ),
      recovering.length > 0 && chip('recovering', labels.recovering + ' · ' + summary(recovering)),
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
      partial: labels.partial,
    };
    const counts = Object.fromEntries(Object.keys(categories).map((k) => [k, 0]));
    const origins = new Map();
    const needle = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = [];
    for (const n of nodes) {
      const state = status(n, view);
      const group = state === 'stale' ? 'unknown' : state === 'recovering' ? 'incident' : state;
      counts[group]++;
      const failures = state === 'incident' ? failedOrigins(n, view) : null;
      if (failures) {
        for (const key of failures) origins.set(key, (origins.get(key) || 0) + 1);
      }
      if (origin && !failures?.has(origin)) continue;
      if (filter && group !== filter) continue;
      const alarms = group === 'incident' ? incidentKeys(n) : [];
      const partial = state === 'partial' ? partialPeers(n, view) : [];
      const agent = agentState(n, view);
      if (
        scope &&
        !{
          relay: relay(n),
          agent: ['offline', 'missing', 'outdated'].includes(agent),
          stale: state === 'stale',
          xray: alarms.includes('xray'),
          core: alarms.includes('core'),
          peers: alarms.some((k) => k !== 'core' && k !== 'xray'),
        }[scope]
      )
        continue;
      if (needle.length) {
        const words = [
          n.name,
          n.id,
          identity(n),
          labels[state],
          agentLabels[agent],
          ...alarms,
          ...alarms.map((key) => label(key, n)),
          ...partial,
          ...partial.map((key) => label(key, n)),
        ]
          .join(' ')
          .toLowerCase();
        if (!needle.every((q) => words.includes(q))) continue;
      }
      matches.push({ n, state });
    }
    const rank = { incident: 0, recovering: 1, pending: 2, stale: 3, unknown: 4, partial: 5, paused: 6, ok: 7 };
    if (order === 'attention') matches.sort((a, b) => rank[a.state] - rank[b.state]);
    if (order === 'oldest')
      matches.sort((a, b) => (Date.parse(a.n.updated_at) || 0) - (Date.parse(b.n.updated_at) || 0));
    if (order === 'name')
      matches.sort((a, b) => (a.n.name || a.n.id).localeCompare(b.n.name || b.n.id, lang, { numeric: true }));
    const on = (flag) => (!view.scheduler ? labels.paused : flag ? t('Включено', 'On') : labels.off);
    const visible = matches.slice(0, nodeLimit);
    const countLabel =
      visible.length < matches.length ? visible.length + ' / ' + matches.length : matches.length;
    const common = [...origins]
      .filter(([key, total]) => total >= 2 || key === origin)
      .sort(
        ([a, x], [b, y]) =>
          y - x || label(a).localeCompare(label(b), lang, { numeric: true }) || a.localeCompare(b),
      );
    const displayed = expandOrigins ? common : common.filter(([key], i) => i < 3 || key === origin);
    const pathResults = (n) => {
      const totals = n.path_counts;
      if (!totals || n.stale || paused(n, view)) return null;
      const rows = [
        [label('core', n), view.https && n.supported && totals.core],
        [n.signal?.statistics ? t('Обязательные', 'Required') : t('HTTPS с нод', 'Peer HTTPS'),
          view.peers && !relay(n) && n.supported && totals.peers],
        [t('Только статистика', 'Statistics only'), view.peers && !relay(n) && n.supported && n.signal?.statistics],
        ['Xray', totals.xray],
      ].filter(([, value]) => ratio(value));
      if (!rows.length) return null;
      return h(
        'div',
        { className: 'av-outcomes' },
        note(t('Прошли проверки', 'Checks passed')),
        h(
          'dl',
          null,
          rows.map(([title, value]) =>
            metric(title, title, h('span', { 'data-partial': value !== n.signal?.statistics && value.ok < value.total }, countText(value))),
          ),
        ),
      );
    };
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
              (key !== 'partial' || counts.partial > 0 || filter === key) &&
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
        (common.length > 0 || !!origin) &&
          h(
            'section',
            { className: 'av-origins' },
            h('h3', null, t('Сбои HTTPS по источникам', 'HTTPS failures by origin')),
            note(
              t(
                'Выберите источник, чтобы увидеть ноды, с которыми он не смог связаться. С других нод доступ может работать.',
                'Select an origin to see which nodes it could not reach. Other nodes may still have access.',
              ),
            ),
            h(
              'div',
              { className: 'av-origin-list' },
              displayed.map(([key, total]) =>
                h(
                  'button',
                  {
                    type: 'button',
                    key,
                    'data-origin': key,
                    'aria-pressed': origin === key,
                    onClick: () =>
                      change({ origin: origin === key ? '' : key, filter: '', query: '', scope: '' }),
                  },
                  h('strong', null, label(key)),
                  h('span', null, t('Целей · ', 'Targets · ') + total),
                ),
              ),
            ),
            (expandOrigins || displayed.length < common.length) &&
              button(
                expandOrigins
                  ? t('Свернуть', 'Collapse')
                  : t('Все источники · ', 'All origins · ') + common.length,
                () => change({ expandOrigins: !expandOrigins }),
              ),
            !!origin &&
              !origins.has(origin) &&
              line(
                note(t('Нет текущих сбоев из выбранной ноды.', 'No current failures from this origin.')),
                button(t('Все источники', 'All origins'), () => change({ origin: '' })),
              ),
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
            filter || query || scope || order || origin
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
          visible.map(({ n, state }) => {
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
                pathResults(n),
                agentStatus(n),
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
                NotificationMutes &&
                  h(
                    'a',
                    {
                      href: '/new/nodes/' + encodeURIComponent(n.id) + '?tab=monitoring#telegram-pauses',
                      'aria-label': t('Паузы Telegram · ', 'Telegram pauses · ') + (n.name || n.id),
                    },
                    t('Паузы Telegram', 'Telegram pauses'),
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
    const recovering = state === 'recovering' || (state === 'partial' && v.passed > 0 && outcome(v) === 'passed');
    const recovery = recovering && count(v.passed) && v.passed < view.recover;
    let title = labels[state];
    if (state === 'partial')
      title = recovering
        ? t('Маршрут восстанавливается', 'Route recovering')
        : t('Проверка маршрута не прошла', 'Route check failed');
    else if (state === 'ok') title = description(v, t);
    else if (state === 'off' && panel && relay(n) && !port(n))
      title = t('Мост не подтверждён', 'Relay not verified');
    else if (state === 'off' && view.https && !n.supported)
      title = t('Цель недоступна для проверки', 'Ineligible target');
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

  const peerIDs = new Set(
    [...array(n.peer_ids), ...partialPeers(n, view), ...Object.keys(sources)].filter((k) => text(k)),
  );
  peerIDs.delete('core');
  peerIDs.delete('xray');
  peerIDs.delete(id);
  const currentPeers = [...peerIDs].filter((key) => {
    const v = sources[key];
    return v && !v.stale && ratio(v) && !['stale', 'unknown', 'paused', 'off'].includes(availabilityReadingState(n, key, view)) &&
      text(v.code) && !['unknown', 'unsupported'].includes(v.code);
  });
  const peerCount = (statistical) => {
    const entries = currentPeers.filter((key) => statisticsOnly(n, key) === statistical);
    return entries.filter((key) => outcome(sources[key]) === 'passed').length + ' / ' + entries.length;
  };
  const peerPriority = {
    incident: 0,
    pending: 1,
    recovering: 2,
    partial: 2,
    stale: 3,
    unknown: 4,
    missing: 5,
    ok: 6,
    off: 7,
    paused: 8,
    statistics: 9,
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
      view.peers && n.supported && !paused(n, view) && n.signal?.statistics &&
        h('dl', { className: 'av-facts' },
          metric('required', t('Обязательные', 'Required'), peerCount(false)),
          metric('statistics', t('Только статистика', 'Statistics only'), peerCount(true))),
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
    !saved && !relay(n) && chart('peers', t('HTTPS между нодами', 'Peer HTTPS')),
    chart('xray', 'Xray'),
  ].filter(Boolean);
  return root(
    h(
      'section',
      { className: 'av-card av-target', 'data-mode': n.management_mode, 'data-state': status(n, view) },
      line(h('h2', null, heading + ' · ' + (n.name || id)), signal(n)),
      identity(n) && note(identity(n)),
      outdated,
      agentStatus(n),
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
    !saved && !relay(n) && AvailabilityScope &&
      h(AvailabilityScope, {
        key: JSON.stringify([project, id, canManageMutes]),
        api, project, id, ru, manage: canManageMutes, refresh: reload,
      }),
    NotificationMutes &&
      h(NotificationMutes, {
        key: JSON.stringify([project, id, canManageMutes]),
        api,
        project,
        id,
        name: n.name || id,
        ru,
        manage: canManageMutes,
      }),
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

module.exports = {
  Availability,
  canReadAvailability,
  agentHint,
  availabilityReadingState,
  statisticsOnly,
  sourceLifetime,
  orderedHistory,
  outcome,
};
