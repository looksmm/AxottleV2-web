'use client';
import { useEffect, useState } from 'react';
import { Activity, RefreshCw, ShieldCheck, ShieldAlert } from 'lucide-react';
import { request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Card, CardHeader } from '../card';
import { pollVisible } from './poll.cjs';
import s from './traffic.module.css';

type Counters = {
  requests: number;
  received_bytes: number;
  sent_bytes: number;
  denied: number;
  limited: number;
  not_found: number;
  too_large: number;
  errors: number;
};
type Period = Counters & { at: number };
type Report = {
  protection_paused: boolean;
  at: number;
  since: number;
  last_minute: Counters;
  peak_rps: number;
  active: number;
  signals: string[];
  trend: Period[];
  sources: (Counters & { id: string })[];
  groups: (Counters & {
    name: string;
    per_second: number;
    burst: number;
    max_active: number;
    active: number;
  })[];
};

function bytes(value: number) {
  const scale = Math.min(3, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)));
  return (
    (value / 1024 ** scale).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
    ' ' +
    ['B', 'KiB', 'MiB', 'GiB'][scale]
  );
}
function clock(at: number) {
  return new Date(at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function PanelTraffic() {
  const t = useText();
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState(false);
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const stop = pollVisible(async () => {
      setBusy(true);
      try {
        const data = await request<Report>('panel/traffic', { signal: abort.signal });
        if (!abort.signal.aborted) {
          if (!Array.isArray(data?.trend) || data.trend.length !== 15) throw Error();
          setReport(data);
          setError(false);
        }
      } catch {
        if (!abort.signal.aborted) {
          setReport(undefined);
          setError(true);
        }
      } finally {
        if (!abort.signal.aborted) setBusy(false);
      }
    }, 10000);
    return () => {
      stop();
      abort.abort();
    };
  }, [revision]);
  const refresh = (
    <Button
      variant="outline"
      aria-label={t('Обновить трафик', 'Refresh traffic')}
      size="icon"
      disabled={busy}
      onClick={() => reload((v) => v + 1)}
    >
      <RefreshCw size={16} />
    </Button>
  );
  if (!report)
    return (
      <div className={s.line} role="status">
        {error
          ? t(
              'Сводка недоступна. Проверьте права владельца и связь с Core.',
              'Traffic unavailable. Check owner access and Core connectivity.',
            )
          : t('Загружаем трафик…', 'Loading traffic…')}
        {error && refresh}
      </div>
    );
  const labels: Record<string, string> = {
    login: t('Вход и первичная настройка', 'Login and setup'),
    api: 'API',
    web: t('Страницы и файлы', 'Pages and files'),
    health: t('Доступность', 'Health'),
    monitor: t('Мониторинг трафика', 'Traffic monitor'),
    services: t('Агенты и публичные сервисы', 'Agents and public services'),
  };
  const notices: Record<string, string> = {
    limited: t(
      'Часть запросов ограничена. При снижении частоты доступ восстанавливается автоматически.',
      'Some requests were throttled. Access recovers as the rate drops.',
    ),
    denied: t(
      'Много отказов в доступе. Проверьте входы в журнале действий.',
      'Frequent access denials. Review sign-ins in the audit log.',
    ),
    not_found: t(
      'Много ответов 404. Проверьте ссылки и маршрутизацию.',
      'Frequent 404 responses. Check links and routing.',
    ),
    errors: t(
      'Участились ошибки сервера. Проверьте состояние Core и базы.',
      'Server errors increased. Check Core and database health.',
    ),
    partial: t(
      'Список источников неполный. Общие счётчики продолжают работать.',
      'Source list is incomplete. Totals are still collected.',
    ),
  };
  const c = report.last_minute;
  const max = Math.max(1, ...report.trend.map((x) => x.requests));
  const alert = report.signals.length > 0;
  const Icon = alert ? ShieldAlert : ShieldCheck;
  return (
    <section className={s.root} data-panel-traffic>
      <div className={s.line}>
        <div>
          <h2>{t('Трафик панели', 'Panel traffic')}</h2>
          <p>
            {t(
              'Все проекты · текущий процесс Core · обновление каждые 10 с',
              'All projects · current Core process · updates every 10 s',
            )}{' '}
            · {clock(report.at)}
          </p>
        </div>
        {refresh}
      </div>
      <div className={s.state} data-alert={alert} role="status">
        <Icon size={21} aria-hidden />
        <div>
          <b>
            {alert
              ? t('Стоит проверить активность', 'Review activity')
              : t('Пороги оповещения не превышены', 'No alert thresholds exceeded')}
          </b>
          {report.signals.map((k) => (
            <p key={k}>{notices[k] ?? k}</p>
          ))}
        </div>
      </div>
      <Card>
        <CardHeader title={t('Последние 60 секунд', 'Last 60 seconds')} />
        <div className={s.stats}>
          {[
            [t('Запросы', 'Requests'), c.requests.toLocaleString()],
            [t('Пик за секунду', 'Peak per second'), report.peak_rps],
            [t('Входящий HTTP ≈', 'Inbound HTTP ≈'), bytes(c.received_bytes)],
            [t('Тела ответов', 'Response bodies'), bytes(c.sent_bytes)],
            [t('Ограничено · 429', 'Limited · 429'), c.limited],
            [t('Отказы · 401 и 403', 'Denied · 401 and 403'), c.denied],
            [t('Не найдено · 404', 'Not found · 404'), c.not_found],
            [t('Ошибки · 5xx', 'Errors · 5xx'), c.errors],
          ].map(([label, value]) => (
            <div key={label}>
              <p>{label}</p>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p className={s.detail}>
          <Activity size={15} />
          {t('В работе', 'In progress')} · {report.active} &nbsp;{' '}
          {t('Слишком большие запросы · 413', 'Oversized · 413')} · {c.too_large}
        </p>
      </Card>
      <Card>
        <CardHeader
          title={t('Запросы по минутам', 'Requests per minute')}
          description={t('15 минут · последняя минута ещё идёт', '15 minutes · latest minute in progress')}
        />
        <div className={s.chart}>
          {report.trend.map((v) => (
            <div
              key={v.at}
              className={s.column}
              title={clock(v.at) + ' · ' + v.requests + ' / ' + v.limited}
              aria-label={clock(v.at) + ' · ' + v.requests + ' · HTTP 429 × ' + v.limited}
              role="img"
            >
              <div className={s.accepted} style={{ height: ((v.requests - v.limited) / max) * 100 + '%' }} />
              <div className={s.rejected} style={{ height: (v.limited / max) * 100 + '%' }} />
            </div>
          ))}
        </div>
        <div className={s.line}>
          {[0, 7, 14].map((i) => (
            <p key={i}>{clock(report.trend[i].at)}</p>
          ))}
        </div>
        <div className={s.legend}>
          <span>{t('Остальные запросы', 'Other requests')}</span>
          <span>{t('Ограничено', 'Limited')} · 429</span>
        </div>
      </Card>
      <div className={s.pair}>
        <Card className="min-w-0">
          <CardHeader
            title={t('По назначению', 'By destination')}
            description={t('За 15 минут · запросы / ограничено', '15 minutes · requests / limited')}
          />
          {report.groups.map((g) => (
            <div className={s.item} key={g.name}>
              <div className={s.line}>
                <b>{labels[g.name] ?? g.name}</b>
                <span>
                  {g.requests.toLocaleString()} / {g.limited}
                </span>
              </div>
              <p>
                {report.protection_paused && ['web', 'login', 'api'].includes(g.name)
                  ? t('Лимит на источник приостановлен', 'Per-source limit paused')
                  : g.per_second
                    ? t('На источник', 'Per source') +
                      ' · ' +
                      g.per_second +
                      t(' в секунду, запас ', '/s, burst ') +
                      g.burst
                    : t('Только наблюдение', 'Monitor only')}
                {g.max_active > 0 && (
                  <>
                    {' '}
                    · {t('В работе', 'In progress')} {g.active} / {g.max_active}
                  </>
                )}
              </p>
            </div>
          ))}
        </Card>
        <Card className="min-w-0">
          <CardHeader
            title={t('Активные источники', 'Top sources')}
            description={t(
              'До 5 источников за 15 минут · IP скрыты',
              'Up to 5 sources in 15 minutes · temporary IDs instead of IPs',
            )}
          />
          {!report.sources.length && <p>{t('Ожидаем запросы', 'Waiting for requests')}</p>}
          {report.sources.map((v) => (
            <div className={s.item} key={v.id}>
              <div className={s.line}>
                <code>{v.id}</code>
                <b>{v.requests.toLocaleString()}</b>
              </div>
              <p>
                429 × {v.limited} · 401/403 × {v.denied} · 404 × {v.not_found}
              </p>
            </div>
          ))}
        </Card>
      </div>
      <p>
        {t('Core запущен', 'Core started')} · {new Date(report.since * 1000).toLocaleString()}.{' '}
        {t(
          'Учитываются запросы, дошедшие до Core. Объём включает оценку заголовков и прочитанное тело запроса. Всплеск сам по себе не подтверждает атаку.',
          'Only requests reaching Core are counted. Volume includes estimated headers and request bodies read. Spikes alone do not prove an attack.',
        )}
      </p>
    </section>
  );
}
