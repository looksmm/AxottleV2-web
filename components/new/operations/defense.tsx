'use client';
import { useState, useEffect, useRef } from 'react';
import { RefreshCw } from 'lucide-react';
import { APIError, request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Card } from '../card';
import { Input } from '../input';
import { guardHint, guardPending, sampleStatus, useSampleClock } from './protection';
import { pollVisible } from './poll.cjs';
import s from './defense.module.css';

type Settings = {
  protection_paused: boolean;
  fail2ban_enabled?: boolean;
  revision: number;
  login_rps: number;
  api_rps: number;
  web_rps: number;
  ssh_threshold: number;
  login_threshold: number;
  limited_threshold: number;
  denied_threshold: number;
  telegram: boolean;
};
type SSH = {
  at: number;
  failed: number;
  accepted: number;
  sources: number;
  peak: number;
  partial: boolean;
  fail2ban: boolean | null;
  crowdsec: boolean | null;
};
type Report = {
  at: number;
  storage_ok: boolean;
  notification: string;
  settings: Settings;
  ssh_guard: string;
  ssh: SSH | null;
  metrics: {
    cpu_percent: number | null;
    ram_percent: number | null;
    disk_percent: number | null;
    rx_bytes_sec: number | null;
    tx_bytes_sec: number | null;
  };
  events: { kind: string; start: number; last: number; active: boolean; peak: number; delivered: boolean }[];
  history: { at: number; requests: number; limited: number; denied: number; errors: number }[];
};

type Text = ReturnType<typeof useText>;
type Field = Exclude<keyof Settings, 'revision' | 'telegram' | 'protection_paused' | 'fail2ban_enabled'>;
const fields: [Field, number, number][] = [
  ['login_rps', 1, 5],
  ['api_rps', 5, 120],
  ['web_rps', 10, 200],
  ['ssh_threshold', 3, 1000],
  ['login_threshold', 3, 1000],
  ['limited_threshold', 1, 10000],
  ['denied_threshold', 5, 1000],
];

const countValue = (n: number) => Number.isSafeInteger(n) && n >= 0;
const timestamp = (n: number) => countValue(n) && n > 0 && Number.isFinite(new Date(n * 1000).getTime());
const pollSeconds = 30;

function checked(v: Report) {
  const p = v?.settings;
  if (
    !p ||
    !Number.isSafeInteger(p.revision) ||
    p.revision < 1 ||
    typeof p.protection_paused !== 'boolean' ||
    typeof p.telegram !== 'boolean' ||
    (p.fail2ban_enabled !== undefined && typeof p.fail2ban_enabled !== 'boolean') ||
    typeof v.ssh_guard !== 'string' ||
    typeof v.storage_ok !== 'boolean' ||
    fields.some(([k, min, max]) => !Number.isInteger(p[k]) || p[k] < min || p[k] > max) ||
    (v.at !== 0 && !timestamp(v.at)) ||
    !Array.isArray(v.events) ||
    !Array.isArray(v.history) ||
    v.events.some(
      (e) =>
        !e ||
        typeof e.kind !== 'string' ||
        typeof e.active !== 'boolean' ||
        !timestamp(e.start) ||
        !timestamp(e.last) ||
        !countValue(e.peak),
    ) ||
    v.history.some(
      (h) => !h || !timestamp(h.at) || ![h.requests, h.limited, h.denied, h.errors].every(countValue),
    )
  )
    throw Error();
  return v;
}

// Core samples every 30 s. GET and PUT also return live settings and guard
// status, so a successful response alone cannot confirm a new measurement.
function readings(data: Report, now: number) {
  const { stale, status } = sampleStatus(data, now);
  const ssh = status === 'fresh' || status === 'partial' ? data.ssh : null;
  return { ...data, stale, age: now - data.at, ssh, status };
}
type Readings = ReturnType<typeof readings>;

function format(t: Text) {
  const locale = t('ru-RU', 'en-GB');
  const date = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return {
    date: (at: number) => (at > 0 ? date.format(at * 1000) : t('Нет замера', 'No sample')),
    number: number.format,
  };
}

