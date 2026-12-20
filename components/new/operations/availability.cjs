'use strict';

const { pollVisible } = require('./poll.cjs');

function canReadAvailability(can) {
  return can('nodes.view') &&
    ['health.view', 'health.manage', 'settings.view', 'settings.manage'].some(p => can(p));
}

const independent = n => n.management_mode === 'agentless';
const count = n => Number.isSafeInteger(n) && n >= 0;
const ratio = v => count(v?.ok) && count(v?.total) && v.total > 0 && v.ok <= v.total;
const seconds = at => count(at) && at > 0 && at <= 8640000000000;
const iso = at => new Date(at * 1000).toISOString();
const array = v => Array.isArray(v) ? v : [];
const text = v => typeof v === 'string' ? v.trim() : '';
const relay = n => n.relay != null;
const port = n => count(n.relay?.port) && n.relay.port > 0 && n.relay.port <= 65535;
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
  if (relay(n)) return port(n) ? 'Relay · TCP/' + n.relay.port : t('Мост не подтверждён', 'Relay not verified');
  if (!n.supported) return t('Нужны домен и публичный IP', 'Domain and public IP required');
  return n.host;
}

function status(n, view) {
  if (independent(n)) {
    const states = ['core', 'xray'].map(key => availabilityReadingState(n, key, view));
    return ['incident', 'recovering', 'pending'].find(key => states.includes(key)) || 'agentless';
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
  if (key !== 'xray' && ((key === 'core' ? view.https : view.peers) === false ||
      (!saved && n.supported === false))) return 'off';
  if (!v) return 'missing';
  if (n.stale || v.stale || v.at > Date.parse(view.now) / 1000 + 60) return 'stale';
  if (!seconds(v.at) || !ratio(v) || !v.code || ['unknown', 'unsupported'].includes(v.code)) return 'unknown';
  const confirmed = Array.isArray(n.incident_sources)
    ? n.signal?.status === 'incident' && n.incident_sources.includes(key) : !saved;
  if (v.alarm && confirmed) return v.passed > 0 && v.ok === v.total ? 'recovering' : 'incident';
  if (saved && !Array.isArray(n.incident_sources)) return 'recorded';
  if (v.ok !== v.total || v.failed > 0) return 'pending';
  return v.code === 'ok' ? 'ok' : 'unknown';
}

function validResponse(data, project, id) {
  if (!data?.project || (project && data.project !== project) || !Array.isArray(data.nodes) ||
      !Number.isFinite(Date.parse(data.now)) || typeof data.scheduler !== 'boolean' ||
      typeof data.https !== 'boolean' || typeof data.peers !== 'boolean') return false;
  if (id && (data.nodes.length !== 1 || data.nodes[0]?.id !== id)) return false;
  const ids = new Set();
  for (const n of data.nodes) {
    if (!text(n?.id) || ids.has(n.id)) return false;
    ids.add(n.id);
  }
  return true;
}

function useReport(React, api, project, id) {
  const [report, setReport] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const refresh = React.useRef(null);
  const key = JSON.stringify([project, id]);
  React.useEffect(() => {
    const path = '/api/v1/health/availability' + (id ? '?node_id=' + encodeURIComponent(id) : '');
    let alive = true, pending, serverTime = 0, received, tick;
    // Keep the remaining lifetime of each row. Neither replaying the same
    // response nor setting the device clock back renews its three minutes.
    function ageRows(view) {
      const elapsed = Math.max(0, performance.now() - tick, Date.now() - received);
      const older = Date.parse(view.now) < serverTime;
      const nodes = view.nodes.map(n => {
        const age = serverTime - Date.parse(n.updated_at);
        return older || elapsed + Math.max(0, age || 0) > 180000 ? { ...n, stale: true } : n;
      });
      return { ...view, nodes };
    }
    const onVisible = () => {
      if (!document.hidden) setReport(old => old?.view && old.key === key ? { key, view: ageRows(old.view) } : old);
    };
    async function read() {
      setBusy(true);
      try {
        const view = await api.get(path, { timeout: 15000 });
        if (!alive) return;
        if (!validResponse(view, project, id)) setReport({ key, error: 'invalid' });
        else {
          const at = Date.parse(view.now);
          if (at > serverTime) {
            serverTime = at;
            received = Date.now();
            tick = performance.now();
          }
          setReport({ key, view: ageRows(view) });
        }
      } catch (e) {
        if (alive) setReport({ key, error: [401, 403].includes(e?.status) ? 'access'
          : e?.status === 404 && id ? 'missing' : 'load' });
      } finally {
        if (alive) setBusy(false);
      }
    }
    const load = () => pending ||= read().finally(() => { pending = null; });
    refresh.current = load;
    document.addEventListener('visibilitychange', onVisible);
    const stop = pollVisible(load, 30000);
    return () => {
      alive = false;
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
    ok: t('Успешно', 'Passed'), dns: t('Ошибка DNS', 'DNS failed'),
    dns_mismatch: t('DNS указывает на другой IP', 'DNS points to another IP'),
    certificate: t('Ошибка сертификата', 'Invalid certificate'), tcp: t('TCP недоступен', 'TCP failed'),
    tls_timeout: t('Тайм-аут TLS', 'TLS timeout'), tls: t('Ошибка TLS', 'TLS failed'),
    http: t('Ошибка HTTP', 'HTTP failed'), tunnel: t('Сбой туннеля', 'Tunnel failed'),
  };
  return Object.hasOwn(labels, v.code) ? labels[v.code] : unknown;
}

function evidence(v, t) {
  if (v.evidence === 'zero') return t(
    'Агент дважды зафиксировал 0 входящих байт. Место потери данных неизвестно.',
    'The agent observed zero incoming bytes twice. The point of data loss is unknown.');
  if (v.evidence === 'received') return t('Агент подтвердил получение данных.', 'The agent confirmed incoming data.');
  return t('Нет парного замера', 'No paired measurement');
}

function providerReport(n, history, t) {
  const ms = x => count(x) ? x + ' ms' : '—';
  const lines = [
    t('Диагностика HTTPS', 'HTTPS diagnostics'),
    t('Текущий адрес', 'Current address') + ' · ' + [n.host, n.ip, port(n) && 'TCP/' + n.relay.port].filter(Boolean).join(' · '),
    t('Время UTC. Только проверки с сервера панели.', 'UTC. Only HTTPS checks from the panel.'),
  ];
  for (const v of history.slice(0, 50)) {
    const target = relay(n) || text(v.revision).startsWith('relay:') ? 'Relay' : 'TCP/443';
    lines.push([iso(v.at), target, v.client || '—', description(v, t),
      'DNS ' + ms(v.dns_ms), 'TCP ' + ms(v.tcp_ms), 'TLS ' + ms(v.tls_ms), 'HTTP ' + (v.http || '—'),
      t('TLS отправлено / получено', 'TLS sent / read') + ' ' + (v.sent ?? '—') + ' / ' + (v.read ?? '—') + ' B',
      evidence(v, t)].join(' · '));
  }
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }));
  link.href = url;
  link.download = 'HTTPS-' + (n.host || n.id) + '.txt';
  try { link.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 2000); }
}

