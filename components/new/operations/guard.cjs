'use strict';

// A repeated response cannot make an old sample current. Use elapsed time
// from the newest Core timestamp instead of comparing two machines' clocks.
function useCoreClock(React, ...timestamps) {
  const ref = React.useRef(null);
  const [, update] = React.useState(0);
  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const tick = () => { if (!document.hidden) update(old => old + 1); };
    const timer = setInterval(tick, 10000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const stamp = Math.max(...timestamps.map(Date.parse).filter(Number.isFinite));
  const wall = Date.now(), mono = performance.now();
  const previous = ref.current;
  const estimate = previous
    ? previous.stamp + Math.max(0, wall - previous.wall, mono - previous.mono) : stamp;
  const now = Math.max(estimate, stamp, previous?.latest ?? -Infinity);
  // A delayed response may be newer than the last response but still lag
  // behind the time already reached on screen during an inactive tab.
  if (!previous || stamp > estimate) ref.current = { stamp, wall, mono, latest: now };
  else previous.latest = now;
  return now;
}

// Core supplies enabled rules from the validated reference. IDs, not row
// positions, identify rules. The policy normalizes destination port sets.
function indexRules(items) {
  if (!Array.isArray(items) || !items.length || items.length > 256) return null;
  const rules = new Map();
  for (const r of items) {
    if (typeof r?.id !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(r.id) || rules.has(r.id) ||
        r.enabled !== true || !['udp', 'tcp'].includes(r.protocol) || !['reject', 'drop'].includes(r.action) ||
        !Array.isArray(r.ports) || !r.ports.length || r.ports.length > 128 ||
        !r.ports.every(p => Number.isInteger(p) && p > 0 && p <= 65535)) return null;
    rules.set(r.id, {
      protocol: r.protocol.toUpperCase(), action: r.action,
      ports: [...new Set(r.ports)].sort((a, b) => a - b).join(', '),
    });
  }
  return rules;
}

function changeType(expected, actual) {
  if (!actual) return 'missing';
  if (!expected) return 'extra';
  return expected.protocol === actual.protocol && expected.action === actual.action && expected.ports === actual.ports
    ? 'same' : 'changed';
}

const stamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
const compareStates = ['applied', 'drift'];
const normalStates = ['applied', 'drift', 'pending', 'no_reference'];
const unavailable = c => !normalStates.includes(c.state);
const attention = c => c.state === 'drift' || unavailable(c);
const pageSize = 12;
const intervals = [0, 15, 30, 60, 180, 360];

function egressTiming(n, minutes) {
  const completed = stamp(n.egress_at);
  const measured = stamp(n.egress_measured_at);
  const recorded = measured > 0 && completed > 0 && measured <= completed + 60000;
  // Both timestamps must still be fresh. Older Core versions supplied only
  // task completion. Manual checks use 30 minutes plus five minutes of grace.
  const expiry = compareStates.includes(n.egress) && intervals.includes(minutes) &&
      completed > 0 && (n.egress_measured_at == null || recorded)
    ? Math.min(completed, recorded ? measured : completed) + ((minutes || 30) + 5) * 60000 : NaN;
  return { completed, measured, recorded, expiry };
}

function egressExpiry(n, minutes) {
  return egressTiming(n, minutes).expiry;
}

function currentEgress(n, now, minutes, expiry = egressExpiry(n, minutes)) {
  return Number.isFinite(now) && now > expiry ? 'stale' : n.egress;
}

function comparison(n, now, minutes) {
  const expected = indexRules(n.rules);
  const { completed, measured, recorded, expiry } = egressTiming(n, minutes);
  const source = recorded ? 'measurement' : completed > 0 ? 'task' : 'unknown';
  const date = recorded ? n.egress_measured_at : n.egress_at;
  const age = now - (recorded ? measured : completed);
  let state = n.online === false ? 'offline' : n.online === true ? n.egress : 'unknown';
  const reference = expected ? 'ready'
    : n.rules != null && (!Array.isArray(n.rules) || n.rules.length) ? 'invalid'
    : state === 'no_reference' ? 'absent' : 'unknown';
  if (state === 'no_reference' && reference !== 'absent') state = 'invalid';
  if (compareStates.includes(state)) {
    if (!expected || !(completed > 0) || completed - now > 60000 && Number.isFinite(now) ||
        (n.egress_measured_at != null && !recorded) || age < -60000 && Number.isFinite(age)) state = 'invalid';
    else state = currentEgress(n, now, minutes, expiry);
  }
  const actual = compareStates.includes(state) ? indexRules(n.observed) : null;
  // Only a drift normally carries a separate snapshot. Never claim a
  // match if a contradictory observation was also returned.
  if (state === 'applied' && n.observed != null && (!actual || actual.size !== expected.size ||
      [...actual].some(([id, rule]) => changeType(expected.get(id), rule) !== 'same'))) state = 'invalid';
  const observed = state === 'drift' && !!actual;
  const rows = [];
  if (expected) {
    const ids = new Set([...expected.keys(), ...(observed ? actual.keys() : [])]);
    for (const id of ids) {
      const rule = expected.get(id);
      const live = observed ? actual.get(id) : null;
      const diff = observed ? changeType(rule, live) : state === 'applied' ? 'same' : 'unknown';
      rows.push({ id, rule, live, diff });
    }
  }
  return { state, rows, observed, reference, size: expected?.size, date, source,
    seconds: Number.isFinite(age) && age >= 0 ? Math.floor(age / 1000) : null };
}

function guardFilter(React, ui, checks) {
  const { h, t, btn } = ui;
  const [query, search] = React.useState('');
  const [scope, select] = React.useState('all');
  const [limit, show] = React.useState(pageSize);
  const normalize = value => String(value || '').toLowerCase().replaceAll('ё', 'е');
  const needle = normalize(query.trim());
  const matchesRule = r => !!needle && normalize(r.id).includes(needle);
  const selected = needle ? checks.filter(({n, rows}) =>
    [n.node_id, n.node_name].some(v => normalize(v).includes(needle)) ||
      rows.some(matchesRule)) : checks;
  const scopes = [
    ['all', t('Все ноды', 'All nodes'), () => true],
    ['attention', t('Требуют внимания', 'Needs attention'), attention],
    ['drift', t('Расхождения', 'Mismatches'), c => c.state === 'drift'],
    ['unavailable', t('Нет результата сверки', 'No current comparison'), unavailable],
    ['pending', t('В работе', 'Pending'), c => c.state === 'pending'],
    ['offline', t('Нет связи', 'Offline'), c => c.state === 'offline'],
    ['stale', t('Отчёт устарел', 'Stale report'), c => c.state === 'stale'],
    ['no_reference', t('Нет эталона', 'No reference'), c => c.state === 'no_reference'],
    ['applied', t('Правила совпадают', 'Rules match'), c => c.state === 'applied'],
  ];
  const matches = selected.filter(scopes.find(([id]) => id === scope)[2]);
  const active = query || scope !== 'all';
  const choose = next => { select(next); show(pageSize); };
  const reset = () => { search(''); choose('all'); };
  const toolbar = (checks.length >= 3 || active) && h('div', { className: 'eg-filter sg-filter' },
    h('input', { type: 'search', placeholder: t('Нода или ID правила', 'Node or rule ID'),
      'aria-label': t('Поиск ноды или правила', 'Find node or rule'), value: query,
      onChange: e => { search(e.target.value); show(pageSize); } }),
    h('select', { value: scope, 'aria-label': t('Состояние сверки', 'Comparison status'),
      onChange: e => choose(e.target.value) },
      scopes.map(([id, title, match]) => h('option', { key: id, value: id }, title + ' · ' + selected.filter(match).length))),
    h('button', { type: 'button', 'data-eg-scope': 'drift', 'aria-pressed': scope === 'drift',
      onClick: () => choose(scope === 'drift' ? 'all' : 'drift') },
      t('Расхождения', 'Mismatches'), ' · ', selected.filter(c => c.state === 'drift').length),
    active && btn(t('Сбросить', 'Clear'), reset),
    h('span', { className:'sg-note', role:'status' }, matches.length
      ? t('Показано ', 'Showing ') + Math.min(limit, matches.length) + t(' из ', ' of ') + matches.length
      : t('Ноды не найдены', 'No matching nodes')));
  return { toolbar, matchesRule, visible: matches.slice(0, limit), more: matches.length > limit &&
    h('div', { className:'eg-more' }, h('button', { type: 'button', 'data-eg-more': true,
      onClick: () => show(limit + pageSize) },
      t('Показать ещё · ', 'Show more · ') + Math.min(matches.length - limit, pageSize))) };
}

function Guard({ React, now, clock, nodes, hasInventory, checkAction, schedule, canCheck, change, ui }) {
  const { h, t, badge, btn, time } = ui;
  const states = {
    applied: [t('Правила совпадают', 'Rules match'), 'ok',
      t('Core подтвердил совпадение всего набора с эталоном.', 'Core verified the entire set against the reference.')],
    drift: [t('Правила расходятся', 'Rules differ'), 'crit',
      t('Проверьте изменения на ноде и повторите сверку. Панель не заменяет правила автоматически.',
        'Review changes on the node and check again. Rules are not replaced automatically.')],
    no_reference: [t('Нет эталона', 'No reference'), 'neutral',
      t('В последнем задании нет пригодного эталона. Проверка не создаёт правил.',
        'No usable reference from a policy task. Checks do not create rules.')],
    offline: [t('Сверка приостановлена', 'Comparison on hold'), 'warn',
      t('Состояние правил на ноде неизвестно. Дождитесь подключения агента.',
        'Current rules are unknown. Wait for the agent to reconnect.')],
    unsupported: [t('Сверка недоступна', 'Check unsupported'), 'neutral',
      t('Проверьте поддержку управления сетевым экраном у агента и наличие nftables.',
        'Check the agent’s firewall capability and nftables availability.')],
    missing: [t('Нет отчёта', 'No report'), 'neutral',
      t('От текущего агента ещё нет результата. Запустите проверку ноды.',
        'No result from the current agent yet. Run a node check.')],
    pending: [t('Ожидаем ответ', 'Pending'), 'info',
      t('Задание уже создано. Дождитесь ответа агента.', 'A task already exists. Wait for the agent to report.')],
    timeout: [t('Время ожидания истекло', 'Timed out'), 'warn',
      t('За пять минут ответ не поступил. Проверьте очередь задач ноды.',
        'No response in five minutes. Check the node task queue.')],
    failed: [t('Ошибка проверки', 'Check failed'), 'crit',
      t('Проверьте ошибку в задачах ноды и повторите сверку.', 'Review the failed node task and check again.')],
    stale: [t('Отчёт устарел', 'Stale report'), 'warn',
      t('Нужен новый замер. Проверьте время на ноде и повторите сверку.', 'Check the node clock and request a new comparison.')],
    invalid: [t('Некорректный отчёт', 'Invalid report'), 'crit',
      t('Уточните состояние агента и повторите проверку. Сопоставить правила не удалось.',
        'Check the agent and try again. The report could not be verified.')],
    unknown: [t('Нет данных', 'No data'), 'neutral',
      t('Статус проверки неизвестен. Обновите сводку.', 'Check status unknown. Refresh the overview.')],
  };
  const labels = {
    same: [t('Совпадает', 'Match'), 'ok'],
    changed: [t('Изменено', 'Changed'), 'warn'],
    missing: [t('Нет на ноде', 'Missing on node'), 'crit'],
    extra: [t('Только на ноде', 'Only on node'), 'warn'],
    unknown: [t('Только эталон', 'Reference only'), 'neutral'],
  };
  const scheduled = !!schedule?.revision && intervals.includes(schedule.minutes);
  const localClock = useCoreClock(React, now);
  const serverTime = typeof clock === 'function' ? clock() : localClock;
  const inventory = hasInventory && Array.isArray(nodes);
  const checks = inventory ? nodes.flatMap((n, i) => n &&
    (n.management_mode == null || n.management_mode === 'axottle_managed') ?
    [{ ...comparison(n, serverTime, scheduled ? schedule.minutes : null), n, i }] : []) : [];
  const count = key => checks.filter(c => c.state === key).length;
  // Keep the original index for the check action, even after sorting and paging.
  const rank = c => c.state === 'drift' ? 0 : unavailable(c) ? 1 :
    c.state === 'pending' ? 2 : c.state === 'no_reference' ? 3 : 4;
  if (checks.length > pageSize) checks.sort((a, b) => rank(a) - rank(b));
  const { toolbar, matchesRule, visible, more } = guardFilter(React, ui, checks);
  function side(title, rule, empty) {
    return h('div', null, h('dt', null, title), h('dd', null, rule
      ? [h('code', { key: 'type' }, rule.protocol, ' · ', rule.action), h('span', { key: 'ports' }, rule.ports)]
      : empty));
  }
  function delta(rule, live) {
    const expected = new Set(rule.ports.split(', '));
    const actual = new Set(live.ports.split(', '));
    const changes = [
      ['protocol', t('Протокол', 'Protocol'), rule.protocol !== live.protocol && rule.protocol + ' → ' + live.protocol],
      ['action', t('Действие', 'Action'), rule.action !== live.action && rule.action + ' → ' + live.action],
      ['removed', t('Порты только в эталоне', 'Ports only in reference'), [...expected].filter(p => !actual.has(p)).join(', ')],
      ['added', t('Порты только на ноде', 'Ports only on node'), [...actual].filter(p => !expected.has(p)).join(', ')],
    ];
    return h('dl', { className:'eg-deltas' }, changes.filter(item => item[2]).map(([key, title, value]) =>
      h('div', { key, 'data-eg-delta': key }, h('dt', null, title), h('dd', null, value))));
  }
  function entry({ id, diff, rule, live }) {
    return h('li', { key: id, className: 'eg-rule', 'data-rule': id, 'data-diff': diff },
      h('div', { className: 'sg-line' }, h('code', null, id), badge(...labels[diff])),
      diff === 'changed' && delta(rule, live),
      h('dl', { className: 'eg-sides' },
        side(t('Эталон', 'Reference'), rule, t('Нет в эталоне', 'Not in reference')),
        diff !== 'unknown' && side(t('На ноде', 'On node'), live,
          diff === 'same' ? t('Совпадение подтверждено', 'Match confirmed') : t('Правило отсутствует', 'Rule absent'))));
  }
  function referenceInfo({ reference, size }) {
    const description = {
      ready: t('Активных правил · ', 'Enabled rules · ') + size,
      absent: t('Нет эталона', 'No reference'),
      invalid: t('Некорректный набор', 'Invalid ruleset'),
      unknown: t('Нет подтверждения', 'Unconfirmed'),
    };
    return h('div', { 'data-eg-reference':reference },
      h('dt', null, t('Эталон', 'Reference')), h('dd', null, description[reference]));
  }
  function ageLabel(seconds) {
    if (seconds == null) return t('Возраст неизвестен', 'Age unknown');
    if (seconds < 60) return seconds + t(' с назад', ' s ago');
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + t(' мин назад', ' min ago');
    if (minutes >= 1440) return Math.floor(minutes / 1440) + t(' дн. назад', ' d ago');
    return Math.floor(minutes / 60) + t(' ч ', ' h ') + (minutes % 60) + t(' мин назад', ' min ago');
  }
  function timing({ source, seconds, date, state }) {
    return h('div', { 'data-eg-time':source },
      h('dt', null, source === 'task' ? t('Завершение задания', 'Task completed') : t('Замер агента', 'Agent measurement')),
      source === 'unknown'
        ? h('dd', null, t('Нет времени замера', 'Measurement time unknown'))
        : h('dd', null, h('span', { 'data-eg-age': seconds }, ageLabel(seconds)),
          h('time', { dateTime: date }, time(date)),
          source === 'task' && ['applied', 'drift', 'stale'].includes(state) &&
            h('span', {className:'sg-note'}, t('Время замера не подтверждено', 'Measurement time unconfirmed'))));
  }
  function node(check) {
    const { n, i, state, rows, observed } = check;
    const { name, button, reason } = checkAction(n, i);
    const current = Object.hasOwn(states, state) ? state : 'unknown';
    const [label, tone, explanation] = states[current];
    const ordered = state === 'drift'
      ? [...rows.filter(r => r.diff !== 'same'), ...rows.filter(r => r.diff === 'same')] : rows;
    const matches = ordered.filter(matchesRule);
    const visible = matches.length ? matches : ordered.slice(0, 4);
    const remaining = matches.length ? ordered.filter(r => !matchesRule(r)) : ordered.slice(4);
    const changes = ['changed', 'missing', 'extra'].map(diff => [diff, rows.filter(r => r.diff === diff).length])
      .filter(([, count]) => count > 0);
    return h('article', { key: n.node_id || i, className: 'eg-node sg-card', 'data-state': current, 'data-node-id': n.node_id },
      h('header', { className: 'sg-line' },
        h('div', { className: 'sg-group' }, h('h3', null, name),
          typeof n.online !== 'boolean' ? badge(t('Связь неизвестна', 'Connection unknown'))
            : n.online ? badge(t('На связи', 'Online'), 'ok') : badge(t('Нет связи', 'Offline'), 'warn')),
        button),
      reason,
      h('div', { className:'eg-overview' },
        h('div', { className:'eg-decision' },
          h('strong', { 'data-eg-tone':tone }, label),
          h('p', null, explanation)),
        h('dl', { className:'eg-facts' }, referenceInfo(check), timing(check))),
      observed && changes.length > 0 && h('div', { className: 'eg-counts' }, changes.map(([diff, total]) =>
          h('span', { key: diff, 'data-difference': diff }, labels[diff][0], ' · ', h('strong', null, total)))),
        state === 'drift' && !observed && h('p', { className: 'sg-warning' }, t(
          'Полного списка с ноды нет. Нельзя определить, какие правила изменились.',
          'No complete node ruleset. Specific changes cannot be identified.',
        )),
        state === 'drift' && observed && rows.every(r => r.diff === 'same') &&
          h('p', { className: 'sg-warning' }, t('Показанные правила совпадают, но агент сообщил о расхождении.',
            'The listed rules match, but the agent reported a discrepancy.')),
      visible.length > 0 && h('ul', { className: 'eg-rules', role: 'list' }, visible.map(entry)),
      remaining.length > 0 && h('details', null,
        h('summary', null, t('Остальные правила', 'Remaining rules'), ' · ', remaining.length),
        h('ul', { className: 'eg-rules', role: 'list' }, remaining.map(entry))));
  }
  return h('section', { className: 'sg-root', 'data-guard': true },
    h('div', { className: 'sg-card' },
      h('div', { className: 'sg-line' },
        h('h2', null, 'Egress Guard'),
        h('div', { className: 'sg-group' },
          badge(t('Расписание · ', 'Schedule · ') + (!scheduled ? t('Нет данных', 'Unknown')
            : schedule.minutes ? schedule.minutes + t(' мин', ' min') : t('Вручную', 'Manual'))),
          btn(canCheck ? t('Настроить', 'Configure') : t('О расписании', 'View schedule'), () => change('policy'), !scheduled))),
      h('p', { className: 'sg-note' }, t(
        'Агент проверяет исходящий трафик самой ноды в цепочке OUTPUT nftables. Эталон взят из последнего задания. Транзит через FORWARD не проверяется.',
        'The agent checks local outbound traffic in the nftables OUTPUT chain against the last task. Forwarded traffic is outside this check.',
      )),
      !canCheck && h('p', { className: 'sg-note' }, t('Только просмотр. Для запуска проверки нужны права управления безопасностью и нодами.',
        'Read only. Running checks requires permission to manage security and operate nodes.')),
      !scheduled && h('p', { className: 'sg-warning' }, t('Не удалось получить расписание. Обновите сводку.',
        'Schedule unavailable. Refresh the overview.')),
      !inventory ? h('p', { className: 'sg-warning', role: 'alert' },
        t('Список нод недоступен. Обновите сводку.', 'Node list unavailable. Refresh the overview.'))
        : !checks.length ? h('p', null, t('В проекте нет управляемых нод.', 'No managed nodes in this project.'))
        : h('dl', { className: 'eg-stats' }, [
          ['drift', t('Расхождения', 'Mismatches'), count('drift')],
          ['unavailable', t('Нет результата сверки', 'No current comparison'), checks.filter(unavailable).length],
          ['pending', t('В работе', 'Pending'), count('pending')],
          ['no_reference', t('Нет эталона', 'No reference'), count('no_reference')],
          ['applied', t('Совпадают', 'Matching'), count('applied')],
        ].map(([key, title, total]) => h('div', { key, 'data-eg-stat':key, 'data-count':total },
          h('dt', null, title), h('dd', null, total)))),
      inventory && toolbar),
    visible.map(node), more);
}
module.exports = { Guard, useCoreClock, currentEgress, egressExpiry };
