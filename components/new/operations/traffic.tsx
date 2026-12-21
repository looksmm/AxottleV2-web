'use client';
import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { APIError, request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Card } from '../card';
import { pollVisible } from './poll.cjs';
import s from './traffic.module.css';

type Text = ReturnType<typeof useText>;
type Counts = { requests: number; limited: number };
type Minute = Counts & {
  received_bytes: number;
  sent_bytes: number;
  denied: number;
  not_found: number;
  too_large: number;
  errors: number;
};
const reasons = ['by_source', 'by_rate', 'by_concurrency', 'by_handler'] as const;
type Reason = (typeof reasons)[number];
type GroupMinute = Minute & Record<Reason, number>;
type Source = Counts & { id: string; denied: number; not_found: number };
type Group = Counts & {
  name: string;
  per_second: number;
  burst: number;
  max_active: number;
  active: number;
  last_minute?: GroupMinute;
};
type Report = {
  protection_paused: boolean;
  partial: boolean;
  at: number;
  since: number;
  last_minute: Minute;
  peak_rps: number;
  active: number;
  signals: string[];
  trend: (Counts & { at: number; received_bytes?: number })[];
  sources: Source[];
  groups: Group[];
};

const interval = 10000;
const maxAge = 3 * interval;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const timestamp = (at: number) => count(at) && at > 0 && Number.isFinite(new Date(at * 1000).getTime());
const counts = (c: Counts) => count(c?.requests) && count(c.limited) && c.limited <= c.requests;
const expectedGroups = ['login', 'api', 'web', 'health', 'monitor', 'services'];
const fields = [
  'requests',
  'limited',
  'denied',
  'not_found',
  'too_large',
  'errors',
  'received_bytes',
  'sent_bytes',
] as const;

function validMinute(c: Minute) {
  return (
    counts(c) &&
    fields.every((key) => count(c[key])) &&
    c.limited + c.denied + c.not_found + c.too_large + c.errors <= c.requests
  );
}

// Older Core reports contain only the up-to-15-minute group totals. Never
// mix these with a rolling minute or infer the missing causes of HTTP 429.
function validGroups(groups: Group[], totals: Minute) {
  if (groups.every((group) => group.last_minute === undefined)) return true;
  const minutes = groups.map((group) => group.last_minute);
  if (
    !minutes.every(
      (m): m is GroupMinute =>
        !!m &&
        validMinute(m) &&
        reasons.every((k) => count(m[k])) &&
        reasons.reduce((sum, k) => sum + m[k], 0) === m.limited,
    )
  )
    return false;
  return fields.every((key) => minutes.reduce((sum, m) => sum + m[key], 0) === totals[key]);
}

// A missing counter or an out-of-order time bucket must not look like a quiet minute.
function valid(data: Report & { ok?: boolean; success?: boolean; error?: unknown; error_message?: unknown }) {
  if (!timestamp(data?.at) || !timestamp(data.since) || data.since > data.at) return false;
  if (data.ok === false || data.success === false || data.error || data.error_message) return false;
  const c = data.last_minute;
  const minute = data.at - (data.at % 60);
  return (
    validMinute(c) &&
    count(data.active) &&
    count(data.peak_rps) &&
    data.peak_rps <= c.requests &&
    data.peak_rps * 60 >= c.requests &&
    typeof data.protection_paused === 'boolean' &&
    typeof data.partial === 'boolean' &&
    Array.isArray(data.signals) &&
    data.signals.every((k) => typeof k === 'string') &&
    (['limited', 'denied', 'errors', 'not_found'] as const).every(
      (key) => !data.signals.includes(key) || c[key] > 0,
    ) &&
    Array.isArray(data.trend) &&
    data.trend.length === 15 &&
    data.trend.every((p, i) => counts(p) && p.at === minute - (14 - i) * 60) &&
    Array.isArray(data.groups) &&
    data.groups.every(
      (g) =>
        counts(g) &&
        typeof g.name === 'string' &&
        /^[a-z0-9_-]{1,48}$/.test(g.name) &&
        [g.per_second, g.burst, g.max_active, g.active].every(count),
    ) &&
    new Set(data.groups.map((g) => g.name)).size === data.groups.length &&
    expectedGroups.every((name) => data.groups.some((g) => g.name === name)) &&
    validGroups(data.groups, c) &&
    Array.isArray(data.sources) &&
    data.sources.length <= 5 &&
    data.sources.every(
      (v) =>
        counts(v) &&
        count(v.denied) &&
        count(v.not_found) &&
        v.limited + v.denied + v.not_found <= v.requests &&
        typeof v.id === 'string' &&
        /^[a-f0-9]{12}$/.test(v.id),
    )
  );
}

