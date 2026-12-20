'use strict';

const services = { fail2ban: 'Fail2Ban', crowdsec: 'CrowdSec' };
const known = (labels, code, fallback) => Object.hasOwn(labels, code) ? labels[code] : fallback;
const names = Object.keys(services);

function statusText(t, state) {
  return known({
    off: t('Отключено', 'Off'),
    armed: t('Разрешено', 'Authorized'),
    queued: t('Ожидаем результат запуска', 'Awaiting start result'),
    verifying: t('Повторная проверка', 'Verifying recovery'),
    recovered: t('Запуск подтверждён', 'Recovery verified'),
    blocked: t('Приостановлено', 'Suspended'),
  }, state, t('Нет данных', 'Unknown'));
}

function reasonText(t, reason) {
  return known({
    unconfirmed: t('Нет подтверждения от агента.', 'No confirmation from the agent.'),
    stopped: t('Служба остановлена. Панель оставила её выключенной.', 'The service was stopped. The panel left it off.'),
    disabled: t('Автозапуск службы отключён.', 'The service is disabled at boot.'),
    absent: t('Служба отсутствует на ноде.', 'The service is missing on this node.'),
    forbidden: t('Локальная политика запрещает запуск службы. Она может работать.',
      'Local policy forbids starting this service. It may still be running.'),
    cooldown: t('Попытка за последние 24 часа уже была.', 'A recovery was already attempted within 24 hours.'),
    revoked: t('Разрешение больше не действует.', 'Authorization is no longer valid.'),
    failed: t('Восстановить службу не удалось.', 'The service could not be recovered.'),
  }, reason, t('Проверьте службу на сервере.', 'Check the service on the server.'));
}

function unitText(t, code) {
  return known({
    healthy: t('Работает, автозапуск включён', 'Running and enabled at boot'),
    failed: t('Аварийное завершение', 'Failed'),
    stopped: t('Остановлена', 'Stopped'),
    disabled: t('Автозапуск выключен', 'Disabled at boot'),
    absent: t('Служба не найдена', 'Service not found'),
    forbidden: t('Запуск запрещён локальной политикой. Служба может работать.',
      'Local policy forbids starting the service. It may still be running.'),
    unknown: t('Состояние не определено', 'Status unknown'),
  }, code, t('Нет замера', 'No reading'));
}

function Authorization({ React, n, eligible, revoke, busy, save, t, Button }) {
  const h = React.createElement;
  const [service, choose] = React.useState('');
  const [confirmed, confirm] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const sending = React.useRef(false);
  const disabled = busy || (!revoke && (!confirmed || !eligible.includes(service)));
  async function submit() {
    if (disabled || sending.current) return;
    sending.current = true;
    setFailed(false);
    try {
      const saved = await save({ node_id: n.node_id, service: revoke ? '' : service, revision: n.recovery.revision, confirmed: true });
      if (!saved) setFailed(true);
    } finally {
      sending.current = false;
      confirm(false);
    }
  }
  return h('div', { className: 'sp-actions' },
    failed && h('p', { className: 'sp-warning', role: 'alert' },
      ['queued', 'verifying'].includes(n.recovery.state)
        ? t('Разрешение пока действует. Дождитесь результата задания и повторите отзыв.',
            'Authorization is still active. Wait for the result, then revoke again.')
        : t('Изменение не подтверждено. Проверьте права и обновите отчёт.',
            'Change unconfirmed. Check permissions and refresh the report.')),
    revoke ? h('p', null, t(
      'Отзыв разрешения не остановит службу или действие, уже переданное агенту. Для смены службы сначала отзовите разрешение.',
      'Revoking does not stop the service or an action already sent to the agent. Revoke before choosing another service.',
    )) : [
      h('fieldset', { key: 'choice', disabled: busy },
        h('legend', null, t('Выберите одну службу', 'Choose one service')),
        h('div', { className: 'sp-options' }, eligible.map(key =>
          h('label', { key, className: 'sp-choice' },
            h('input', { type: 'radio', name: 'repair-' + n.node_id, value: key, checked: service === key,
              onChange: () => { choose(key); confirm(false); } }),
            services[key],
          ),
        )),
      ),
      h('label', { key: 'consent', className: 'sp-confirm' },
        h('input', { type: 'checkbox', disabled: busy || !service, checked: confirmed,
          onChange: e => confirm(e.target.checked) }),
        t('Я проверил резервный вход и понимаю, что запуск службы может заблокировать мой доступ.',
          'I verified backup access and understand that starting this service may lock me out.'),
      ),
    ],
    h(Button, { type: 'button', variant: revoke ? 'outline' : 'primary', disabled, onClick: submit },
      revoke ? t('Отозвать разрешение', 'Revoke authorization') : t('Разрешить восстановление', 'Authorize recovery')),
  );
}

