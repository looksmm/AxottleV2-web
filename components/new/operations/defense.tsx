'use client';
import { useState, useEffect, useRef } from 'react';
import { ArrowUpRight, Bell, Gauge, RefreshCw, ShieldAlert } from 'lucide-react';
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
type Backup = {
  checked_at: number;
  state: 'fresh' | 'stale' | 'empty' | 'missing' | 'invalid' | 'unavailable';
  backup_at: string;
  interval_hours: number;
  duration_seconds: number;
  restore_at?: string;
  restore_ok?: boolean;
  encrypted: boolean;
  offsite: boolean;
};
type Report = {
  backup?: Backup;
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

function checked(v: Report & { ok?: boolean; success?: boolean; error?: unknown; error_message?: unknown }) {
  const p = v?.settings;
  if (
    !p ||
    v.ok === false ||
    v.success === false ||
    v.error ||
    v.error_message ||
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
        typeof e.delivered !== 'boolean' ||
        !timestamp(e.start) ||
        !timestamp(e.last) ||
        e.last < e.start ||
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

function channelState({ settings, notification }: Report, offline = false) {
  if (offline) return 'offline';
  if (notification === 'unconfigured') return 'unconfigured';
  if (!settings.telegram) return 'disabled';
  if (settings.protection_paused) return 'paused';
  switch (notification) {
    case 'failed':
    case 'sent':
    case 'ready':
      return notification;
    default:
      return 'unknown';
  }
}

function delivery(t: Text, notification: ReturnType<typeof channelState>) {
  switch (notification) {
    case 'offline':
      return t('Сводка недоступна', 'Report unavailable');
    case 'unconfigured':
      return t('Нет канала', 'No channel');
    case 'disabled':
      return t('Выключены', 'Disabled');
    case 'paused':
      return t('На паузе', 'Paused');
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
            {delivery(t, channelState(data))}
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
  const rule = pending
    ? 'pending'
    : data.ssh_guard === 'external'
      ? 'external'
      : hint
        ? 'warning'
        : data.ssh_guard === 'active' || data.ssh_guard === 'optin_on'
          ? 'enabled'
          : 'disabled';
  const targetOn = data.ssh_guard.startsWith('optin_')
    ? settings.fail2ban_enabled
    : !settings.protection_paused;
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
      <div className={s.rule} data-ssh-guard={data.ssh_guard} data-rule-state={rule}>
        <div className={s.line}>
          <b className={s.ruleHeading}>
            {t('Правило SSH в Fail2Ban', 'Fail2Ban SSH rule')} ·{' '}
            <span className={s.status}>{guardLabel(t, data.ssh_guard, pending)}</span>
          </b>
          <a className={s.action} href="/new/settings?tab=general">
            {t('Настройки защиты', 'Protection settings')} <ArrowUpRight aria-hidden size={15} />
          </a>
        </div>
        {pending && (
          <p className={s.transition}>
            <strong>
              {t('Сейчас', 'Current')} · {guardLabel(t, data.ssh_guard, false)}
            </strong>
            <span>
              {t('Запрошено', 'Requested')} · {targetOn ? t('Включить', 'Enable') : t('Выключить', 'Disable')}
            </span>
          </p>
        )}
        {hint ? (
          <p>{hint}</p>
        ) : (
          <p>
            {data.ssh_guard.startsWith('optin_')
              ? t(
                  'Отдельное правило SSH не зависит от паузы автозащиты панели.',
                  'The separate SSH rule is independent of panel protection.',
                )
              : t('Этим правилом управляет автозащита панели.', 'Panel protection controls this rule.')}
          </p>
        )}
        {ssh && (
          <div className={s.services}>
            <small>{t('Службы при замере', 'Services at sample time')}</small>
            <span>Fail2Ban · {service(ssh.fail2ban)}</span>
            <span>CrowdSec · {service(ssh.crowdsec)}</span>
          </div>
        )}
      </div>
    </Card>
  );
}

function receiptTime(value?: string) {
  return typeof value === 'string' && /(?:Z|\+00:00)$/.test(value)
    ? Math.floor(Date.parse(value) / 1000)
    : NaN;
}

function backupView(receipt: Backup | undefined, now: number) {
  if (!receipt || !timestamp(receipt.checked_at)) return { state: 'invalid' as const };
  if (Math.abs(receipt.checked_at - now) > 90) return { state: 'outdated' as const };
  switch (receipt.state) {
    case 'empty':
    case 'missing':
    case 'unavailable':
      return { state: receipt.state };
    case 'fresh':
    case 'stale':
      break;
    default:
      return { state: 'invalid' as const };
  }
  const created = receiptTime(receipt.backup_at);
  const tested = receiptTime(receipt.restore_at);
  if (
    !timestamp(created) ||
    created > receipt.checked_at ||
    !countValue(receipt.interval_hours) ||
    receipt.interval_hours < 1 ||
    receipt.interval_hours > 0xffffffff ||
    !countValue(receipt.duration_seconds) ||
    typeof receipt.offsite !== 'boolean' ||
    typeof receipt.encrypted !== 'boolean' ||
    (receipt.restore_at
      ? !timestamp(tested) || tested > receipt.checked_at || typeof receipt.restore_ok !== 'boolean'
      : receipt.restore_ok !== undefined && receipt.restore_ok !== false)
  )
    return { state: 'invalid' as const };
  const due = created + receipt.interval_hours * 3600;
  return {
    state:
      receipt.state === 'stale' || Math.max(now, receipt.checked_at) > due
        ? ('stale' as const)
        : ('fresh' as const),
    receipt,
    created,
    tested,
    due,
  };
}

function Recovery({ data, now, view }: { data: Readings; now: number; view: ReturnType<typeof backupView> }) {
  const t = useText();
  const { state, receipt } = view;
  const { date, number } = format(t);
  const disk = data.at && !data.stale ? data.metrics?.disk_percent : null;
  const space = typeof disk === 'number' && disk >= 0 && disk <= 100 ? 100 - disk : null;
  const titles = {
    fresh: t('Копия по расписанию', 'Backup on time'),
    stale: t('Копия просрочена', 'Backup overdue'),
    empty: t('Пустой отчёт', 'Empty report'),
    missing: t('Отчёта пока нет', 'No report yet'),
    invalid: t('Неверный отчёт', 'Invalid report'),
    unavailable: t('Отчёт недоступен', 'Report unavailable'),
    outdated: t('Состояние устарело', 'Status out of date'),
  };
  const hints = {
    empty: t(
      'Проверьте, завершилась ли запись отчёта.',
      'Check whether the job finished writing its report.',
    ),
    missing: t(
      'Проверьте расписание копирования и создание отчёта на сервере.',
      'Check the backup schedule and report generation on the host.',
    ),
    invalid: t('Проверьте даты, формат и поля отчёта.', 'Check the report dates, format and fields.'),
    unavailable: t('Проверьте доступ Core к файлу отчёта.', 'Check Core’s access to the report file.'),
    outdated: t(
      'Обновите сводку и проверьте часы сервера и устройства.',
      'Refresh the overview and check the server and device clocks.',
    ),
  };
  const age = receipt ? Math.max(now, receipt.checked_at) - view.created : 0;
  const relative = new Intl.RelativeTimeFormat(t('ru', 'en'));
  const elapsed =
    age < 60
      ? t('Меньше минуты назад', 'Less than a minute ago')
      : age < 3600
        ? relative.format(-Math.floor(age / 60), 'minute')
        : age < 86400
          ? relative.format(-Math.floor(age / 3600), 'hour')
          : relative.format(-Math.floor(age / 86400), 'day');
  const restore = !receipt?.restore_at
    ? 'missing'
    : !receipt.restore_ok
      ? 'failed'
      : view.tested < view.created
        ? 'previous'
        : 'passed';
  const restoreText = {
    missing: t('Нет проверки', 'Not tested'),
    failed: t('Ошибка', 'Failed'),
    previous: t('Успех до этой копии', 'Passed before this backup'),
    passed: t('Успешно', 'Passed'),
  };
  return (
    <Card className={s.stack}>
      <div className={s.line} data-backup-state={state}>
        <h3>{t('Резервные копии и восстановление', 'Backups and recovery')}</h3>
        <span className={s.status}>{titles[state]}</span>
      </div>
      <dl className={s.backup}>
        {receipt ? (
          <>
            <div>
              <dt>{t('Последняя копия', 'Latest backup')}</dt>
              <dd>{elapsed}</dd>
              <dd>
                <time dateTime={receipt.backup_at}>{date(view.created)}</time> ·{' '}
                {number(receipt.duration_seconds)} {t('с', 's')}
              </dd>
            </div>
            <div data-restore-state={restore}>
              <dt>{t('Пробное восстановление', 'Test restore')}</dt>
              <dd>{restoreText[restore]}</dd>
              <dd>
                {receipt.restore_at ? (
                  <time dateTime={receipt.restore_at}>{date(view.tested)}</time>
                ) : (
                  t('Проверьте копию на отдельном стенде.', 'Test the backup in isolation.')
                )}
              </dd>
            </div>
            <div data-protected={receipt.offsite && receipt.encrypted}>
              <dt>{t('Хранение копии', 'Backup storage')}</dt>
              <dd>{receipt.offsite ? t('Вне сервера', 'Offsite') : t('На сервере', 'On host')}</dd>
              <dd>
                {receipt.encrypted ? t('Зашифровано', 'Encrypted') : t('Без шифрования', 'Unencrypted')}
              </dd>
            </div>
          </>
        ) : (
          <div className={s.noReceipt}>
            <dt>
              {t(
                'Возраст копии и проверка восстановления неизвестны',
                'Backup age and restore status are unknown',
              )}
            </dt>
            <dd>{hints[state]}</dd>
          </div>
        )}
        <div data-core-space={space === null ? 'unknown' : 'measured'}>
          <dt>{t('Свободно на диске Core', 'Free on Core disk')}</dt>
          <dd>{space === null ? t('Нет замера', 'No sample') : number(space) + '%'}</dd>
          {space !== null && (
            <dd>
              {t('Замер', 'Sampled')} · {date(data.at)}
            </dd>
          )}
        </div>
      </dl>
      {receipt && (
        <div className={s.line}>
          <small>
            {t('Интервал', 'Interval')} · {number(receipt.interval_hours)} {t('ч', 'h')}
          </small>
          {state === 'stale' ? (
            <b>{t('Проверьте последний запуск копирования.', 'Check the last backup run.')}</b>
          ) : (
            <small>
              {t('Следующая копия до', 'Next backup due')} · {date(view.due)}
            </small>
          )}
        </div>
      )}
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
                {e.delivered && t(' · Telegram принял сводку', ' · Summary accepted by Telegram')}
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

function deliveryHint(t: Text, state: ReturnType<typeof channelState>, enabled: boolean) {
  switch (state) {
    case 'offline':
      return t(
        'Состояние канала не подтверждено. Обновите сводку.',
        'Refresh the report to verify the channel status.',
      );
    case 'unconfigured':
      return enabled
        ? t(
            'Отправка недоступна. Снимите отметку или настройте канал владельца в Core.',
            'Alerts are unavailable. Clear the checkbox or configure the owner channel in Core.',
          )
        : t(
            'Укажите токен бота и чат владельца в настройках запуска Core.',
            'Set the owner chat and bot token in the Core environment.',
          );
    case 'disabled':
      return t(
        'Отправка выключена. События панели остаются в истории.',
        'Alerts are off. Panel events still appear in the history.',
      );
    case 'paused':
      return t(
        'Пока автозащита на паузе, Core не отправляет сводки.',
        'Core does not send summaries while protection is paused.',
      );
    case 'failed':
      return t(
        'Последний запрос завершился ошибкой. Повтор возможен не раньше чем через 5 минут.',
        'The last request failed. Core waits at least 5 minutes before retrying.',
      );
    case 'ready':
      return t('Канал настроен. Отправка ещё не проверена.', 'Channel configured. No delivery attempt yet.');
    case 'sent':
      return t(
        'Telegram принял последнюю сводку. Прочтение не отслеживается.',
        'Telegram accepted the last summary. Read receipts are unavailable.',
      );
    default:
      return t('Проверьте канал владельца в Core.', 'Check the owner channel in Core.');
  }
}

type Draft = Omit<Settings, Field> & Record<Field, string | number>;
function validField(value: number | string, min: number, max: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}
function validPolicy(p: Draft): p is Settings {
  return fields.every(([key, min, max]) => validField(p[key], min, max));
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
  const [draft, edit] = useState<Draft>();
  const submitting = useRef(false);
  const [result, notify] = useState<Result>();
  const policy = draft ?? settings;
  const changed = policy.revision !== settings.revision;
  const conflict = changed || result === 'conflict';
  const channel = channelState(data, offline);
  const unavailable = !['ready', 'failed', 'sent'].includes(notification);
  const needsChannel =
    policy.telegram && (notification === 'unconfigured' || (!settings.telegram && unavailable));
  const pendingAlerts = policy.telegram !== settings.telegram;
  const hint = deliveryHint(t, channel, policy.telegram);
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
  function update(next?: Draft) {
    const dirty =
      next && (next.telegram !== settings.telegram || fields.some(([k]) => next[k] !== settings[k]));
    edit(dirty ? next : undefined);
    notify(undefined);
  }
  const inputs = (items: typeof fields) => (
    <div className={s.fields}>
      {items.map(([k, min, max]) => {
        const invalid = !validField(policy[k], min, max);
        const change = policy[k] !== settings[k];
        return (
          <label key={k} data-field={k} data-edited={change}>
            <span>{labels[k]}</span>
            <Input
              aria-label={labels[k]}
              aria-describedby={'defense-' + k}
              type="number"
              inputMode="numeric"
              step={1}
              min={min}
              max={max}
              required
              aria-invalid={invalid}
              value={policy[k]}
              onChange={(e) => {
                const raw = e.target.value;
                // Number() alone accepts exponents and can round fractions to a whole threshold.
                const value = /^[0-9]+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : raw;
                update({ ...policy, [k]: value });
              }}
            />
            <small id={'defense-' + k}>
              <span>
                {invalid && t('Нужно целое число ', 'Enter a whole number ')}
                {min}–{max}
              </span>
              {change && (
                <strong className={s.change}>
                  {offline ? t('Было', 'Last known') : t('Действует', 'In effect')} · {settings[k]}
                </strong>
              )}
            </small>
          </label>
        );
      })}
    </div>
  );
  const valid = validPolicy(policy);
  const canSave = !!draft && valid && !busy && !offline && !conflict && !needsChannel;
  return (
    <Card>
      <details>
        <summary>
          <span>{t('Лимиты и оповещения', 'Limits and alerts')}</span>
          <small className={draft || offline ? s.change : undefined}>
            {offline
              ? t('Нет связи с Core', 'Core unavailable')
              : conflict
                ? t('Конфликт версий', 'Version conflict')
                : draft
                  ? t('Есть правки', 'Unsaved edits')
                  : t('Версия ', 'Version ') + settings.revision}
          </small>
        </summary>
        <form
          data-defense-draft={!!draft}
          onSubmit={async (e) => {
            e.preventDefault();
            if (!canSave || !draft || !validPolicy(draft) || submitting.current) return;
            submitting.current = true;
            notify(undefined);
            try {
              const outcome = await save(draft);
              if (typeof outcome === 'number') edit(undefined);
              notify(outcome);
            } finally {
              submitting.current = false;
            }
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
            <div className={s.alerts} data-defense-alerts data-channel={channel}>
              <div className={s.channel}>
                <div className={s.line}>
                  <h3 className={s.heading}>
                    <Bell aria-hidden size={18} />
                    {t('Telegram владельца', 'Owner Telegram alerts')}
                  </h3>
                  <span className={s.status} role="status">
                    {delivery(t, channel)}
                  </span>
                </div>
                <label className={s.check}>
                  <input
                    type="checkbox"
                    checked={policy.telegram}
                    disabled={unavailable && !policy.telegram}
                    aria-describedby="defense-channel"
                    onChange={(e) => update({ ...policy, telegram: e.target.checked })}
                  />
                  {t('Отправлять сводки владельцу', 'Send summaries to owner')}
                </label>
                {pendingAlerts && (
                  <strong className={s.change}>
                    {policy.telegram
                      ? t(
                          'Вы выбрали включение. Изменение не сохранено.',
                          'You selected On. This change is unsaved.',
                        )
                      : t(
                          'Вы выбрали отключение. Изменение не сохранено.',
                          'You selected Off. This change is unsaved.',
                        )}
                  </strong>
                )}
                <p id="defense-channel">{hint}</p>
              </div>
              <div className={s.coverage}>
                <strong>{t('Что входит в сводку', 'Summary contents')}</strong>
                <p>
                  {t(
                    'При настроенном канале, включённых оповещениях и активной автозащите Core может сообщить владельцу о следующих событиях.',
                    'Core can notify the owner when a channel is configured and both alerts and automatic protection are on.',
                  )}
                </p>
                <ul>
                  <li>
                    {t(
                      'Отказы при входе в панель и по SSH, потеря сводки SSH, заполнение диска.',
                      'Panel and SSH sign-in denials, loss of SSH data and low disk space.',
                    )}
                  </li>
                  <li>
                    {t(
                      'Ограничения HTTP 429, отказы 401 и 403, ошибки 5xx.',
                      'HTTP 429 limits, 401 and 403 denials, and 5xx errors.',
                    )}
                  </li>
                  <li>
                    {t(
                      'Число новых приостановок разрешённого автовосстановления защиты нод. Без имён и адресов, не чаще раза в 15 минут.',
                      'New suspensions of automatic protection recovery on nodes where you enabled it. Only the count is included, without names or addresses, at most once every 15 minutes.',
                    )}
                  </li>
                </ul>
              </div>
            </div>
            <div className={s.groups}>
              <div className={s.group} data-defense-limits>
                <h3 className={s.heading}>
                  <Gauge aria-hidden size={18} />
                  {t('Лимиты запросов', 'Request limits')}
                </h3>
                <p>
                  {t(
                    'Запросов в секунду с одного источника. Лимит общий для всех проектов и пользователей одного IPv4 или сети IPv6 /64.',
                    'Requests per second per source. All projects and users on the same IPv4 address or IPv6 /64 network share the limit.',
                  )}
                </p>
                {settings.protection_paused && !offline && (
                  <div className={s.notice}>
                    {t(
                      'Лимиты на источник приостановлены. Общие лимиты действуют.',
                      'Per-source limits are paused. Global limits still apply.',
                    )}
                  </div>
                )}
                {inputs(fields.slice(0, 3))}
                <p className={s.notice}>
                  {t(
                    'Краткие всплески допустимы. Ответ 429 возможен и при исчерпании общего лимита или слишком большом числе одновременных запросов.',
                    'Brief bursts are allowed. A global rate limit or too many concurrent requests can also trigger a 429 response.',
                  )}
                </p>
              </div>
              <div className={s.group} data-defense-thresholds>
                <h3 className={s.heading}>
                  <ShieldAlert aria-hidden size={18} />
                  {t('Пороги оповещений', 'Alert thresholds')}
                </h3>
                <p>
                  {t(
                    'SSH учитывает все адреса. Изменение порога не влияет на блокировки Fail2Ban.',
                    'SSH denials are counted across all addresses. The threshold does not affect Fail2Ban rules.',
                  )}
                </p>
                {inputs(fields.slice(3))}
                <p className={s.notice}>
                  {t(
                    'Для 401 и 403 нужна также доля от 20% запросов. Запрос кода 2FA тоже может вернуть 401.',
                    '401 and 403 responses must also account for at least 20% of requests. A 2FA prompt can return 401.',
                  )}
                </p>
              </div>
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
  const revision = useRef(0);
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
        signal.throwIfAborted();
        if (data.settings.revision < revision.current) throw Error();
        revision.current = data.settings.revision;
        set({ data, days });
        fail(undefined);
      } catch (error) {
        if (ctrl.signal.aborted || (id !== seq.current && !denied(error))) return;
        if (denied(error)) {
          // A pending PUT must never remount the editor after access was denied.
          ++seq.current;
          loading(false);
          revision.current = 0;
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
      const signal = AbortSignal.timeout(30000);
      const data = checked(
        await request<Report>(path, {
          method: 'PUT',
          body: policy,
          project: '',
          signal,
        }),
      );
      signal.throwIfAborted();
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
      revision.current = p.revision;
      set({ data, days });
      fail(undefined);
      return data.settings.revision === policy.revision + 1 ? data.settings.revision : 'conflict';
    } catch (error) {
      if (id !== seq.current) return 'error';
      if (denied(error)) {
        revision.current = 0;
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
  const backup = backupView(current?.backup, now);
  // A restore report can expire before Core's next sample, or during a delayed GET.
  const [, recheck] = useState(0);
  const expires = current?.backup?.checked_at;
  const due = backup.state === 'fresh' ? backup.due : Infinity;
  useEffect(() => {
    if (!expires || !timestamp(expires) || Math.abs(expires - now) > 90) return;
    const next = Math.min(due, expires + 90) + 1;
    const timer = setTimeout(() => recheck((n) => n + 1), Math.max(0, next * 1000 - Date.now()));
    return () => clearTimeout(timer);
  }, [due, expires, now]);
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
      {current && current.backup !== undefined && <Recovery data={current} now={now} view={backup} />}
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
