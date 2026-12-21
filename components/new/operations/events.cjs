'use strict';

const text = value => typeof value === 'string' ? value.trim() : '';
const normalize = value => value.toLowerCase().replaceAll('ё', 'е');
const label = (labels, key) => Object.hasOwn(labels, key) ? labels[key] : key;
const numeric = value => (Number.isFinite(value) && value >= 0) || /^\d+(?:\.\d+)?$/.test(text(value)) && Number.isFinite(Number(value));
const formats = {
  ru: new Intl.NumberFormat('ru-RU', { maximumSignificantDigits: 10 }),
  en: new Intl.NumberFormat('en-GB', { maximumSignificantDigits: 10 }),
};
const incidentID = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const validTime = value => typeof value === 'string' && Date.parse(value) > 0;

// Keep only the fields used for this read-only view. Older versions of Core
// return the incident directly, including unrelated action and note histories.
function relatedCase(data, project, id) {
  const compact = data != null && Object.hasOwn(data, 'item');
  if ((compact || data?.project != null) && data.project !== project) return null;
  const entry = compact ? data.item : data;
  if ((!entry || entry.id !== id) || (entry.project != null && entry.project !== project) ||
      (entry.project_id != null && entry.project_id !== project) ||
      !['open', 'resolved', 'false_positive'].includes(entry.status)) return null;
  const result = {};
  for (const key of ['id', 'status', 'detected_by', 'trigger_type', 'title', 'node_name', 'node_id', 'opened_at',
    'closed_by', 'closed_reason', 'resolved_at']) result[key] = text(entry[key]);
  // Incident evidence may be retained for less time than the decision.
  for (const key of ['value','threshold']) {
    const reading = entry.evidence?.[key];
    if (numeric(reading)) result[key] = Number(reading);
  }
  return result;
}

function LinkedIncident({ React, api, project, id, group, onDenied, ui, renderCase }) {
  const { h, t, btn } = ui;
  const [detail, show] = React.useState({ state: 'loading' });
  const pending = React.useRef(null);
  async function read() {
    if (pending.current) return;
    const token = {};
    pending.current = token;
    show(old => old.item ? { state:'updating', item:old.item } : {state:'loading'});
    try {
      const data = await api.get('/api/v1/abuse/incidents/' + encodeURIComponent(id) + '?view=items', {timeout: 20000});
      if (pending.current !== token) return;
      const item = relatedCase(data, project, id);
      show(item ? { state:'ready', item } : {state:'error'});
    } catch (error) {
      if (pending.current !== token) return;
      const denied = [401, 403].includes(error?.status);
      show({state: denied ? 'denied' : error?.status === 404 ? 'missing' : 'error'});
      if (denied) onDenied?.();
    } finally {
      if (pending.current === token) pending.current = null;
    }
  }
  // Only the visible, expanded signal polls, in step with its list. Do not
  // replace an unanswered permission check with a second request.
  React.useEffect(() => () => { pending.current = null; }, [project, id]);
  React.useEffect(() => { read(); }, [project, id, group]);
  const waiting = ['loading','updating'].includes(detail.state);
  const message = {
    loading: t('Загрузка инцидента…', 'Loading incident…'),
    updating: t('Обновляем решение. Ниже предыдущие данные.', 'Checking for a decision. Previous data shown below.'),
    denied: t('Доступ к инциденту закрыт.', 'Incident access denied.'),
    missing: t('Инцидент недоступен в этом проекте.', 'Incident unavailable in this project.'),
    error: t('Не удалось получить инцидент. Повторите запрос.', 'Could not load the incident. Try again.'),
  }[detail.state];
  return h('section', { className:'se-linked', 'data-state':detail.state, 'aria-busy':waiting,
    'aria-label':t('Связанный инцидент','Linked incident') },
    message && h('p', { role:waiting ? 'status':'alert' }, message),
    detail.item && renderCase(detail.item),
    detail.state !== 'denied' && h('div', {className:'se-actions'},
      btn(t('Обновить инцидент', 'Refresh incident'), read, waiting)));
}

