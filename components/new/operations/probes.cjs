'use strict';

const { pollVisible } = require('./poll.cjs');
const { Availability } = require('./availability.cjs');

const endpoint = '/api/v1/health/external-providers';
const kinds = ['latencylab', 'iwtsy'];
const keyPattern = /^ll_[A-Za-z0-9_.~-]{8,500}$/;
const integer = (n, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const stamp = n => integer(n, 1, 8640000000000);
const string = v => typeof v === 'string' && v.trim().length > 0;
const keyOf = z => z.node_id + ':' + z.port;
const external = (h, href, label) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);

function parseSelection(rows) {
  const targets = [], ids = new Set();
  for (const { node, ports } of rows) {
    if (!string(node?.id) || !string(node.address) || ids.has(node.id) || !string(ports)) return null;
    ids.add(node.id);
    const list = ports.split(',').map(p => p.trim());
    if (list.length > 8 || targets.length + list.length > 256 || new Set(list).size !== list.length ||
        list.some(p => !/^[1-9]\d{0,4}$/.test(p) || +p > 65535)) return null;
    for (const port of list) targets.push({ node_id: node.id, address: node.address, port: Number(port) });
  }
  return targets;
}

function validView(v, project) {
  if (!string(v?.project) || (project && v.project !== project) || !stamp(v.now) ||
      !['can_manage', 'scheduler', 'telegram'].every(k => typeof v[k] === 'boolean') ||
      !Array.isArray(v.nodes) || !v.nodes.every(n => string(n?.id) && string(n.address) &&
        (n.name == null || typeof n.name === 'string')) ||
      new Set(v.nodes.map(n => n.id)).size !== v.nodes.length) return false;
  return kinds.every(kind => {
    const item = v.probes?.[kind], state = item?.state, p = state?.policy;
    return string(state?.revision) && typeof item.key_set === 'boolean' && integer(item.used) &&
      state.readings && typeof state.readings === 'object' && !Array.isArray(state.readings) &&
      ['enabled', 'consent', 'telegram'].every(k => typeof p?.[k] === 'boolean') &&
      integer(p.interval, 5, 1440) && (kind === 'iwtsy' ? p.daily === 0 : integer(p.daily, 1, 10000)) &&
      Array.isArray(p.targets) && p.targets.length <= 256 &&
      p.targets.every(z => string(z?.node_id) && string(z.address) && integer(z.port, 1, 65535));
  });
}

function acknowledged(view, request) {
  const item = view.probes[request.kind], p = item.state.policy;
  return item.state.revision !== request.revision &&
    (!request.api_key || item.key_set) && (!request.remove_key || !item.key_set) &&
    ['enabled', 'consent', 'interval', 'daily', 'telegram'].every(k => p[k] === request.policy[k]) &&
    p.targets.length === request.policy.targets.length && p.targets.every((z, i) => {
      const expected = request.policy.targets[i];
      return z.address === expected.address && z.node_id === expected.node_id && z.port === expected.port;
    });
}

