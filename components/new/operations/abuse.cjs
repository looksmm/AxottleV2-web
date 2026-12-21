'use strict';
const { settingsRequests, uncertainWrite, older, observationTimes } = require('./settings-response.cjs');
const { pollVisible } = require('./poll.cjs');

const endpoint = '/api/v1/abuse/';
const options = { timeout: 15000 };
const intervals = { detector_interval_sec: [60, 120, 300], evidence_retention_days: [7, 14, 30, 60, 90] };
const limits = {
  peak_mbps: [2, 100000],
  sustained_mbps: [1, 99999],
  connection_count: [100, 10000000],
  unique_ports: [10, 65535],
  udp_dest_fanout: [10, 1000000],
  smtp_count: [1, 100000],
};
// Telegram subscriptions are managed on a separate page. Never patch the
// Telegram flag here, including when applying defaults or rebasing edits.
const editable = ['enabled', 'connections_enabled', ...Object.keys(intervals), ...Object.keys(limits)];
const connections = ['connection_count', 'unique_ports', 'udp_dest_fanout', 'smtp_count'];
const changed = (a, b) => (a && b ? editable.filter((key) => a[key] !== b[key]) : []);
const values = (obj, keys) => Object.fromEntries(keys.map((key) => [key, obj[key]]));
const valid = (key, v) =>
  intervals[key]
    ? intervals[key].includes(v)
    : limits[key]
      ? Number.isSafeInteger(v) && v >= limits[key][0] && v <= limits[key][1]
      : typeof v === 'boolean';
const monitor = (m) =>
  m &&
  editable.every((k) => valid(k, m[k])) &&
  typeof m.telegram_alerts_enabled === 'boolean' &&
  m.peak_mbps > m.sustained_mbps;
const policy = (p) =>
  typeof p?.revision === 'string' &&
  p.revision.length > 0 &&
  p.revision.trim() === p.revision &&
  p.mode === 'report_only' &&
  typeof p.can_manage === 'boolean' &&
  typeof p.can_review === 'boolean' &&
  monitor(p.monitor);
const clean = (base, message = '') => ({ base, draft: base?.monitor, message });
function receive(form, fresh) {
  if (!policy(fresh)) return { ...form, stale: true };
  if (!fresh.can_manage || !form.base) return clean(fresh);
  const last = form.latest || form.base;
  if (
    older(last.revision, fresh.revision) ||
    (last.revision === fresh.revision &&
      (changed(last.monitor, fresh.monitor).length ||
        last.monitor.telegram_alerts_enabled !== fresh.monitor.telegram_alerts_enabled))
  ) {
    return { ...form, stale: true };
  }
  const uncertain = form.message === 'unconfirmed';
  if (fresh.revision !== form.base.revision || form.conflict) {
    const edits = changed(form.base.monitor, form.draft);
    if (!edits.length) return clean(fresh);
    if (uncertain && edits.every((k) => fresh.monitor[k] === form.draft[k])) return clean(fresh, 'verified');
    return { ...form, latest: fresh, conflict: true, stale: false, message: '' };
  }
  return { ...form, base: fresh, stale: false, message: uncertain ? 'notApplied' : form.message };
}

const stamp = (value) => (typeof value === 'string' && Date.parse(value) > 0 ? Date.parse(value) : 0);
const elapsed = () => performance.now();
function readReport(data, project, anchor, start) {
  const now = stamp(data?.now);
  const ids = new Set();
  if (!now || typeof data.revision !== 'string' || !Array.isArray(data.nodes)) return null;
  for (const n of data.nodes) {
    // Core creates a waiting placeholder with an empty project before a
    // newly enrolled node first participates in collection.
    if (
      typeof n?.id !== 'string' ||
      !n.id ||
      ids.has(n.id) ||
      typeof n.name !== 'string' ||
      typeof n.online !== 'boolean' ||
      typeof n.paused !== 'boolean' ||
      (project && n.project !== project && !(n.project === '' && n.snapshot === 'waiting'))
    )
      return null;
    ids.add(n.id);
  }
  const at = stamp(data.at);
  if (at >= now + 60000 || (data.revision && !at)) return null;
  const { backwards, origins } = observationTimes(anchor, now, start, { at });
  return { data, at, backwards, origin: origins.at };
}

