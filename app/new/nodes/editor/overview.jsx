'use client';
import React, { useEffect, useState } from 'react';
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
import { ResourceMeter } from '@/components/new/workspace/node-visuals';
import { ago, percent } from '@/components/new/workspace/node-model.mjs';
import { pollVisible } from '@/components/new/operations/poll.cjs';
import { Routes } from './node-header';
import { checkRows, diagnosis, eventTarget, number, supportsTab, timeline, timeLabel } from './detail-model.mjs';
import { Traffic } from './traffic';
import s from './detail.module.css';

// One failing source should never clear the other panels. Discard old results
// after navigation, permissions changes or a switch to a different interval.
function useReport(api, path, refresh) {
  const [report, set] = useState({});
  useEffect(() => {
    if (!path) return;
    let live = true;
    const stop = pollVisible(async () => {
      try {
        const data = await api.get(path);
        if (live) set({ path, data });
      } catch (error) {
        if (live) set({ path, error });
      }
    }, 30000);
    return () => {
      live = false;
      stop();
    };
  }, [api, path, refresh]);
  return path && path === report.path ? report : { loading: !!path };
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
function Checks({ rows, canHealth, health, go, canRelay }) {
  return (
    <Panel title="Проверки" action={canHealth && <Jump onClick={() => go('monitoring')}>Доступность</Jump>}>
      {rows.map((r) => {
        const content = (
          <>
            <span>{r.name}</span>
            <span className={s.status} data-tone={r.tone}>
              <i />
              {r.label}
            </span>
            <small>{r.age == null ? '—' : ago(r.age) + ' назад'}</small>
          </>
        );
        if (!r.tab) return <div key={r.name} className={s.check}>{content}</div>;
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
            ? 'Мониторинг этой ноды не настроен'
            : 'Не удалось получить результаты мониторинга'}
        </p>
      )}
    </Panel>
  );
}
function Notice({ n, rows, go, items }) {
  const { tone, title, body, tab } = diagnosis(n, rows);
  const Icon = tone === 'good' ? CircleCheck : ['muted', 'idle'].includes(tone) ? Info : CircleAlert;
  const action = items.find(([k]) => k === tab);
  return (
    <section className={s.notice} data-tone={tone}>
      <Icon size={22} aria-hidden />
      <div>
        <h2>{title}</h2>
        <p>{body}</p>
        {action && (
          <Jump onClick={() => go(tab)}>
            {action[0] === 'agent'
              ? 'Открыть агента'
              : action[0] === 'relay'
                ? 'Открыть ретранслятор'
                : action[0] === 'metrics'
                  ? 'Открыть график'
                  : 'Открыть ' + action[1].toLowerCase()}
          </Jump>
        )}
      </div>
    </section>
  );
}
const icons = [Cpu, MemoryStick, HardDrive];
function amount(r, m) {
  if (r.value == null) return '—';
  if (r.key === 'cpu') return Number.isFinite(m?.load) ? 'LA ' + number(m.load) : '—';
  const total = m?.[r.key + '_bytes'];
  if (!total) return '—';
  const gb = total / 2 ** 30;
  return number((gb * r.value) / 100) + ' из ' + number(gb) + ' ГиБ';
}
function Resources({ n, row, select }) {
  const sample = row.directory?.metrics;
  const os = [row.os_distro || row.os_family, row.os_version, row.arch].filter(Boolean).join(' ');
  return (
    <Panel
      title="Нагрузка"
      action={
        <Jump onClick={() => select('network')}>
          {n.elapsed == null ? 'Нет замера' : ago(n.elapsed) + ' назад'}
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
            title={i === 0 ? 'LA · средняя нагрузка за минуту' : 'График · ' + r.name}
          >
            <span>
              <Icon size={16} />
              {r.name}
            </span>
            <b data-tone={r.tone}>{percent(r.value)}</b>
            <ResourceMeter metric={r} />
            <small>{amount(r, sample)}</small>
          </button>
        );
      })}
      {(os || (n.fresh && sample?.uptime)) && (
        <div className={s.foot}>
          <span>{os}</span>
          {n.fresh && sample?.uptime > 0 && (
            <span>
              <Clock3 size={14} />В работе {ago(sample.uptime)}
            </span>
          )}
        </div>
      )}
    </Panel>
  );
}
export function Events({ items, sections, go, all = false, loading, error }) {
  return (
    <Panel
      title={all ? 'События' : 'Последние события'}
      action={!all && <Jump onClick={() => go('events')}>Все события</Jump>}
    >
      {error && <p className={s.empty}>Не удалось прочитать журнал ноды</p>}
      {items.length === 0 && !error && (
        <p className={s.empty}>{loading ? 'Загружаем…' : 'Событий пока нет'}</p>
      )}
      {items.slice(0, all ? items.length : 3).map((e) => {
        const d = new Date(e.at);
        const date = d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' });
        const text = (
          <>
            <time title={d.toLocaleString('ru-RU')}>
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
export function Overview({ api, row, node: n, active, go, canView, readAvailability, items, refresh }) {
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
    readAvailability && row.status === 'active' && supportsTab(row, 'monitoring') &&
    (row.management_mode === 'axottle_managed' || n.agentless);
  const health = useReport(
    api,
    canHealth ? '/health/availability?node_id=' + encodeURIComponent(n.id) : '',
    refresh,
  );
  const events = timeline(journal.data?.events, health.data, n.id);
  const rows = checkRows(n, health.data, row.directory?.as_of);
  const log = (
    <Events
      items={events}
      sections={items}
      go={go}
      all={active === 'events'}
      loading={journal.loading}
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
    <div className={s.dashboard}>
      <div className={s.mainPlots}>
        {graph}
        {log}
        {canView && (
          <Panel title="Маршруты" action={<small>{n.flows.length} Flow</small>}>
            <Routes row={row} node={n} />
          </Panel>
        )}
      </div>
      <div className={s.side}>
        {metrics && resources}
        <Notice n={n} rows={rows} items={items} go={go} />
        {rows.length > 0 && (
          <Checks
            rows={rows}
            health={health}
            canHealth={canHealth && items.some(([k]) => k === 'monitoring')}
            canRelay={items.some(([k]) => k === 'relay')}
            go={go}
          />
        )}
        {!metrics && resources}
      </div>
    </div>
  );
}