function ProbeSettings(props) {
  const { React, Button, api, project, lang } = props, h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => ru ? r : e;
  const [active, select] = React.useState(() => {
    const key = new URLSearchParams(document.location?.search).get('provider');
    return key === 'agents' || kinds.includes(key) ? key : 'latencylab';
  });
  const switchSource = key => {
    if (document.location) {
      const url = new URL(document.location.href);
      url.searchParams.set('provider', key);
      history.replaceState(history.state, '', url);
    }
    select(key);
  };
  const [data, set] = React.useState(null);
  const [reading, read] = React.useState(false);
  const [writing, write] = React.useState(false);
  const [clock, tick] = React.useState(0);
  const requests = React.useRef(null);
  const current = data?.scope === project ? data : null;
  const view = current?.view, error = current?.error;
  const now = view && view.now + Math.max(0, Math.floor((clock - current.received) / 1000));
  const expired = !!view && now - view.now >= 60;

  // Serialize reads and writes across both editors. A response belongs to the
  // project that started the request, even after a project switch.
  React.useEffect(() => {
    let pending, saving = false, server = 0, received, expiry;
    let deniedAt = 0, readOnlyAt = 0;
    const live = () => requests.current === session;
    const accept = v => {
      if (!live()) return false;
      if (!validView(v, project)) {
        set({ scope: project, error: 'invalid' });
        return false;
      }
      // Reinstating access requires a newer sample than the restriction.
      if (v.now <= deniedAt || (v.can_manage && v.now <= readOnlyAt)) return false;
      if (!v.can_manage) readOnlyAt = Math.max(server, v.now);
      if (v.now < server) {
        // An older snapshot can revoke access, but cannot restore it.
        set(old => old?.view && old.scope === project ? { ...old, error: 'load',
          view: { ...old.view, can_manage: old.view.can_manage && v.can_manage } }
          : { scope: project, error: 'load' });
        return false;
      }
      if (v.now > server) {
        server = v.now;
        received = performance.now();
        clearTimeout(expiry);
        expiry = setTimeout(() => tick(performance.now()), 61000);
      }
      tick(performance.now());
      set({ scope: project, view: v, received });
      return true;
    };
    const denied = e => {
      if (![401, 403].includes(e?.status ?? e?.statusCode)) return false;
      deniedAt = server;
      set({ scope: project, error: 'access' });
      return true;
    };
    const refresh = () => {
      if (!live() || saving || pending) return pending;
      read(true);
      pending = api.get(endpoint, { timeout: 15000 }).then(accept, e => {
        if (!live() || denied(e)) return;
        set(old => ({ ...old, scope: project, error: 'load' }));
      }).finally(() => {
        pending = null;
        if (live()) read(false);
      });
      return pending;
    };
    async function save(request) {
      if (!live() || saving || pending || project && request.project !== project) return 'error';
      saving = true;
      write(true);
      let result = 'error';
      try {
        const updated = await api.patch(endpoint, request, { timeout: 15000 });
        if (!accept(updated)) return 'error';
        if (acknowledged(updated, request)) result = 'saved';
      } catch (e) {
        if (!live() || denied(e)) return 'denied';
        if (e?.status === 409) result = 'conflict';
        else if (e?.status === 400) result = 'invalid';
      } finally {
        saving = false;
        if (live()) write(false);
      }
      if (result !== 'saved') await refresh();
      return result;
    }
    const session = { refresh, save };
    requests.current = session;
    set(null);
    write(false);
    const wake = () => { if (!document.hidden) tick(performance.now()); };
    document.addEventListener('visibilitychange', wake);
    const stop = pollVisible(refresh, 20000);
    return () => {
      stop();
      clearTimeout(expiry);
      requests.current = null;
      document.removeEventListener('visibilitychange', wake);
    };
  }, [project, api]);

  const names = { agents: t('Агенты Axottle', 'Axottle agents'), latencylab: 'LatencyLab', iwtsy: 'IWTSY' };
  const failed = error || expired;
  const message = error === 'access'
    ? t('Нет доступа к настройкам проверок.', 'Access to probe settings denied.')
    : error === 'invalid' ? t('Ответ панели не соответствует проекту или формату данных.', 'Invalid report or project mismatch.')
    : t('Нет свежих данных. Обновите настройки перед сохранением.', 'No fresh data. Refresh settings before saving.');
  const refresh = h(Button, { type: 'button', variant: 'outline', disabled: reading || writing,
    onClick: () => requests.current?.refresh() }, failed ? t('Повторить', 'Retry') : t('Обновить', 'Refresh'));
  return h('div', { className: 'pr-form' },
    failed && h('div', { role: 'alert', className: 'pr-banner pr-line' }, message, refresh),
    !view && !failed && h('div', { role: 'status' }, t('Загрузка…', 'Loading…')),
    view && h('div', { className: 'pr-line' },
      h('div', { className: 'pr-tabs', role: 'group', 'aria-label': t('Источник проверок', 'Check source') },
        ['agents', ...kinds].map(k => h(Button, { key: k, type: 'button', variant: active === k ? 'primary' : 'outline',
          onClick: () => switchSource(k), 'aria-pressed': active === k }, names[k]))),
      !failed && refresh),
    view && active === 'agents' && h(Availability, props),
    view && kinds.map(kind => h('div', { hidden: active !== kind, key: JSON.stringify([view.project, kind, view.can_manage]) },
      h(ProbeEditor, { ...props, kind, view, t, failed: !!failed, reading, writing, now,
        saveRequest: request => requests.current?.save(request) }))));
}