// Core returns a limited page. Never turn a malformed or incomplete response into an empty log.
function validPage(group) {
  if (!Array.isArray(group?.items) || !Number.isSafeInteger(group.total) ||
      group.total < group.items.length || (group.total > 0 && !group.items.length)) return false;
  const ids = new Set();
  for (const item of group.items) {
    if (!text(item?.id) && !Number.isSafeInteger(item?.id)) return false;
    if (item.project_id && group.project && item.project_id !== group.project) return false;
    const id = String(item.id);
    if (ids.has(id)) return false;
    ids.add(id);
  }
  return true;
}

function SecurityEvents({ React, group, signal, busy, onClose, reload, ui, api, project, onDenied }) {
  const { h, t, btn, time } = ui;
  const [query, search] = React.useState('');
  const [status, filter] = React.useState('');
  const [important, prioritize] = React.useState(false);
  const [drafts, setDrafts] = React.useState(() => new Map());
  const [opened, open] = React.useState(null);
  const writing = React.useRef(false);
  const focus = React.useRef(null);
  const loaded = validPage(group) && (!project || group.project == null || group.project === project) &&
    (!project || group.items.every(i => i.project_id == null || i.project_id === project));
  const partial = loaded && group.items.length < group.total;
  const manage = !signal && loaded && group.can_manage === true;
  const kind = signal ? 'signals' : 'incidents';
  const heading = signal ? t('Сигналы', 'Signals') : t('Инциденты', 'Incidents');
  React.useEffect(() => {
    if (opened && (!signal || opened.project !== project || !loaded ||
      !group.items.some(i => i.id === opened.signal && i.incident_id === opened.incident))) open(null);
  }, [group, signal, project, loaded, opened]);

  // An absent case on a partial page may simply have moved beyond the first 100.
  React.useEffect(() => {
    // Explicit loss of write permission wins even if the page itself is malformed.
    if (!loaded && group?.can_manage !== false) return;
    setDrafts(old => {
      if (!old.size) return old;
      if (!manage) return new Map();
      const current = new Map(group.items.map(i => [i.id, i.status]));
      const keep = new Map([...old].filter(([id]) => current.has(id) ? current.get(id) === 'open' : partial));
      return keep.size === old.size ? old : keep;
    });
  }, [group, loaded, manage, partial]);

  const message = (state, body, action) => h('div', {
    className: 'se-message', 'data-state': state, role: state === 'error' ? 'alert' : 'status',
  }, h('span', null, body), action);
  const root = (...children) => h('section', { className: 'se-root', 'data-kind': kind, 'aria-label': heading }, ...children);
  if (group?.denied) return root(message('error', t('Доступ к событиям проекта закрыт.', 'Project event access denied.'),
    btn(t('Повторить', 'Retry'), () => reload(), busy)));
  if (!loaded) return root(group === undefined
    ? message('loading', t('Загрузка событий…', 'Loading events…'))
    : message('error', t('Не удалось загрузить события.', 'Could not load events.'), btn(t('Повторить', 'Retry'), () => reload(), busy)));

  const decisions = {
    open: t('Открыт', 'Open'), resolved: t('Решён', 'Resolved'),
    false_positive: t('Ложное срабатывание', 'False positive'),
  };
  const severity = {
    low: t('Низкая', 'Low'), medium: t('Средняя', 'Medium'),
    high: t('Высокая', 'High'), critical: t('Критическая', 'Critical'),
  };
  const types = {
    bandwidth_spike: t('Пик скорости', 'Peak bandwidth'),
    bandwidth_sustained: t('Средняя скорость за 5 минут', '5-minute average bandwidth'),
    udp_fanout: t('Назначения UDP', 'UDP destinations'),
    connection_count: t('Соединения TCP и UDP', 'TCP and UDP connections'),
    destination_ports: t('Порты назначения', 'Destination ports'),
    smtp_count: t('Соединения SMTP', 'SMTP connections'),
    manual: t('Вручную', 'Manual'),
  };
  const placeholder = signal
    ? t('Нода, сигнал или ID', 'Node, signal or ID')
    : t('Нода, логин или причина', 'Node, user or reason');
  const number = formats[t('ru', 'en')];
  const reading = (type, value) => {
    if (!numeric(value)) return '—';
    const unit = type === 'bandwidth_spike' || type === 'bandwidth_sustained' ? t(' Мбит/с', ' Mbps') : '';
    return number.format(Number(value)) + unit;
  };
  const needle = normalize(query.trim());
  const high = item => ['high', 'critical'].includes(item.severity);
  const urgent = group.items.filter(high).length;
  const openCount = group.items.filter(item => item.status === 'open' && !(manage && drafts.get(item.id)?.sent)).length;

  function edit(id, draft, previous) {
    setDrafts(old => {
      if (previous && old.get(id) !== previous) return old;
      const next = new Map(old);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  }

  async function submit(id, draft) {
    const reason = draft.reason.trim();
    if (!manage || busy || writing.current || !reason || draft.saving || draft.sent) return;
    writing.current = true;
    const pending = { ...draft, saving: true, failed: false };
    edit(id, pending);
    let ok = false;
    try {
      ok = await onClose(id, { reason, status: draft.status }) === true;
    } catch {
      // The parent normally returns false. A rejected request must also leave the reason editable.
    } finally {
      writing.current = false;
      edit(id, ok ? { sent: draft.status } : { ...draft, failed: true }, pending);
    }
  }

  function actions(id) {
    const draft = drafts.get(id);
    const begin = status => {
      focus.current = id;
      edit(id, { status, reason: '' });
    };
    if (draft?.sent) return message('sent', t('Решение записано. Обновите список.', 'Decision logged. Refresh the list.'),
      btn(t('Обновить список', 'Refresh list'), () => reload(), busy));
    if (!draft) return h('footer', { className: 'se-review se-line' },
      h('strong', null, t('Принять решение', 'Record a decision')),
      h('div', { className:'se-actions' },
        btn(decisions.resolved, () => begin('resolved'), busy),
        btn(decisions.false_positive, () => begin('false_positive'), busy)));
    const locked = busy || draft.saving;
    return h('div', { className: 'se-decision' },
      h('div', {className:'se-line'}, h('strong',null,t('Закрыть инцидент', 'Close incident')),
        h('span',{className:'se-status'}, t('Выбрано · ', 'Selected · '),decisions[draft.status])),
      h('label', null, t('Причина решения', 'Decision reason'),
        h('textarea', {
          rows: 3, maxLength: 500, required: true, disabled: locked, value: draft.reason,
          ref: field => {
            if (field && focus.current === id) {
              focus.current = null;
              field.focus();
            }
          },
          onChange: e => edit(id, { ...draft, reason: e.target.value, failed: false }),
        })),
      h('div', { className: 'se-line se-muted' },
        t('Причина и имя оператора сохранятся в журнале.', 'The reason and operator name will be logged.'),
        h('span', null, draft.reason.length + ' / 500')),
      draft.failed && h('div', { role: 'alert' }, t('Решение не подтверждено. Причина сохранена в форме.',
        'Decision not confirmed. Your reason is still in the form.')),
      h('div', { className: 'se-actions' },
        btn(t('Отменить', 'Cancel'), () => edit(id, null), locked),
        btn(draft.saving ? t('Сохраняем…', 'Saving…') : t('Подтвердить · ', 'Confirm · ') + decisions[draft.status],
          () => submit(id, draft), locked || !draft.reason.trim(), 'primary')));
  }

  function stamp(iso, when = time(iso)) {
    return validTime(iso) ? h('time', { dateTime: iso }, when) : t('Время неизвестно', 'Time unavailable');
  }

  const badge = state => h('span', { className:'se-status', 'data-state':state },
    Object.hasOwn(decisions,state) ? decisions[state] : t('Статус неизвестен','Unknown status'));
  function resolution(i) {
    if (!['resolved', 'false_positive'].includes(i.status)) return null;
    return h('div',{className:'se-closed', 'data-outcome':i.status},
      h('div',{className:'se-line'},
        h('strong',null,t('Решение', 'Decision')),
        h('span',{className:'se-muted'},stamp(i.resolved_at))),
      h('span',null,t('Оператор · ', 'Operator · '),text(i.closed_by) || t('Не указан','Not recorded')),
      h('p',null,text(i.closed_reason) || t('Причина не указана.', 'No reason recorded.')));
  }
  function renderCase(i) {
    const automatic = i.detected_by === 'axottle-abuse' && i.trigger_type !== 'manual' && Object.hasOwn(types, i.trigger_type);
    const title = automatic ? types[i.trigger_type] : i.title || t('Инцидент','Incident');
    return h('div',{className:'se-result'},
      h('div',{className:'se-line'},
        h('h4',null,title),badge(i.status)),
      h('div',{className:'se-meta'},
        h('span',null,t('Нода · ','Node · '),h('strong',null,i.node_name || i.node_id || '—')),
        h('span',null,t('Открыт · ', 'Opened · '),stamp(i.opened_at))),
      (automatic || i.value != null || i.threshold != null) && h('div',{className:'se-meta se-evidence'},
        i.value == null && i.threshold == null
          ? h('span',null,t('Замер инцидента недоступен.', 'Incident reading unavailable.'))
          : [h('span',{key:'value'},t('Замер инцидента · ', 'Incident reading · '),
              h('strong',null,reading(i.trigger_type,i.value))),
            h('span',{key:'threshold'},t('Порог · ', 'Threshold · '),
              h('strong',null,reading(i.trigger_type,i.threshold)))]),
      i.status === 'open' ? h('p',{className:'se-muted'},
        t('Решение ещё не принято.', 'No decision has been made yet.')) : resolution(i));
  }
  function link(i) {
    const id = i.incident_id;
    const linked = incidentID(id);
    const available = linked && !!text(project) && typeof api?.get === 'function';
    const expanded = available && opened?.project === project && opened?.signal === i.id && opened?.incident === id;
    return h('footer', { className:'se-related' },
      h('div',{className:'se-line'},
        h('span',{className:'se-muted'}, linked
          ? [t('Инцидент · ', 'Incident · '), h('strong',{key:'id'},id)]
          : t('Нет доступного связанного инцидента.', 'No linked incident available.')),
        available && h('button', { type:'button', 'aria-expanded':expanded, className:'se-link',
          onClick: () => open(expanded ? null : {project,signal:i.id,incident:id}) },
          expanded ? t('Скрыть инцидент','Hide incident') : t('Открыть инцидент','Open incident'))),
      expanded && h(LinkedIncident,{key:JSON.stringify([project,i.id,id]), React, api, project, id, group, onDenied, ui, renderCase}));
  }

  function eventCard(i) {
    const sent = manage && i.status === 'open' && drafts.get(i.id)?.sent;
    const state = sent || text(i.status);
    if ((status && state !== status) || (important && !high(i))) return null;
    const type = text(signal ? i.signal_type : i.trigger_type);
    const source = text(signal ? i.source : i.detected_by);
    const automatic = type !== 'manual' && source === 'axottle-abuse' && Object.hasOwn(types, type);
    const title = (!automatic && text(i.title)) || label(types, type) || text(i.title) || heading;
    const priority = text(i.severity);
    const value = signal ? i.metric?.value : i.evidence?.value;
    const threshold = signal ? i.threshold?.threshold : i.evidence?.threshold;
    const measured = reading(type,value), limit = reading(type,threshold);
    const reached = automatic && numeric(value) && numeric(threshold) && Number(threshold) > 0 &&
      Number(value) >= Number(threshold);
    const excess = reached ? Math.round((Number(value) / Number(threshold) - 1) * 1000) / 10 : null;
    const comparison = !Number.isFinite(excess) ? null :
      Number(value) === Number(threshold) ? t('Порог достигнут', 'Threshold reached') :
        t('Выше порога на ', 'Above threshold by ') + (excess ? number.format(excess) : t('<0,1', '<0.1')) + '%';
    const summary = text(i.summary);
    const node = text(i.node_name) || text(i.node_id);
    const user = text(i.user_username) || text(i.user_uuid);
    const moment = signal ? i.detected_at : i.opened_at;
    const when = time(moment);
    if (needle) {
      const fields = [i.id, i.incident_id, i.connection_unit_id, i.node_id, node, user, i.user_uuid, i.title, title,
        source, type, label(types, type), state, label(decisions, state), priority, label(severity, priority), summary,
        i.closed_reason, i.closed_by, measured, limit, when, comparison];
      if (!normalize(fields.join(' ')).includes(needle)) return null;
    }
    const measure = (key, name, value) => h('div', { 'data-measure': key }, h('dt', null, name), h('dd', null, value));
    const generated = automatic && summary.endsWith('Общий показатель ноды. Требуется проверка.');
    const incomplete = (automatic || signal) && (measured === '—' || limit === '—');
    return h('article', { key: i.id, className: 'se-event', 'data-event-id': i.id,
      'data-priority': priority, 'data-status': state || undefined },
      h('header', { className: 'se-line' },
        h('div', { className: 'se-tags' },
          !signal && badge(state),
          priority && h('span', { className: 'se-severity', 'data-severity': priority },
            t('Важность · ', 'Severity · ') + label(severity, priority))),
        h('span', { className: 'se-muted' }, signal ? t('Сигнал · ', 'Detected · ') : t('Открыт · ', 'Opened · '), stamp(moment, when))),
      h('div', { className: 'se-body' },
        h('div', { className: 'se-main' },
          h('h3', null, title),
          h('div', { className: 'se-identities' },
            h('span', null, t('Нода · ', 'Node · '), h('strong', null, node || '—')),
            user && h('span', null, t('Пользователь · ', 'User · '), h('strong', null, user)),
            text(i.connection_unit_id) && h('span', null, 'Flow · ', i.connection_unit_id)),
          summary && h('p', { className: 'se-summary' }, generated
            ? t('Замер относится ко всей ноде.', 'Measurement covers the entire node.')
            : summary)),
        (signal || automatic || measured !== '—' || limit !== '—') && h('dl', { className: 'se-measures' },
          measure('value', t('Значение', 'Value'), measured), measure('threshold', t('Порог', 'Threshold'), limit),
          incomplete && h('div', {className:'se-incomplete'},
            h('dt',null,t('Данные неполные', 'Incomplete data')),
            h('dd',null,t('Сопоставить замер и порог нельзя.', 'Cannot compare the reading with the threshold.'))),
          comparison && h('div', { 'data-delta': Number(value) > Number(threshold) ? 'above' : 'equal' },
            h('dt', null, t('На момент события', 'At detection')), h('dd', null, comparison))),
        h('div', { className: 'se-meta se-muted' },
          source && h('span', null, t('Источник · ', 'Source · '), source),
          h('span', null, 'ID · ', i.id))),
      signal ? link(i) : resolution(i),
      manage && i.status === 'open' && actions(i.id));
  }

  const results = group.items.map(eventCard).filter(Boolean);
  const total = group.total;
  const clear = () => { search(''); filter(''); prioritize(false); };
  return root(
    h('div', { className: 'se-toolbar' },
      h('header', { className: 'se-line' },
        h('div',{className:'se-tags'}, h('h2', null, heading),
          !signal && !manage && h('span', { className: 'se-status' }, t('Только просмотр', 'Read-only'))),
        total > 0 && h('div', { className: 'se-overview' },
        !signal && h('span', null, t('Открыто', 'Open'), h('strong', null, openCount)),
        h('span', { 'data-urgent': urgent > 0 },
          t('Высокая или критическая важность', 'High or critical severity'), h('strong', null, urgent)),
        (partial || needle || status || important) && h('span', { className: 'se-muted' }, t('Среди загруженных', 'In the loaded list')))),
      total > 0 && h('div', { className: 'se-controls' },
        h('label', null, t('Поиск по событиям', 'Search events'),
          h('input', { type: 'search', placeholder, value: query, onChange: e => search(e.target.value) })),
        !signal && h('label', null, t('Статус', 'Status'),
          h('select', { value: status, onChange: e => filter(e.target.value) },
            h('option', { value: '' }, t('Все статусы', 'All statuses')),
            Object.entries(decisions).map(([key, name]) => h('option', { key, value: key }, name))))),
      h('div', { className: 'se-line se-muted' },
        h('span', { className: 'se-count', role: 'status' },
          t('Показано ', 'Showing ') + results.length + t(' из ', ' of ') + total),
        (group.items.length >= 3 || important) && h('label', { className: 'se-priority' },
          h('input', { type: 'checkbox', checked: important, onChange: e => prioritize(e.target.checked) }),
          t('Только высокой и критической важности', 'High and critical only')),
        partial && h('span', null, t('Поиск только среди загруженных записей · ', 'Search covers loaded entries only · ') + group.items.length))),
    !total && message('empty', signal ? t('Сигналов пока нет', 'No signals yet') : t('Инцидентов пока нет', 'No incidents yet')),
    total > 0 && !results.length && message('filtered',
      t('Среди загруженных записей совпадений нет.', 'No matching entries in the loaded list.'),
      btn(t('Сбросить фильтры', 'Clear filters'), clear)),
    ...results);
}

module.exports = { SecurityEvents };
