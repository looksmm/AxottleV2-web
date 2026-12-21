'use strict';

const services = { fail2ban: 'Fail2Ban', crowdsec: 'CrowdSec' };
const known = (labels, code, fallback) =>
  typeof code === 'string' && Object.hasOwn(labels, code) ? labels[code] : fallback;
const names = Object.keys(services);

const stampOf = (stamp) => (typeof stamp === 'string' && stamp.includes('T') ? Date.parse(stamp) : NaN);
function reportClock(stamp, started, monotonic, previous) {
  const server = stampOf(stamp);
  if (!Number.isFinite(server)) return null;
  // A repeated overview must not reset an expired consent window. A device
  // clock change must not revive it either, including after a suspended tab.
  const estimate = () => server + Math.max(Date.now() - started, performance.now() - monotonic);
  if (previous && (server <= previous.server || (previous() >= estimate() && !previous.rewound()))) return previous;
  let latest = server;
  const clock = () => {
    latest = Math.max(latest, estimate());
    return latest;
  };
  // If the device jumped ahead and was corrected, only a new server
  // timestamp may replace the inflated local estimate.
  clock.server = server;
  clock.rewound = () => latest - estimate() > 1000;
  return clock;
}
const readingExpires = (n) => stampOf(n.checked_at) + 120000;

function statusText(t, state) {
  return known(
    {
      off: t('Отключено', 'Off'),
      armed: t('Разрешено', 'Authorized'),
      queued: t('Ожидаем результат запуска', 'Awaiting start result'),
      verifying: t('Повторная проверка', 'Verifying recovery'),
      recovered: t('Прошлый запуск подтверждён', 'Last recovery verified'),
      blocked: t('Приостановлено', 'Suspended'),
    },
    state,
    t('Нет данных', 'Unknown'),
  );
}

function reasonText(t, reason) {
  return known(
    {
      unconfirmed: t('Нет подтверждения от агента.', 'No confirmation from the agent.'),
      stopped: t(
        'Служба остановлена. Панель оставила её выключенной.',
        'The service was stopped. The panel left it off.',
      ),
      disabled: t('Автозапуск службы отключён.', 'The service is disabled at boot.'),
      absent: t('Служба отсутствует на ноде.', 'The service is missing on this node.'),
      forbidden: t(
        'Локальная политика запрещает запуск службы. Она может работать.',
        'Local policy forbids starting this service. It may still be running.',
      ),
      cooldown: t('Попытка за последние 24 часа уже была.', 'A recovery was already attempted within 24 hours.'),
      revoked: t('Разрешение больше не действует.', 'Authorization is no longer valid.'),
      failed: t('Восстановить службу не удалось.', 'The service could not be recovered.'),
    },
    reason,
    t('Проверьте службу на сервере.', 'Check the service on the server.'),
  );
}

function unitText(t, code) {
  return known(
    {
      healthy: t('Работает, автозапуск включён', 'Running and enabled at boot'),
      failed: t('Аварийное завершение', 'Failed'),
      stopped: t('Остановлена', 'Stopped'),
      disabled: t('Автозапуск выключен', 'Disabled at boot'),
      absent: t('Служба не найдена', 'Service not found'),
      forbidden: t(
        'Запуск запрещён локальной политикой. Служба может работать.',
        'Local policy forbids starting the service. It may still be running.',
      ),
      unknown: t('Состояние не определено', 'Status unknown'),
    },
    code,
    t('Нет замера', 'No reading'),
  );
}

const validKey = (key) => typeof key === 'string' && key.trim() !== '';
const grantStates = ['armed', 'recovered', 'blocked', 'queued', 'verifying'];