function useTraffic() {
  const [report, setReport] = useState<Report>();
  const [failure, fail] = useState<'access' | 'read' | 'invalid'>();
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(0);
  const latest = useRef<{ since: number; at: number } | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const stop = pollVisible(async () => {
      setBusy(true);
      try {
        const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(interval)]);
        const data = await request<Report>('panel/traffic', { signal, project: '' });
        signal.throwIfAborted();
        const received = Date.now();
        setNow(received);
        const previous = latest.current;
        const recent = Math.abs(received - data?.at * 1000) < maxAge;
        if (!valid(data) || (recent && previous && (data.since < previous.since || data.at < previous.at))) {
          fail('invalid');
          setReport(undefined);
          return;
        }
        if (recent) latest.current = { since: data.since, at: data.at };
        setReport(data);
        fail(undefined);
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setReport(undefined);
        fail(e instanceof APIError && [401, 403].includes(e.status) ? 'access' : 'read');
      } finally {
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }, interval);
    return () => {
      stop();
      ctrl.abort();
    };
  }, [revision]);

  // Expire the sample even during a slow GET or when timers were suspended in a background tab.
  const at = report?.at;
  useEffect(() => {
    if (!at) return;
    const recheck = () => setNow(Date.now());
    const remaining = at * 1000 + maxAge - Date.now();
    const timer = remaining > 0 ? setTimeout(recheck, Math.min(remaining, maxAge)) : undefined;
    document.addEventListener('visibilitychange', recheck);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [at, now]);
  const age = at ? now - at * 1000 : 0;
  return { report, failure, busy, age, refresh: () => reload((v) => v + 1) };
}

function format(t: Text) {
  const locale = t('ru-RU', 'en-GB');
  const number = new Intl.NumberFormat(locale);
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  const stamp = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' });
  return {
    number: number.format,
    clock: (at: number) => time.format(at * 1000),
    stamp: (at: number) => stamp.format(at * 1000),
    bytes(value: number) {
      const i = Math.min(4, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)));
      return decimal.format(value / 1024 ** i) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][i];
    },
    share(value: number, total: number) {
      const pct = total ? (value / total) * 100 : 0;
      return (pct > 0 && pct < 0.1 ? '< ' + decimal.format(0.1) : decimal.format(pct)) + '%';
    },
  };
}

type View = { data: Report; t: Text; fmt: ReturnType<typeof format> };

function Comparison({ data, t, fmt }: View) {
  // Core counts completed requests in (at - 60, at]. Never count part of
  // that rolling window or the startup minute in the reference sample.
  const full = data.trend.filter((p) => p.at > data.since && p.at + 60 <= data.at - 59).slice(-5);
  if (full.length < 5)
    return (
      <p data-traffic-comparison="warming">
        {t(
          'Для сравнения нужно пять полных минут до текущего замера.',
          'Comparison needs five complete minutes before this sample.',
        )}{' '}
        · {full.length} / 5
      </p>
    );
  const typical = full.map((v) => v.requests).sort((a, b) => a - b)[2];
  const delta = data.last_minute.requests - typical;
  return (
    <div className={s.comparison} data-traffic-comparison="ready">
      <div>
        <strong>{t('Изменение числа запросов', 'Change in requests')}</strong>
        <p>
          {t('Медиана за 5 полных минут', 'Median over 5 complete minutes')} · {fmt.number(typical)}
          {' · '}
          {fmt.clock(full[0].at)}–{fmt.clock(full[4].at + 60)}
        </p>
      </div>
      <strong data-traffic-delta={delta}>
        {delta > 0 ? '+' : ''}
        {fmt.number(delta)}
      </strong>
    </div>
  );
}