const count = (n) => Number.isSafeInteger(n) && n >= 0;
const rate = (n) => Number.isFinite(n) && n >= 0;
const snapshots = ['ok', 'udp_only', 'waiting', 'unsupported', 'failed', 'incomplete', 'off'];
function nodeResult(n, m) {
  const waiting = n.project === '' && n.snapshot === 'waiting';
  const online = n.online === true && !n.paused && !waiting;
  const rates = online && n.rates === true && rate(n.peak_mbps);
  const window = rates && n.window === true && rate(n.mean_mbps);
  let snapshot = !m.connections_enabled ? 'off' : snapshots.includes(n.snapshot) ? n.snapshot : 'incomplete';
  const c = n.counts;
  const complete = snapshot === 'ok' && [c?.tcp_udp_count, c?.unique_ports, c?.smtp_count].every(count);
  const udp = snapshot === 'udp_only';
  if ((snapshot === 'ok' || udp) && (!count(c?.udp_dest_fanout) || c?.partial || (!complete && !udp)))
    snapshot = 'incomplete';
  const signals = [];
  if (rates) signals.push(['peak_mbps', n.peak_mbps]);
  if (window) signals.push(['sustained_mbps', n.mean_mbps]);
  // Core marks a snapshot udp_only if *any* of the other counts is absent,
  // but still evaluates each counter that is actually present.
  if (online && ['ok', 'udp_only'].includes(snapshot)) {
    const extra = [
      ['connection_count', c.tcp_udp_count],
      ['unique_ports', c.unique_ports],
      ['smtp_count', c.smtp_count],
    ].filter(([, value]) => count(value));
    if (udp && extra.length) snapshot = 'partial_counts';
    signals.push(...extra, ['udp_dest_fanout', c.udp_dest_fanout]);
  }
  const hit = signals.some(([k, v]) => v >= m[k]);
  const state = n.paused
    ? 'paused'
    : waiting
      ? 'waiting'
      : !online
        ? 'offline'
        : hit
          ? 'hit'
          : !window || (m.connections_enabled && snapshot !== 'ok')
            ? 'partial'
            : 'ok';
  return { n, state, rates, window, online, snapshot, signals };
}

