'use strict';
const { pollVisible } = require('./poll.cjs');
const endpoint = '/api/v1/notifications/telegram';
const sources = ['health', 'abuse', 'latencylab', 'iwtsy'];
const switches = ['enabled', ...sources];
const chatPattern = /^-?[1-9][0-9]{0,15}$/;
const tokenPattern = /^[1-9][0-9]{0,18}:[a-zA-Z0-9_-]{1,128}$/;
const botName = v => typeof v === 'string' && /^[a-zA-Z0-9_]{1,64}$/.test(v);
const time = v => typeof v === 'string' && Date.parse(v) > 0 ? Date.parse(v) : 0;
const validChat = chat => typeof chat === 'string' && chatPattern.test(chat);
const validTopic = topic => topic === '' || (typeof topic === 'string' && /^[1-9][0-9]{0,9}$/.test(topic) && Number(topic) <= 2147483647);
const duplicate = (list, i) => list.some((other, j) => i !== j && list[i].chat === other.chat && list[i].topic === other.topic);
function validChats(list) {
  return Array.isArray(list) && list.length <= 5 && list.every(r => validChat(r?.chat) && validTopic(r.topic)) &&
    list.every((_, i) => !duplicate(list, i));
}
function sameSettings(view, edit) {
  return switches.every(k => view.routes[k] === edit.routes[k]) &&
    view.recipients.length === edit.recipients.length &&
    view.recipients.every((r, i) => r.chat === edit.recipients[i].chat && r.topic === edit.recipients[i].topic);
}
const flags = (obj, keys) => keys.every(k => typeof obj?.[k] === 'boolean');
const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k]]));
const results = ['ok', 'invalid_token', 'chat_rejected', 'rate_limit', 'transport', 'unavailable'];

// Keep only the public fields of this project and permission level. Watch
// reports its own bot revision independently from the combined settings revision.
function snapshot(data, project) {
  if (flags(data, ['installed', 'scoped', 'key_ready'])) {
    if (!data.installed) return { unavailable: 'install' };
    if (!data.scoped) return { unavailable: 'scope' };
    if (!data.key_ready) return { unavailable: 'key' };
  }
  if (!data || !project || data.project !== project || typeof data.revision !== 'string' || !data.revision.trim() ||
      !flags(data, ['can_manage', 'configured']) || !flags(data.routes, switches) || !flags(data.sources, sources) ||
      !Number.isInteger(data.count) || data.count < 0 || data.count > 5) return null;
  const w = data.watch;
  const out = {
    project, revision: data.revision, can_manage: data.can_manage, configured: data.configured,
    count: data.count, verified: time(data.verified), routes: pick(data.routes, switches), sources: pick(data.sources, sources),
    watch: {
      at: time(w?.at), fresh: w?.fresh === true, applied: w?.applied === true,
      state: ['configured', 'retry', 'missing', 'disabled'].includes(w?.state) ? w.state : 'unknown',
      abuse: w?.abuse === true, probes: w?.probes === true,
    },
  };
  if (!data.can_manage) return out;
  if (!validChats(data.recipients) || data.count !== data.recipients.length || !Array.isArray(data.attempts)) return null;
  out.username = data.configured && botName(data.username) ? data.username : '';
  out.recipients = data.recipients.map(({ chat, topic }) => ({ chat, topic }));
  out.attempts = data.attempts.slice(0, 20).map(a => ({
    at: time(a?.at),
    recipient: Number.isInteger(a?.recipient) && a.recipient > 0 && a.recipient <= data.count ? a.recipient : null,
    test: typeof a?.test === 'boolean' ? a.test : null,
    result: results.includes(a?.result) ? a.result : 'unknown',
  }));
  return out;
}

