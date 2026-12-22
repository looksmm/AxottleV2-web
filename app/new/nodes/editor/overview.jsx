'use client';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  Cpu,
  HardDrive,
  Info,
  MemoryStick,
} from 'lucide-react';
import { useText } from '@/lib/state';
import { ResourceMeter } from '@/components/new/workspace/node-visuals';
import { ago, percent } from '@/components/new/workspace/node-model.mjs';
import { clockSample, recordTime, reportTime } from '@/components/new/workspace/node-clock.mjs';
import { pollVisible } from '@/components/new/operations/poll.cjs';
import { Routes } from './node-header';
import {
  checkRows,
  nextCheckExpiry,
  validAvailability,
  diagnosis,
  eventTarget,
  number,
  supportsTab,
  timeline,
  timeLabel,
} from './detail-model.mjs';
import { Traffic } from './traffic';
import s from './detail.module.css';

// One failing source should never clear the other panels. Discard old results
// after navigation, permissions changes or a switch to a different interval.
function useReport(api, path, refresh, scope) {
  const { id, project, mode } = scope || {};
  const [report, set] = useState({});
  const freshness = useRef(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    if (
      id &&
      (freshness.current?.path !== path ||
        freshness.current?.project !== project ||
        freshness.current?.mode !== mode)
    )
      freshness.current = { path, project, mode, revoked: 0 };
    const stop = pollVisible(async () => {
      const start = id && clockSample();
      try {
        const data = await api.get(path, { timeout: 16000 });
        if (!live) return;
        if (id && !validAvailability(data, id, project, mode)) throw Error();
        if (path.includes('/events?') && !Array.isArray(data?.events)) throw Error();
        if (id) {
          const current = freshness.current;
          if (current.revoked && !(Date.parse(data.now) > current.revoked)) throw Error();
          if (data.now || current.clock) current.clock = recordTime(current.clock, data.now, start);
        }
        set({ path, project, mode, data, clock: freshness.current?.clock });
      } catch (error) {
        if (!live) return;
        if (id && [401, 403, 404].includes(error?.status))
          freshness.current.revoked = freshness.current.clock?.at || 0;
        set({ path, project, mode, error });
      }
    }, 30000);
    return () => {
      live = false;
      stop();
    };
  }, [api, path, refresh, id, project, mode]);
  return path && path === report.path && project === report.project && mode === report.mode
    ? report
    : { loading: !!path };
}
export function Panel({ title, action, children }) {
  return (
    <section className={s.panel}>
      <div className={s.line}>
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
function Jump({ children, onClick }) {
  return (
    <button type="button" className={s.link} onClick={onClick}>
      {children}
      <ArrowRight size={15} />
    </button>
  );
}
function Checks({ rows, canHealth, health, go, canRelay, readMutes }) {
  const t = useText();
  return (
    <Panel
      title={t('Проверки', 'Checks')}
      action={canHealth && <Jump onClick={() => go('monitoring')}>{t('Доступность', 'Availability')}</Jump>}
    >
      {rows.map((r) => {
        const content = (
          <>
            <span>{r.name}</span>
            <span className={s.status} data-node-source={r.source} data-state={r.state} data-tone={r.tone}>
              <i />
              {r.label}
            </span>
            <small>{r.age == null ? '—' : ago(r.age, t) + t(' назад', ' ago')}</small>
          </>
        );
        if (!r.tab || (r.tab === 'monitoring' && !canHealth))
          return (
            <div key={r.name} className={s.check}>
              {content}
            </div>
          );
        return (
          <button
            type="button"
            className={s.check}
            key={r.name}
            onClick={() => go(r.tab === 'relay' && !canRelay ? 'services' : r.tab)}
          >
            {content}
          </button>
        );
      })}
      {health.error && (
        <p className={s.empty}>
          {health.error.status === 404
            ? t('Мониторинг этой ноды не настроен', 'Monitoring is not configured for this node')
            : t('Не удалось получить результаты мониторинга', 'Monitoring results unavailable')}
        </p>
      )}
      {canHealth && readMutes && (
        <Jump onClick={() => go('monitoring', 'telegram-pauses')}>
          {t('Уведомления Telegram', 'Telegram alerts')}
        </Jump>
      )}
    </Panel>
  );
}
function Notice({ n, rows, go, items, healthError }) {
  const t = useText();
  const { tone, title, body, tab } = diagnosis(n, rows, t, healthError);
  const Icon = tone === 'good' ? CircleCheck : ['muted', 'idle'].includes(tone) ? Info : CircleAlert;
  const action = items.find(([k]) => k === tab);
  const notice = useRef(null);
  const fromFlow = typeof window !== 'undefined' && window.location.hash === '#flow-checks';
  // The card mounts after the directory response, too late for native fragment scrolling.
  useEffect(() => {
    if (!fromFlow) return;
    notice.current?.focus({ preventScroll: true });
    notice.current?.scrollIntoView({ block: 'center' });
  }, [n.id, fromFlow]);
  return (
    <section className={s.notice} data-tone={tone} id="flow-checks" tabIndex={-1} ref={notice}>
      <Icon size={22} aria-hidden />
      <div>
        <h2>{title}</h2>
        <p>{body}</p>
        {fromFlow && (
          <p>
            {t(
              'Проба Flow относится к одному маршруту. Здесь собраны последние проверки ноды. Сравните время замеров.',
              'The Flow probe covers one route. This card shows the latest node checks. Compare their timestamps.',
            )}
          </p>
        )}
        {action && (
          <Jump onClick={() => go(tab)}>
            {action[0] === 'agent'
              ? t('Открыть агента', 'Open agent')
              : action[0] === 'relay'
                ? t('Открыть ретранслятор', 'Open relay')
                : action[0] === 'metrics'
                  ? t('Открыть график', 'Open chart')
                  : t('Открыть ', 'Open ') + action[1].toLowerCase()}
          </Jump>
        )}
      </div>
    </section>
  );
}
const icons = [Cpu, MemoryStick, HardDrive];
function amount(r, m, t) {
  if (r.value == null) return '—';
  if (r.key === 'cpu') return Number.isFinite(m?.load) ? 'LA ' + number(m.load, t) : '—';
  const total = m?.[r.key + '_bytes'];
  if (!total) return '—';
  const gb = total / 2 ** 30;
  return number((gb * r.value) / 100, t) + t(' из ', ' of ') + number(gb, t) + t(' ГиБ', ' GiB');
}
function Resources({ n, row, select }) {
  const t = useText();
  const sample = row.directory?.metrics;
  const os = [row.os_distro || row.os_family, row.os_version, row.arch].filter(Boolean).join(' ');
  return (
    <Panel
      title={t('Нагрузка', 'Resources')}
      action={
        <Jump onClick={() => select('network')}>
          {n.elapsed == null ? t('Нет замера', 'No samples') : ago(n.elapsed, t) + t(' назад', ' ago')}
        </Jump>
      }
    >
      {n.metrics.map((r, i) => {
        const Icon = icons[i];
        return (
          <button
            type="button"
            className={s.measure}
            key={r.key}
            onClick={() => select(r.key)}
            title={
              i === 0
                ? t('LA · средняя нагрузка за минуту', 'LA · One-minute load average')
                : t('График · ', 'Chart · ') + r.name
            }
          >
            <span>
              <Icon size={16} />
              {r.name}
            </span>
            <b data-tone={r.tone}>{percent(r.value, t)}</b>
            <ResourceMeter metric={r} />
            <small>{amount(r, sample, t)}</small>
          </button>
        );
      })}
      {(os || (n.fresh && sample?.uptime)) && (
        <div className={s.foot}>
          <span>{os}</span>
          {n.fresh && sample?.uptime > 0 && (
            <span>
              <Clock3 size={14} />
              {t('В работе ', 'Uptime ')}
              {ago(sample.uptime, t)}
            </span>
          )}
        </div>
      )}
    </Panel>
  );
}
export function Events({ items, sections, go, all = false, loading, error }) {
  const t = useText();
  return (
    <Panel
      title={all ? t('События', 'Events') : t('Последние события', 'Recent events')}
      action={!all && <Jump onClick={() => go('events')}>{t('Все события', 'All events')}</Jump>}
    >
      {error && <p className={s.empty}>{t('Не удалось прочитать журнал ноды', 'Node log unavailable')}</p>}
      {items.length === 0 && !error && (
        <div className={s.emptySection}>
          <b>{loading ? t('Загружаем…', 'Loading…') : t('Событий пока нет', 'No events yet')}</b>
          {all && !loading && (
            <small>
              {t(
                'Здесь появятся записи ноды и изменения результатов мониторинга.',
                'Node events and monitoring transitions will appear here.',
              )}
            </small>
          )}
        </div>
      )}
      {items.slice(0, all ? items.length : 3).map((e) => {
        const d = new Date(e.at);
        const date = d.toLocaleDateString(t('ru-RU', 'en-GB'), { day: '2-digit', month: '2-digit' });
        const text = (
          <>
            <time title={d.toLocaleString(t('ru-RU', 'en-GB'))}>
              {(all || d.toDateString() !== new Date().toDateString()) && <small>{date}</small>}
              {timeLabel(e.at)}
            </time>
            <i data-tone={e.tone} />
            <span>{e.label}</span>
          </>
        );
        const target = eventTarget(e.tab, sections, all);
        return !target ? (
          <div className={s.event} key={e.key}>
            {text}
          </div>
        ) : (
          <button type="button" className={s.event} key={e.key} onClick={() => go(target)}>
            {text}
            <ChevronRight size={16} />
          </button>
        );
      })}
    </Panel>
  );
}
export function Overview({ api, row, node: n, now, active, go, canView, readAvailability, readMutes, items, refresh }) {
  const t = useText();
  const [hours, setHours] = useState(1),
    [series, setSeries] = useState('network');
  const base = '/nodes/' + encodeURIComponent(n.id);
  const chart = useReport(
    api,
    active === 'events' || n.agentless || !row.directory?.has_agent
      ? ''
      : base + '/agent/metrics?view=chart&range=' + hours + 'h',
    refresh,
  );
  const journal = useReport(api, base + '/events?limit=100', refresh);
  const canHealth =
    readAvailability &&
    row.status === 'active' &&
    supportsTab(row, 'monitoring') &&
    (row.management_mode === 'axottle_managed' || n.agentless);
  const health = useReport(
    api,
    canHealth ? '/health/availability?node_id=' + encodeURIComponent(n.id) : '',
    refresh,
    { id: n.id, project: n.project, mode: row.management_mode },
  );
  const events = timeline(journal.data?.events, health.data, n.id, t);
  const observed = health.clock ? Math.max(now || 0, reportTime(health.clock)) : now;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!health.clock || document.hidden) return;
    const remaining = nextCheckExpiry(health.data, observed) - observed;
    if (!(remaining > 0 && remaining < 15000)) return;
    const timer = setTimeout(() => tick((value) => value + 1), Math.ceil(remaining));
    return () => clearTimeout(timer);
  }, [health.clock, health.data, observed]);
  const rows = checkRows(n, health.data, observed || row.directory?.as_of, t);
  const log = (
    <Events
      items={events}
      sections={items}
      go={go}
      all={active === 'events'}
      loading={journal.loading || health.loading}
      error={journal.error}
    />
  );
  if (active === 'events') return log;
  const metrics = active === 'metrics';
  const graph = !n.agentless && <Traffic {...{ chart, hours, setHours, series, setSeries, events }} />;
  const resources = !n.agentless && (
    <Resources
      row={row}
      n={n}
      select={(key) => {
        setSeries(key);
        go('metrics');
      }}
    />
  );
  return (
    <div className={s.dashboard} data-agentless={n.agentless}>
      <div className={s.mainPlots}>
        {graph}
        {log}
        {canView && (
          <Panel title={t('Маршруты', 'Routes')} action={<small>{n.flows.length} Flow</small>}>
            <Routes row={row} node={n} />
          </Panel>
        )}
      </div>
      <div className={s.side}>
        {metrics && resources}
        <Notice n={n} rows={rows} items={items} go={go} healthError={!!health.error} />
        {(rows.length > 0 || health.error || (canHealth && readMutes)) && (
          <Checks
            rows={rows}
            health={health}
            canHealth={canHealth && items.some(([k]) => k === 'monitoring')}
            canRelay={items.some(([k]) => k === 'relay')}
            readMutes={readMutes}
            go={go}
          />
        )}
        {!metrics && resources}
      </div>
    </div>
  );
}
