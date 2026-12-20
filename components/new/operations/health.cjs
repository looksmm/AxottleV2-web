'use strict';
const { pollVisible } = require('./poll.cjs');

const endpoint = '/api/v1/health/settings';
const requestTimeout = 15000;
const checks = ['scheduler_enabled', 'https_enabled', 'peer_checks_enabled', 'socket_check_enabled', 'path_repeat_enabled'];
const range = n => Array.from({ length: n }, (_, i) => i + 1);
const intervals = {
  node_reachability_interval: [30, 60, 120, 300],
  node_service_interval: [60, 120, 300, 600],
  unit_synthetic_interval: [300, 600, 900, 1800, 3600],
  https_interval: [60, 120, 300, 600, 900],
  peer_interval: [300, 600, 900, 1800, 3600],
  path_failures: range(10), path_recoveries: range(10), path_delta: range(100),
  path_history_days: range(90), metrics_retention_days: range(90),
};
const fields = [...checks, ...Object.keys(intervals), 'panel'];

// The API owns the Telegram channel. Merge just the panel switch into the
// current channel list so a concurrent Telegram change survives a rebase.
function policy(v) {
  const channels = v?.notification_channels;
  return typeof v?.revision === 'string' && v.revision.length > 0 && v.revision.trim() === v.revision && typeof v.can_manage === 'boolean' &&
    checks.every(k => typeof v[k] === 'boolean') && Object.keys(intervals).every(k => intervals[k].includes(v[k])) &&
    Array.isArray(channels) && channels.includes('audit_log') &&
    channels.every(k => ['audit_log', 'telegram', 'panel'].includes(k)) && new Set(channels).size === channels.length;
}
const value = (p, key) => key === 'panel' ? p.notification_channels.includes('panel') : p[key];
function apply(p, key, next) {
  if (key !== 'panel') return { ...p, [key]: next };
  const channels = p.notification_channels.filter(c => c !== 'panel');
  if (next) channels.push('panel');
  return { ...p, notification_channels: channels.sort() };
}
const changed = (a, b) => a && b ? fields.filter(k => value(a, k) !== value(b, k)) : [];
const clean = (base, message = '') => ({ base, draft: base, message });
function receive(form, fresh) {
  if (!policy(fresh)) return { ...form, stale: true };
  if (!fresh.can_manage || !form.base) return clean(fresh);
  const uncertain = form.message === 'unconfirmed';
  if (fresh.revision !== form.base.revision || form.conflict) {
    const edits = changed(form.base, form.draft);
    if (!edits.length) return clean(fresh);
    if (uncertain && edits.every(k => value(fresh, k) === value(form.draft, k))) return clean(fresh, 'verified');
    return { ...form, latest: fresh, conflict: true, stale: false, message: '' };
  }
  return { ...form, base: fresh, stale: false, message: uncertain ? 'notApplied' : form.message };
}

const stamp = date => typeof date === 'string' && Date.parse(date) > 0 ? Date.parse(date) : 0;
const ageLimit = 120000;
const elapsed = () => performance.now();
function observedAt(runtime, clock) {
  return runtime.server + Math.max(0, clock - runtime.received);
}
function reportState(kind, report, clock, base) {
  if (report === undefined) return 'loading';
  if (!report) return 'error';
  const w = report.data[kind];
  if (w === null) return 'missing';
  const s = w?.status;
  const at = stamp(w?.at);
  if (!s || !at || typeof w.fresh !== 'boolean' || typeof s.scheduler_enabled !== 'boolean' ||
      ['error', 'running'].some(k => Object.hasOwn(s, k) && typeof s[k] !== 'boolean')) return 'invalid';
  const now = observedAt(report, clock);
  if (!w.fresh || now - at >= ageLimit || at - stamp(report.data.now) >= 60000) return 'stale';
  if (!base) return 'unknown';
  if (s.scheduler_enabled !== base.scheduler_enabled) return 'pending';
  if (!s.scheduler_enabled) return 'paused';
  if (s.running) return 'running';
  if (s.error) return 'failed';
  if (![s.count, s.ok, s.failed, s.pending].every(v => Number.isSafeInteger(v) && v >= 0) || s.ok > s.count) return 'invalid';
  const watch = kind === 'watch';
  if (!watch && s.ok + s.failed + s.pending !== s.count) return 'invalid';
  if (s.count) {
    const cycles = watch ? [s.at_reach, s.at_service] : [s.at_tunnel];
    if (cycles.some(v => !stamp(v) || stamp(v) - now >= 60000)) return 'invalid';
    // Xray republishes its old result between runs. Its heartbeat alone
    // cannot make that result current (healthpolicy.Policy.TunnelTTL).
    if (!watch && now - stamp(s.at_tunnel) >= Math.max(900000, (base.unit_synthetic_interval + 300) * 1000)) return 'expired';
  }
  if (s.failed || s.ok < s.count || (watch && ['missing', 'retry'].includes(s.telegram))) return 'attention';
  return s.count ? 'active' : 'empty';
}