const pageSize = 6;
function reportCard({
  h,
  t,
  ru,
  StatusLabel,
  server,
  report,
  state,
  refresh,
  names,
  stale,
  view,
  setView,
  canViewNodes,
}) {
  const m = server.monitor;
  const summaries = {
    paused: ['idle', t('На паузе', 'Paused')],
    loading: ['muted', t('Загрузка…', 'Loading…')],
    waiting: ['muted', t('Ожидаем первую проверку', 'Waiting for first check')],
    stale: ['warn', t('Отчёт устарел', 'Stale report')],
    error: ['warn', t('Отчёт недоступен', 'Report unavailable')],
    unknown: ['warn', t('Настройки не подтверждены', 'Settings unavailable')],
    fresh: ['ok', t('Отчёт получен', 'Report received')],
  };
  const statuses = {
    ok: ['ok', t('Показатели в пределах порогов', 'Below thresholds')],
    hit: ['warn', t('Достигнут порог', 'Threshold reached')],
    partial: ['muted', t('Часть данных', 'Partial data')],
    waiting: summaries.waiting,
    paused: summaries.paused,
    offline: ['warn', t('Нет связи', 'Offline')],
  };
  const snapshotLabels = {
    off: t('Проверка соединений отключена', 'Connection checks off'),
    unsupported: t('Нет доступа к conntrack', 'Conntrack unavailable'),
    failed: t('Ошибка агента', 'Agent error'),
    incomplete: t('Неполный ответ', 'Incomplete result'),
    waiting: t('Ожидаем снимок соединений', 'Waiting for connection snapshot'),
    udp_only: t('Только UDP', 'UDP only'),
    partial_counts: t('Доступна часть счётчиков', 'Some counters available'),
  };
  const tag = ([tone, label]) => h(StatusLabel, { tone }, label);
  const fact = (key, label, value, hit) =>
    h('div', { key, 'data-hit': hit || undefined }, h('dt', null, label), h('dd', null, value));
  const checked = state === 'fresh';
  const rows = checked ? report.data.nodes.map((n) => nodeResult(n, m)) : [];
  const total = rows.length;
  const ratio = (test) => rows.filter(test).length + ' / ' + total;
  const filters = {
    all: t('Все', 'All'),
    hit: t('Достигнут порог', 'At threshold'),
    partial: t('Часть данных', 'Partial data'),
    offline: t('Нет связи', 'Offline'),
  };
  const relevant = (r, filter) =>
    filter === 'all' || r.state === filter || (filter === 'partial' && r.state === 'waiting');
  const selected = rows.filter((r) => relevant(r, view.filter));
  const controls = checked && (total > 1 || view.filter !== 'all');
  const filterBar =
    controls &&
    h(
      'div',
      { className: 'aa-filter', role: 'group', 'aria-label': t('Фильтр нод', 'Filter nodes') },
      ...Object.entries(filters).map(([key, label]) =>
        h(
          'button',
          {
            key,
            type: 'button',
            'data-filter': key,
            'aria-pressed': view.filter === key,
            onClick: () => setView({ filter: key, limit: pageSize }),
          },
          h('span', null, label),
          h('span', null, rows.filter((r) => relevant(r, key)).length),
        ),
      ),
    );
  const help = {
    paused: t(
      'Мониторинг выключен для всех проектов. Пороги сохранены.',
      'Monitoring is off across projects. Thresholds are saved.',
    ),
    waiting: t(
      'Нужен первый замер с действующими настройками.',
      'Waiting for a sample using the current settings.',
    ),
    stale: t(
      'Старые показания скрыты. Обновите отчёт или проверьте сбор данных в Core.',
      'Old readings are hidden. Refresh or check collection in Core.',
    ),
    error: t(
      'Не удалось получить замеры проекта. Повторите обновление.',
      'Could not load project readings. Try refreshing again.',
    ),
    unknown: t('Сначала сверьте настройки с панелью.', 'Verify the settings before comparing measurements.'),
  }[state];
  const metric = new Intl.NumberFormat(ru ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 2 });
  const note = (value) => h('p', { className: 'aa-note' }, value);
  const row = ({ n, state, online, rates, window, snapshot, signals }) =>
    h(
      'article',
      { key: n.id, className: 'aa-node', 'data-node-id': n.id, 'data-state': state },
      h('div', { className: 'aa-line' }, h('h4', null, n.name || n.id), tag(statuses[state])),
      state === 'offline' &&
        note(
          t(
            'Нет свежего сигнала агента. Замеры недоступны.',
            'No recent agent heartbeat. Readings are unavailable.',
          ),
        ),
      state === 'paused' &&
        note(
          t(
            'Проверки Anti Abuse приостановлены для этой ноды.',
            'Anti Abuse checks are paused for this node.',
          ),
        ),
      online &&
        !window &&
        note(
          rates
            ? t('Собираем замеры за 5 минут', 'Collecting 5-minute samples')
            : t('Нет свежих данных о скорости', 'No recent rate measurements'),
        ),
      online && snapshot !== 'ok' && note(snapshotLabels[snapshot]),
      canViewNodes &&
        ['offline', 'partial', 'hit'].includes(state) &&
        h(
          'a',
          {
            className: 'aa-node-link',
            href: '/new/nodes/' + encodeURIComponent(n.id) + '?tab=monitoring',
            target: '_blank',
            rel: 'noopener noreferrer',
            'aria-label':
              t('Мониторинг ноды в новой вкладке · ', 'Node monitoring in a new tab · ') + (n.name || n.id),
          },
          t('Мониторинг ноды ↗', 'Node monitoring ↗'),
        ),
      signals.length > 0 &&
        h(
          'dl',
          { className: 'aa-readings' },
          ...signals.map(([k, v]) =>
            fact(
              k,
              names[k],
              h(
                'span',
                { className: 'aa-reading' },
                h('strong', null, metric.format(v)),
                v >= m[k] &&
                  h('span', { 'data-threshold': m[k] }, t('Порог ', 'Limit '), metric.format(m[k])),
              ),
              v >= m[k],
            ),
          ),
        ),
    );
  return h(
    'section',
    { className: 'aa-card aa-report', 'data-state': state },
    h(
      'div',
      { className: 'aa-line' },
      h('h3', null, t('Ноды проекта', 'Project nodes')),
      h(
        'div',
        { className: 'aa-tools' },
        h(
          'button',
          {
            type: 'button',
            onClick: (event) => {
              const policy = event.currentTarget.closest('.aa-form').querySelector('.aa-policy');
              policy.focus({ preventScroll: true });
              policy.scrollIntoView({ block: 'start' });
            },
          },
          t('К настройкам ↓', 'Jump to settings ↓'),
        ),
        refresh,
      ),
    ),
    h(
      'div',
      { className: 'aa-line', role: 'status' },
      tag(summaries[state]),
      (checked || state === 'stale') &&
        h(
          'time',
          { dateTime: report.data.at },
          new Date(report.at).toLocaleString(ru ? 'ru-RU' : 'en-GB', {
            dateStyle: 'short',
            timeStyle: 'medium',
          }),
        ),
    ),
    help && note(help),
    checked &&
      !total &&
      note(t('В проекте нет активных управляемых нод.', 'No active managed nodes in this project.')),
    checked &&
      total > 0 &&
      h(
        'dl',
        { className: 'aa-totals' },
        fact(
          'rates',
          t('Замеры скорости', 'Rate samples'),
          ratio((r) => r.rates),
        ),
        m.connections_enabled &&
          fact(
            'full',
            t('Полный снимок', 'Full snapshot'),
            ratio((r) => r.online && r.snapshot === 'ok'),
          ),
        m.connections_enabled &&
          fact(
            'udp',
            t('Только UDP', 'UDP only'),
            rows.filter((r) => r.online && r.snapshot === 'udp_only').length,
          ),
        fact('hits', t('Достигнут порог', 'At threshold'), rows.filter((r) => r.state === 'hit').length),
      ),
    filterBar,
    selected.length > 0 && h('div', { className: 'aa-nodes' }, ...selected.slice(0, view.limit).map(row)),
    controls &&
      total > 0 &&
      !selected.length &&
      h(
        'p',
        { className: 'aa-note', role: 'status' },
        t('По этому фильтру нод нет.', 'No nodes match this filter.'),
      ),
    selected.length > view.limit &&
      h(
        'button',
        {
          type: 'button',
          className: 'aa-more',
          onClick: () => setView((v) => ({ ...v, limit: v.limit + pageSize })),
        },
        t('Показать ещё', 'Show more'),
        ' · ',
        selected.length - view.limit,
      ),
    h(
      'div',
      { className: 'aa-line aa-review' },
      note(
        t(
          'Инциденты разбирает оператор. Доступ и скорость клиентов сохраняются.',
          'An operator reviews incidents. Client access and speeds stay unchanged.',
        ),
      ),
      !stale &&
        server.can_review &&
        h('a', { href: '/new/security?tab=cases' }, t('Открыть инциденты', 'Open incidents')),
    ),
  );
}

