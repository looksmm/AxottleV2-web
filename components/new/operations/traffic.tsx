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
type Source = Counts & { id: string; denied: number; not_found: number };
type Group = Counts & {
  name: string;
  per_second: number;
  burst: number;
  max_active: number;
  active: number;
};
type Report = {
  protection_paused: boolean;
  partial: boolean;
  at: number;
  since: number;
  last_minute: Counts & {
    received_bytes: number;
    sent_bytes: number;
    denied: number;
    not_found: number;
    too_large: number;
    errors: number;
  };
  peak_rps: number;
  active: number;
  signals: string[];
  trend: (Counts & { at: number })[];
  sources: Source[];
  groups: Group[];
};

const interval = 10000;
const maxAge = 3 * interval;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const timestamp = (at: number) => count(at) && at > 0 && Number.isFinite(new Date(at * 1000).getTime());
const counts = (c: Counts) => count(c?.requests) && count(c.limited) && c.limited <= c.requests;
const expectedGroups = ['login', 'api', 'web', 'health', 'monitor', 'services'];

// A missing counter or an out-of-order time bucket must not look like a quiet minute.
function valid(data: Report) {
  if (!timestamp(data?.at) || !timestamp(data.since) || data.since > data.at) return false;
  const c = data.last_minute;
  const minute = data.at - (data.at % 60);
  return (
    counts(c) &&
    [
      data.active,
      data.peak_rps,
      c.received_bytes,
      c.sent_bytes,
      c.denied,
      c.not_found,
      c.too_large,
      c.errors,
    ].every(count) &&
    data.peak_rps <= c.requests &&
    data.peak_rps * 60 >= c.requests &&
    c.limited + c.denied + c.not_found + c.too_large + c.errors <= c.requests &&
    typeof data.protection_paused === 'boolean' &&
    typeof data.partial === 'boolean' &&
    Array.isArray(data.signals) &&
    data.signals.every((k) => typeof k === 'string') &&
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
        if (ctrl.signal.aborted) return;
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

function Overview({ data, t, fmt }: View) {
  const { last_minute: c, protection_paused: paused } = data;
  const partial = data.partial || data.signals.includes('partial');
  const notices: Record<string, string> = {
    limited: t(
      'Сработал порог ответов 429. Сравните группы и источники. Возможна общая перегрузка.',
      '429 responses reached the threshold. Compare groups and sources. Shared limits may be involved.',
    ),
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
          'Доля от всех завершённых запросов. Ответ 429 может вернуть Core или сам сервис.',
          'Share of all completed requests. Core or an upstream service can return 429.',
        )}
      </p>
    </Card>
  );
}

function Timeline({ data: { trend, since }, t, fmt }: View) {
  const [picked, pick] = useState(0);
  const max = Math.max(1, ...trend.map((v) => v.requests));
  const minutes = trend.filter((v) => v.at + 60 > since);
  const current = minutes.find((v) => v.at === picked) ?? trend[14];
  return (
    <Card className={s.stack}>
      <div className={s.line}>
        <h3>{t('Запросы по минутам', 'Requests per minute')}</h3>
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
      <div>
        <div className={s.chart}>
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
                  fmt.number(v.limited));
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
                {!missing && (
                  <>
                    <div
                      className={s.other}
                      style={{ height: ((v.requests - v.limited) / max) * 100 + '%' }}
                    />
                    <div className={s.limited} style={{ height: (v.limited / max) * 100 + '%' }} />
                  </>
                )}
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
      <div className={s.legend}>
        <span>{t('Остальные запросы', 'Other requests')}</span>
        <span>{t('Ограничено', 'Limited')} · 429</span>
      </div>
      <div className={s.line}>
        <strong>
          {fmt.clock(current.at)} · {fmt.number(current.requests)} {t('запр.', 'requests')}
        </strong>
        <span>
          429 × {fmt.number(current.limited)}{' '}
          {current.requests > 0 && '(' + fmt.share(current.limited, current.requests) + ')'}
        </span>
      </div>
      <p>
        {t(
          'Текущая минута ещё идёт. Столбцы до запуска Core не содержат замеров.',
          'The current minute is in progress. There are no readings before Core started.',
        )}
      </p>
    </Card>
  );
}

function Groups({ data, t, fmt }: View) {
  const names: Record<string, string> = {
    login: t('Вход и первичная настройка', 'Login and setup'),
    api: 'API',
    web: t('Страницы и файлы', 'Pages and files'),
    health: t('Доступность', 'Health'),
    monitor: t('Мониторинг панели', 'Panel monitoring'),
    services: t('Агенты и публичные сервисы', 'Agents and public services'),
  };
  return (
    <Card className={s.stack}>
      <div className={s.line}>
        <h3>{t('Группы запросов', 'Request groups')}</h3>
        <a href="/new/security?tab=server">{t('Лимиты и оповещения', 'Limits and alerts')}</a>
      </div>
      <p>
        {t(
          'До 15 минут · запросов и ответов 429. В работе сейчас',
          'Up to 15 minutes · requests and 429 responses. In progress now',
        )}{' '}
        · {fmt.number(data.active)}
      </p>
      <div className={s.rows}>
        {data.groups.map((g) => {
          const paused = data.protection_paused && ['web', 'login', 'api'].includes(g.name);
          return (
            <div className={s.item} data-traffic-group={g.name} key={g.name}>
              <div className={s.line}>
                <strong>{Object.hasOwn(names, g.name) ? names[g.name] : g.name}</strong>
                <span>
                  {fmt.number(g.requests)} · 429 × {fmt.number(g.limited)}
                </span>
              </div>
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
      <div className={s.rows}>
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
          <div className={s.pair}>
            <Groups {...view} />
            <Sources {...view} />
          </div>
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