function recoveryAdvice(
  t,
  n,
  { scheduled, scheduleKnown, current, canGrant, editable, valid, cooling, selectedState },
) {
  const r = n.recovery;
  if (!valid)
    return t('Состояние разрешения неизвестно. Обновите данные.', 'Authorization status unknown. Refresh the data.');
  if (r.state === 'blocked') {
    if (r.reason === 'cooldown' && !cooling)
      return t(
        'На момент сбоя уже была попытка за последние 24 часа. Разрешение автоматически не возобновится.',
        'Recovery was suspended by the attempt limit. Authorization will not resume automatically.',
      );
    return reasonText(t, r.reason);
  }
  if (r.state === 'verifying')
    return r.reason === 'failed'
      ? t('Запуск не удался. Ждём повторный отчёт о службе.', 'Start failed. Waiting for the follow-up report.')
      : t(
          'Ждём повторный отчёт агента. Работа службы пока не подтверждена.',
          'Waiting for the follow-up agent report. Service health is not confirmed.',
        );
  if (r.state === 'queued')
    return t(
      'Задание на запуск создано. Агент ещё не подтвердил результат.',
      'A start was requested. The agent has not confirmed the result.',
    );
  if (r.supported !== true) return t('Агент не поддерживает запуск службы.', 'This agent cannot start services.');
  if (n.online !== true) return t('Дождитесь подключения агента.', 'Wait for the agent to reconnect.');
  if (!scheduleKnown) return t('Расписание неизвестно. Обновите данные.', 'Schedule unknown. Refresh the data.');
  if (!scheduled)
    return t(
      'Включите плановые проверки в разделе «Безопасность → Настройки».',
      'Enable scheduled checks under Security → Settings.',
    );
  if (!current)
    return n.check_status === 'pending'
      ? t('Проверка выполняется. Дождитесь отчёта агента.', 'A check is in progress. Wait for the agent report.')
      : t(
          'Для восстановления нужен свежий отчёт. Запросите проверку ноды.',
          'Recovery requires a fresh report. Run a node check.',
        );
  if (r.state === 'off') {
    if (!canGrant)
      return t(
        'Нужен свежий отчёт о работающей службе с автозапуском.',
        'A fresh report must confirm a running service enabled at boot.',
      );
    return editable
      ? t('Выберите службу и подтвердите резервный вход.', 'Choose a service and confirm backup access.')
      : t('Разрешение может выдать владелец панели.', 'The panel owner can authorize recovery.');
  }
  if (!selectedState || selectedState === 'unknown')
    return t(
      'Сейчас нет свежего подтверждения состояния службы. Запросите проверку ноды.',
      'No fresh service reading. Run a node check.',
    );
  if (selectedState === 'healthy')
    return t('Служба работает. Запуск не требуется.', 'Service running. No start needed.');
  if (selectedState === 'failed')
    return cooling
      ? t(
          'Служба завершилась аварийно. Повторный запуск сейчас запрещён.',
          'Service failed. Another start is currently blocked.',
        )
      : t(
          'Служба завершилась аварийно. Запуск возможен только по результату плановой проверки.',
          'Service failed. Only a scheduled check can trigger a start.',
        );
  return (
    unitText(t, selectedState).replace(/\.$/, '') +
    '. ' +
    t('Панель не запустит службу.', 'The panel will not start the service.')
  );
}

function Authorization({ React, n, eligible, revoke, busy, save, t, Button, fresh }) {
  const h = React.createElement;
  const [service, choose] = React.useState('');
  const [confirmed, confirm] = React.useState(false);
  const [result, record] = React.useState('');
  const sending = React.useRef(false);
  const verifying = n.recovery.state === 'verifying';
  const disabled = busy || verifying || result === 'saved' || (!revoke && (!confirmed || !eligible.includes(service)));
  async function submit() {
    if (disabled || sending.current || (!revoke && !fresh())) return;
    sending.current = true;
    record('');
    try {
      const saved = await save({
        node_id: n.node_id,
        service: revoke ? '' : service,
        revision: n.recovery.revision,
        confirmed: true,
      });
      record(saved === true ? 'saved' : 'failed');
    } catch {
      record('failed');
    } finally {
      sending.current = false;
      confirm(false);
    }
  }
  return h(
    'div',
    { className: 'sp-actions' },
    result === 'saved' &&
      h(
        'p',
        { className: 'sp-meta', role: 'status' },
        t('Изменение принято. Обновите данные для сверки.', 'Change accepted. Refresh to check the latest state.'),
      ),
    result === 'failed' &&
      h(
        'p',
        { className: 'sp-warning', role: 'alert' },
        n.recovery.state === 'queued'
          ? t(
              'Отзыв не подтверждён. Дождитесь результата задания и повторите отзыв.',
              'Revocation unconfirmed. Wait for the result, then revoke again.',
            )
          : t(
              'Изменение не подтверждено. Проверьте права и обновите отчёт.',
              'Change unconfirmed. Check permissions and refresh the report.',
            ),
      ),
    revoke
      ? h(
          'p',
          { className: 'sp-meta' },
          verifying
            ? t(
                'Отозвать разрешение можно после контрольной проверки.',
                'You can revoke authorization after verification finishes.',
              )
            : t(
                'Отзыв не остановит службу или действие, уже переданное агенту.',
                'Revoking does not stop the service or an action already sent to the agent.',
              ),
        )
      : [
          h(
            'fieldset',
            { key: 'choice', disabled: busy || result === 'saved' },
            h('legend', null, t('Выберите одну службу', 'Choose one service')),
            h(
              'div',
              { className: 'sp-options' },
              eligible.map((key) =>
                h(
                  'label',
                  { key, className: 'sp-choice' },
                  h('input', {
                    type: 'radio',
                    name: 'repair-' + n.node_id,
                    value: key,
                    checked: service === key,
                    onChange: () => {
                      choose(key);
                      confirm(false);
                    },
                  }),
                  services[key],
                ),
              ),
            ),
          ),
          h(
            'label',
            { key: 'consent', className: 'sp-confirm' },
            h('input', {
              type: 'checkbox',
              disabled: busy || !service || result === 'saved',
              checked: confirmed,
              onChange: (e) => confirm(e.target.checked),
            }),
            h(
              'span',
              null,
              h('strong', null, t('Резервный вход', 'Backup access')),
              t(
                'Я проверил резервный вход и понимаю, что запуск службы может заблокировать мой доступ.',
                'I verified backup access and understand that starting this service may lock me out.',
              ),
            ),
          ),
        ],
    h(
      Button,
      { type: 'button', variant: revoke ? 'outline' : 'primary', disabled, onClick: submit },
      revoke ? t('Отозвать разрешение', 'Revoke authorization') : t('Разрешить восстановление', 'Authorize recovery'),
    ),
  );
}