function ServiceRepair({ React, n, schedule, canAuthorize, busy, save, t, Button }) {
  const r = n.recovery;
  if (!r) return null;
  const h = React.createElement;
  const service = known(services, r.service, '');
  const scheduled = schedule?.minutes > 0;
  const active = !!service;
  const eligible = names.filter(key => Array.isArray(r.eligible) && r.eligible.includes(key) && n[key + '_unit'] === 'healthy');
  const editable = canAuthorize === true && !!r.revision && !!n.node_id && typeof save === 'function';
  const canGrant = r.state === 'off' && !r.service && scheduled && n.online === true && r.supported === true && eligible.length > 0;
  const pause = active && !scheduled && ['armed', 'recovered'].includes(r.state);
  const time = Date.parse(r.changed_at);
  return h('details', { className: 'sp-repair', 'data-recovery': r.state },
    h('summary', null,
      t('Восстановление службы', 'Service recovery'),
      service && ' · ' + service,
      h('span', null, pause ? t('Без расписания', 'No schedule') : statusText(t, r.state)),
    ),
    h('div', { className: 'sp-body' },
      Number.isFinite(time) && h('p', { className: 'sp-meta' },
        t('Статус изменён', 'Status changed'), ' · ',
        h('time', { dateTime: r.changed_at }, new Date(time).toLocaleString(t('ru-RU', 'en-GB'),
          { dateStyle: 'short', timeStyle: 'short' }))),
      r.state === 'blocked' && h('p', { className: 'sp-warning' }, reasonText(t, r.reason), ' ',
        t('Перед новой попыткой проверьте службу и выдайте разрешение заново.',
          'Check the service and authorize it again before another attempt.')),
      r.state === 'queued' && h('p', null, t(
        'Задание на запуск создано. Агент ещё не подтвердил результат.',
        'A start was requested. The agent has not confirmed the result yet.',
      )),
      r.state === 'verifying' && h('p', null, t(
        'Ждём повторный отчёт агента о состоянии службы после попытки запуска.',
        'Waiting for a fresh service check after the start attempt.',
      )),
      !r.supported ? h('p', null, t(
        'Нужен обновлённый агент с правом запуска. Для нод «Только боты» доступно наблюдение.',
        'An updated agent with service start permission is required. Bots-only nodes support monitoring only.',
      )) : !n.online ? h('p', null, t('Агент не на связи. Состояние служб неизвестно.',
        'Agent offline. Current service status is unknown.')) :
        h('dl', { className: 'sp-units' }, names.map(key =>
          h('div', { key, 'data-unit': key },
            h('dt', null, services[key]),
            h('dd', null, unitText(t, n[key + '_unit']))))),
      !scheduled && h('p', null, t(
        'Расписание отключено. Новых заданий на запуск не будет. Результат уже начатого действия появится в журнале. Включите проверки в разделе «Безопасность → Настройки».',
        'The schedule is off. No new starts will be queued. Actions in progress may finish and will be logged. Enable checks under Security → Settings.',
      )),
      !active && scheduled && r.supported && n.online && !eligible.length &&
        h('p', null, t('Проверьте ноду. Нужен свежий отчёт о работающей службе с автозапуском.',
          'Check the node. A fresh report must confirm a running service enabled at boot.')),
      (active || canGrant) && h('p', null, t(
        'Только после аварийного завершения при включённом автозапуске. Одна попытка за 24 часа с повторной проверкой. Обычная остановка или неудача потребует нового разрешения. Защиту SSH проверьте отдельно.',
        'Only after a failure with boot start enabled. One attempt per 24 hours, followed by verification. A stop or failed recovery requires new authorization. Check SSH protection separately.',
      )),
      !canAuthorize && h('p', { className: 'sp-meta' }, t('Управляет владелец панели.', 'Managed by the panel owner.')),
      editable && (canGrant || active) && h(Authorization, {
        // Never carry consent across enrollment, policy or service changes.
        key: JSON.stringify([n.node_id, r.revision, schedule?.revision, schedule?.minutes, eligible, service]),
        React, n, eligible, revoke: active, busy, save, t, Button,
      }),
    ),
  );
}

module.exports = { ServiceRepair };