function AbuseForm({
  initial,
  React,
  api,
  Button,
  Toggle,
  Interval,
  Input,
  StatusLabel,
  lang,
  project,
  canViewNodes,
  canViewTelegram,
  renderActions = (children) => children,
}) {
  const h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => (ru ? r : e);
  const [form, set] = React.useState(() => clean(policy(initial) ? initial : null));
  const [report, show] = React.useState();
  const [view, setView] = React.useState({ filter: 'all', limit: pageSize });
  const [clock, time] = React.useState(elapsed);
  const [busy, saving] = React.useState(false);
  const [reading, loading] = React.useState(false);
  const [cycle, refresh] = React.useState(() => ({ policy: !policy(initial) }));
  const [requests] = React.useState(settingsRequests);
  const anchor = React.useRef(null);
  const { base, latest, draft, conflict, stale, message } = form;
  const denied = message === 'denied';
  const server = latest || base;
  const current = server?.monitor;
  const edits = changed(base?.monitor, draft);
  const dirty = edits.length > 0;
  const locked = !server?.can_manage || busy || !!conflict || !!stale;
  const invalid = !monitor(draft);

  function deny() {
    requests.retire();
    requests.cancel();
    saving(false);
    anchor.current = null;
    set(clean(null, 'denied'));
    show(undefined);
    setView({ filter: 'all', limit: pageSize });
    loading(false);
  }
  function reload() {
    if (busy || reading) return;
    if (denied) set(clean(null));
    refresh({ policy: true });
  }
  // The host keys this form by project and provides the initial policy. Read
  // permissions independently of runtime so a slow node report cannot delay revocation.
  React.useEffect(() => {
    if (denied) return;
    const visible = !document.hidden;
    const stop = pollVisible(async (first) => {
      if (requests.writing) return;
      const id = requests.poll();
      const start = elapsed();
      loading(true);
      async function read(key) {
        try {
          const data = await api.get(endpoint + key, options);
          if (key === 'policy' && data?.can_manage === false && requests.access(id)) {
            if (!policy(data)) return deny();
            requests.stopWrite();
            saving(false);
            set(clean(data));
            return;
          }
          if (!requests.accepts(id)) return;
          if (key === 'policy') set((old) => receive(old, data));
          else {
            show(readReport(data, project, anchor, start));
            time(elapsed());
          }
        } catch (e) {
          if ([401, 403].includes(e?.status ?? e?.statusCode) && requests.access(id)) return deny();
          if (!requests.accepts(id)) return;
          if (key === 'policy') set((old) => ({ ...old, stale: true }));
          else show(null);
        }
      }
      await Promise.all([read('runtime'), (!first || !visible || cycle.policy) && read('policy')]);
      if (requests.accepts(id)) loading(false);
    }, 30000);
    return () => {
      requests.cancel();
      stop();
    };
  }, [api, project, cycle, denied]);

  // A repeated HTTP response, slow save or hidden tab cannot extend a measurement.
  const expiry = report && current ? report.origin + (current.detector_interval_sec + 60) * 1000 : 0;
  React.useEffect(() => {
    if (!expiry || expiry <= clock) return;
    const tick = () => time(elapsed());
    const timer = setTimeout(tick, Math.max(1, expiry - elapsed()));
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [clock, expiry]);

  function edit(patch) {
    if (locked || requests.writing) return;
    set((old) =>
      !old.base?.can_manage || old.stale || old.conflict
        ? old
        : { ...old, draft: { ...old.draft, ...patch }, message: '' },
    );
  }
  function rebase() {
    if (!latest || stale || busy || !latest.can_manage) return;
    set({ ...clean(latest), draft: { ...latest.monitor, ...values(draft, edits) } });
  }
  async function save() {
    if (locked || requests.writing || !dirty || invalid) return;
    const id = requests.save();
    saving(true);
    loading(false);
    set((old) => ({ ...old, message: '' }));
    try {
      const result = await api.patch(
        endpoint + 'policy',
        { revision: base.revision, monitor: values(draft, edits) },
        options,
      );
      if (!requests.accepts(id)) return;
      if (result?.can_manage === false) {
        if (!policy(result)) return deny();
        set(clean(result));
      } else if (
        !policy(result) ||
        result.revision === base.revision ||
        older(base.revision, result.revision) ||
        changed(result.monitor, draft).length ||
        result.monitor.telegram_alerts_enabled !== base.monitor.telegram_alerts_enabled
      ) {
        set((old) => ({ ...old, stale: true, message: 'unconfirmed' }));
      } else {
        requests.retire();
        set(clean(result, 'saved'));
        refresh({ policy: false });
      }
    } catch (e) {
      if (!requests.accepts(id)) return;
      const status = e?.status ?? e?.statusCode;
      if ([401, 403].includes(status)) deny();
      else if (status === 409 || e?.message === 'policy changed') {
        set((old) => ({ ...old, conflict: true }));
        refresh({ policy: true });
      } else if (uncertainWrite(e)) {
        set((old) => ({ ...old, stale: true, message: 'unconfirmed' }));
      } else set((old) => ({ ...old, message: 'error' }));
    } finally {
      if (requests.accepts(id)) {
        requests.cancel();
        saving(false);
      }
    }
  }

  const btn = (label, action, disabled = false, primary = false) =>
    h(
      Button,
      {
        type: 'button',
        variant: primary ? 'primary' : 'outline',
        disabled,
        onClick: action,
        loading: primary && busy,
      },
      label,
    );
  const retry = () => btn(t('Повторить', 'Retry'), reload, busy || reading);
  if (!base)
    return h(
      'div',
      { className: 'aa-form', 'data-abuse': denied ? 'denied' : stale ? 'stale' : 'loading' },
      h(
        'div',
        { className: 'aa-card aa-line', role: denied || stale ? 'alert' : 'status' },
        h(
          'p',
          null,
          denied
            ? t('Нет доступа к Anti Abuse в этом проекте.', 'No access to Anti Abuse in this project.')
            : stale
              ? t('Не удалось получить настройки.', 'Could not load settings.')
              : t('Загрузка…', 'Loading…'),
        ),
        (denied || stale) && retry(),
      ),
    );

  const state =
    stale || (conflict && !latest)
      ? 'unknown'
      : !current.enabled
        ? 'paused'
        : report === undefined
          ? 'loading'
          : !report
            ? 'error'
            : report.data.revision !== server.revision
              ? 'waiting'
              : report.backwards || clock >= expiry
                ? 'stale'
                : 'fresh';
  const status = busy
    ? 'saving'
    : stale
      ? 'stale'
      : conflict
        ? 'conflict'
        : !server.can_manage
          ? 'readonly'
          : dirty
            ? 'draft'
            : 'ready';
  const names = {
    enabled: t('Включить Anti Abuse', 'Enable Anti Abuse'),
    detector_interval_sec: t('Интервал проверки', 'Check interval'),
    evidence_retention_days: t('Хранить данные инцидента', 'Keep incident evidence'),
    connections_enabled: t('Проверять соединения', 'Check connections'),
    peak_mbps: t('Пик, Мбит/с', 'Peak, Mbps'),
    sustained_mbps: t('Средняя за 5 минут, Мбит/с', '5-minute average, Mbps'),
    connection_count: t('Соединения TCP и UDP', 'TCP and UDP connections'),
    unique_ports: t('Разные порты назначения', 'Distinct destination ports'),
    udp_dest_fanout: t('Пары адреса и порта UDP', 'UDP destination pairs'),
    smtp_count: t('Соединения SMTP', 'SMTP connections'),
  };
  const display = (key, v) => {
    if (v === '') return '—';
    if (typeof v === 'boolean') return v ? t('Вкл.', 'On') : t('Выкл.', 'Off');
    if (key === 'detector_interval_sec') return v + t(' сек.', ' sec');
    if (key === 'evidence_retention_days') return v + t(' дн.', ' days');
    return String(v);
  };
  const note = (value) => h('p', { className: 'aa-note' }, value);
  const alert = (value) => h('p', { className: 'aa-alert', role: 'alert' }, value);
  const control = (key, child, warning) =>
    h(
      'div',
      { className: 'aa-setting', key, 'data-field': key, 'data-edited': edits.includes(key) || undefined },
      child,
      warning,
    );
  const toggle = (key, hint) =>
    control(
      key,
      h(Toggle, {
        inline: true,
        label: names[key],
        hint,
        checked: draft[key],
        disabled: locked,
        onChange: (v) => {
          if (typeof v === 'boolean') edit({ [key]: v });
        },
      }),
    );
  const choice = (key, hint) =>
    control(
      key,
      h(Interval, {
        inline: true,
        label: names[key],
        hint,
        value: draft[key],
        options: intervals[key].map((value) => ({ value, label: display(key, value) })),
        disabled: locked,
        onChange: (v) => {
          if (valid(key, Number(v))) edit({ [key]: Number(v) });
        },
      }),
    );
  const field = (key) => {
    const [min, max] = limits[key];
    const error = !valid(key, draft[key]);
    const conflict =
      (key === 'peak_mbps' || key === 'sustained_mbps') &&
      valid('peak_mbps', draft.peak_mbps) &&
      valid('sustained_mbps', draft.sustained_mbps) &&
      draft.peak_mbps <= draft.sustained_mbps;
    return control(
      key,
      h(
        'label',
        null,
        h('strong', null, names[key]),
        h(Input, {
          type: 'number',
          'aria-label': names[key],
          min,
          max,
          step: 1,
          required: true,
          disabled: locked,
          invalid: error || conflict,
          'aria-invalid': error || conflict,
          value: draft[key],
          onChange: (e) => {
            const value = e.target.value;
            edit({ [key]: value === '' || !Number.isFinite(Number(value)) ? '' : Number(value) });
          },
        }),
      ),
      error &&
        alert(t('Введите целое число от ', 'Enter a whole number from ') + min + t(' до ', ' to ') + max),
    );
  };
  const changes =
    dirty &&
    h(
      'section',
      { className: 'aa-changes' },
      h('h4', null, t('Несохранённые изменения', 'Unsaved changes')),
      h(
        'dl',
        null,
        ...edits.map((k) =>
          h(
            'div',
            { key: k, 'data-change': k },
            h('dt', null, names[k]),
            h(
              'dd',
              null,
              h(
                'span',
                null,
                stale || (conflict && !latest) ? t('Было', 'Previous') : t('Действует', 'Current'),
                ' · ',
                display(k, current[k]),
              ),
              h('strong', null, t('Черновик', 'Draft'), ' · ', display(k, draft[k])),
            ),
          ),
        ),
      ),
      draft.evidence_retention_days < current.evidence_retention_days &&
        alert(
          t(
            'После сохранения старые показания закрытых инцидентов могут быть удалены.',
            'Saving may permanently delete older measurements for closed incidents.',
          ),
        ),
    );
  const messages = {
    error: t(
      'Не удалось сохранить. Проверьте значения и повторите.',
      'Save failed. Check the values and retry.',
    ),
    saved: t('Настройки сохранены', 'Settings saved'),
    verified: t('Изменения подтверждены при обновлении.', 'Changes verified on refresh.'),
    notApplied: t('Изменения не подтверждены. Проверьте черновик.', 'Changes unconfirmed. Review the draft.'),
    unconfirmed: t(
      'Результат сохранения неизвестен. Обновите настройки.',
      'Save result unknown. Refresh settings.',
    ),
  };
  const feedback =
    stale && message !== 'unconfirmed'
      ? t('Не удалось обновить настройки.', 'Could not refresh settings.')
      : conflict
        ? t(
            'Настройки изменились. Сравните значения перед сохранением.',
            'Settings changed. Compare values before saving.',
          )
        : messages[message];
  const actions =
    server.can_manage &&
    renderActions(
      h(
        'div',
        { className: 'aa-actions' },
        btn(
          t('Рекомендуемые', 'Recommended'),
          () => edit(values(server.recommended, editable)),
          locked || !monitor(server.recommended),
        ),
        btn(
          t('Отменить', 'Discard'),
          () => set(clean(server)),
          busy || !!stale || !dirty || (!!conflict && !latest),
        ),
        btn(t('Сохранить', 'Save'), save, locked || !dirty || invalid, true),
      ),
    );
  const telegram = !current.telegram_alerts_enabled
    ? t('Выключены', 'Off')
    : state !== 'fresh' || typeof report.data.telegram_ready !== 'boolean'
      ? t('Нет свежих данных', 'No recent data')
      : report.data.telegram_ready
        ? t('Канал готов', 'Channel ready')
        : t('Канал не готов', 'Channel unavailable');
  return h(
    'form',
    {
      className: 'aa-form',
      'data-abuse': status,
      'data-settings-dirty': dirty,
      onSubmit: (e) => {
        e.preventDefault();
        save();
      },
    },
    actions,
    reportCard({
      h,
      t,
      ru,
      StatusLabel,
      server,
      report,
      state,
      names,
      stale,
      view,
      setView,
      canViewNodes,
      refresh: btn(t('Обновить', 'Refresh'), reload, reading || busy),
    }),
    h(
      'section',
      { className: 'aa-card aa-policy', tabIndex: -1 },
      h(
        'div',
        { className: 'aa-line' },
        h('h3', null, t('Настройки всех проектов', 'Settings for all projects')),
        h(
          StatusLabel,
          { tone: dirty ? 'warn' : 'idle' },
          !server.can_manage
            ? t('Только просмотр', 'Read only')
            : dirty
              ? t('Черновик', 'Draft')
              : stale
                ? t('Нет свежих данных', 'Settings unavailable')
                : t('Действующие настройки', 'Current settings'),
        ),
      ),
      !server.can_manage &&
        note(
          t(
            'Для изменения нужны права управления Anti Abuse или настройками во всех проектах.',
            'Editing requires global Anti Abuse or settings management permissions.',
          ),
        ),
      feedback &&
        h(
          'div',
          {
            className: 'aa-line aa-feedback',
            role: ['saved', 'verified'].includes(message) && !stale ? 'status' : 'alert',
          },
          h('p', null, feedback),
          stale && retry(),
          !stale && latest && btn(t('Применить к новой версии', 'Apply to latest version'), rebase, busy),
        ),
      changes,
      h(
        'div',
        { className: 'aa-layout' },
        h(
          'div',
          { className: 'aa-column' },
          h(
            'section',
            { className: 'aa-panel' },
            h('h4', null, t('Проверки и оповещения', 'Checks and alerts')),
            toggle(
              'enabled',
              t(
                'Один инцидент на ноду и причину. После закрытия повтор возможен через час.',
                'One case per node and cause. A new case can open an hour after closure.',
              ),
            ),
            choice(
              'detector_interval_sec',
              t('Core сверяет показатели с порогами.', 'Core compares measurements with the thresholds.'),
            ),
            choice(
              'evidence_retention_days',
              t(
                'Срок отсчитывается после закрытия. Решение и журнал сохраняются.',
                'Counted from closure. Decisions and the audit log are retained.',
              ),
            ),
            h(
              'div',
              { className: 'aa-line aa-channel' },
              h('strong', null, 'Telegram · ', telegram),
              canViewTelegram &&
                !stale &&
                h(
                  'a',
                  { href: '/new/settings?tab=telegram' },
                  t('Настроить уведомления', 'Notification settings'),
                ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'aa-column' },
          h(
            'section',
            { className: 'aa-panel' },
            h('h4', null, t('Скорость ноды', 'Node throughput')),
            note(
              t(
                'Учитывается большее из двух направлений. Для пика нужны два замера подряд.',
                'The higher of RX and TX is used. A peak needs two consecutive samples.',
              ),
            ),
            h('div', { className: 'aa-fields' }, field('peak_mbps'), field('sustained_mbps')),
            valid('peak_mbps', draft.peak_mbps) &&
              valid('sustained_mbps', draft.sustained_mbps) &&
              draft.peak_mbps <= draft.sustained_mbps &&
              alert(t('Пик должен быть выше средней скорости.', 'Peak must exceed the sustained rate.')),
          ),
          h(
            'section',
            { className: 'aa-panel' },
            h('h4', null, t('Сетевые соединения', 'Network connections')),
            toggle(
              'connections_enabled',
              t(
                'Агент передаёт счётчики conntrack без адресов и имён клиентов. Старые агенты могут передавать только UDP.',
                'Agents send conntrack counts without addresses or client names. Older agents may only report UDP.',
              ),
            ),
            (draft.connections_enabled || connections.some((k) => edits.includes(k))) &&
              h('div', { className: 'aa-fields' }, ...connections.map(field)),
            draft.connections_enabled &&
              note(
                t(
                  'SMTP учитывает TCP-порты 25, 465, 587 и 2525. Достижение порога требует проверки.',
                  'SMTP counts TCP ports 25, 465, 587 and 2525. Review each threshold crossing.',
                ),
              ),
          ),
        ),
      ),
    ),
  );
}
module.exports = { AbuseForm };