function ServiceRepair({ React, n, schedule, canAuthorize, busy, save, t, Button, clock }) {
  const r = n.recovery;
  if (!r || (n.management_mode != null && n.management_mode !== 'axottle_managed')) return null;
  const h = React.createElement;
  const service = known(services, r.service, '');
  const scheduleKnown = validKey(schedule?.revision) && [0, 15, 30, 60, 180, 360].includes(schedule.minutes);
  const scheduled = scheduleKnown && schedule.minutes > 0;
  const active = !!service && grantStates.includes(r.state);
  const valid =
    validKey(r.revision) &&
    validKey(n.node_id) &&
    (active || ((r.service == null || r.service === '') && r.state === 'off'));
  const fresh = () => {
    const age = clock ? clock() - stampOf(n.checked_at) : NaN;
    return ['ok', 'review'].includes(n.check_status) && age >= -30000 && age < 120000;
  };
  const current = fresh() && n.online === true && r.supported === true;
  const eligible = current
    ? names.filter(
        (key) =>
          Array.isArray(r.eligible) &&
          r.eligible.includes(key) &&
          n[key + '_unit'] === 'healthy' &&
          n[key] !== false &&
          n[key + '_present'] !== false,
      )
    : [];
  const editable = canAuthorize === true && valid && typeof save === 'function';
  const canGrant = valid && !active && scheduled && eligible.length > 0;
  const pause = scheduleKnown && !scheduled && ['armed', 'recovered'].includes(r.state);
  const date = (value) =>
    stampOf(value) > 0 &&
    h(
      'time',
      { dateTime: value },
      new Date(value).toLocaleString(t('ru-RU', 'en-GB'), { dateStyle: 'short', timeStyle: 'short' }),
    );
  const cooling = !!clock && stampOf(r.cooldown_until) > clock();
  const selectedState =
    active && r.unit_state === 'healthy' && !eligible.includes(r.service) ? 'unknown' : r.unit_state;
  const advice = recoveryAdvice(t, n, {
    scheduled,
    scheduleKnown,
    current,
    canGrant,
    editable,
    valid,
    cooling,
    selectedState,
  });
  const permission = valid
    ? pause
      ? t('Без расписания', 'No schedule')
      : statusText(t, r.state)
    : t('Нет данных', 'Unknown');
  const stale = !current && stampOf(n.checked_at) > 0;
  const showActions = editable && (canGrant || active);
  const fact = (title, value) => value && h('div', null, h('dt', null, title), h('dd', null, value));
  const policy =
    (active || canGrant) &&
    h(
      'div',
      { className: 'sp-policy' },
      h('strong', null, t('Условия восстановления', 'Recovery conditions')),
      h(
        'ul',
        null,
        h(
          'li',
          null,
          t(
            'Плановая проверка должна подтвердить аварийную остановку службы с включённым автозапуском.',
            'Only after a scheduled check detects a failure with boot start enabled.',
          ),
        ),
        h(
          'li',
          null,
          t('Одна попытка за 24 часа с контрольной проверкой.', 'One attempt per 24 hours, followed by verification.'),
        ),
        h(
          'li',
          null,
          t(
            'Обычная остановка требует нового разрешения. Настройки SSH не меняются.',
            'A normal stop requires new authorization. SSH settings stay unchanged.',
          ),
        ),
      ),
    );
  const choosing = canGrant && editable;
  const information = h(
    'div',
    { className: 'sp-report' },
    h(
      'dl',
      { className: 'sp-dates' },
      fact(t('Статус изменён', 'Status changed'), date(r.changed_at)),
      fact(t('Последняя попытка', 'Last attempt'), date(r.last_attempt_at)),
      fact(
        ['ok', 'review'].includes(n.check_status)
          ? t('Состояние при проверке', 'At last check')
          : t('Завершение проверки', 'Check completed'),
        date(n.checked_at) || t('Время неизвестно', 'Time unavailable'),
      ),
      fact(
        t('Проверки по расписанию', 'Scheduled checks'),
        !scheduleKnown
          ? t('Нет данных', 'Unknown')
          : scheduled
            ? t('Каждые ', 'Every ') + schedule.minutes + t(' мин', ' min')
            : t('Выключены', 'Off'),
      ),
    ),
    !r.supported
      ? h(
          'p',
          { className: 'sp-meta' },
          t(
            'Нужен обновлённый агент с правом запуска. Для нод «Только боты» доступно наблюдение.',
            'An updated agent with service start permission is required. Bots-only nodes support monitoring only.',
          ),
        )
      : n.online !== true
        ? h(
            'p',
            { className: 'sp-meta' },
            t('Нет связи с агентом. Состояние служб неизвестно.', 'Agent offline. Current service status is unknown.'),
          )
        : h(
            'dl',
            { className: 'sp-units' },
            names.map((key) => {
              const value = current && active && key === r.service ? selectedState : n[key + '_unit'];
              const state = current && (value !== 'healthy' || eligible.includes(key)) ? value : 'unknown';
              const observed =
                stale && value === 'healthy'
                  ? t('При проверке работала, автозапуск был включён', 'Running with boot start enabled at last check')
                  : unitText(t, current ? state : value);
              return h(
                'div',
                { key, 'data-unit': key, 'data-state': state || 'unknown' },
                h('dt', null, services[key]),
                h('dd', null, observed),
              );
            }),
          ),
    stale &&
      h(
        'p',
        { className: 'sp-warning', 'data-stale': true },
        clock && clock() >= readingExpires(n)
          ? t(
              'Отчёту уже две минуты или больше. Текущее состояние служб неизвестно.',
              'Report is at least two minutes old. Current service states are unknown.',
            )
          : t('Замер не подходит для нового разрешения.', 'This reading cannot authorize a recovery.'),
      ),
    choosing && policy,
  );
  return h(
    'details',
    { className: 'sp-repair', 'data-recovery': valid ? r.state : 'unknown', 'data-fresh': current },
    h(
      'summary',
      null,
      h(
        'span',
        { className: 'sp-heading' },
        h('strong', null, t('Восстановление службы', 'Service recovery'), service && ' · ' + service),
        h('span', { className: 'sp-state' }, permission),
      ),
      h('span', { className: 'sp-advice' }, advice),
      cooling &&
        h(
          'span',
          { className: 'sp-limit' },
          t('Повторный запуск запрещён до ', 'Another start is blocked until '),
          date(r.cooldown_until),
        ),
    ),
    h(
      'div',
      { className: 'sp-body' },
      information,
      h(
        'div',
        { className: 'sp-decision' },
        r.state === 'blocked' &&
          h(
            'p',
            { className: 'sp-warning' },
            editable
              ? t(
                  'Проверьте службу, отзовите разрешение и выдайте разрешение заново.',
                  'Check the service, revoke authorization and grant it again.',
                )
              : t(
                  'Восстановление не возобновится без нового разрешения владельца.',
                  'Recovery requires new authorization by the owner.',
                ),
          ),
        scheduleKnown &&
          !scheduled &&
          h(
            'p',
            { className: 'sp-meta' },
            t(
              'Расписание отключено. Новых заданий на запуск не будет. Результат уже начатого действия появится в журнале.',
              'The schedule is off. No new starts will be queued. Actions in progress may finish and will be logged.',
            ),
          ),
        !choosing && policy,
        !canAuthorize &&
          h('p', { className: 'sp-meta' }, t('Управляет владелец панели.', 'Managed by the panel owner.')),
        showActions &&
          h(Authorization, {
            key: JSON.stringify([
              n.node_id,
              r.revision,
              r.state,
              schedule?.revision,
              schedule?.minutes,
              service,
              ...(active ? [] : [n.checked_at, n.check_status, eligible]),
            ]),
            React,
            n,
            eligible,
            revoke: active,
            busy,
            save,
            t,
            Button,
            fresh,
          }),
      ),
    ),
  );
}

module.exports = { ServiceRepair, readingExpires, reportClock };
