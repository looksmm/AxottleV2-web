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

function useNodeFilter(React, ui, rows, label, name, attention) {
  const { h, t, btn } = ui;
  const [query, search] = React.useState('');
  const [only, select] = React.useState(false);
  const needle = query.trim().toLowerCase();
  const matches = rows.filter(row => (!only || attention(row)) && name(row).toLowerCase().includes(needle));
  const active = query || only;
  const reset = () => { search(''); select(false); };
  return {
    matches,
    toolbar: (rows.length >= 3 || active) && h('div', { className: 'sg-filter' },
      h('input', { type: 'search', placeholder: t('Название или ID ноды', 'Node name or ID'),
        'aria-label': t('Поиск ноды', 'Find node'), value: query, onChange: e => search(e.target.value) }),
      h('button', { type: 'button', 'aria-pressed': only, onClick: () => select(!only) },
        label, ' · ', rows.filter(attention).length),
      h('span', { className: 'sg-note', role: 'status' },
        !matches.length ? t('Ноды не найдены', 'No matching nodes') : matches.length + ' / ' + rows.length),
      active && btn(t('Сбросить', 'Clear'), reset)),
  };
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

function comparison(n, now, minutes) {
  const expected = indexRules(n.rules);
  let state = n.online === false ? 'offline' : n.online === true ? n.egress : 'unknown';
  if (['applied', 'drift'].includes(state)) {
    const at = Date.parse(n.egress_at);
    if (!expected || !(at > 0) || (Number.isFinite(now) && at > now + 60000)) state = 'invalid';
    // Core allows five minutes beyond the schedule (manual mode uses 30 minutes).
    else if (minutes != null && now - at > ((minutes || 30) + 5) * 60000) state = 'stale';
  }
  // Applied is already verified by Core. Only drift can carry a separate
  // validated ruleset. An omitted or empty snapshot is not proof of removal.
  const actual = state === 'drift' ? indexRules(n.observed) : null;
  const rows = [];
  if (expected) {
    const ids = new Set([...expected.keys(), ...(actual?.keys() || [])]);
    for (const id of ids) {
      const rule = expected.get(id);
      const live = actual?.get(id);
      const diff = actual ? changeType(rule, live) : state === 'applied' ? 'same' : 'unknown';
      rows.push({ id, rule, live, diff });
    }
  }
  return { state, rows, observed: !!actual };
}

function Guard({ React, now, nodes, hasInventory, checkAction, schedule, canCheck, change, ui }) {
  const { h, t, badge, btn, time } = ui;
  const states = {
    applied: [t('Правила совпадают', 'Rules match'), 'ok',
      t('Core подтвердил совпадение всего набора с эталоном.', 'Core verified the entire set against the reference.')],
    drift: [t('Правила расходятся', 'Rules differ'), 'crit',
      t('Проверьте изменения на ноде и повторите сверку. Панель не заменяет правила автоматически.',
        'Review changes on the node and check again. Rules are not replaced automatically.')],
    no_reference: [t('Нет эталона', 'No reference'), 'neutral',
      t('Нет задания с правилами для сравнения. Проверка не создаёт правил.',
        'No policy task is available for comparison. Checks do not create rules.')],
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
      t('Для оценки текущих правил нужен свежий отчёт агента.', 'A new agent report is needed to verify current rules.')],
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
  const scheduled = !!schedule?.revision && [0, 15, 30, 60, 180, 360].includes(schedule.minutes);
  const clock = useCoreClock(React, now);
  const checks = hasInventory ? nodes.map((n, i) => ({
    ...comparison(n, clock, scheduled ? schedule.minutes : null), n, i,
  })) : [];
  const count = key => checks.filter(c => c.state === key).length;
  const { toolbar, matches } = useNodeFilter(React, ui, checks, t('Расхождения', 'Mismatches'),
    ({ n }) => [n.node_id, n.node_name].join(' '), c => c.state === 'drift');
  function side(title, rule, empty) {
    return h('div', null, h('dt', null, title), h('dd', null, rule
      ? [h('code', { key: 'type' }, rule.protocol, ' · ', rule.action), h('span', { key: 'ports' }, rule.ports)]
      : empty));
  }
  function entry({ id, diff, rule, live }) {
    return h('li', { key: id, className: 'eg-rule', 'data-rule': id, 'data-diff': diff },
      h('div', { className: 'sg-line' }, h('code', null, id), badge(...labels[diff])),
      h('dl', { className: 'eg-sides' },
        side(t('Эталон', 'Reference'), rule, t('Нет в эталоне', 'Not in reference')),
        diff !== 'unknown' && side(t('На ноде', 'On node'), live,
          diff === 'same' ? t('Совпадение подтверждено', 'Match confirmed') : t('Правило отсутствует', 'Rule absent'))));
  }
  function node({ n, i, state, rows, observed }) {
    const { name, button, reason } = checkAction(n, i);
    const current = Object.hasOwn(states, state) ? state : 'unknown';
    const [label, tone, explanation] = states[current];
    const ordered = state === 'drift'
      ? [...rows.filter(r => r.diff !== 'same'), ...rows.filter(r => r.diff === 'same')] : rows;
    const visible = ordered.slice(0, 4);
    const changes = ['changed', 'missing', 'extra'].map(diff => [diff, rows.filter(r => r.diff === diff).length]);
    return h('article', { key: n.node_id || i, className: 'eg-node sg-card', 'data-state': current, 'data-node-id': n.node_id },
      h('header', { className: 'sg-line' },
        h('div', { className: 'sg-group' }, h('h3', null, name),
          n.online == null ? badge(t('Связь неизвестна', 'Connection unknown'))
            : n.online ? badge(t('На связи', 'Online'), 'ok') : badge(t('Нет связи', 'Offline'), 'warn')),
        button),
      reason,
      h('div', { className: 'sg-stack sg-panel' },
        h('div', { className: 'sg-line' }, badge(label, tone),
          Date.parse(n.egress_at) > 0 && h('time', { dateTime: n.egress_at },
            ['offline', 'missing', 'no_reference', 'unsupported'].includes(current) ? t('Последний ответ', 'Last report') : t('Результат', 'Result'), ' · ', time(n.egress_at))),
        h('p', null, explanation),
        observed && h('div', { className: 'eg-counts' }, changes.map(([diff, total]) =>
          h('span', { key: diff, 'data-difference': diff }, labels[diff][0], ' · ', h('strong', null, total)))),
        state === 'drift' && !observed && h('p', { className: 'sg-warning' }, t(
          'Полного списка с ноды нет. Нельзя определить, какие правила изменились.',
          'No complete node ruleset. Specific changes cannot be identified.',
        )),
        state === 'drift' && observed && rows.every(r => r.diff === 'same') &&
          h('p', { className: 'sg-warning' }, t('Показанные правила совпадают, но агент сообщил о расхождении.',
            'The listed rules match, but the agent reported a discrepancy.'))),
      visible.length > 0 && h('ul', { className: 'eg-rules', role: 'list' }, visible.map(entry)),
      ordered.length > visible.length && h('details', null,
        h('summary', null, t('Остальные правила', 'Remaining rules'), ' · ', ordered.length - visible.length),
        h('ul', { className: 'eg-rules', role: 'list' }, ordered.slice(visible.length).map(entry))));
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
      !hasInventory ? h('p', { className: 'sg-warning', role: 'alert' },
        t('Список нод недоступен. Обновите сводку.', 'Node list unavailable. Refresh the overview.'))
        : !checks.length ? h('p', null, t('В проекте нет управляемых нод.', 'No managed nodes in this project.'))
        : h('dl', { className: 'sg-stats' }, [
          [t('Совпадают', 'Matching'), count('applied')],
          [t('Расхождения', 'Mismatches'), count('drift')],
          [t('Нет эталона', 'No reference'), count('no_reference')],
          [t('Остальные ноды', 'Other nodes'), checks.length - count('applied') - count('drift') - count('no_reference')],
        ].map(([title, total]) => h('div', { key: title }, h('dt', null, title), h('dd', null, total)))),
      hasInventory && toolbar),
    matches.map(node));
}
module.exports = { Guard, useCoreClock, useNodeFilter };