function draftFrom(state) {
  const rows = new Map();
  for (const z of state.policy.targets) {
    const old = rows.get(z.node_id);
    if (old) old.ports += ', ' + z.port;
    else rows.set(z.node_id, { node: { id: z.node_id, address: z.address }, ports: String(z.port) });
  }
  return { revision: state.revision, policy: state.policy, rows: [...rows.values()], keyState: 'empty', clear: false };
}

function problemFor(draft, lab, keySet, missing, targets, t) {
  const p = draft.policy;
  if (missing.length) return t('Уберите устаревшие адреса или выберите ноды заново.',
    'Remove outdated addresses or reselect the nodes.');
  if (!targets) return t('До 8 разных портов на ноду от 1 до 65535 через запятую. Всего до 256 проверок.',
    'Enter up to 8 distinct ports from 1 to 65535 per node, separated by commas. Maximum 256 checks.');
  if (!integer(p.interval, 5, 1440)) return t('Интервал от 5 до 1440 минут.', 'Use an interval of 5–1440 minutes.');
  if (lab && !integer(p.daily, 1, 10000)) return t('Лимит от 1 до 10 000.', 'Daily limit must be 1–10,000.');
  if (lab && draft.keyState === 'invalid')
    return t('Проверьте формат ключа ll_…', 'Check the ll_… key format.');
  if (p.enabled && !draft.clear) {
    if (!targets.length) return t('Выберите сервер и порт.', 'Select a server and port.');
    if (lab && draft.keyState !== 'valid' && !keySet) return t('Добавьте ключ LatencyLab.', 'Add a LatencyLab key.');
    if (!p.consent) return t('Подтвердите передачу IP и порта.', 'Confirm sharing the IP and port.');
  }
  return '';
}