function eventNames(t: Text): Record<string, string> {
  return {
    ssh: t('Отказы SSH за 5 минут', 'SSH denials in 5 minutes'),
    ssh_lost: t('Сводка SSH устарела', 'SSH data is stale'),
    login: t('Отказы при входе в панель за минуту', 'Panel login denials per minute'),
    limited: t('Ограничено за минуту · 429', 'Throttled per minute · 429'),
    denied: t('Отказы за минуту · 401 и 403', 'Access denials per minute · 401 and 403'),
    errors: t('Ошибки за минуту · 5xx', 'Server errors per minute · 5xx'),
    disk: t('Заполнено диска, %', 'Disk used, %'),
  };
}

function Stats({ rows }: { rows: [string, string | number][] }) {
  return (
    <dl className={s.stats}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function delivery(t: Text, { settings, notification }: Report) {
  if (notification === 'unconfigured') return t('Нет канала', 'No channel');
  if (!settings.telegram) return t('Выключены', 'Disabled');
  if (settings.protection_paused) return t('На паузе', 'Paused');
  switch (notification) {
    case 'failed':
      return t('Ошибка доставки', 'Delivery failed');
    case 'sent':
    case 'ready':
      return t('Включены', 'Enabled');
    default:
      return t('Нет данных', 'No data');
  }
}

function Monitoring({ data }: { data: Readings }) {
  const t = useText();
  const { settings, notification, storage_ok, at, stale } = data;
  const paused = settings.protection_paused;
  const active = data.events.filter((e) => e.active);
  return (
    <Card className={s.stack}>
      {stale && (
        <div className={s.warn} role="alert">
          <strong>
            {data.age < 0
              ? t(
                  'Время замера Core опережает часы устройства',
                  'Core sample time is ahead of your device clock',
                )
              : t('Замер Core устарел', 'Core sample is stale')}
          </strong>
          {t(
            'Проверьте сбор статистики в Core и синхронизацию часов.',
            'Check Core data collection and clock synchronization.',
          )}
        </div>
      )}
      <dl className={s.summary}>
        <div>
          <dt>{t('Последний замер Core', 'Last Core sample')}</dt>
          <dd>{at ? format(t).date(at) : t('Ждём первый замер', 'Awaiting first sample')}</dd>
        </div>
        <div>
          <dt>
            {stale
              ? t('Активные события при замере', 'Events active at last sample')
              : t('Активные события', 'Active events')}
          </dt>
          <dd className={active.length ? s.hot : undefined}>
            {at ? active.length : t('Нет данных', 'No data')}
          </dd>
        </div>
        <div>
          <dt>{t('Лимиты на источник', 'Per-source limits')}</dt>
          <dd>{paused ? t('На паузе', 'Paused') : t('Включены', 'Enabled')}</dd>
        </div>
        <div>
          <dt>{t('Оповещения Telegram', 'Telegram alerts')}</dt>
          <dd className={settings.telegram && !paused && notification === 'failed' ? s.hot : undefined}>
            {delivery(t, data)}
          </dd>
        </div>
      </dl>
      {!stale && active.some((e) => e.kind === 'login') && (
        <div className={s.warn} role="status">
          {t(
            'Частые отказы при входе в панель. Проверьте журнал действий.',
            'Frequent panel login denials. Review the audit log.',
          )}
        </div>
      )}
      {paused && (
        <div className={s.warn} role="status">
          {t(
            'Автозащита на паузе. Общие лимиты остаются в силе. Возобновить защиту можно в разделе',
            'Protection is paused. Global limits still apply. Resume protection in',
          )}{' '}
          <a href="/new/settings?tab=general">{t('Настройки → Общие', 'Settings → General')}</a>.
        </div>
      )}
      {!storage_ok && (
        <div className={s.warn} role="alert">
          {t(
            'Настройки и история могут не сохраниться. Проверьте файлы и права доступа в каталоге panel-security.',
            'Settings and history may not persist. Check files and permissions in the panel-security directory.',
          )}
        </div>
      )}
    </Card>
  );
}

function guardLabel(t: Text, guard: string, pending: boolean) {
  if (pending) return t('Ожидаем подтверждения изменения', 'Waiting for change confirmation');
  switch (guard) {
    case 'optin_on':
      return t('Включено отдельно', 'Enabled separately');
    case 'optin_off':
      return t('Выключено', 'Off');
    case 'optin_error':
      return t('Ошибка службы', 'Service error');
    case 'active':
      return t('Включено', 'Enabled');
    case 'paused':
      return t('На паузе', 'Paused');
    case 'external':
      return t('Управляет сервер', 'Managed by host');
    case 'unavailable':
      return t('Недоступно', 'Unavailable');
    default:
      return t('Нет подтверждения', 'Unconfirmed');
  }
}

function Logins({ data }: { data: Readings }) {
  const t = useText();
  const { date, number } = format(t);
  const { at, settings, events, ssh, stale, status } = data;
  const partial = status === 'partial';
  const pending = guardPending(data);
  const hint = guardHint(t, data.ssh_guard, pending);
  const high = ssh && ssh.failed >= settings.ssh_threshold;
  const service = (v: boolean | null) =>
    typeof v !== 'boolean'
      ? t('нет данных', 'unknown')
      : v
        ? t('работает', 'running')
        : t('неактивна', 'inactive');
  return (
    <Card className={s.stack} data-ssh-sample={status}>
      <div className={s.line}>
        <h3>{t('Входы по SSH', 'SSH authentication')}</h3>
        {ssh && (
          <p>
            {t('За 5 минут', '5-minute sample')} · {date(ssh.at)}
          </p>
        )}
      </div>
      {ssh ? (
        <>
          <div className={high || partial ? s.warn : s.normal} role="status">
            {high && <strong>{t('Частые отказы SSH', 'Frequent SSH denials')}</strong>}
            {!high && !partial && <strong>{t('Отказы ниже порога', 'Denials below threshold')}</strong>}
            {partial && (
              <strong>
                {t('Неполная выборка. Значения могут быть выше.', 'Partial sample. Counts may be higher.')}
              </strong>
            )}
            <span>
              {t('Порог оповещения', 'Alert threshold')} · {settings.ssh_threshold}
              {high &&
                t('. Проверьте журнал входов на сервере панели.', '. Review the panel host sign-in log.')}
            </span>
          </div>
          <Stats
            rows={[
              [t('Отказы', 'Denied'), number(ssh.failed)],
              [t('Успешные входы', 'Successful logins'), number(ssh.accepted)],
              [t('Источники отказов', 'Sources of denials'), number(ssh.sources)],
              [t('Максимум с адреса', 'Peak per address'), number(ssh.peak)],
            ]}
          />
        </>
      ) : (
        <div className={at ? s.warn : s.normal} role="status">
          <strong>{t('Нет свежих данных', 'No fresh data')}</strong>
          {status === 'invalid' && (
            <span>{t('Время или счётчики SSH некорректны. ', 'Invalid SSH timestamp or counters. ')}</span>
          )}
          {status === 'stale' && !stale && (
            <span>{t('Сводке SSH больше 150 секунд. ', 'The SSH summary is older than 150 seconds. ')}</span>
          )}
          {events.some((e) => e.active && e.kind === 'ssh') &&
            t('Предупреждение об отказах SSH остаётся открытым. ', 'The SSH denial alert remains open. ')}
          {!!at &&
            !stale &&
            t(
              'Частота входов неизвестна. Проверьте axottle-ssh.timer и права на чтение сводки.',
              'Sign-in rates are unknown. Check axottle-ssh.timer and summary read permissions.',
            )}
        </div>
      )}
      <div className={s.divider} data-ssh-guard={data.ssh_guard}>
        <div className={s.line}>
          <b>
            {t('Правило SSH в Fail2Ban', 'Fail2Ban SSH rule')} ·{' '}
            <span className={pending || (hint && data.ssh_guard !== 'external') ? s.hot : undefined}>
              {guardLabel(t, data.ssh_guard, pending)}
            </span>
          </b>
          <a className={s.action} href="/new/settings?tab=general">
            {t('Настройки защиты', 'Protection settings')}
          </a>
        </div>
        {hint && <p>{hint}</p>}
        {ssh && (
          <div className={s.services}>
            <span>Fail2Ban · {service(ssh.fail2ban)}</span>
            <span>CrowdSec · {service(ssh.crowdsec)}</span>
          </div>
        )}
        {ssh && !hint && (
          <p>
            {t(
              'Статус службы не подтверждает блокировку попыток входа.',
              'Service status alone does not confirm enforcement.',
            )}
          </p>
        )}
      </div>
    </Card>
  );
}

function Resources({ metrics }: { metrics?: Report['metrics'] }) {
  const t = useText();
  const title = <h3>{t('Ресурсы сервера', 'Server resources')}</h3>;
  if (!metrics || Object.values(metrics).every((v) => v == null)) {
    return (
      <Card className={s.stack}>
        {title}
        <p>{t('Нет данных о нагрузке и сетевом обмене.', 'No resource or network usage data.')}</p>
      </Card>
    );
  }
  const { number } = format(t);
  const missing = t('Нет данных', 'No data');
  const rate = (v: number | null) =>
    v == null
      ? missing
      : v >= 1048576
        ? number(v / 1048576) + ' MiB/s'
        : v >= 1024
          ? number(v / 1024) + ' KiB/s'
          : number(v) + ' B/s';
  const meters: [string, number | null][] = [
    ['CPU', metrics.cpu_percent],
    ['RAM', metrics.ram_percent],
    [t('Диск Core', 'Core disk'), metrics.disk_percent],
  ];
  return (
    <Card className={s.stack}>
      {title}
      {meters.map(([k, v]) => (
        <div key={k}>
          <div className={s.line}>
            <b>{k}</b>
            <span>{v == null ? missing : number(v) + '%'}</span>
          </div>
          {v != null && (
            <div className={s.meter}>
              <div data-hot={v >= 90} style={{ width: v + '%' }} />
            </div>
          )}
        </div>
      ))}
      {metrics.disk_percent != null && metrics.disk_percent >= 90 && (
        <div className={s.warn}>
          {t('Проверьте свободное место на диске Core.', 'Check free space on the Core disk.')}
        </div>
      )}
      <div className={s.divider}>
        <div className={s.line}>
          <b>{t('Приём', 'Receive')}</b>
          {rate(metrics.rx_bytes_sec)}
        </div>
        <div className={s.line}>
          <b>{t('Передача', 'Transmit')}</b>
          {rate(metrics.tx_bytes_sec)}
        </div>
        <p>{t('Linux · все интерфейсы, кроме loopback', 'Linux · all network interfaces except loopback')}</p>
      </div>
    </Card>
  );
}

function Trend({ at, days, history }: { at: number; days: number; history: Report['history'] }) {
  const t = useText();
  const { date, number } = format(t);
  const [selected, pick] = useState<number>();
  const step = days === 1 ? 1 : 24;
  const first = at - (at % 3600) - (days * 24 - 1) * 3600;
  const buckets = Array.from({ length: (days * 24) / step }, (_, i) => ({
    at: first + i * step * 3600,
    requests: 0,
    limited: 0,
    hours: 0,
  }));
  for (const h of history) {
    const b = buckets[Math.floor((h.at - first) / (step * 3600))];
    if (b) {
      b.requests += h.requests;
      b.limited += h.limited;
      b.hours++;
    }
  }
  const max = Math.max(1, ...buckets.map((b) => b.requests));
  const label = (b: (typeof buckets)[number]) =>
    date(b.at) +
    ' · ' +
    (b.hours
      ? t('Запросы', 'Requests') +
        ' · ' +
        number(b.requests) +
        ' · HTTP 429 · ' +
        number(b.limited) +
        (step > 1 ? ' · ' + b.hours + '/24 ' + t('ч', 'h') : '')
      : t('Нет записей', 'No records'));
  const focus =
    buckets.find((b) => b.at === selected) ?? buckets.findLast((b) => b.hours > 0) ?? buckets.at(-1)!;
  return (
    <div className={s.trend}>
      <div className={s.chart} role="group" aria-label={t('Динамика запросов', 'Request history')}>
        {buckets.map((b) => (
          <button
            type="button"
            key={b.at}
            data-empty={!b.hours}
            aria-label={label(b)}
            aria-pressed={b === focus}
            onClick={() => pick(b.at)}
            onFocus={() => pick(b.at)}
            onMouseEnter={() => pick(b.at)}
          >
            <span style={{ height: Math.max(b.requests ? 3 : 0, (b.requests / max) * 100) + '%' }} />
          </button>
        ))}
      </div>
      <div className={s.line}>
        <p>{step === 1 ? t('По часам', 'Hourly') : t('По 24 часа', '24-hour intervals')}</p>
        <p>{label(focus)}</p>
      </div>
    </div>
  );
}

function History({ data, days }: { data: Readings; days: number }) {
  const t = useText();
  const { history, events, at } = data;
  const { date, number } = format(t);
  const names = eventNames(t);
  const [count, show] = useState(6);
  const sum = (key: 'requests' | 'limited' | 'denied' | 'errors') =>
    number(history.reduce((n, h) => n + h[key], 0));
  const active = events.filter((e) => e.active);
  const ordered = [...active, ...events.filter((e) => !e.active)];
  return (
    <>
      {history.length ? (
        <>
          <p>
            {t('Часов с данными', 'Hours with data')} · {history.length} / {days * 24}
          </p>
          <Stats
            rows={[
              [t('Запросы', 'Requests'), sum('requests')],
              [t('Ограничено', 'Throttled'), sum('limited')],
              [t('Отказы', 'Denied'), sum('denied')],
              [t('Ошибки', 'Errors'), sum('errors')],
            ]}
          />
          <Trend at={at} days={days} history={history} />
        </>
      ) : (
        <p>{t('За этот период нет записей HTTP.', 'No HTTP records in this period.')}</p>
      )}
      <div className={s.divider}>
        <div className={s.line}>
          <h3>
            {t('События безопасности', 'Security events')} · {events.length}
          </h3>
        </div>
        {!events.length && <p>{t('За этот период событий нет.', 'No events in this period.')}</p>}
        {ordered.slice(0, Math.max(count, active.length)).map((e) => (
          <div className={s.event} key={e.kind + '-' + e.start}>
            <div>
              <b>{Object.hasOwn(names, e.kind) ? names[e.kind] : e.kind}</b>
              <p>
                {date(e.start)} · {t('Последний сигнал', 'Last signal')} {date(e.last)}
                {e.delivered ? ' · Telegram ✓' : ''}
              </p>
            </div>
            <div className={s.services}>
              <b className={e.active ? s.hot : undefined}>
                {!e.active
                  ? t('Завершено', 'Ended')
                  : data.stale
                    ? t('Активно при замере', 'Active at last sample')
                    : t('Активно', 'Active')}
              </b>
              {e.kind !== 'ssh_lost' && (
                <p>
                  {t('Пик', 'Peak')} · {number(e.peak)}
                </p>
              )}
            </div>
          </div>
        ))}
        {events.length > Math.max(count, active.length) && (
          <Button variant="outline" size="sm" onClick={() => show(count + 10)}>
            {t('Показать ещё', 'Show more')}
          </Button>
        )}
      </div>
    </>
  );
}

function deliveryHint(t: Text, { notification, settings }: Report, enabled: boolean) {
  if (notification === 'unconfigured') {
    return enabled
      ? t(
          'Для сохранения снимите отметку или настройте канал владельца в Core.',
          'Clear the checkbox or configure the owner channel in Core to save.',
        )
      : t(
          'Для подключения укажите токен и чат владельца в настройках запуска Core.',
          'Set the owner chat and bot token in the Core environment.',
        );
  }
  if (!enabled) return;
  if (settings.protection_paused)
    return t('Отправка начнётся после возобновления автозащиты.', 'Delivery starts once protection resumes.');
  switch (notification) {
    case 'failed':
      return t(
        'При активном событии Core повторит попытку доставки.',
        'Core retries delivery for active events.',
      );
    case 'ready':
      return t('Канал настроен. Доставка ещё не проверена.', 'Channel configured. Delivery is unverified.');
    case 'sent':
      return t('Последнее оповещение доставлено.', 'Last alert delivered.');
  }
}

type Result = 'conflict' | 'error' | number; // The confirmed settings revision on success.

function Editor({
  data,
  busy,
  offline,
  save,
}: {
  data: Report;
  busy: boolean;
  offline: boolean;
  save: (policy: Settings) => Promise<Result>;
}) {
  const t = useText();
  const { settings, notification } = data;
  const [draft, edit] = useState<Settings>();
  const [result, notify] = useState<Result>();
  const policy = draft ?? settings;
  const changed = policy.revision !== settings.revision;
  const conflict = changed || result === 'conflict';
  const unavailable = notification === 'unconfigured';
  const needsChannel = unavailable && policy.telegram;
  const hint = deliveryHint(t, data, policy.telegram);
  const names = eventNames(t);
  const labels: Record<Field, string> = {
    login_rps: t('Вход и первичная настройка', 'Login and setup'),
    api_rps: 'API',
    web_rps: t('Страницы и файлы', 'Pages and files'),
    ssh_threshold: names.ssh,
    login_threshold: names.login,
    limited_threshold: names.limited,
    denied_threshold: names.denied,
  };
  function update(next?: Settings) {
    const dirty =
      next && (next.telegram !== settings.telegram || fields.some(([k]) => next[k] !== settings[k]));
    edit(dirty ? next : undefined);
    notify(undefined);
  }
  const inputs = (items: typeof fields) => (
    <div className={s.fields}>
      {items.map(([k, min, max]) => (
        <label key={k}>
          {labels[k]}
          <Input
            aria-label={labels[k]}
            type="number"
            step={1}
            min={min}
            max={max}
            required
            aria-invalid={!Number.isSafeInteger(policy[k]) || policy[k] < min || policy[k] > max}
            value={policy[k] || ''}
            onChange={(e) => update({ ...policy, [k]: Number(e.target.value) })}
          />
          <small>
            {min}–{max}
            {policy[k] !== settings[k] && (
              <strong className={s.change}>
                {t('Действует', 'In effect')} · {settings[k]}
              </strong>
            )}
          </small>
        </label>
      ))}
    </div>
  );
  const valid = fields.every(
    ([k, min, max]) => Number.isSafeInteger(policy[k]) && policy[k] >= min && policy[k] <= max,
  );
  const canSave = !!draft && valid && !busy && !offline && !conflict && !needsChannel;
  return (
    <Card>
      <details>
        <summary>{t('Лимиты и оповещения', 'Limits and alerts')}</summary>
        <form
          data-defense-draft={!!draft}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!canSave || !draft) return;
            notify(undefined);
            const outcome = await save(draft);
            if (typeof outcome === 'number') edit(undefined);
            notify(outcome);
          }}
        >
          {draft && (
            <div className={s.draft} role="status">
              <strong>{t('Есть несохранённые изменения', 'Unsaved changes')}</strong>
              <span>
                {t('Версия настроек', 'Settings version')} · {settings.revision}
              </span>
            </div>
          )}
          <fieldset className={s.stack} disabled={busy || conflict}>
            <div className={s.stack}>
              <h3>{t('Запросов в секунду с одного источника', 'Requests per second per source')}</h3>
              <p>
                {t(
                  'Лимиты общие для всех проектов. Пользователи одного IP делят лимит.',
                  'Limits apply across projects. Users behind one IP share a limit.',
                )}
              </p>
              {inputs(fields.slice(0, 3))}
            </div>
            <div className={s.divider}>
              <h3>{t('Пороги оповещений', 'Alert thresholds')}</h3>
              <p>
                {t(
                  'Порог SSH учитывает все адреса и не меняет правило блокировки. Для 401 и 403 нужна доля от 20%. Запрос кода 2FA тоже может вернуть 401.',
                  'The SSH threshold covers all addresses and leaves the blocking rule unchanged. HTTP 401 and 403 require a 20% share. A 2FA prompt can return 401.',
                )}
              </p>
              {inputs(fields.slice(3))}
            </div>
            <div className={s.divider}>
              <h3>Telegram</h3>
              <label className={s.check}>
                <input
                  type="checkbox"
                  checked={policy.telegram}
                  disabled={unavailable && !policy.telegram}
                  onChange={(e) => update({ ...policy, telegram: e.target.checked })}
                />
                {t('Отправлять сводки владельцу', 'Send summaries to owner')}
              </label>
              {policy.telegram !== settings.telegram && (
                <strong className={s.change}>
                  {t('Действует', 'In effect')} · {settings.telegram ? t('Вкл.', 'On') : t('Выкл.', 'Off')}
                </strong>
              )}
              {hint && <p>{hint}</p>}
            </div>
          </fieldset>
          <div className={s.divider}>
            {conflict ? (
              <div role="alert" className={s.warn}>
                {changed
                  ? t(
                      'Настройки изменились в другой вкладке. Сбросьте правки, чтобы загрузить текущие значения.',
                      'Settings changed elsewhere. Discard edits to load current values.',
                    )
                  : t(
                      'Версия настроек устарела. Обновите сводку перед сбросом правок.',
                      'Settings are out of date. Refresh the report before discarding edits.',
                    )}
              </div>
            ) : result === 'error' ? (
              <div role="alert" className={s.warn}>
                {t(
                  'Сохранение не подтверждено. Проверьте значения и хранилище Core.',
                  'Save not confirmed. Check the values and Core storage.',
                )}
              </div>
            ) : offline ? (
              <p role="status">
                {t('Сохранение доступно после обновления сводки.', 'Refresh the report to enable saving.')}
              </p>
            ) : (
              result === settings.revision && (
                <p role="status">{t('Настройки сохранены', 'Settings saved')}</p>
              )
            )}
            <div className={s.controls}>
              <Button type="submit" disabled={!canSave} loading={busy}>
                {t('Сохранить', 'Save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!draft || busy || (conflict && !changed)}
                onClick={() => update()}
              >
                {t('Сбросить правки', 'Discard edits')}
              </Button>
            </div>
          </div>
        </form>
      </details>
    </Card>
  );
}

function denied(error: unknown) {
  return error instanceof APIError && (error.status === 401 || error.status === 403);
}

export function Defense() {
  const t = useText();
  const [days, range] = useState(1);
  const [snapshot, set] = useState<{ data: Report; days: number }>();
  const [failure, fail] = useState<'access' | 'read'>();
  const [tick, refresh] = useState(0);
  const [reading, loading] = useState(false);
  const now = useSampleClock(snapshot?.data);
  const [busy, lock] = useState(false);
  const seq = useRef(0);
  const writing = useRef(false);
  const path = 'panel/security?days=' + days;
  useEffect(() => {
    const ctrl = new AbortController();
    const stop = pollVisible(async () => {
      if (writing.current) return;
      const id = ++seq.current;
      loading(true);
      try {
        const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(30000)]);
        const data = checked(await request<Report>(path, { signal, project: '' }));
        if (id !== seq.current) return;
        set({ data, days });
        fail(undefined);
      } catch (error) {
        if (ctrl.signal.aborted || (id !== seq.current && !denied(error))) return;
        if (denied(error)) {
          // A pending PUT must never remount the editor after access was denied.
          ++seq.current;
          loading(false);
          set(undefined);
          fail('access');
        } else {
          // Keep the editor mounted during a transient outage, but hide stale readings.
          fail('read');
        }
      } finally {
        if (id === seq.current) loading(false);
      }
    }, pollSeconds * 1000);
    return () => {
      ++seq.current;
      stop();
      ctrl.abort();
    };
  }, [tick, path, days]);

  async function save(policy: Settings): Promise<Result> {
    if (writing.current) return 'error';
    writing.current = true;
    const id = ++seq.current;
    loading(false);
    lock(true);
    try {
      const data = checked(
        await request<Report>(path, {
          method: 'PUT',
          body: policy,
          project: '',
          signal: AbortSignal.timeout(30000),
        }),
      );
      if (id !== seq.current || data.settings.revision <= policy.revision) throw Error();
      const p = data.settings;
      if (
        p.revision === policy.revision + 1 &&
        (p.telegram !== policy.telegram ||
          p.protection_paused !== policy.protection_paused ||
          !!p.fail2ban_enabled !== !!policy.fail2ban_enabled ||
          fields.some(([k]) => p[k] !== policy[k]))
      )
        throw Error();
      set({ data, days });
      fail(undefined);
      return data.settings.revision === policy.revision + 1 ? data.settings.revision : 'conflict';
    } catch (error) {
      if (id !== seq.current) return 'error';
      if (denied(error)) {
        set(undefined);
        fail('access');
      } else {
        fail('read');
        refresh((n) => n + 1);
      }
      return error instanceof APIError && error.status === 409 ? 'conflict' : 'error';
    } finally {
      writing.current = false;
      lock(false);
    }
  }

  const data = snapshot?.data;
  const current = !failure && data ? readings(data, now) : undefined;
  const periods = [
    [1, t('24 часа', '24 hours')],
    [7, t('7 дней', '7 days')],
    [30, t('30 дней', '30 days')],
  ] as const;
  return (
    <section className={s.root} data-defense>
      <div className={s.header}>
        <div>
          <h2>{t('Сервер панели', 'Panel server')}</h2>
          <p>
            {t(
              'Мониторинг Core для всех проектов · опрос каждые 30 с. Проверки нод — на вкладке «Ноды».',
              'Core monitoring across projects · refreshes every 30 s. See Nodes for managed node checks.',
            )}
          </p>
        </div>
        <Button
          size="icon"
          variant="outline"
          aria-label={t('Обновить сервер', 'Refresh server')}
          loading={reading}
          disabled={busy}
          onClick={() => refresh((n) => n + 1)}
        >
          {!reading && <RefreshCw size={16} />}
        </Button>
      </div>
      {failure ? (
        <div className={s.warn} role="alert">
          {failure === 'access'
            ? t(
                'Для просмотра нужна сессия владельца установки.',
                'An installation owner session is required.',
              )
            : t(
                'Сводка недоступна. Проверьте связь с Core и повторите обновление.',
                'Report unavailable. Check the Core connection and refresh.',
              )}
        </div>
      ) : (
        !data && <p role="status">{t('Загружаем сводку…', 'Loading overview…')}</p>
      )}
      {current && <Monitoring data={current} />}
      {current && (
        <div className={s.pair}>
          <Logins data={current} />
          <Resources metrics={current.at && !current.stale ? current.metrics : undefined} />
        </div>
      )}
      {data && <Editor data={data} busy={busy} offline={!!failure} save={save} />}
      {data && (
        <Card className={s.stack}>
          <div className={s.line}>
            <h3>{t('История панели', 'Panel history')}</h3>
            <div className={s.controls}>
              {periods.map(([n, label]) => (
                <Button
                  size="sm"
                  key={n}
                  variant={days === n ? 'primary' : 'outline'}
                  aria-pressed={days === n}
                  disabled={busy}
                  onClick={() => range(n)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </div>
          {!current ? (
            <p>
              {t('Не удалось получить историю за этот период.', 'Could not load history for this period.')}
            </p>
          ) : snapshot?.days === days ? (
            <History key={days} days={days} data={current} />
          ) : (
            <p role="status">{t('Загружаем историю…', 'Loading history…')}</p>
          )}
        </Card>
      )}
    </section>
  );
}