function watchState(view, now, stale) {
  if (stale) return 'unconfirmed';
  if (!view.configured) return 'disconnected';
  if (!view.routes.enabled) return 'off';
  if (!view.count) return 'empty';
  if (!view.sources.health) return 'paused';
  const w = view.watch;
  if (!w.at) return 'missing';
  if (!w.fresh || now - w.at >= 120000 || w.at - now >= 60000) return 'stale';
  if (!w.applied) return 'pending';
  if (w.state === 'retry') return 'retry';
  return w.state === 'configured' ? 'ready' : 'unconfirmed';
}
function sourceState(view, key, state) {
  if (!view.routes[key]) return 'disabled';
  if (!view.sources[key]) return 'paused';
  if (state !== 'ready') return state;
  if (key === 'abuse' && !view.watch.abuse || ['latencylab', 'iwtsy'].includes(key) && !view.watch.probes) return 'adapter';
  return 'ready';
}

function TelegramForm({ Modal, React, Button, Input, Field, StatusLabel, api, project, lang, canViewNodes, canViewAbuse }) {
  const h = React.createElement;
  const ru = (lang || document.documentElement.lang || navigator.language).toLowerCase().startsWith('ru');
  const t = (r, e) => ru ? r : e;
  const [view, setView] = React.useState(null);
  const [edit, setEdit] = React.useState(null);
  const [removal, setRemoval] = React.useState(null);
  const [busy, lock] = React.useState('');
  const [reading, loading] = React.useState(false);
  const [failure, fail] = React.useState('');
  const [message, report] = React.useState(null);
  const [clock, tick] = React.useState(() => performance.now());
  const [cooldown, wait] = React.useState(0);
  // A typed credential lives in the password control, never in the settings,
  // comparison, feedback, or a controlled value attribute.
  const input = React.useRef(null);
  const [tokenState, setTokenState] = React.useState('empty');
  const request = React.useRef({ id: 0 });
  const control = request.current;
  const clearToken = (replacement = 'empty') => {
    if (input.current) input.current.value = '';
    setTokenState(replacement);
  };
  function reset() {
    setEdit(null);
    clearToken();
    setRemoval(null);
    report(null);
  }
  function hide(reason) {
    control.id++;
    control.view = null;
    control.clock = null;
    control.denied = reason === 'denied';
    control.reading = false;
    loading(false);
    reset();
    setView(null);
    fail(reason);
  }
  function accept(next, data, started) {
    const previous = control.view;
    const sample = time(data.now);
    // A cached manager snapshot must not undo a more recent restriction.
    // Older Core releases without a server timestamp still use request order.
    if (next.can_manage && control.lastNow && (sample < control.lastNow ||
        (!previous?.can_manage && sample === control.lastNow))) return false;
    control.lastNow = Math.max(control.lastNow || 0, sample);
    if (next.unavailable || !next.can_manage) reset();
    else if (previous?.revision && previous.revision !== next.revision) {
      clearToken();
      setRemoval(null);
      report(null);
    }
    const received = performance.now();
    // Older Core releases only supply watch.at. In that case use the device
    // clock for the initial estimate. Replaying a report cannot extend its age.
    if (!control.clock || sample > control.clock.sample) {
      control.clock = { sample, received, server: sample ? sample + (received - started) : Date.now() };
    }
    control.view = next;
    control.denied = false;
    tick(received);
    setView(next);
    fail('');
    return true;
  }
  async function refresh(manual = false) {
    if (control.writing || control.reading || (control.denied && !manual)) return;
    control.reading = true;
    const id = ++control.id;
    const session = control.session;
    const start = performance.now();
    loading(true);
    try {
      const data = await api.get(endpoint, { timeout: 15000 });
      if (session !== control.session) return;
      if (id !== control.id) {
        // A verification, test or save may supersede this poll's settings,
        // but never its access revocation in the current workspace.
        if (control.denied || (data?.can_manage !== false && data?.scoped !== false &&
            data?.installed !== false && data?.key_ready !== false)) return;
        control.id++;
        control.reading = false;
        loading(false);
      }
      if (data?.project && data.project !== project) return hide('denied');
      const next = snapshot(data, project);
      if (!next) return hide('error');
      accept(next, data, start);
    } catch (e) {
      if (session !== control.session) return;
      if ([401, 403].includes(e?.status ?? e?.statusCode)) hide('denied');
      else if (id === control.id) {
        setRemoval(null);
        fail('error');
      }
    } finally {
      if (id === control.id) {
        control.reading = false;
        loading(false);
      }
    }
  }
  React.useEffect(() => {
    control.session = {};
    const stop = pollVisible(() => refresh(), 20000);
    return () => {
      stop();
      control.session = null;
      control.id++;
      control.reading = false;
    };
  }, [api, project]);
  const serverNow = control.clock ? control.clock.server + Math.max(0, clock - control.clock.received) : 0;
  React.useEffect(() => {
    const update = () => tick(performance.now());
    const remaining = [cooldown - clock, (view?.watch?.at || 0) + 120000 - serverNow].filter(ms => ms > 0);
    const timer = remaining.length && view?.watch ? setTimeout(update, Math.min(20000, ...remaining)) : undefined;
    document.addEventListener('visibilitychange', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [view, clock, cooldown, serverNow]);

  const button = (label, action, disabled = false, variant = 'outline', props) => h(Button, {
    type: 'button', variant, onClick: action, disabled: !!busy || !!disabled, ...props,
  }, label);
  const updateView = () => button(t('Обновить', 'Refresh'), () => refresh(true), reading);
  const note = text => h('p', { className: 'tg-note' }, text);
  const tag = (tone, label) => h(StatusLabel, { tone }, label);
  const when = date => date ? h('time', { dateTime: new Date(date).toISOString() },
    new Date(date).toLocaleString(ru ? 'ru-RU' : 'en-GB', { dateStyle: 'short', timeStyle: 'medium' })) : '—';
  if (!view || view.unavailable || view.project !== project) {
    const code = failure || view?.unavailable || 'loading';
    const explanation = {
      install: t('Обновите Watch и установите схему Telegram.', 'Update Watch and install the Telegram schema.'),
      scope: t('Watch обслуживает другой проект.', 'Watch monitors a different project.'),
      key: t('Службе Core недоступен ключ Telegram.', 'The Telegram key is unavailable to Core.'),
      error: t('Не удалось загрузить настройки Telegram.', 'Could not load Telegram settings.'),
      denied: t('Нет доступа к настройкам Telegram.', 'Telegram settings access denied.'),
      loading: t('Загружаем настройки Telegram…', 'Loading Telegram settings…'),
    };
    return h('div', { className: 'tg-form', 'data-telegram': view?.unavailable ? 'unavailable' : code },
      h('div', { className: 'tg-card tg-line', role: failure ? 'alert' : 'status' },
        h('p', null, explanation[code]), code !== 'loading' && updateView()));
  }

  const base = { project, revision: view.revision, recipients: view.recipients || [], routes: view.routes };
  const draft = edit || base;
  const { recipients, routes } = draft;
  const dirty = !!edit;
  const conflict = dirty && draft.revision !== view.revision;
  const disabled = !!busy || !view.can_manage || !!failure || conflict;
  const valid = validChats(recipients);
  const hasToken = tokenState === 'valid' || (tokenState === 'empty' && view.configured);
  const complete = valid && !['invalid', 'again'].includes(tokenState) && (!routes.enabled || (hasToken && recipients.length > 0));
  const canTest = !dirty && view.configured && clock >= cooldown;
  function change(part, secret = tokenState) {
    if (disabled || control.writing) return;
    const next = { ...draft, ...part };
    setEdit(secret !== 'empty' || !sameSettings(view, next) ? next : null);
    report(null);
  }
  const labels = {
    ok: t('Доставлено', 'Delivered'),
    rate_limit: t('Слишком частые запросы. Подождите и повторите.', 'Too many requests. Wait and try again.'),
    invalid_token: t('Telegram отклонил токен. Проверьте его в BotFather.', 'Telegram rejected the token. Check BotFather.'),
    chat_rejected: t('Проверьте чат, тему и доступ бота. Для личного чата отправьте /start.', 'Check the chat, topic and permissions. Send /start in a private chat.'),
    transport: t('Не удалось связаться с Telegram.', 'Could not reach Telegram.'),
    unavailable: t('Telegram не подтвердил запрос.', 'Telegram did not confirm the request.'),
    unknown: t('Нет подтверждения', 'Unconfirmed'),
  };

  async function act(action, index) {
    if (disabled || control.writing || control.view !== view) return;
    if (action === 'test' && (!canTest || !recipients[index])) return;
    if (action === 'verify' && (!valid || !hasToken)) return;
    if (action === 'save' && (!dirty || !complete)) return;
    if (action === 'remove' && (dirty || !view.configured || removal?.revision !== view.revision || removal.project !== project)) return;
    const token = (input.current?.value || '').trim();
    if (action !== 'remove' && action !== 'test' && (tokenState === 'valid' ? !tokenPattern.test(token) : !!token)) {
      report({ action: 'verify', bad: true, text: t('Проверьте поле токена и введите его заново.',
        'Check the token field and enter the token again.') });
      return;
    }
    const id = ++control.id;
    const start = performance.now();
    const common = { project, revision: view.revision };
    const options = { timeout: 25000 };
    const writing = action === 'save' || action === 'remove';
    let check = false;
    control.writing = true;
    control.reading = false;
    loading(false);
    lock(action);
    setRemoval(null);
    report(null);
    try {
      if (action === 'test') {
        const response = await api.post(endpoint + '/test', { ...common, index }, options);
        if (id !== control.id) return;
        if (response?.ok !== true) throw Error();
        report({ action, index, text: t('Тест доставлен получателю №', 'Test delivered to recipient #') + (index + 1) });
        check = true;
      } else if (action === 'verify') {
        const response = await api.post(endpoint + '/verify', { ...common, recipients, token }, options);
        if (id !== control.id) return;
        if (!botName(response?.username)) throw Error();
        report({ action, text: '@' + response.username + t(' · доступ подтверждён без отправки сообщений.', ' · access verified without sending messages.') });
      } else {
        const payload = action === 'remove'
          ? { ...common, remove: true, recipients: [], routes: { ...view.routes, enabled: false } }
          : { ...common, routes, recipients, token };
        const response = await api.patch(endpoint, payload, options);
        if (id !== control.id) return;
        if (response?.project && response.project !== project) return hide('denied');
        const next = snapshot(response, project);
        if (next && !next.can_manage) return accept(next, response, start);
        if (!next || next.revision === view.revision || !sameSettings(next, payload) ||
            next.configured !== (action !== 'remove' && hasToken)) throw Error();
        if (!accept(next, response, start)) throw Error();
        reset();
        report({ action, text: action === 'remove' ? t('Бот отключён. Токен и получатели удалены.', 'Disconnected. Token and recipients removed.')
          : t('Настройки сохранены. Watch применит их при следующем цикле.', 'Saved. Watch will apply these settings on its next cycle.') });
      }
    } catch (e) {
      if (id !== control.id) return;
      const status = e?.status ?? e?.statusCode;
      if ([401, 403].includes(status)) return hide('denied');
      const code = [e?.code, e?.message].find(v => results.includes(v) && v !== 'ok');
      const uncertain = !status || status >= 500 || status === 408 || status < 300;
      if (status === 409 || (uncertain && writing)) {
        fail('check');
        if (token) clearToken('again');
        check = true;
      }
      if (action === 'test') check = true;
      let text = t('Действие не выполнено. Проверьте настройки.', 'Could not complete the action. Check the settings.');
      if (status === 409) text = t('Настройки изменились. Сверяем версию на сервере.', 'Settings changed. Checking the server version.');
      else if (uncertain && writing) text = t('Сохранение не подтверждено. Сверьте настройки перед повтором.',
        'Save unconfirmed. Verify the current settings before retrying.');
      else if (uncertain && action === 'test') text = t('Доставка теста не подтверждена. Проверьте чат и журнал перед повтором.',
        'Delivery unconfirmed. Check the chat and log before sending another test.');
      else if (code) text = labels[code];
      report({ action, index, bad: true, text });
    } finally {
      control.writing = false;
      lock('');
      if (id === control.id && action === 'test') {
        const now = performance.now();
        tick(now);
        wait(now + 10000);
      }
      if (check && id === control.id) void refresh(true);
    }
  }

  const states = {
    disconnected: ['idle', t('Бот не подключён', 'No bot connected')],
    off: ['idle', t('Доставка выключена', 'Delivery off')],
    empty: ['warn', t('Нет получателей', 'No recipients')],
    paused: ['idle', t('Проверки выключены', 'Checks disabled')],
    missing: ['idle', t('Нет отчёта Watch', 'No Watch report')],
    stale: ['warn', t('Отчёт Watch устарел', 'Stale Watch report')],
    pending: ['muted', t('Ожидаем Watch', 'Waiting for Watch')],
    retry: ['warn', t('Ошибка доставки', 'Delivery failed')],
    unconfirmed: ['warn', t('Нет подтверждения', 'Unconfirmed')],
    ready: ['ok', t('Готово к отправке', 'Ready to send')],
    disabled: ['idle', t('Без подписки', 'Not subscribed')],
    adapter: ['warn', t('Источник не готов', 'Source not ready')],
    partial: ['warn', t('Не все источники готовы', 'Some sources unavailable')],
    none: ['idle', t('Нет подписок', 'No subscriptions')],
  };
  const state = watchState(view, serverNow, failure);
  const subscribed = sources.filter(k => view.routes[k]);
  const ready = subscribed.filter(k => sourceState(view, k, state) === 'ready');
  const summary = state !== 'ready' ? state : !subscribed.length ? 'none' : ready.length < subscribed.length ? 'partial' : 'ready';
  const hints = {
    disconnected: t('Для подключения укажите токен и сохраните настройки.', 'Enter a token and save the settings to connect.'),
    off: t('Автоматические сообщения отключены. Проверки продолжаются.', 'Automatic delivery is off. Checks continue.'),
    empty: t('Добавьте чат или отключите доставку.', 'Add a chat or turn delivery off.'),
    paused: t('Планировщик Health остановлен. Watch не отправляет уведомления.', 'Health scheduling is paused. Watch cannot send notifications.'),
    missing: t('Проверьте службу Watch в этом проекте.', 'Check the Watch service in this project.'),
    stale: t('Обновите статус и проверьте связь с Watch.', 'Refresh the status and check the Watch connection.'),
    pending: t('Watch ещё не подтвердил новую версию настроек бота.', 'Watch has not confirmed the new bot settings yet.'),
    retry: t('Watch повторит отправку. Проверьте журнал доставки.', 'Watch will retry. Review the delivery log.'),
    unconfirmed: t('Проверьте подключение бота и состояние Watch.', 'Check the bot connection and Watch status.'),
    ready: t('Готовность подтверждена Watch. Доставку в конкретную тему проверяет тест.',
      'Watch confirmed readiness. Use a test to check delivery to a specific topic.'),
    partial: t('Проверьте состояние каждой подписки и расписание её источника.', 'Review each subscription and its source schedule.'),
    none: t('Выберите события для доставки.', 'Choose which events to send.'),
  };
  const fact = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  const feedback = message && h('p', { className: 'tg-feedback', role: message.bad ? 'alert' : 'status' }, message.text);
  const link = (href, label) => h('a', { href, target: '_blank', rel: 'noreferrer' }, label, ' ↗');
  const card = (key, title, ...parts) => h('section', { className: 'tg-card', 'data-group': key }, h('h3', null, title), ...parts);
  function toggle(key, label, hint) {
    return h('div', { className: 'tg-switch-row' },
      h('div', null, h('strong', null, label), note(hint)),
      h('button', {
        type: 'button', role: 'switch', className: 'tg-switch', 'aria-checked': routes[key],
        'aria-label': label, disabled, onClick: () => change({ routes: { ...routes, [key]: !routes[key] } }),
      }));
  }
  const main = h('section', { className: 'tg-card tg-summary', 'data-state': summary },
    h('header', { className: 'tg-line' },
      h('div', { className: 'tg-tools' },
        h('h3', null, view.username ? '@' + view.username : t('Бот уведомлений', 'Notification bot')),
        tag(...states[summary])), updateView()),
    h('p', null, hints[summary]),
    h('dl', { className: 'tg-facts' },
      fact(t('Получатели', 'Recipients'), view.count + ' / 5'),
      fact(t('Готовые подписки', 'Ready subscriptions'), ready.length + ' / ' + subscribed.length),
      fact(t('Отчёт Watch', 'Watch report'), when(view.watch.at)),
      fact(t('Проверка бота', 'Bot verification'), when(view.verified))),
    dirty && note(t('Сводка и статусы подписок отражают сохранённую версию.', 'Summary and subscription status reflect saved settings.')),
    !view.can_manage && note(t('Только просмотр. Токен, чаты и журнал доступны для управления только с глобальными правами на настройки.',
      'Read only. Global settings permissions are required to manage the bot, recipients and log.')));

  const connection = card('connection', t('Подключение', 'Connection'),
    toggle('enabled', t('Отправлять уведомления', 'Send notifications'),
      t('Общий переключатель Watch для всех источников. Расписания не меняются.', 'Master Watch switch for all sources. Schedules remain unchanged.')),
    view.can_manage && h('div', { className: 'tg-token' },
      h(Field, { label: t('Токен бота', 'Bot token'), error: tokenState === 'invalid'
        ? t('Проверьте формат токена BotFather.', 'Check the BotFather token format.')
        : tokenState === 'again' ? t('Введите токен повторно или сбросьте черновик.', 'Enter the token again or reset the draft.') : undefined },
        h(Input, {
          ref: input, type: 'password', autoComplete: 'new-password', spellCheck: false, autoCapitalize: 'none',
          'aria-label': t('Токен бота', 'Bot token'), disabled, invalid: ['invalid', 'again'].includes(tokenState),
          placeholder: view.configured ? t('Введите новый для замены', 'Enter a new token to replace') : t('Токен из BotFather', 'Token from BotFather'),
          onChange: e => {
            const v = e.target.value.trim();
            const next = !v ? 'empty' : tokenPattern.test(v) ? 'valid' : 'invalid';
            setTokenState(next);
            change({}, next);
          },
        })),
      h('div', { className: 'tg-line' },
        note(t('Сохранённый токен зашифрован и не отображается.', 'Saved tokens are encrypted and never displayed.')),
        link('https://t.me/BotFather', 'BotFather'))),
    view.can_manage && h('div', { className: 'tg-tools' },
      button(busy === 'verify' ? t('Проверяем…', 'Checking…') : t('Проверить подключение', 'Check connection'),
        () => act('verify'), disabled || !valid || !hasToken),
      view.configured && button(t('Отключить бота', 'Disconnect bot'),
        () => setRemoval({ project, revision: view.revision }), disabled || dirty)),
    ['verify', 'remove'].includes(message?.action) && feedback,
    view.can_manage && note(t('Проверка подтверждает токен и доступ к чатам без отправки сообщений. Тему проверяет только тест.',
      'Verification checks the token and chat access silently. Only a test checks a topic.')));

  const source = (key, label, hint, tab, canOpen = true) => {
    const saved = sourceState(view, key, state);
    return h('div', { className: 'tg-source', 'data-source': key, 'data-state': saved },
      toggle(key, label, hint),
      h('div', { className: 'tg-line' },
        tag(...states[saved]),
        canOpen && link('/new/settings?tab=' + tab + (tab === 'probes' ? '&provider=' + key : ''),
          t('Настройки ', 'Settings for ') + label)),
      routes[key] !== view.routes[key] && note(t('Изменение не сохранено', 'Change not saved')));
  };
  const subscriptions = card('sources', t('Подписки на события', 'Event subscriptions'),
    note(t('Меняется только доставка. Проверки запускаются по расписаниям источников.',
      'Subscriptions only change delivery. Checks run on each source’s schedule.')),
    source('health', 'Health', t('Связь с агентами, службы, входы, зависшие задачи и восстановление.',
      'Agent connectivity, services, listeners, overdue tasks and recovery.'), 'health'),
    source('abuse', 'Anti-abuse', t('Инциденты по порогам нагрузки и соединений.', 'Load and connection incidents.'), 'antiabuse', canViewAbuse === true),
    source('latencylab', 'LatencyLab', t('Два сбоя подряд у операторов с белыми списками и восстановление.',
      'Two consecutive carrier failures and recovery.'), 'probes', canViewNodes === true),
    source('iwtsy', 'IWTSY', t('Замер ниже 80% или закрытый порт, затем изменения от 10 п. п., переход через 0% и восстановление до 80%.',
      'A check below 80% or a closed port, then changes of 10 percentage points, transitions to or from 0% and recovery to 80%.'), 'probes', canViewNodes === true));

  function recipient(r, i) {
    const number = i + 1;
    const duplicatePair = duplicate(recipients, i);
    function field(key, label, placeholder) {
      const topic = key === 'topic';
      const invalid = topic ? !validTopic(r.topic) : !validChat(r.chat);
      const error = invalid ? topic
        ? t('Номер от 1 до 2147483647 или пустое поле.', 'Enter 1 to 2147483647 or leave blank.')
        : t('Нужен числовой ID, до 16 цифр.', 'Enter a numeric ID of up to 16 digits.') : undefined;
      const name = label + ' №' + number;
      return h(Field, { label: name, error }, h(Input, {
        'aria-label': name, value: r[key], disabled, invalid: invalid || duplicatePair,
        autoComplete: 'off', spellCheck: false, inputMode: topic ? 'numeric' : 'text', placeholder,
        onChange: e => {
          const value = e.target.value.trim();
          if (!/^-?[0-9]*$/.test(value)) {
            report({ action: 'recipient', index: i, bad: true, text: t('ID должен быть числом.', 'IDs must be numeric.') });
            return;
          }
          change({ recipients: recipients.map((old, j) => i === j ? { ...old, [key]: value } : old) });
        },
      }));
    }
    return h('div', { key: i, className: 'tg-chat', 'data-recipient': number },
      h('div', { className: 'tg-pair' },
        field('chat', t('ID чата', 'Chat ID'), '-100…'),
        field('topic', t('ID темы', 'Topic ID'), t('Необязательно', 'Optional'))),
      duplicatePair && h('p', { className: 'tg-warning', role: 'alert' },
        t('Такой чат с этой темой уже есть.', 'Duplicate chat and topic.')),
      h('div', { className: 'tg-tools' },
        button(t('Отправить тест', 'Send test'),
          () => act('test', i), disabled || !canTest),
        button(t('Убрать', 'Remove'),
          () => change({ recipients: recipients.filter((_, j) => j !== i) }), disabled, 'ghost')),
      message?.index === i && feedback);
  }
  const addresses = view.can_manage && card('recipients', t('Получатели', 'Recipients'),
    note(t('До пяти пар чата и темы. В личном чате отправьте боту /start. У группы ID начинается с минуса.',
      'Up to five chat and topic pairs. Send /start in a private chat. Group IDs start with a minus.')),
    recipients.length ? recipients.map(recipient) : note(t('Получателей пока нет.', 'No recipients yet.')),
    h('div', { className: 'tg-line' },
      button(t('Добавить чат', 'Add chat'), () => change({ recipients: [...recipients, { chat: '', topic: '' }] }),
        disabled || recipients.length >= 5), tag('idle', recipients.length + ' / 5')),
    recipients.length > 0 && note(clock < cooldown
      ? t('Между тестами нужно подождать 10 секунд.', 'Wait 10 seconds between tests.')
      : dirty ? t('Для теста сначала сохраните изменения.', 'Save changes before sending a test.')
        : t('Тест отправляет сообщение в сохранённый чат даже при выключенной доставке.',
          'A test sends a message to the saved chat even when automatic delivery is off.')));
  const warning = failure && h('p', { className: 'tg-warning', role: 'alert' }, failure === 'check'
    ? t('Дождитесь загрузки текущих настроек.', 'Wait for the current settings to load.')
    : t('Не удалось обновить настройки. Изменения заблокированы до сверки с Core.',
      'Could not refresh settings. Editing is paused until the next successful read.'));
  const save = view.can_manage && h('div', { className: 'tg-card tg-save' },
    message?.action === 'save' && feedback,
    conflict && h('p', { className: 'tg-warning', role: 'alert' }, t(
      'Сохранённая версия изменилась. Введённый токен очищен. Проверьте черновик и сбросьте его, чтобы увидеть актуальные данные.',
      'Saved settings changed. The typed token has been cleared. Review and reset the draft to see the current settings.')),
    !conflict && !complete && h('p', { className: 'tg-warning', role: 'alert' }, !valid
      ? t('Проверьте получателей.', 'Check the recipients.')
      : t('Для включения нужны корректный токен и хотя бы один получатель.',
        'Enable delivery with a valid token and at least one recipient.')),
    h('div', { className: 'tg-line' },
      note(dirty ? t('Есть несохранённые изменения', 'Unsaved changes') : t('Изменений нет', 'No edits')),
      h('div', { className: 'tg-tools' },
        dirty && button(t('Сбросить', 'Reset'), reset),
        button(busy === 'save' ? t('Сохраняем…', 'Saving…') : t('Сохранить', 'Save'),
          () => act('save'), disabled || !dirty || !complete, 'primary'))));
  const history = view.can_manage && h('section', { className: 'tg-card tg-history' },
    h('header', { className: 'tg-line' },
      h('h3', null, t('Журнал доставки', 'Delivery history')), tag('idle', view.attempts.length)),
    note(t('До 20 последних попыток за 30 дней для сохранённой версии. Текст сообщений в журнал не попадает.',
      'Up to 20 attempts in 30 days for the saved version. Message bodies are not recorded.')),
    !view.attempts.length && note(t('Отправок пока нет.', 'No deliveries yet.')),
    view.attempts.map((a, i) => h('div', { key: i, className: 'tg-attempt', 'data-result': a.result },
      h('div', { className: 'tg-line' },
        h('strong', null, a.test === null ? '—' : a.test ? t('Тест', 'Test') : 'Watch', ' · ',
          t('Получатель №', 'Recipient #'), a.recipient ?? '—'),
        when(a.at)),
      tag(a.result === 'ok' ? 'ok' : 'warn', labels[a.result]))));
  const modal = removal && view.can_manage && h(Modal, {
    open: true, size: 'sm', title: t('Отключить бота', 'Disconnect bot'), onClose: () => setRemoval(null),
    footer: h('div', { className: 'tg-confirm' },
      button(t('Отмена', 'Cancel'), () => setRemoval(null)),
      button(t('Отключить', 'Disconnect'), () => act('remove'), disabled || dirty || removal.revision !== view.revision, 'danger')),
  }, t('Уведомления остановятся. Сохранённый токен и все получатели будут удалены.',
    'Notifications will stop. The saved token and all recipients will be deleted.'));
  const mode = failure ? 'stale' : conflict ? 'conflict' : !view.can_manage ? 'readonly' : busy ? 'busy' : dirty ? 'draft' : 'ready';
  return h('div', { className: 'tg-form', 'data-telegram': mode },
    modal, warning, main,
    h('div', { className: 'tg-layout' },
      h('div', { className: 'tg-stack' }, connection, addresses),
      subscriptions),
    save, history);
}
module.exports = { validChats, TelegramForm };