function groupName(t: Text, name: string) {
  const names: Record<string, string> = {
    login: t('Вход и первичная настройка', 'Login and setup'),
    api: 'API',
    web: t('Страницы и файлы', 'Pages and files'),
    health: t('Доступность', 'Health'),
    monitor: t('Мониторинг панели', 'Panel monitoring'),
    services: t('Агенты и публичные сервисы', 'Agents and public services'),
  };
  return Object.hasOwn(names, name) ? names[name] : name;
}

function reasonLabels(t: Text): Record<Reason, string> {
  return {
    by_source: t('Лимит на источник', 'Per-source limit'),
    by_rate: t('Общий лимит группы', 'Group rate limit'),
    by_concurrency: t('Одновременные запросы', 'Concurrent requests'),
    by_handler: t('Ответ приложения', 'Application response'),
  };
}

function minuteGroups(data: Report) {
  return data.groups.every((g): g is Group & { last_minute: GroupMinute } => !!g.last_minute)
    ? data.groups
    : undefined;
}

function Leaders({ data, t, fmt }: View) {
  const groups = minuteGroups(data);
  if (!groups || !data.last_minute.requests) return null;
  const labels = {
    requests: t('Больше всего запросов', 'Most requests'),
    received_bytes: t('Больше всего входящих данных', 'Largest inbound volume'),
    limited: t('Больше всего 429', 'Most 429 responses'),
    denied: t('Больше всего 401 и 403', 'Most 401 and 403 responses'),
  };
  return (
    <div className={s.leaders} data-traffic-leaders>
      {(['requests', 'received_bytes', 'limited', 'denied'] as const).map((field) => {
        const max = Math.max(...groups.map((g) => g.last_minute[field]));
        if (!max) return null;
        const format = field === 'received_bytes' ? fmt.bytes : fmt.number;
        const names = groups.filter((g) => g.last_minute[field] === max).map((g) => groupName(t, g.name));
        return (
          <div key={field} data-traffic-leader={field}>
            <small>{labels[field]}</small>
            <strong>{names.join(', ')}</strong>
            <span>
              {names.length > 1 ? t('по ', 'each ') : ''}
              {field === 'received_bytes' && '≈ '}
              {format(max)} {t('из', 'of')} {format(data.last_minute[field])}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Breakdown({ data, t, fmt }: View) {
  const groups = minuteGroups(data);
  if (!groups)
    return (
      <p className={s.legacy} data-traffic-breakdown="legacy">
        {t(
          'Эта версия Core не передаёт причины 429 и статистику групп за 60 секунд. Ниже показаны накопленные значения.',
          'This version of Core does not report 429 causes or per-group counts for the last 60 seconds. Only longer-term totals are available below.',
        )}
      </p>
    );
  const labels = reasonLabels(t);
  const hints: Record<Reason, string> = {
    by_source: t(
      'Проверьте, как часто клиенты повторяют запросы с одного адреса.',
      'Check request rates and client retries from shared addresses.',
    ),
    by_rate: t(
      'Проверьте суммарную частоту запросов всех источников группы.',
      'Review the combined request rate across the group.',
    ),
    by_concurrency: t(
      'Проверьте длительные запросы и загрузку сервера.',
      'Review long-running requests and server load.',
    ),
    by_handler: t(
      'Эти ответы вернул обработчик. Проверьте ограничения в журнале приложения.',
      'The handler issued these responses. Check application logs for limits.',
    ),
  };
  const total = (key: Reason) => groups.reduce((sum, g) => sum + g.last_minute[key], 0);
  const handler = total('by_handler');
  const limiter = data.last_minute.limited - handler;
  return (
    <div className={s.breakdown} data-traffic-breakdown="ready">
      <div className={s.line}>
        <strong>{t('Причины 429 за 60 секунд', '429 responses in the last 60 seconds')}</strong>
        <span>
          {t('Лимиты Core', 'Core limiter')} · {fmt.number(limiter)}
          {' / '}
          {t('Приложение', 'Application')} · {fmt.number(handler)}
        </span>
      </div>
      <div className={s.reasons}>
        {reasons.map((key) => {
          const n = total(key);
          return (
            <div key={key} data-traffic-reason={key} data-count={n}>
              <div className={s.line}>
                <strong>{labels[key]}</strong>
                <b>{fmt.number(n)}</b>
              </div>
              {!!n && <p>{hints[key]}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function limitedNotice(data: Report, t: Text, fmt: View['fmt']) {
  const groups = minuteGroups(data);
  if (!groups)
    return t(
      'Сработал порог ответов 429. Обновите Core, чтобы различать ограничения панели и ответы приложения.',
      '429 responses reached the threshold. Update Core to distinguish panel limits from application responses.',
    );
  const handler = groups.reduce((sum, g) => sum + g.last_minute.by_handler, 0);
  const limiter = data.last_minute.limited - handler;
  if (!limiter)
    return t(
      'Все ответы 429 вернули приложения. Проверьте их журналы и ограничения.',
      'Applications returned all 429 responses. Check their logs and limits.',
    );
  if (!handler)
    return t(
      'Все ответы 429 связаны с лимитами Core. Ниже видно, какие ограничения сработали.',
      'The Core limiter returned all 429 responses. Check the group limits below.',
    );
  return (
    t('Ответы 429 из-за лимитов Core', '429 responses from the Core limiter') +
    ' · ' +
    fmt.number(limiter) +
    t(', от приложений · ', ', from applications · ') +
    fmt.number(handler) +
    t('. Проверьте причины по группам ниже.', '. Review the group breakdown below.')
  );
}

function Overview({ data, t, fmt }: View) {
  const { last_minute: c, protection_paused: paused } = data;
  const partial = data.partial || data.signals.includes('partial');
  const notices: Record<string, string> = {
    limited: limitedNotice(data, t, fmt),
    denied: t(
      'Много ответов 401 и 403. Проверьте входы в журнале. Ответ 401 возможен и при запросе второго фактора.',
      'Frequent 401 and 403 responses. Review sign-ins in the audit log. A second-factor prompt can also return 401.',
    ),
    not_found: t(
      'Много ответов 404. Проверьте ссылки и маршрутизацию.',
      'Frequent 404 responses. Check links and routing.',
    ),
    errors: t(
      'Участились ошибки 5xx. Проверьте состояние Core и базы.',
      'Frequent 5xx errors. Check Core and database health.',
    ),
  };
  const signals = [...new Set(data.signals.filter((k) => k !== 'partial'))];
  const starting = data.at - data.since < 60;
  const state = paused
    ? 'paused'
    : signals.length
      ? 'alert'
      : partial
        ? 'partial'
        : starting
          ? 'warming'
          : c.requests
            ? 'quiet'
            : 'empty';
  return (
    <Card className={s.stack} data-traffic-state={state}>
      <div className={s.line}>
        <h3>{t('Последние 60 секунд', 'Last 60 seconds')}</h3>
        <span className={s.badge} data-paused={paused}>
          {paused
            ? t('Часть лимитов на паузе', 'Some limits paused')
            : t('Лимиты включены', 'Limits enabled')}
        </span>
      </div>
      <dl className={s.stats}>
        {[
          [t('Запросы', 'Requests'), fmt.number(c.requests)],
          [t('Пик за секунду', 'Peak per second'), fmt.number(data.peak_rps)],
          [t('Входящий HTTP ≈', 'Inbound HTTP ≈'), fmt.bytes(c.received_bytes)],
          [t('Тела ответов', 'Response bodies'), fmt.bytes(c.sent_bytes)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Comparison data={data} t={t} fmt={fmt} />
      <Leaders data={data} t={t} fmt={fmt} />
      <div className={s.state} role="status" data-warn={paused || partial || signals.length > 0}>
        {starting && (
          <strong>
            {t(
              'С момента запуска Core прошло меньше минуты. Показаны первые данные.',
              'Core started less than a minute ago. Only the initial sample is available.',
            )}
          </strong>
        )}
        {paused && (
          <div>
            <strong>{t('Автозащита на паузе', 'Automatic protection paused')}</strong>
            <p>
              {t(
                'Для входа, API и страниц приостановлены лимиты на источник. Общие лимиты и сбор статистики действуют.',
                'Per-source limits for login, API and web pages are paused. Shared limits and counters remain active.',
              )}{' '}
              <a href="/new/settings?tab=general">{t('Настройки защиты', 'Protection settings')}</a>
            </p>
          </div>
        )}
        {signals.length > 0 ? (
          <div>
            <strong>{t('Стоит проверить активность', 'Review activity')}</strong>
            {signals.map((k) => (
              <p key={k}>
                {Object.hasOwn(notices, k)
                  ? notices[k]
                  : t(
                      'Core сообщил о дополнительном сигнале. Проверьте журнал.',
                      'Core reported another signal. Check the log.',
                    )}
              </p>
            ))}
          </div>
        ) : starting ? null : !c.requests ? (
          <strong>
            {t('Нет завершённых запросов за минуту', 'No requests completed in the last minute')}
          </strong>
        ) : (
          !paused &&
          !partial && (
            <div>
              <strong>{t('Пороги оповещения не превышены', 'No alert thresholds exceeded')}</strong>
              <p>
                {t(
                  'Это оценка общего HTTP-трафика. Предупреждения о входах смотрите отдельно на вкладке',
                  'This covers overall HTTP traffic. Sign-in alerts are tracked separately under',
                )}{' '}
                <a href="/new/security?tab=server">{t('Сервер и SSH', 'Server and SSH')}</a>.
              </p>
            </div>
          )
        )}
        {partial && (
          <p>
            {t(
              'Список источников неполный. Общие счётчики продолжают работать.',
              'The source list is incomplete. Totals are still collected.',
            )}
          </p>
        )}
      </div>
    </Card>
  );
}

function Responses({ data, t, fmt }: View) {
  const c = data.last_minute;
  const rows: [string, string, number, string][] = [
    ['limited', '429', c.limited, t('Ограничено', 'Limited')],
    ['denied', '401 / 403', c.denied, t('Отказ в доступе', 'Access denied')],
    ['not_found', '404', c.not_found, t('Не найдено', 'Not found')],
    ['too_large', '413', c.too_large, t('Запрос слишком велик', 'Request too large')],
    ['errors', '5xx', c.errors, t('Ошибка сервера', 'Server error')],
  ];
  return (
    <Card className={s.stack}>
      <h3>{t('Ответы HTTP за 60 секунд', 'HTTP responses in 60 seconds')}</h3>
      <dl className={s.rows}>
        {rows.map(([field, code, value, name]) => (
          <div className={s.response} key={field} data-signal={data.signals.includes(field)}>
            <dt>
              <code>{code}</code> {name}
            </dt>
            <dd>
              {fmt.number(value)} {c.requests > 0 && <span>{fmt.share(value, c.requests)}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <p>
        {t(
          'Доля от всех завершённых запросов за последние 60 секунд. Ответ 401 возможен и при запросе второго фактора.',
          'Share of requests completed in the last 60 seconds. A second-factor prompt can also return 401.',
        )}
      </p>
    </Card>
  );
}

function Timeline({ data: { trend, since }, t, fmt }: View) {
  const [picked, pick] = useState(0);
  const metrics = ['requests', 'limited', 'received_bytes'] as const;
  const [selected, choose] = useState<(typeof metrics)[number]>('requests');
  const bytesAvailable = trend.every((v) => v.received_bytes !== undefined && count(v.received_bytes));
  const metric = !bytesAvailable && selected === 'received_bytes' ? 'requests' : selected;
  const labels = {
    requests: t('Запросы', 'Requests'),
    limited: 'HTTP 429',
    received_bytes: t('Входящие', 'Inbound'),
  };
  const minutes = trend.filter((v) => v.at + 60 > since);
  const current = minutes.find((v) => v.at === picked) ?? trend[14];
  const max = Math.max(1, ...minutes.map((v) => v[metric]!));
  const bytes = metric === 'received_bytes';
  return (
    <Card className={s.stack}>
      <div className={s.line}>
        <h3>{t('Трафик по минутам', 'Traffic per minute')}</h3>
        <select
          value={current.at === trend[14].at ? 0 : current.at}
          onChange={(e) => pick(Number(e.target.value))}
          aria-label={t('Минута на графике', 'Chart minute')}
        >
          <option value="0">{t('Текущая минута', 'Current minute')}</option>
          {minutes
            .slice(0, -1)
            .reverse()
            .map((v) => (
              <option key={v.at} value={v.at}>
                {fmt.clock(v.at)}
              </option>
            ))}
        </select>
      </div>
      <div role="group" aria-label={t('Показатель на графике', 'Chart metric')} className={s.metrics}>
        {metrics.map((key) => (
          <button
            key={key}
            type="button"
            data-traffic-metric={key}
            aria-pressed={metric === key}
            disabled={key === 'received_bytes' && !bytesAvailable}
            onClick={() => choose(key)}
          >
            {labels[key]}
          </button>
        ))}
      </div>
      <div>
        <div className={s.chart} data-traffic-chart={metric}>
          {trend.map((v) => {
            const missing = v.at + 60 <= since;
            const label =
              fmt.clock(v.at) +
              ' · ' +
              (missing
                ? t('До запуска Core', 'Before Core started')
                : t('Запросы', 'Requests') +
                  ' ' +
                  fmt.number(v.requests) +
                  ' · 429 × ' +
                  fmt.number(v.limited) +
                  (bytesAvailable
                    ? ' · ' + labels.received_bytes + ' ≈ ' + fmt.bytes(v.received_bytes!)
                    : ''));
            return (
              <div
                key={v.at}
                className={s.column}
                data-selected={current.at === v.at}
                data-missing={missing}
                role="img"
                aria-label={label}
                title={label}
              >
                {!missing &&
                  (bytes ? (
                    <div className={s.inbound} style={{ height: (v.received_bytes! / max) * 100 + '%' }} />
                  ) : (
                    <>
                      {metric === 'requests' && (
                        <div
                          className={s.other}
                          style={{ height: ((v.requests - v.limited) / max) * 100 + '%' }}
                        />
                      )}
                      <div className={s.limited} style={{ height: (v.limited / max) * 100 + '%' }} />
                    </>
                  ))}
              </div>
            );
          })}
        </div>
        <div className={s.line}>
          {[0, 7, 14].map((i) => (
            <p key={i}>{fmt.clock(trend[i].at)}</p>
          ))}
        </div>
      </div>
      <div className={s.legend} data-legend={metric}>
        {metric === 'requests' && <span>{t('Остальные запросы', 'Other requests')}</span>}
        <span>{bytes ? t('Входящий трафик HTTP', 'Inbound HTTP traffic') : t('Ответы 429', '429 responses')}</span>
      </div>
      <div className={s.selected} data-traffic-minute={current.at}>
        <strong>
          {fmt.clock(current.at)} · {fmt.number(current.requests)} {t('запр.', 'requests')}
        </strong>
        <span>
          429 × {fmt.number(current.limited)}{' '}
          {current.requests > 0 && '(' + fmt.share(current.limited, current.requests) + ')'}
        </span>
        {bytesAvailable && (
          <span>
            {labels.received_bytes} ≈ {fmt.bytes(current.received_bytes!)}
          </span>
        )}
      </div>
      <p>
        {!bytesAvailable &&
          t('Нет полной серии по входящему объёму. ', 'Inbound volume data is incomplete. ')}
        {t(
          'Текущая минута ещё идёт. Столбцы до запуска Core не содержат замеров.',
          'The current minute is in progress. There are no readings before Core started.',
        )}
      </p>
    </Card>
  );
}

function Groups({ data, t, fmt }: View) {
  const labels = reasonLabels(t);
  const recent = !!minuteGroups(data);
  return (
    <Card className={s.stack}>
      <div className={s.line}>
        <h3>{t('Группы запросов', 'Request groups')}</h3>
        <a href="/new/security?tab=server">{t('Лимиты и оповещения', 'Limits and alerts')}</a>
      </div>
      <p>
        {recent
          ? t(
              'Завершённые запросы за последние 60 секунд. В работе сейчас',
              'Requests completed in the last 60 seconds. In progress now',
            )
          : t(
              'До 15 минут · запросов и ответов 429. В работе сейчас',
              'Up to 15 minutes · requests and 429 responses. In progress now',
            )}{' '}
        · {fmt.number(data.active)}
      </p>
      <Breakdown data={data} t={t} fmt={fmt} />
      <div className={s.groups}>
        {data.groups.map((g) => {
          const paused = data.protection_paused && ['web', 'login', 'api'].includes(g.name);
          const m = g.last_minute;
          return (
            <div className={s.group} data-traffic-group={g.name} key={g.name}>
              <strong>{groupName(t, g.name)}</strong>
              {m && (
                <dl className={s.groupCounts}>
                  {(['requests', 'limited', 'denied'] as const).map((field) => (
                    <div key={field} data-traffic-counter={field} data-count={m[field]}>
                      <dt>
                        {field === 'requests'
                          ? t('Запросы', 'Requests')
                          : field === 'limited'
                            ? '429'
                            : '401 / 403'}
                      </dt>
                      <dd>{fmt.number(m[field])}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {!!m?.limited && (
                <div className={s.chips}>
                  {reasons.map(
                    (key) =>
                      m[key] > 0 && (
                        <span key={key} data-group-reason={key}>
                          {labels[key]} · {fmt.number(m[key])}
                        </span>
                      ),
                  )}
                </div>
              )}
              {m && (
                <p>
                  {t('Входящие ≈ ', 'Inbound ≈ ')}
                  {fmt.bytes(m.received_bytes)}
                  {m.not_found > 0 && ' · 404 × ' + fmt.number(m.not_found)}
                  {m.too_large > 0 && ' · 413 × ' + fmt.number(m.too_large)}
                  {m.errors > 0 && ' · 5xx × ' + fmt.number(m.errors)}
                </p>
              )}
              <p className={s.longer}>
                {t('До 15 мин', 'Up to 15 min')} · {fmt.number(g.requests)} {t('запр.', 'requests')} · 429 ×{' '}
                {fmt.number(g.limited)}
              </p>
              <p>
                {paused
                  ? t('Лимит на источник приостановлен', 'Per-source limit paused')
                  : g.per_second
                    ? t('На источник', 'Per source') +
                      ' · ' +
                      fmt.number(g.per_second) +
                      t(' в секунду, запас ', '/s, burst ') +
                      fmt.number(g.burst)
                    : t('Только наблюдение', 'Monitor only')}
              </p>
              <p data-full={g.max_active > 0 && g.active >= g.max_active}>
                {t('В работе', 'In progress')} · {fmt.number(g.active)}
                {g.max_active > 0 && t(' из ', ' of ') + fmt.number(g.max_active)}
                {g.max_active > 0 && g.active >= g.max_active && (
                  <strong>
                    {' '}
                    · {t('Лимит одновременных запросов исчерпан', 'Concurrent request limit reached')}
                  </strong>
                )}
              </p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Sources({ data, t, fmt }: View) {
  const partial = data.partial || data.signals.includes('partial');
  return (
    <Card className={s.stack}>
      <h3>{t('Активные источники', 'Top sources')}</h3>
      <p>
        {t(
          'До пяти источников с наибольшим числом запросов за 15 минут. IP скрыты.',
          'Up to five busiest sources over 15 minutes. IP addresses are hidden.',
        )}
      </p>
      {partial && <strong className={s.warn}>{t('Неполная выборка', 'Partial sample')}</strong>}
      {!data.sources.length && <p>{t('Нет данных об источниках', 'No source data')}</p>}
      <div className={s.sources}>
        {data.sources.map((v) => (
          <div className={s.item} data-traffic-source key={v.id}>
            <div className={s.line}>
              <code>{v.id}</code>
              <strong>
                {fmt.number(v.requests)} {t('запр.', 'requests')}
              </strong>
            </div>
            <p>
              429 × {fmt.number(v.limited)} · 401/403 × {fmt.number(v.denied)} · 404 ×{' '}
              {fmt.number(v.not_found)}
            </p>
          </div>
        ))}
      </div>
      <p>
        {t(
          'Один источник может объединять нескольких пользователей. IPv6 группируются по /64. Идентификаторы меняются при перезапуске Core.',
          'One source may include several users. IPv6 addresses are grouped by /64. IDs change when Core restarts.',
        )}
      </p>
    </Card>
  );
}

export function PanelTraffic() {
  const t = useText();
  const { report, failure, busy, age, refresh } = useTraffic();
  const fmt = format(t);
  const view = report && { data: report, t, fmt };
  return (
    <section className={s.root} data-panel-traffic>
      <div className={s.header}>
        <div>
          <h2>{t('Трафик панели', 'Panel traffic')}</h2>
          <p>{t('Все проекты · опрос Core каждые 10 с', 'All projects · polling Core every 10 s')}</p>
          {report && (
            <p>
              {t('Последний замер', 'Last sample')} · {fmt.stamp(report.at)}
            </p>
          )}
        </div>
        <Button
          variant="outline"
          aria-label={t('Обновить трафик', 'Refresh traffic')}
          size="icon"
          loading={busy}
          disabled={busy}
          onClick={refresh}
        >
          {!busy && <RefreshCw size={16} aria-hidden />}
        </Button>
      </div>
      {!view ? (
        <div
          className={s.state}
          role="status"
          data-warn={!!failure}
          data-traffic-state={failure || 'loading'}
        >
          {failure === 'access'
            ? t('Трафик доступен только владельцу панели.', 'Only the panel owner can view traffic.')
            : failure === 'invalid'
              ? t(
                  'Сводка неполная или пришла с задержкой. Обновите трафик.',
                  'Report incomplete or out of order. Refresh traffic.',
                )
              : failure === 'read'
                ? t(
                    'Сводка недоступна. Проверьте связь с Core.',
                    'Traffic unavailable. Check Core connectivity.',
                  )
                : t('Загружаем трафик…', 'Loading traffic…')}
        </div>
      ) : Math.abs(age) >= maxAge ? (
        <div className={s.state} role="status" data-warn data-traffic-state="stale">
          <strong>
            {age < 0
              ? t('Время замера опережает часы устройства', 'Sample time is ahead of your device clock')
              : t('Сводка трафика устарела', 'Traffic report is stale')}
          </strong>
          <p>
            {t(
              'Проверьте время на устройстве и сервере, затем обновите сводку.',
              'Check your device and server clocks, then refresh the report.',
            )}
          </p>
        </div>
      ) : (
        <>
          <Overview {...view} />
          <div className={s.pair}>
            <Timeline key={view.data.since} {...view} />
            <Responses {...view} />
          </div>
          <Groups {...view} />
          <Sources {...view} />
          <p>
            {t('Core запущен', 'Core started')} · {fmt.stamp(view.data.since)}.{' '}
            {t(
              'Учтены только запросы, дошедшие до Core. Входящий объём включает оценку заголовков и прочитанное тело запроса. Всплеск сам по себе не подтверждает атаку.',
              'Only requests reaching Core are counted. Inbound volume includes estimated headers and request bodies read. Spikes alone do not prove an attack.',
            )}
          </p>
        </>
      )}
    </section>
  );
}
