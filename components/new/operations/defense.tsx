'use client';
import { useState, useEffect, useRef } from 'react';
import { Bell, RefreshCw, ShieldAlert, Terminal } from 'lucide-react';
import { APIError, request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Card, CardHeader } from '../card';
import { Input } from '../input';
import { pollVisible } from './poll.cjs';
import s from './defense.module.css';

type Settings = {
  protection_paused: boolean;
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
const date = (v: number) =>
  new Date(v * 1000).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
const number = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: 1 });
const rate = (v: number | null) =>
  v == null ? '—' : v >= 1048576 ? number(v / 1048576) + ' MiB/s' : number(v / 1024) + ' KiB/s';

function Stats({ rows }: { rows: [string, string | number][] }) {
  return (
    <div className={s.stats}>
      {rows.map(([name, value]) => (
        <div key={name}>
          <p>{name}</p>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}

function Trend({ at, days, history }: { at: number; days: number; history: Report['history'] }) {
  const t = useText();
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
      ? b.requests.toLocaleString() + t(' запросов', ' requests') + ' · ' + b.limited + ' HTTP 429'
      : t('Нет записей', 'No records'));
  const focus = buckets[selected ?? -1] ?? buckets.at(-1)!;
  return (
    <div className={s.trend}>
      <div className={s.chart} role="group" aria-label={t('Динамика запросов', 'Request history')}>
        {buckets.map((b, i) => (
          <button
            type="button"
            key={b.at}
            aria-label={label(b)}
            aria-pressed={b === focus}
            onClick={() => pick(i)}
            onFocus={() => pick(i)}
            onMouseEnter={() => pick(i)}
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

export function Defense() {
  const t = useText();
  const [days, range] = useState(1);
  const [data, set] = useState<Report>();
  const [failed, fail] = useState(false);
  const [tick, refresh] = useState(0);
  const [draft, edit] = useState<Settings>();
  const [busy, lock] = useState(false);
  const [message, notify] = useState('');
  const [count, show] = useState(6);
  const seq = useRef(0);
  const path = 'panel/security?days=' + days;
  useEffect(() => {
    const ctrl = new AbortController();
    const stop = pollVisible(async () => {
      if (busy) return;
      const id = ++seq.current;
      try {
        const v = await request<Report>(path, { signal: ctrl.signal, project: '' });
        if (!v?.settings || !Array.isArray(v.events) || !Array.isArray(v.history)) throw Error();
        if (!ctrl.signal.aborted && id === seq.current) {
          set(v);
          fail(false);
        }
      } catch {
        if (!ctrl.signal.aborted && id === seq.current) {
          fail(true);
          set(undefined);
          edit(undefined);
        }
      }
    }, 30000);
    return () => {
      stop();
      ctrl.abort();
    };
  }, [tick, path, busy]);
  const reload = (
    <Button
      size="icon"
      variant="outline"
      aria-label={t('Обновить сервер', 'Refresh server')}
      disabled={busy}
      onClick={() => refresh(tick + 1)}
    >
      <RefreshCw size={16} />
    </Button>
  );
  if (!data)
    return (
      <div role="status" className={s.line}>
        {failed
          ? t(
              'Сводка недоступна. Проверьте сессию владельца и связь с Core.',
              'Report unavailable. Check your owner session and Core connection.',
            )
          : t('Загружаем сводку…', 'Loading overview…')}
        {failed && reload}
      </div>
    );
  const { metrics, ssh, settings, history, events, notification } = data;
  const policy = draft ?? settings;
  const active = events.filter((e) => e.active).length;
  const state = (v: boolean | null) =>
    v == null ? t('нет данных', 'unknown') : v ? t('работает', 'running') : t('неактивна', 'inactive');
  const names: Record<string, string> = {
    ssh: t('Отказы SSH за 5 минут', 'SSH denials in 5 minutes'),
    ssh_lost: t('Сводка SSH устарела', 'SSH data is stale'),
    login: t('Отказы при входе в панель за минуту', 'Panel login denials per minute'),
    limited: t('Ограничено за минуту · 429', 'Throttled per minute · 429'),
    denied: t('Отказы за минуту · 401 и 403', 'Access denials per minute · 401 and 403'),
    errors: t('Ошибки за минуту · 5xx', 'Server errors per minute · 5xx'),
    disk: t('Заполнено диска, %', 'Disk used, %'),
  };
  const labels: Record<string, string> = {
    unconfigured: t(
      'Для подключения укажите токен и чат владельца в настройках запуска Core.',
      'Set the owner chat and bot token in the Core environment.',
    ),
    ready: t(
      'Канал настроен. Доставка ещё не проверена.',
      'Channel configured. Delivery has not been verified yet.',
    ),
    failed: t(
      'Ошибка доставки. Core повторит попытку при активном событии.',
      'Delivery failed. Core retries for active alerts.',
    ),
    sent: t('Последнее оповещение доставлено.', 'Last alert delivered.'),
  };
  const fields: [
    Exclude<keyof Settings, 'revision' | 'telegram' | 'protection_paused'>,
    string,
    number,
    number,
  ][] = [
    ['login_rps', t('Вход и первичная настройка', 'Login and setup'), 1, 5],
    ['api_rps', 'API', 5, 120],
    ['web_rps', t('Страницы и файлы', 'Pages and files'), 10, 200],
    ['ssh_threshold', names.ssh, 3, 1000],
    ['login_threshold', names.login, 3, 1000],
    ['limited_threshold', names.limited, 1, 10000],
    ['denied_threshold', names.denied, 5, 1000],
  ];
  const inputs = (items: typeof fields) => (
    <div className={s.fields}>
      {items.map(([k, label, min, max]) => (
        <label key={k}>
          {label}
          <Input
            aria-label={label}
            type="number"
            step={1}
            min={min}
            max={max}
            required
            value={policy[k] || ''}
            onChange={(e) => {
              notify('');
              edit({ ...policy, [k]: Number(e.target.value) });
            }}
          />
          <small>
            {min}–{max}
          </small>
        </label>
      ))}
    </div>
  );
  const save = async () => {
    if (!draft || busy) return;
    seq.current++;
    lock(true);
    notify('');
    try {
      const v = await request<Report>(path, { method: 'PUT', body: draft, project: '' });
      set(v);
      edit(undefined);
      notify(t('Настройки сохранены', 'Settings saved'));
    } catch (e) {
      notify(
        e instanceof APIError && e.status === 409
          ? t(
              'Настройки уже изменились. Сбросьте правки и повторите.',
              'Settings changed elsewhere. Discard edits and try again.',
            )
          : t(
              'Не удалось сохранить. Проверьте значения и доступ Core к хранилищу.',
              'Could not save. Check the values and Core storage.',
            ),
      );
    } finally {
      lock(false);
    }
  };
  const sum = (key: 'requests' | 'limited' | 'denied' | 'errors') =>
    history.reduce((n, h) => n + h[key], 0).toLocaleString();
  const warn = ssh && ssh.failed >= settings.ssh_threshold;
  return (
    <section className={s.root} data-defense>
      <div className={s.line}>
        <div>
          <h2>{t('Сервер панели', 'Panel server')}</h2>
          <p>
            {t('Вся установка · обновление каждые 30 с', 'Installation-wide · updates every 30 s')} ·{' '}
            {data.at ? date(data.at) : '—'}
          </p>
        </div>
        {reload}
      </div>
      {settings.protection_paused && (
        <p className={s.warn}>
          {t('Автозащита на паузе. Мониторинг продолжается.', 'Protection is paused. Monitoring continues.')}
          <a className="underline" href="/new/settings?tab=general">
            {t('Настройки', 'Settings')}
          </a>
        </p>
      )}
      {!data.storage_ok && (
        <p className={s.warn} role="alert">
          {t(
            'Проверьте файлы настроек и истории в каталоге panel-security. Данные могут не сохраниться.',
            'Check policy and history files in panel-security. Data may not persist.',
          )}
        </p>
      )}
      <Card>
        <div className={s.line}>
          <h3>
            <Terminal size={18} />
            {t('Входы по SSH', 'SSH authentication')}
          </h3>
          <p>{ssh ? date(ssh.at) : t('Нет свежих данных', 'No fresh data')}</p>
        </div>
        {ssh ? (
          <>
            <p>{t('За последние 5 минут', 'In the last 5 minutes')}</p>
            {warn && (
              <div className={s.warn} role="status">
                <ShieldAlert size={18} />
                {t(
                  'Частые отказы SSH. Проверьте журнал входов и состояние защиты на сервере.',
                  'Frequent SSH denials. Review sign-in logs and server protection.',
                )}
              </div>
            )}
            {ssh.partial && (
              <p>
                {t(
                  'Выборка неполная. Реальные значения могут быть выше.',
                  'Partial sample. Actual counts may be higher.',
                )}
              </p>
            )}
            <Stats
              rows={[
                [t('Отказы', 'Denied'), ssh.failed],
                [t('Источники отказов', 'Sources of denials'), ssh.sources],
                [t('Максимум с адреса', 'Peak per address'), ssh.peak],
                [t('Успешные входы', 'Successful logins'), ssh.accepted],
              ]}
            />
            <div className={s.services}>
              <span>Fail2Ban · {state(ssh.fail2ban)}</span>
              <span>CrowdSec · {state(ssh.crowdsec)}</span>
            </div>
            <p>
              {t(
                'Статус службы не подтверждает блокировку попыток входа.',
                'Service status alone does not confirm enforcement.',
              )}
            </p>
          </>
        ) : (
          <p className={s.dim}>
            {t(
              'Проверьте таймер axottle-ssh.timer и права на сводку. Без неё частота попыток входа неизвестна.',
              'Check axottle-ssh.timer and summary permissions. SSH attempt rates are unknown.',
            )}
          </p>
        )}
      </Card>
      <Card>
        <CardHeader
          title={t('Ресурсы сервера', 'Server resources')}
          description={t(
            'Linux · сеть по всем интерфейсам, кроме loopback',
            'Linux · all network interfaces except loopback',
          )}
        />
        <div className={s.meters}>
          {(
            [
              ['CPU', metrics.cpu_percent],
              ['RAM', metrics.ram_percent],
              [t('Диск Core', 'Core disk'), metrics.disk_percent],
            ] as [string, number | null][]
          ).map(([k, v]) => (
            <div key={k}>
              <div className={s.line}>
                <b>{k}</b>
                <span>{v == null ? '—' : number(v) + '%'}</span>
              </div>
              <div className={s.meter}>
                <div data-hot={v != null && v >= 90} style={{ width: (v ?? 0) + '%' }} />
              </div>
            </div>
          ))}
        </div>
        <div className={s.services}>
          <span>
            ↓ {t('Приём', 'Receive')} · {rate(metrics.rx_bytes_sec)}
          </span>
          <span>
            ↑ {t('Передача', 'Transmit')} · {rate(metrics.tx_bytes_sec)}
          </span>
        </div>
      </Card>
      <Card>
        <div className={s.line}>
          <h3>{t('История панели', 'Panel history')}</h3>
          <div className={s.controls}>
            {[
              [1, t('24 часа', '24 hours')],
              [7, t('7 дней', '7 days')],
              [30, t('30 дней', '30 days')],
            ].map(([n, label]) => (
              <Button
                size="sm"
                key={n}
                variant={days === n ? 'primary' : 'outline'}
                aria-pressed={days === n}
                disabled={busy}
                onClick={() => {
                  if (n !== days) {
                    range(Number(n));
                    set(undefined);
                    show(6);
                  }
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        <p>
          {t('Часов с запросами', 'Hours with requests')} · {history.length} / {days * 24}
        </p>
        <Stats
          rows={[
            [t('Запросы', 'Requests'), sum('requests')],
            [t('Ограничено', 'Throttled'), sum('limited')],
            [t('Отказы', 'Denied'), sum('denied')],
            [t('Ошибки', 'Errors'), sum('errors')],
          ]}
        />
        {history.length > 0 && <Trend at={data.at} days={days} history={history} />}
        <h3>
          {t('События безопасности', 'Security events')} · {active} {t('активно', 'active')}
        </h3>
        {!events.length && <p>{t('За этот период событий нет.', 'No events in this period.')}</p>}
        {events.slice(0, count).map((e, i) => (
          <div className={s.event} key={e.start + '-' + i}>
            <div>
              <b>{names[e.kind] ?? e.kind}</b>
              <p>
                {date(e.start)} · {t('Последний сигнал', 'Last signal')} {date(e.last)}
                {e.delivered ? ' · Telegram ✓' : ''}
              </p>
            </div>
            <div>
              <span className={e.active ? s.hot : ''}>
                {e.active ? t('Активно', 'Active') : t('Завершено', 'Ended')}
              </span>
              {e.kind !== 'ssh_lost' && (
                <p>
                  {t('Пик', 'Peak')} · {e.peak}
                </p>
              )}
            </div>
          </div>
        ))}
        {events.length > count && (
          <Button variant="outline" size="sm" onClick={() => show(count + 10)}>
            {t('Показать ещё', 'Show more')}
          </Button>
        )}
      </Card>
      <Card>
        <details>
          <summary>{t('Лимиты и оповещения', 'Limits and alerts')}</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={busy}>
              <h3>{t('Запросов в секунду с одного источника', 'Requests per second per source')}</h3>
              <p>
                {t(
                  'Изменения затронут все проекты. При общем IP лимит делят несколько пользователей.',
                  'Changes apply across projects. Users behind one IP share a limit.',
                )}
              </p>
              {inputs(fields.slice(0, 3))}
              <h3>{t('Пороги оповещений', 'Alert thresholds')}</h3>
              <p>
                {t(
                  'Отказы 401 и 403 учитываются при доле от 20%. Запрос кода 2FA тоже может вернуть 401.',
                  '401 and 403 require a 20% share. A 2FA prompt can return 401.',
                )}
              </p>
              {inputs(fields.slice(3))}
              <h3>
                <Bell size={17} />
                Telegram
              </h3>
              <label className={s.check}>
                <input
                  type="checkbox"
                  checked={policy.telegram}
                  disabled={notification === 'unconfigured' && !policy.telegram}
                  onChange={(e) => {
                    edit({ ...policy, telegram: e.target.checked });
                    notify('');
                  }}
                />
                {t('Отправлять сводки владельцу', 'Send summaries to owner')}
              </label>
              <p>{labels[notification]}</p>
              <div className={s.controls}>
                <Button
                  type="submit"
                  disabled={!draft || policy.revision !== settings.revision}
                  loading={busy}
                >
                  {t('Сохранить', 'Save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!draft}
                  onClick={() => {
                    edit(undefined);
                    notify('');
                  }}
                >
                  {t('Сбросить правки', 'Discard edits')}
                </Button>
              </div>
              {policy.revision !== settings.revision && (
                <p role="alert">
                  {t(
                    'Настройки изменились в другой вкладке. Сбросьте правки перед повтором.',
                    'Settings changed elsewhere. Discard your edits before retrying.',
                  )}
                </p>
              )}
              <p role="status">{message}</p>
            </fieldset>
          </form>
        </details>
      </Card>
    </section>
  );
}