function ProbeEditor({ React, Button, Toggle, kind, view, t, failed, writing, reading, now = view.now,
  canViewTelegram, saveRequest }) {
  const h = React.createElement, lab = kind === 'latencylab', item = view.probes[kind], state = item.state;
  const [edit, setEdit] = React.useState(null);
  const [message, feedback] = React.useState('');
  const [query, search] = React.useState('');
  const pending = React.useRef(false);
  // Keep the new key in the password control, never in the settings draft.
  const keyInput = React.useRef(null);
  const clearKey = () => { if (keyInput.current) keyInput.current.value = ''; };
  const draft = edit || draftFrom(state);
  const p = draft.policy, saved = state.policy;
  const conflict = message === 'conflict' || draft.revision !== state.revision;
  const locked = !view.can_manage || writing || conflict || failed;
  const nodes = new Map(view.nodes.map(n => [n.id, n]));
  const chosen = new Map(draft.rows.map(row => [row.node.id, row]));
  const targets = parseSelection(draft.rows);
  const missing = draft.rows.filter(({ node }) => nodes.get(node.id)?.address !== node.address);
  const problem = problemFor(draft, lab, item.key_set, missing, targets, t);
  const update = changes => {
    if (locked || pending.current) return;
    feedback('');
    setEdit({ ...draft, ...changes });
  };
  const change = changes => update({ policy: { ...p, ...changes } });
  const remove = id => draft.rows.filter(row => row.node.id !== id);
  const cancel = () => { clearKey(); setEdit(null); feedback(''); };
  const enabled = p.enabled && !draft.clear;
  async function save() {
    if (!edit || locked || pending.current || reading || problem) return;
    const replacement = lab && draft.keyState === 'valid' ? keyInput.current?.value.trim() : '';
    if (draft.keyState === 'valid' && !keyPattern.test(replacement)) {
      update({ keyState: 'invalid' });
      return;
    }
    pending.current = true;
    feedback('');
    try {
      const status = await saveRequest({
        project: view.project, kind, revision: draft.revision,
        policy: { enabled, consent: p.consent, interval: p.interval, daily: lab ? p.daily : 0,
          telegram: p.telegram, targets },
        api_key: replacement, remove_key: lab && draft.clear,
      });
      if (status === 'saved') { clearKey(); setEdit(null); }
      feedback(status || 'error');
    } finally { pending.current = false; }
  }

  const note = (...children) => h('div', { className: 'pr-note' }, ...children);
  const line = (...children) => h('div', { className: 'pr-line' }, ...children);
  const group = (...children) => h('div', { className: 'pr-group' }, ...children);
  const alert = message => h('div', { className: 'pr-banner', role: 'alert' }, message);
  const chip = (status, label) => h('span', { className: 'pr-chip', 'data-tone': status }, label);
  const fact = (key, name, value) => h('div', { key }, h('dt', null, name), h('dd', null, value));
  const button = (label, onClick, disabled = false, variant = 'outline') =>
    h(Button, { type: 'button', onClick, variant, disabled }, label);
  const fmt = ts => stamp(ts) ? h('time', { dateTime: new Date(ts * 1000).toISOString() },
    new Date(ts * 1000).toLocaleString(t('ru-RU', 'en-GB'), { dateStyle: 'short', timeStyle: 'short' })) : '—';
  const field = (key, label, min, max) => h('label', null, label, h('input', {
    type: 'number', min, max, step: 1, value: p[key], disabled: locked, 'aria-label': label,
    onChange: e => change({ [key]: e.target.value === '' ? '' : Number(e.target.value) }),
  }));
  const schedule = !saved.enabled ? t('Выключено', 'Off') : !view.scheduler ? t('Пауза Health', 'Health paused')
    : state.blocked_until > now ? t('Пауза провайдера', 'Provider paused') : t('По расписанию', 'Scheduled');
  const budget = targets?.length && integer(p.interval, 5, 1440) ? Math.ceil(1440 / p.interval) * targets.length : 0;
  const filtered = view.nodes.filter(n => [n.name, n.address].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  function nodeRow(n) {
    const row = chosen.get(n.id);
    const selected = row?.node.address === n.address;
    return h('div', { key: n.id, className: 'pr-node', 'data-node-id': n.id },
      h(Toggle, { inline: true, label: n.name || n.id, hint: n.address + (n.imported ? ' · Remnawave' : ''),
        checked: selected, disabled: locked,
        onChange: on => update({ rows: [...remove(n.id), ...(on ? [{ node: n, ports: '443' }] : [])] }) }),
      selected && h('label', null, t('Порты TCP', 'TCP ports'),
        h('input', { 'aria-label': 'TCP · ' + (n.name || n.id), value: row.ports, disabled: locked, maxLength: 64,
          placeholder: '443, 2053', 'aria-invalid': !parseSelection([row]),
          onChange: e => update({ rows: draft.rows.map(v => v === row ? { ...v, ports: e.target.value } : v) }) })));
  }

  return h('div', { className: 'pr-editor', 'data-kind': kind },
    h('section', { className: 'pr-card pr-summary' },
      line(h('h3', null, lab ? 'LatencyLab' : 'IWTSY'), group(failed ? chip('muted', t('Данные устарели', 'Outdated data'))
        : chip(saved.enabled && view.scheduler && !(state.blocked_until > now) ? 'ok' : 'muted', schedule),
        !view.can_manage && chip('muted', t('Только просмотр', 'Read only')))),
      note(lab ? t('Проверки TCP через мобильных операторов с активными белыми списками.',
        'TCP checks via mobile carriers in allowlist mode.')
        : t('Региональные проверки. Для порта 22 сервис проверяет приветствие SSH, для остальных — соединение TCP.',
          'Regional checks. The service checks the SSH greeting on port 22 and TCP connections on other ports.')),
      h('dl', { className: 'pr-facts' },
        fact('checks', t('Проверок за цикл', 'Checks per cycle'), saved.targets.length),
        fact('interval', t('Интервал', 'Interval'), saved.interval + t(' мин', ' min')),
        fact('telegram', 'Telegram', !saved.telegram ? t('Выключено', 'Off') : failed ? '—'
          : view.telegram ? t('Готов', 'Ready') : t('Не готов', 'Not ready'))),
      line(note(t('Сводка · ', 'Report · '), fmt(view.now)),
        canViewTelegram && h('a', { href: '/new/settings?tab=telegram' }, t('Настройки Telegram', 'Telegram settings')))),
    h('div', { className: 'pr-layout' },
      h('section', { className: 'pr-card pr-config' },
        h('h3', null, t('Расписание', 'Schedule')),
        h(Toggle, { inline: true, checked: enabled, disabled: locked || draft.clear,
          label: t('Проверять по расписанию', 'Run on schedule'),
          hint: t('Интервал отсчитывается от завершения замера.', 'The interval starts when a check finishes.'),
          onChange: enabled => change({ enabled }) }),
        !view.scheduler && note(t('Проверки начнутся после включения планировщика Health.',
          'Checks will run once the Health scheduler is enabled.')),
        h('div', { className: 'pr-fields' },
          field('interval', t('Интервал, мин', 'Interval, min'), 5, 1440),
          lab && field('daily', t('Проверок на ключ в сутки', 'Checks per key per day'), 1, 10000)),
        lab && h('div', { className: 'pr-key' },
          line(h('h4', null, t('Ключ API', 'API key')), chip('muted', item.key_set ? t('Сохранён', 'Saved') : t('Не задан', 'Not set'))),
          view.can_manage && h('input', { type: 'password', autoComplete: 'new-password', spellCheck: false, ref: keyInput,
            'aria-label': t('Ключ API', 'API key'), placeholder: item.key_set ? t('Новый ключ для замены', 'New key to replace') : 'll_…',
            disabled: locked || draft.clear, onChange: e => {
              const value = e.target.value.trim();
              update({ keyState: !value ? 'empty' : keyPattern.test(value) ? 'valid' : 'invalid' });
            } }),
          view.can_manage && line(external(h, 'https://latencylab.ru/account.html', t('Получить ключ', 'Get a key')),
            item.key_set && button(draft.clear ? t('Оставить ключ', 'Keep key') : t('Удалить ключ', 'Remove key'),
              () => { clearKey(); update({ clear: !draft.clear, keyState: 'empty' }); }, locked)),
          draft.clear && alert(t('При сохранении ключ будет удалён, расписание выключится.',
            'Saving will delete the key and stop the schedule.'))),
        lab ? h('div', { className: 'pr-budget' },
          h('h4', null, t('Расход квоты', 'Quota usage')),
          line(t('Панель за сутки', 'Panel today'), h('strong', null, item.used + ' / ' + saved.daily)),
          state.account && line(note(t('Аккаунт · ', 'Account · '), fmt(state.account_at)),
            h('strong', null, (state.account.used ?? '—') + ' / ' + (state.account.limit ?? '—'))),
          note(t('Счётчик ключа сбрасывается в 00:00 UTC. Квота аккаунта общая с ботом и консолью.',
            'The key counter resets at 00:00 UTC. The account quota is shared with the bot and console.')),
          note(t('Перед запросом списывается одна проверка за адрес и порт. Если подходящих операторов нет, списания нет.',
            'One check is reserved per address and port before sending. No eligible carriers means no charge.')),
          enabled && budget > p.daily && alert(t('По расписанию до ', 'Schedule requests up to ') + budget +
            t(' проверок в сутки. Лимит покроет только часть.', ' checks per day. Only part of the schedule fits.')))
          : note(t('IWTSY может вернуть среднее за сутки. Кеш не подтверждает сбой или восстановление.',
            'IWTSY may return a daily average. Cached data cannot confirm a failure or recovery.'))),
      h('section', { className: 'pr-card pr-targets' },
        line(h('h3', null, t('Серверы и порты', 'Servers and ports')), chip('muted',
          t('Выбрано · ', 'Selected · ') + (draft.rows.length - missing.length) + ' / ' + nodes.size)),
        edit && note(t('Проверок за цикл в черновике · ', 'Checks per cycle in draft · '),
          !missing.length && targets ? targets.length : '—'),
        note(t('До 8 портов через запятую на ноду. Для домена используется один публичный IPv4.',
          'Up to 8 comma-separated ports per node. A hostname uses one public IPv4.')),
        h('label', null, t('Поиск ноды', 'Find node'),
          h('input', { type: 'search', placeholder: t('Имя или адрес', 'Name or address'), value: query,
            onChange: e => search(e.target.value) })),
        missing.map(({ node }) => h('div', { key: node.id, className: 'pr-line pr-banner' },
          t('Адрес недоступен · ', 'Address unavailable · ') + node.address,
          view.can_manage && button(t('Убрать', 'Remove'), () => update({ rows: remove(node.id) }), locked))),
        filtered.length ? h('div', { className: 'pr-list' }, filtered.map(nodeRow))
          : note(nodes.size ? t('Совпадений нет', 'No matches') : t('Нет подходящих нод', 'No eligible nodes')),
        h(Toggle, { inline: true, label: t('Разрешаю передачу IP и порта', 'Allow sharing IP and port'),
          hint: lab ? t('Подтверждаю право проверять выбранные серверы через LatencyLab.',
            'I am authorized to check selected servers through LatencyLab.')
            : t('Согласен с условиями IWTSY. Адрес получат независимые участники сети. Сервис хранит полный IP 7 дней.',
              'I agree to the IWTSY terms. Independent peers receive the address. IWTSY keeps the full IP for 7 days.'),
          checked: p.consent, disabled: locked, onChange: consent => change({ consent, enabled: consent && p.enabled }) }),
        external(h, lab ? 'https://latencylab.ru/terms.html' : 'https://iwtsy.com/legal', t('Условия сервиса', 'Service terms')),
        !saved.enabled && !enabled && view.can_manage && p.consent && targets?.length > 0 &&
          note(t('Чтобы начать проверки, включите «Проверять по расписанию» и сохраните настройки.',
            'To start checks, enable “Run on schedule” and save the settings.')),
        saved.enabled && !enabled && note(t('После сохранения новые проверки прекратятся. Отправленный запрос отозвать нельзя.',
          'Saving stops new checks. A sent request cannot be recalled.')))),
    view.can_manage && h('div', { className: 'pr-actions pr-card' },
      conflict ? alert(t('Настройки изменились. Отмените черновик и проверьте актуальные значения.',
        'Settings changed. Discard local edits and check the current values.'))
        : message === 'error' ? alert(t('Сохранение не подтверждено. Проверьте данные и повторите.',
          'Save not confirmed. Check the settings and retry.'))
        : message === 'invalid' ? alert(t('Панель отклонила настройки. Проверьте адреса и поля.',
          'The panel rejected the settings. Check addresses and fields.'))
        : problem ? alert(problem) : h('span', { role: 'status' }, message === 'saved' ? t('Сохранено', 'Saved')
          : edit ? t('Есть изменения', 'Unsaved changes') : t('Изменений нет', 'No changes')),
      group(edit && button(t('Отменить', 'Cancel'), cancel, writing),
        button(t('Сохранить', 'Save'), save, !edit || locked || reading || !!problem, 'primary'))),
    resultList({ h, t, state, view, nodes, now, failed, lab, note, line, chip, fmt, alert }));
}

function resultList({ h, t, state, view, nodes, now, failed, lab, note, line, chip, fmt, alert }) {
  const labels = {
    ok: t('Доступен', 'Available'), closed: t('Порт закрыт', 'Port closed'),
    partial: t('Частичный доступ', 'Partial access'), unreachable: t('Нет доступа', 'Unreachable'),
    cached: t('Кеш IWTSY за сутки', 'IWTSY daily cache'),
    incomplete: t('Неполный ответ', 'Incomplete reply'),
    no_wl: t('Нет операторов с активным белым списком', 'No carriers in allowlist mode'),
    daily_limit: t('Дневной лимит панели исчерпан', 'Panel daily limit reached'),
    account_limit: t('Квота аккаунта исчерпана', 'Account quota exhausted'),
    quota_unknown: t('Квота не подтверждена', 'Quota unavailable'),
    key_rejected: t('Проверьте ключ и его права', 'Check the API key and permissions'),
    node_changed: t('Проверьте адрес ноды', 'Check node address'),
    dns_error: t('Нет публичного IPv4', 'No public IPv4'),
    paused: t('Пауза ноды', 'Node paused'), health_paused: t('Пауза Health', 'Health paused'),
    waiting: t('Нет замера', 'No sample'),
    rate_limit: t('Ограничение частоты запросов', 'Rate limited'),
    provider_denied: t('Сервис отклонил запрос', 'Service denied request'),
    provider_error: t('Сервис недоступен', 'Service unavailable'),
    operators_unavailable: t('Нет свежих данных операторов', 'Carrier data unavailable'),
    invalid_reply: t('Ответ не распознан', 'Unexpected reply'),
    stale: t('Замер устарел', 'Stale measurement'),
  };
  const label = key => Object.hasOwn(labels, key) ? labels[key] : labels.invalid_reply;
  const policy = state.policy;
  const blocked = state.blocked_until > now;
  function result(z) {
    const key = keyOf(z);
    const node = nodes.get(z.node_id);
    const matches = node?.address === z.address;
    const r = matches ? state.readings[key] : null;
    const timed = stamp(r?.at) && r.at <= now + 60;
    const stale = timed && now > r.at + policy.interval * 60 + 120;
    const ratio = integer(r?.total, 1) && integer(r?.ok, 0, r.total);
    const conclusive = ['ok', 'partial', 'closed', 'unreachable'].includes(r?.status);
    const code = !matches ? 'node_changed' : !r?.at ? 'waiting'
      : !timed || (conclusive && !ratio) || !Object.hasOwn(labels, r.status) ? 'invalid_reply' : r.status;
    const display = !matches ? 'node_changed' : failed || stale ? 'stale' : !view.scheduler ? 'health_paused' : code;
    const percent = ratio && !lab ? Math.min(99, Math.max(1, Math.round(100 * r.ok / r.total))) : null;
    const deviation = ['partial', 'closed', 'unreachable'].includes(code);
    const active = display === code && deviation;
    const tone = active && r.alert ? 'crit' : display === 'ok' ? 'ok'
      : ['waiting', 'paused', 'health_paused', 'stale', 'cached'].includes(display) ? 'muted' : 'warn';
    const next = Math.max(r?.next || 0, state.blocked_until || 0);
    return h('article', { key, className: 'pr-result', 'data-state': display },
      line(h('h4', null, (matches && node.name || z.address) + ' · TCP ' + z.port), chip(tone, label(display))),
      matches && node.name && note(z.address),
      timed && line(note(t('Замер · ', 'Sample · '), fmt(r.at)),
        display !== code && note(label(code)),
        ratio && h('strong', null, r.ok + ' / ' + r.total,
          !lab && ' · ' + (r.ok === 0 ? 0 : r.ok === r.total ? 100 : percent) + '%')),
      active && (r.alert ? alert(t('Подтверждённое отклонение', 'Confirmed incident'))
        : lab && note(t('Для подтверждения нужен повторный замер.', 'Confirmation needs another measurement.'))),
      timed && !conclusive && r.alert && stamp(r.fresh) &&
        note(t('Ранее подтверждено · ', 'Previously confirmed · '), label(r.last), ' · ', fmt(r.fresh)),
      matches && !failed && view.scheduler && code !== 'node_changed' && note(next > now
        ? t('Следующая проверка не раньше ', 'Next check no earlier than ') : t('В очереди', 'Queued'),
        next > now && fmt(next)),
      timed && Array.isArray(r.sites) && r.sites.length > 0 && h('details', null,
        h('summary', null, lab ? t('Операторы', 'Carriers') : t('Регионы и сети', 'Regions and networks')),
        r.sites.map((s, index) => h('div', { className: 'pr-site', key: index },
          h('span', null, string(s?.name) ? s.name : '—'),
          s?.ok === true ? chip('ok', labels.ok) : s?.ok === false
            ? chip('warn', labels.unreachable) : chip('muted', '—')))));
  }
  return h('section', { className: 'pr-card pr-results' },
    line(h('h3', null, t('Результаты', 'Results')), note(t('Обновление каждые 20 секунд', 'Refreshes every 20 seconds'))),
    !policy.enabled ? note(t('Проверки выключены', 'Checks disabled'))
      : h('div', { className: 'pr-stack' },
        !failed && blocked && alert(line(label(state.reason), note(t('Пауза до ', 'Paused until '), fmt(state.blocked_until)))),
        h('div', { className: 'pr-results-grid' }, policy.targets.map(result))));
}

module.exports = { parseSelection, ProbeSettings, ProbeEditor };