function Availability({ React, api, SectionIntro, Button, project, lang, id = '', canViewHealth = true }) {
  const h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => ru ? r : e;
  const { view, error, busy, reload } = useReport(React, api, project, id);
  const [query, search] = React.useState('');
  const [filter, select] = React.useState('');
  const [downloadFailed, failDownload] = React.useState(false);
  const heading = t('Доступность', 'Availability');
  const root = (...children) => h('div', { className: 'av-root', 'data-view': id ? 'detail' : 'list' }, ...children);
  const line = (...children) => h('div', { className: 'av-line' }, ...children);
  const group = (...children) => h('div', { className: 'av-group' }, ...children);
  const note = (...children) => h('div', { className: 'av-note' }, ...children);
  const chip = (state, value) => h('span', { className: 'av-chip', 'data-state': state }, value);
  const button = (label, onClick, disabled = false) => h(Button, { type: 'button', variant: 'outline', disabled, onClick }, label);
  const refresh = button(error ? t('Повторить', 'Retry') : t('Обновить', 'Refresh'), reload, busy);
  if (error) {
    const reasons = {
      access: t('Недостаточно прав для просмотра нод и доступности.', 'Permission to view nodes and availability is required.'),
      missing: t('Нода недоступна в этом проекте.', 'This node is unavailable in this project.'),
      invalid: t('Ответ не соответствует выбранному проекту или ноде.', 'The report does not match the selected project or node.'),
      load: t('Не удалось получить результаты проверок.', 'Could not load check results.'),
    };
    return root(h('section', { className: 'av-card av-error', role: 'alert' },
      h('h2', null, heading), line(reasons[error], refresh)));
  }
  if (!view) return root(h('div', { className: 'av-card', role: 'status' }, t('Получаем результаты…', 'Loading results…')));

  const stamp = at => {
    const ms = typeof at === 'string' ? Date.parse(at) : seconds(at) ? at * 1000 : NaN;
    return ms > 0 ? h('time', { dateTime: new Date(ms).toISOString() }, dates[ru ? 'ru' : 'en'].format(ms)) : '—';
  };
  const labels = {
    ok: t('Доступна', 'Available'), incident: t('Сбой', 'Incident'), pending: t('Перепроверка', 'Rechecking'),
    stale: t('Нет свежих данных', 'No fresh data'), unknown: t('Недостаточно данных', 'Insufficient data'),
    paused: t('Пауза', 'Paused'), agentless: t('Без агента', 'Agentless'), off: t('Отключено', 'Disabled'),
    missing: t('Нет замера', 'No sample'), recovering: t('Восстановление', 'Recovering'),
    recorded: t('Сохранённый замер', 'Saved sample'),
  };
  const label = key => key === 'core' ? t('HTTPS с панели', 'Panel HTTPS')
    : key === 'xray' ? 'Xray' : text(view.names?.[key]) || t('Прежняя нода', 'Previous node');
  const schedule = view.scheduler ? t('По расписанию', 'Scheduled') : t('Проверки на паузе', 'Checks paused');
  const dataTime = note(t('Ответ панели · ', 'Panel response · '), stamp(view.now));
  const checkLink = canViewHealth && h('a', { href: '/new/settings?tab=health' }, t('Настройки Health', 'Health settings'));
  const signal = n => {
    const state = status(n, view);
    const sources = ['incident', 'recovering'].includes(state) && array(n.incident_sources)
      .filter(k => !independent(n) || ['core', 'xray'].includes(k)).map(label);
    return group(independent(n) && state !== 'agentless' && chip('agentless', labels.agentless), chip(state, labels[state]),
      state === 'incident' && seconds(n.signal?.since) && note(t('С ', 'Since '), stamp(n.signal.since)),
      sources?.length > 0 && note(sources.join(' · ')));
  };
  const identity = n => [n.host, n.ip, relay(n) && (port(n) ? 'Relay · TCP/' + n.relay.port
    : t('Мост не подтверждён', 'Relay not verified'))].filter(Boolean).join(' · ');
  const metric = (key, title, value) => h('div', { key }, h('dt', null, title), h('dd', null, value));
  const countText = v => v.ok + ' / ' + v.total;
  if (!id) {
    const nodes = view.nodes.filter(n => !independent(n));
    const categories = {
      ok: t('Доступны', 'Available'), incident: t('Сбои', 'Incidents'), pending: labels.pending,
      unknown: t('Нет данных', 'No data'), paused: labels.paused,
    };
    const category = state => state === 'stale' ? 'unknown' : state;
    const counts = Object.fromEntries(Object.keys(categories).map(k => [k, 0]));
    const needle = query.trim().toLowerCase();
    const matches = nodes.filter(n => {
      const key = category(status(n, view));
      counts[key]++;
      return (!filter || filter === key) && (!needle || [n.name, n.id, n.host].join(' ').toLowerCase().includes(needle));
    });
    const on = flag => !view.scheduler ? labels.paused : flag ? t('Включено', 'On') : labels.off;
    const clear = () => { select(''); search(''); };
    return root(
      h(SectionIntro, {
        title: heading, art: 'pulse', context: schedule,
        description: t('HTTPS проверяет ответ сервера. Xray показывает, работают ли туннели Flow.',
          'HTTPS checks server responses. Xray checks Flow tunnels.'),
        actions: group(refresh, checkLink),
      }),
      h('section', { className: 'av-card av-overview' },
        line(h('h2', null, t('Управляемые ноды', 'Managed nodes') + ' · ' + nodes.length), dataTime),
        h('dl', { className: 'av-checks' },
          metric('core', label('core'), on(view.https)),
          metric('peers', t('HTTPS между нодами', 'Peer HTTPS'), on(view.peers)),
          metric('pair', t('Двусторонняя проверка TLS', 'Paired TLS check'), on(view.https && view.pair))),
        nodes.length > 0 && h('div', { className: 'av-stats', role: 'group', 'aria-label': t('Фильтр по состоянию', 'Filter by status') },
          Object.entries(categories).map(([key, title]) => h('button', {
            key, type: 'button', 'data-state': key, 'aria-pressed': filter === key,
            onClick: () => select(filter === key ? '' : key),
          }, h('span', null, title), h('strong', null, counts[key])))),
        !nodes.length ? note(t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.'))
          : line(h('label', { className: 'av-search' }, t('Поиск ноды', 'Find a node'),
            h('input', { type: 'search', placeholder: t('Название или домен', 'Name or domain'),
              value: query, onChange: e => search(e.target.value) })),
          group(h('span', { role: 'status' }, t('Показано · ', 'Showing · ') + matches.length),
            (filter || query) && button(t('Сбросить', 'Clear'), clear))),
        nodes.length > 0 && !matches.length && note(t('Нет совпадений. Измените условия поиска.', 'No matches. Change your filters.'))),
      matches.length > 0 && h('div', { className: 'av-nodes' }, matches.map(n => {
        const state = status(n, view);
        const info = agentHint(n, t);
        return h('article', { key: n.id, className: 'av-card av-node', 'data-state': state, 'data-node-id': n.id },
          h('header', null, h('h3', null, n.name || n.id), identity(n) && note(identity(n))),
          signal(n),
          !relay(n) && info !== n.host && note(t('Проверки агента · ', 'Agent checks · '), info),
          line(note(t('Сводка · ', 'Summary · '), stamp(n.updated_at)),
            h('a', { href: '/new/nodes/' + encodeURIComponent(n.id) + '?tab=monitoring',
              'aria-label': t('Проверки и история · ', 'Checks and history · ') + (n.name || n.id) },
            t('Проверки и история', 'Checks and history'))));
      })));
  }

  const n = view.nodes[0];
  const saved = independent(n);
  const sources = n.sources || {};
  const history = array(n.history).filter(v => text(v?.source) && seconds(v.at) &&
    (!saved || v.source === 'core' || v.source === 'xray'));
  const coreChecks = history.filter(v => v.source === 'core');
  const download = () => {
    try { providerReport(n, coreChecks, t); failDownload(false); }
    catch { failDownload(true); }
  };
  const ms = x => count(x) ? x + t(' мс', ' ms') : '—';
  function source(key) {
    const v = sources[key];
    const xray = key === 'xray';
    const panel = key === 'core';
    const state = availabilityReadingState(n, key, view);
    const valid = ratio(v);
    const measured = v && seconds(v.at);
    const confirmation = state === 'pending' && count(v.failed) && v.failed > 0 && v.failed < view.confirm;
    const recovery = state === 'recovering' && v.passed < view.recover;
    const title = state === 'ok' ? description(v, t)
      : state === 'off' && view.https && !n.supported ? t('Цель недоступна для проверки', 'Ineligible target') : labels[state];
    return h('article', { key, className: 'av-source', 'data-source': key, 'data-state': state },
      line(h('h3', null, label(key)), chip(state, title)),
      measured && line(note(t('Замер · ', 'Sample · '), stamp(v.at)),
        state !== 'ok' && h('strong', null, description(v, t))),
      confirmation && note(t('Подтверждения сбоя · ', 'Failure confirmations · '), v.failed, ' / ', view.confirm),
      recovery && note(t('Подтверждения восстановления · ', 'Recovery confirmations · '), v.passed, ' / ', view.recover),
      measured && valid && (xray
        ? h('dl', { className: 'av-facts' },
          metric('paths', t('Успешные пути', 'Passing paths'), countText(v)),
          metric('flows', t('Затронуто Flow', 'Affected Flows'), v.flows ?? (v.ok === v.total ? 0 : '—')))
        : h('dl', { className: 'av-facts' },
          metric('dns', 'DNS', ms(v.dns_ms)), metric('tcp', 'TCP', ms(v.tcp_ms)),
          metric('tls', 'TLS', ms(v.tls_ms)), metric('http', 'HTTP', v.http || '—'))),
      measured && valid && v.code === 'ok' && v.http === 403 &&
        note(t('Сервер ответил, но запретил доступ к странице.', 'The server responded but denied access to the page.')),
      panel && measured && valid && h('details', { className: 'av-tls' },
        h('summary', null, t('Обмен TLS', 'TLS exchange')),
        h('dl', { className: 'av-facts' },
          metric('sent', t('Отправлено', 'Sent'), count(v.sent) ? v.sent + ' B' : '—'),
          metric('read', t('Получено', 'Read'), count(v.read) ? v.read + ' B' : '—'),
          metric('hello', 'ServerHello', v.server_hello ? t('Получен', 'Received') : '—')),
        note(evidence(v, t))),
      panel && !saved && !n.supported && !relay(n) && note(t('Для HTTPS нужны домен и публичный IP.',
        'HTTPS requires a domain and a public IP address.')),
      panel && !saved && view.https && n.supported && !relay(n) && view.pair && (!n.capable || !n.live) &&
        note(t('Двусторонняя проверка TLS сейчас недоступна.', 'Paired TLS checking is unavailable.')),
      xray && !measured && !saved && note(t('Здесь появятся результаты проверок туннелей Flow.', 'Flow tunnel checks appear here.')));
  }

  const peerIDs = new Set([...array(n.peer_ids), ...Object.keys(sources)]);
  peerIDs.delete('core');
  peerIDs.delete('xray');
  peerIDs.delete(id);
  const peers = !saved && !relay(n) && h('section', { className: 'av-card av-peers' },
    line(h('h2', null, t('Проверки с других нод', 'Peer measurements')),
      (!view.peers || paused(n, view)) && chip('off', paused(n, view) ? labels.paused : labels.off)),
    note(!view.peers ? t('Проверки между нодами выключены в Health.', 'Peer checks are disabled in Health.')
      : !n.supported ? t('Эта цель недоступна для HTTPS-проверок.', 'This target is not eligible for HTTPS checks.')
      : t('Агенты проверяют HTTPS на порту 443, включая имя сервера и сертификат.',
        'Agents check HTTPS on port 443, including the hostname and certificate.')),
    view.peers && n.supported && !paused(n, view) && !peerIDs.size &&
      note(t('Сейчас нет подходящих нод для замера.', 'No eligible peers right now.')),
    peerIDs.size > 0 && h('div', { className: 'av-sources' },
      [...peerIDs].map(source)));

  const days = count(view.days) && view.days > 0 && view.days <= 90 ? view.days : 0;
  const today = Math.floor(Date.parse(view.now) / 86400000);
  function chart(key, title) {
    const entries = new Map(array(n.daily).filter(v => v?.source === key && count(v.day) && ratio(v) &&
      v.day > today - days && v.day <= today).map(v => [v.day, v]));
    if (!entries.size) return null;
    const values = [...entries.values()];
    const sum = name => values.reduce((total, v) => total + v[name], 0);
    const percent = v => ((100 * v.ok) / v.total).toFixed(1).replace('.', ru ? ',' : '.') + '%';
    const overall = { ok: sum('ok'), total: sum('total') };
    const dates = Array.from({ length: days }, (_, i) => {
      const day = today - days + 1 + i;
      const v = entries.get(day);
      const date = new Date(day * 86400000).toISOString().slice(0, 10);
      const value = v ? countText(v) + ' · ' + percent(v) : labels.missing;
      return { date, value, v };
    });
    return h('article', { className: 'av-chart', 'data-source': key, key },
      line(h('h3', null, title), group(h('strong', null, percent(overall)), note(countText(overall)))),
      h('div', { className: 'av-bars', 'aria-hidden': true }, dates.map(({ date, value, v }) =>
        h('span', { key: date, title: date + ' · ' + value, 'data-known': !!v },
          v && h('span', { style: { height: (100 * v.ok / v.total) + '%' } })))),
      line(note(dates[0].date), days > 1 && note(dates.at(-1).date)),
      h('details', null,
        h('summary', null, t('По дням', 'Daily breakdown')),
        h('ul', { className: 'av-log', tabIndex: 0, 'aria-label': title },
          dates.slice().reverse().map(({ date, value }) =>
            h('li', { key: date }, line(h('time', { dateTime: date }, date), value))))));
  }
  const charts = [chart('core', label('core')), !saved && chart('peers', t('HTTPS между нодами', 'Peer HTTPS')),
    chart('xray', 'Xray')].filter(Boolean);
  return root(
    h('section', { className: 'av-card av-target', 'data-mode': n.management_mode, 'data-state': status(n, view) },
      line(h('h2', null, heading + ' · ' + (n.name || id)), signal(n)),
      identity(n) && note(identity(n)),
      saved ? note(t('Нода работает без агента. Здесь сохранены независимые замеры панели и Xray.',
        'This node operates without an agent. Saved panel and Xray measurements are shown here.'))
        : line(group(chip('schedule', schedule), n.updated_at && note(t('Сводка · ', 'Summary · '), stamp(n.updated_at))), checkLink),
      line(group(refresh, coreChecks.length > 0 && button(t('Отчёт для хостера', 'Provider report'), download)), dataTime),
      downloadFailed && h('p', { role: 'alert' }, t('Не удалось скачать отчёт.', 'Could not download the report.')),
      h('div', { className: 'av-sources' }, source('core'), source('xray'))),
    peers,
    h('section', { className: 'av-card av-history' },
      line(h('h2', null, t('История доступности', 'Availability history')),
        days > 0 && note(t('Дней · ', 'Days · '), days, ' · UTC')),
      charts.length > 0 && note(t('Зелёный показывает долю успешных проверок за день, красный — неудачных. Серый означает отсутствие замеров.',
        'Green shows successful checks each day, red shows failures and gray marks days without measurements.')),
      charts,
      !charts.length && !history.length && note(t('Нет сохранённых замеров.', 'No saved measurements.')),
      history.length > 0 && h('details', { className: 'av-recent' },
        h('summary', null, t('Последние проверки · ', 'Recent checks · '), history.length),
        h('ul', { className: 'av-log', tabIndex: 0, 'aria-label': t('Последние проверки', 'Recent checks') },
          history.map(v => h('li', { key: v.at + '/' + v.source },
            line(h('strong', null, label(v.source)), stamp(v.at)),
            line(description(v, t), ratio(v) && note(countText(v))),
            v.evidence && note(evidence(v, t))))))));
}

module.exports = { Availability, canReadAvailability, agentHint, availabilityReadingState };