function HealthForm({
  initial, React, api, Button, Toggle, Interval, StatusLabel, lang, canViewNodes, canViewTelegram,
  renderActions = children => children,
}) {
  const h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => ru ? r : e;
  const [form, set] = React.useState(() => clean(policy(initial) ? initial : null));
  const [runtime, setRuntime] = React.useState();
  const [clock, setClock] = React.useState(elapsed);
  const [busy, setBusy] = React.useState(false);
  const [reading, setReading] = React.useState(false);
  const [cycle, refresh] = React.useState(() => ({ settings: !policy(initial) }));
  const seq = React.useRef(0);
  const writing = React.useRef(false);
  const serverClock = React.useRef(null);
  const denied = form.message === 'denied';
  const { base, draft, latest, conflict, stale } = form;
  const edits = changed(base, draft);
  const locked = !base?.can_manage || busy || conflict || stale;
  const server = latest || base;

  function deny() {
    seq.current++;
    serverClock.current = null;
    set(clean(null, 'denied'));
    setRuntime(undefined);
    setReading(false);
  }
  function reload() {
    if (writing.current || reading) return;
    if (denied) set(clean(null));
    refresh({ settings: true });
  }
  // Operation keys this component by workspace. Use its initial GET and
  // refresh both views together thereafter. A write invalidates older reads.
  React.useEffect(() => {
    if (denied) return;
    const visibleAtStart = !document.hidden;
    const stop = pollVisible(async first => {
      if (writing.current) return;
      const id = ++seq.current;
      const start = elapsed();
      setReading(true);
      async function read(settings) {
        try {
          const result = await api.get(settings ? endpoint : endpoint + '/runtime', { timeout: requestTimeout });
          if (id !== seq.current) return;
          if (settings) set(old => receive(old, result));
          else {
            const now = stamp(result?.now);
            const received = elapsed();
            // Only a newer server timestamp can restart the age estimate.
            // Replays, including after a failed GET, keep the same monotonic
            // clock anchor even if the device's wall clock jumps.
            if (now) {
              if (!serverClock.current || now > serverClock.current.sample) {
                serverClock.current = { sample: now, server: now + Math.max(0, received - start), received };
              }
              setRuntime({ data: result, ...serverClock.current });
            } else setRuntime(null);
            setClock(received);
          }
        } catch (e) {
          if (id !== seq.current) return;
          if ([401, 403].includes(e?.status ?? e?.statusCode)) deny();
          else if (settings) set(old => ({ ...old, stale: true }));
          else setRuntime(null);
        }
      }
      await Promise.all([read(false), (!first || !visibleAtStart || cycle.settings) && read(true)]);
      if (id === seq.current) setReading(false);
    }, 30000);
    return () => { seq.current++; stop(); };
  }, [api, cycle, denied]);

  // Expire the display even if a background request or save never returns.
  React.useEffect(() => {
    if (!runtime) return;
    const now = observedAt(runtime, clock);
    const { watch, tunnels } = runtime.data;
    const deadlines = [stamp(watch?.at) + ageLimit, stamp(tunnels?.at) + ageLimit,
      stamp(tunnels?.status?.at_tunnel) + Math.max(900000, ((server?.unit_synthetic_interval || 0) + 300) * 1000)];
    const update = () => setClock(elapsed());
    const remaining = deadlines.filter(end => end > now).map(end => end - now);
    const timer = remaining.length ? setTimeout(update, Math.min(30000, ...remaining)) : undefined;
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [clock, runtime, server?.unit_synthetic_interval]);

  function update(key, next) {
    if (locked || writing.current) return;
    const valid = Object.hasOwn(intervals, key) ? intervals[key].includes(next) : typeof next === 'boolean';
    set(old => {
      if (old.conflict || old.stale || !old.base?.can_manage) return old;
      if (!valid) return { ...old, message: 'invalid' };
      return { ...old, draft: apply(old.draft, key, next), message: '' };
    });
  }
  function rebase() {
    if (!latest || stale || busy || writing.current) return;
    const merged = edits.reduce((p, k) => apply(p, k, value(draft, k)), latest);
    set({ ...clean(latest), draft: merged });
  }
  async function save() {
    if (locked || writing.current || !edits.length || !policy(draft) || form.message === 'invalid') return;
    const patch = { revision: base.revision };
    for (const k of edits) {
      const field = k === 'panel' ? 'notification_channels' : k;
      patch[field] = draft[field];
    }
    const id = ++seq.current;
    writing.current = true;
    setBusy(true);
    setReading(false);
    set(old => ({ ...old, message: '' }));
    try {
      const saved = await api.patch(endpoint, patch, { timeout: requestTimeout });
      if (id !== seq.current) return;
      if (!policy(saved) || saved.revision === base.revision || changed(saved, draft).length ||
          saved.notification_channels.includes('telegram') !== draft.notification_channels.includes('telegram')) {
        set(old => ({ ...old, stale: true, message: 'unconfirmed' }));
      } else {
        set(clean(saved, 'saved'));
        refresh({ settings: false });
      }
    } catch (e) {
      if (id !== seq.current) return;
      const status = e?.status ?? e?.statusCode;
      if (status === 401 || status === 403) deny();
      else if (status === 409 || e?.message === 'policy changed') {
        set(old => ({ ...old, conflict: true }));
        refresh({ settings: true });
      } else if (!status || status === 408 || status === 504 || e?.name === 'TimeoutError' ||
          e?.code === 'api.invalid_response' || (status >= 200 && status < 300)) {
        set(old => ({ ...old, stale: true, message: 'unconfirmed' }));
      } else set(old => ({ ...old, message: 'error' }));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const button = (label, action, disabled = false, variant = 'outline', loading = false) =>
    h(Button, { type: 'button', variant, onClick: action, disabled, loading }, label);
  const retry = () => button(form.message === 'unconfirmed' ? t('Сверить настройки', 'Verify settings') : t('Повторить', 'Retry'),
    reload, busy || reading);
  const note = text => h('p', { className: 'hp-note' }, text);
  if (!base) {
    const message = denied
      ? t('Нет доступа к настройкам Health в этом проекте.', 'Health settings are unavailable with your project permissions.')
      : stale ? t('Не удалось получить полные настройки Health.', 'Could not load complete Health settings.')
      : t('Загружаем настройки Health…', 'Loading Health settings…');
    return h('div', { className: 'hp-form', 'data-health': denied ? 'denied' : stale ? 'error' : 'loading' },
      h('div', { className: 'hp-card hp-line', role: denied || stale ? 'alert' : 'status' },
        h('p', null, message), (denied || stale) && retry()));
  }
  const time = date => stamp(date) ? h('time', { dateTime: date },
    new Date(date).toLocaleString(ru ? 'ru-RU' : 'en-GB', { dateStyle: 'short', timeStyle: 'medium' })) : '—';
  const fact = (name, data) => h('div', null, h('dt', null, name), h('dd', null, data));
  const tag = (tone, label) => h(StatusLabel, { tone }, label);
  const states = {
    loading: ['muted', t('Загрузка…', 'Loading…')],
    error: ['warn', t('Ошибка загрузки', 'Read failed')],
    invalid: ['warn', t('Неполный отчёт', 'Incomplete report')],
    unknown: ['idle', t('Состояние неизвестно', 'Status unknown')],
    missing: ['idle', t('Нет отчёта в проекте', 'No report in project')],
    pending: ['muted', t('Ожидает применения', 'Pending application')],
    paused: ['idle', t('На паузе', 'Paused')],
    running: ['muted', t('Проверяет', 'Running')],
    failed: ['crit', t('Ошибка проверки', 'Check failed')],
    stale: ['warn', t('Отчёт устарел', 'Stale report')],
    expired: ['warn', t('Замер устарел', 'Stale sample')],
    attention: ['warn', t('Есть замечания', 'Needs attention')],
    active: ['ok', t('Работает', 'Active')],
    empty: ['idle', t('Нет объектов', 'No targets')],
  };
  const status = kind => reportState(kind, runtime, clock, stale ? null : server);
  function worker(kind, title) {
    const watch = kind === 'watch';
    const w = runtime?.data?.[kind], s = w?.status;
    const state = status(kind);
    const measured = ['attention', 'active', 'empty'].includes(state);
    const hint = {
      missing: t('Проверьте назначение службы этому проекту.', 'Check whether the worker is assigned to this project.'),
      stale: t('Нет свежих данных. Проверьте службу и связь с Core.', 'Check the worker and its connection to Core.'),
      expired: t('Служба на связи, но не прислала новый результат.', 'The worker responds but the last result has expired.'),
      invalid: t('Обновите статус и проверьте журнал службы.', 'Refresh the status and check the worker log.'),
      failed: t('Служба не завершила проверку. Проверьте её журнал.', 'The cycle failed. Check the worker log.'),
      pending: t('Служба ещё не подтвердила состояние расписания.', 'The worker has yet to confirm the schedule state.'),
      paused: t('Новые проверки не запускаются.', 'New checks are paused.'),
    }[state];
    return h('article', { className: 'hp-worker', 'data-worker': kind, 'data-state': state },
      h('header', { className: 'hp-line' }, h('h4', null, title), tag(...states[state])),
      measured && h('dl', { className: 'hp-facts' },
        fact(watch ? t('На связи', 'Online') : t('Успешно', 'Passed'), s.ok + ' / ' + s.count),
        fact(watch ? t('Инциденты', 'Incidents') : t('Ошибки', 'Failed'), s.failed),
        fact(watch ? t('В очередь', 'Queued') : t('Без ответа', 'Unknown'), s.pending)),
      hint && note(hint),
      stamp(w?.at) > 0 && h('dl', { className: 'hp-times' },
        fact(t('Отчёт службы', 'Worker report'), time(w.at)),
        measured && watch && fact(t('Связь', 'Connectivity'), time(s.at_reach)),
        measured && watch && fact(t('Службы', 'Services'), time(s.at_service)),
        !watch && ['running', 'expired', 'failed', 'attention', 'active', 'empty'].includes(state) &&
          fact(t('Запуск', 'Last run'), time(s.at_tunnel))));
  }
  const watchState = status('watch');
  const tg = ['active', 'attention', 'empty', 'paused'].includes(watchState) && runtime.data.watch.status.telegram;
  const tgHint = {
    configured: t('У Watch настроен бот. Получатели и события выбираются в Telegram.', 'Watch has bot credentials. Select recipients and events in Telegram.'),
    missing: t('У Watch не настроен бот.', 'Watch has no bot credentials.'),
    retry: t('Доставка не удалась. Watch повторит отправку.', 'Delivery failed. Watch will retry.'),
    disabled: t('Доставка через Watch выключена.', 'Delivery via Watch is off.'),
  };
  const monitor = h('section', { className: 'hp-card hp-monitor', 'data-group': 'monitor' },
    h('header', { className: 'hp-line' },
      h('h3', null, t('Мониторинг проекта', 'Project monitoring')),
      h('div', { className: 'hp-tools' },
        canViewNodes && h('a', { href: '/new/nodes' }, t('К нодам ↗', 'View nodes ↗')),
        button(t('Обновить статус', 'Refresh status'), reload, busy || reading))),
    h('div', { className: 'hp-workers' },
      worker('watch', t('Ноды · Watch', 'Nodes · Watch')), worker('tunnels', t('Туннели · Xray', 'Tunnels · Xray'))),
    runtime === null ? h('p', { role: 'alert', className: 'hp-callout' }, t(
      'Статус служб недоступен. Повторите запрос или проверьте подключение к Core.',
      'Worker status unavailable. Retry or check the Core connection.'))
      : note(t('Отчёты выбранного проекта обновляются каждые 30 секунд, пока вкладка открыта.',
        'Reports for the selected project refresh every 30 seconds while this tab is visible.')));

  const duration = n => n < 60 ? n + t(' сек.', ' sec') : n === 3600 ? t('1 час', '1 hour') : n / 60 + t(' мин.', ' min');
  const days = n => n + t(' дн.', n === 1 ? ' day' : ' days');
  const onOff = on => on ? t('Вкл.', 'On') : t('Выкл.', 'Off');
  function setting(key, label, hint, fmt = duration) {
    const select = Object.hasOwn(intervals, key);
    const format = select ? fmt : onOff;
    const current = value(server, key);
    const selected = value(draft, key);
    const edited = edits.includes(key);
    const changedElsewhere = conflict && !edited && current !== selected;
    const control = select ? h(Interval, {
      inline: true, label, hint, disabled: !!locked, value: selected,
      options: intervals[key].map(n => ({ value: n, label: format(n) })),
      onChange: v => update(key, intervals[key].find(n => v === n || v === String(n))),
    }) : h(Toggle, {
      inline: true, label, hint, disabled: !!locked, checked: selected, onChange: v => update(key, v),
    });
    return h('div', { className: 'hp-field', 'data-field': key, 'data-edited': edited || undefined },
      control,
      (edited || changedElsewhere) && h('p', { className: 'hp-diff' },
        edited ? t('Черновик', 'Draft') : t('Изменено в панели', 'Changed in panel'), ' · ',
        stale || (conflict && !latest) ? t('Было ', 'Previously ') : t('Сохранено ', 'Saved '), format(current)));
  }
  const card = (key, title, ...body) => h('section', { className: 'hp-card', 'data-group': key }, h('h3', null, title), ...body);
  const schedule = card('schedule', t('Расписание проверок', 'Check schedule'),
    setting('scheduler_enabled', t('Автоматические проверки', 'Scheduled checks'),
      t('Уже начатые проверки завершатся. Пауза не мешает ручной диагностике и сбору метрик.',
        'In-flight checks finish. Manual checks and metrics stay available when paused.')),
    setting('node_reachability_interval', t('Связь с агентами', 'Agent connectivity'),
      t('Watch проверяет время последнего сигнала агента.', 'Watch checks the most recent agent heartbeat.')),
    setting('node_service_interval', t('Службы и входы нод', 'Node services and listeners'),
      t('Watch поручает агентам проверить входы Xray и назначенные туннели.', 'Watch schedules agent checks of Xray listeners and assigned tunnels.')),
    setting('unit_synthetic_interval', t('HTTPS через Xray', 'HTTPS via Xray'),
      t('Панель проверяет доступные служебному аккаунту маршруты Flow, включая прямые.',
        'The panel checks Flow routes accessible to the service account, including direct routes.')));
  const availability = card('availability', t('Доступность нод и туннелей', 'Node and tunnel availability'),
    setting('https_enabled', t('HTTPS с панели', 'HTTPS from panel'),
      t('Проверка DNS, TCP, TLS и HTTP. Для подтверждённого моста используются его порт и SNI.',
        'Checks DNS, TCP, TLS and HTTP. Verified bridges use their own port and SNI.')),
    setting('https_interval', t('Интервал HTTPS', 'HTTPS interval'), t('Для каждого публичного адреса.', 'Per public address.')),
    setting('socket_check_enabled', t('Двусторонняя проверка TLS', 'Paired TLS check'),
      t('После повторных сбоев TLS с панели совместимый агент сверит принятые байты. Не применяется к мостам.',
        'After repeated TLS failures from the panel, a compatible agent checks received bytes. Excludes bridges.')),
    !draft.https_enabled && draft.socket_check_enabled && note(t('Для проверки TLS включите HTTPS с панели.', 'Enable HTTPS from panel for the paired check.')),
    setting('peer_checks_enabled', t('Проверки между нодами', 'Peer checks'),
      t('Агенты одного проекта проверяют HTTPS друг у друга. Мосты и ноды на паузе исключены.',
        'Agents in this project check each other over HTTPS. Excludes bridges and paused nodes.')),
    setting('peer_interval', t('Интервал агентов', 'Peer interval'),
      t('Занятый агент отложит замер.', 'Busy agents defer checks.')));
  const incident = card('incidents', t('Инциденты и оповещения', 'Incidents and alerts'),
    note(t('Один инцидент на ноду для всех затронутых Flow. Маршруты не переключаются.',
      'One incident per node across affected Flows. Routing stays unchanged.')),
    setting('path_failures', t('Подтверждения сбоя', 'Confirm failure'), t('Отдельно для каждого источника.', 'Per source.'), String),
    setting('path_recoveries', t('Подтверждения восстановления', 'Confirm recovery'),
      t('Только успешные замеры подряд.', 'Consecutive successes only.'), String),
    setting('path_repeat_enabled', t('Повторять при изменении доступности', 'Notify on availability changes'),
      t('Без повторов Telegram сообщает о начале и завершении сбоя. Для IWTSY действуют отдельные правила.',
        'Without repeats, Telegram reports incident start and recovery. IWTSY has separate rules.')),
    (draft.path_repeat_enabled || edits.includes('path_delta')) &&
      setting('path_delta', t('Порог повторного оповещения', 'Change threshold'),
        t('Изменение доли успешных проверок с прошлого оповещения.', 'Change in successful checks since the last alert.'),
        n => n + t(' п. п.', ' pp')));
  const shorter = draft.metrics_retention_days < server.metrics_retention_days || draft.path_history_days < server.path_history_days;
  const retention = card('retention', t('Хранение данных', 'Data retention'),
    setting('path_history_days', t('История доступности', 'Availability history'),
      t('Результаты проверок нод и туннелей.', 'Node and tunnel check results.'), days),
    setting('metrics_retention_days', t('Метрики нод', 'Node metrics'),
      t('Процессор, память, диск и сеть. Core удаляет старые точки раз в час.', 'CPU, memory, disk and network. Core removes old samples hourly.'), days),
    shorter && h('p', { className: 'hp-callout', role: 'alert' },
      t('После сокращения срока старые замеры будут удалены без возможности восстановления.',
        'Reducing retention permanently deletes older samples.')));
  const notifications = card('channels', t('Уведомления Watch', 'Watch notifications'),
    setting('panel', t('В панели', 'In the panel'),
      t('Показывать инциденты в «Здоровье». Статус агентов виден всегда.',
        'Show Watch incidents in Health. Agent status is always visible.')),
    h('div', { className: 'hp-channel' },
      h('strong', null, 'Telegram'),
      note(Object.hasOwn(tgHint, tg) ? tgHint[tg] : t('Нет подтверждения от Watch.', 'No confirmation from Watch.')),
      canViewTelegram && h('a', { href: '/new/settings?tab=telegram' }, t('Настроить уведомления ↗', 'Notification settings ↗'))),
    note(t('Изменения настроек и инцидентов записываются в журнал аудита.', 'Settings and incident changes are audited.')));

  const messages = {
    saved: t('Сохранено. Службы прочитают настройки при следующем цикле.', 'Saved. Workers will read the settings on their next cycle.'),
    invalid: t('Выберите допустимое значение из списка.', 'Choose a value from the list.'),
    error: t('Сохранить не удалось. Правки остались в форме.', 'Save failed. Your edits are still here.'),
    unconfirmed: t('Core не подтвердил сохранение. Сверьте настройки перед повторной записью.',
      'Core did not confirm the save. Verify the current settings before saving again.'),
    verified: t('В панели уже действуют ваши значения. Повторное сохранение не требуется.',
      'The panel already has your values. No further save is needed.'),
    notApplied: t('Правки пока не появились в панели. Проверьте черновик перед сохранением.',
      'The edits are not visible in the panel yet. Review your draft before saving.'),
  };
  const problem = stale || conflict || ['invalid', 'error', 'unconfirmed', 'notApplied'].includes(form.message);
  const message = stale && form.message !== 'unconfirmed'
    ? t('Настройки не обновились. Показана последняя известная версия. Сохранение приостановлено.',
      'Settings could not be refreshed. Showing the last known version. Saving is paused.')
    : conflict
      ? latest ? t('Настройки изменились. Перенос заменит только отмеченные поля в новой версии. Проверьте их перед сохранением.',
        'Settings changed. Reapply only the marked edits to the new version, then review them before saving.')
        : t('Настройки изменились. Загружаем новую версию. Черновик сохранён в форме.',
          'Settings changed. Loading the latest version. Your draft is still here.')
      : messages[form.message];
  const feedback = message && h('div', { className: 'hp-feedback hp-line', role: problem ? 'alert' : 'status' },
    h('p', null, message), stale ? retry() : latest && button(t('Перенести правки', 'Reapply edits'), rebase, busy));
  const actions = renderActions(h('div', { className: 'hp-footer' },
    h('span', { className: 'hp-note', role: 'status' },
      !base.can_manage ? t('Только просмотр', 'Read only')
        : edits.length ? t('Изменено · ', 'Edited · ') + edits.length : form.message === 'saved' ? t('Сохранено', 'Saved') : ''),
    base.can_manage && h('div', { className: 'hp-actions' },
      button(t('Отменить', 'Discard'), () => {
        if (!writing.current && !stale && (!conflict || latest)) set(clean(server));
      }, !!(busy || stale || (conflict && !latest) || (!edits.length && form.message !== 'invalid')), 'ghost'),
      button(t('Сохранить', 'Save'), save, !!(locked || !edits.length || form.message === 'invalid'), 'primary', busy))));
  const state = stale ? 'stale' : conflict ? 'conflict' : !base.can_manage ? 'readonly' : busy ? 'saving' : edits.length ? 'draft' : 'ready';
  return h('div', { className: 'hp-form', 'data-health': state },
    actions,
    feedback,
    monitor,
    h('div', { className: 'hp-line hp-scope' },
      h('div', null, h('h3', null, t('Настройки всех проектов', 'Settings for all projects')),
        note(base.can_manage ? t('Расписание, оповещения и сроки хранения общие для всей панели.',
          'The schedule, notifications and retention apply across the panel.')
          : t('Для изменения нужны права управления Health или настройками во всех проектах.',
            'Editing requires global Health or settings management permissions.'))),
      stale ? tag('warn', t('Нет свежих данных', 'Settings unavailable'))
        : server.scheduler_enabled ? tag('ok', t('Расписание включено', 'Schedule on'))
          : tag('idle', t('Расписание на паузе', 'Schedule paused'))),
    h('div', { className: 'hp-layout' },
      h('div', { className: 'hp-col' }, schedule, incident, retention),
      h('div', { className: 'hp-col' }, availability, notifications)));
}

module.exports = { HealthForm };
