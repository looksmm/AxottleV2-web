'use client';
import { useText } from '@/lib/state';
import { readDirectory } from '@/components/new/workspace/node-workspace.mjs';
import { SectionIntro } from '@/components/new/section-intro';
import { canReadAvailability } from '@/components/new/operations/availability.cjs';
import { CountryFlag } from '@/components/new/workspace/node-visuals';
import { SectionNav } from '@/components/new/section-nav';
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  ChartLine,
  ChevronDown,
  ClipboardList,
  Cloud,
  Copy,
  FileClock,
  Globe2,
  Info,
  LayoutDashboard,
  MonitorDot,
  Network,
  PanelTop,
  RefreshCw,
  Search,
  ServerCog,
  ShieldCheck,
  Settings2,
  Waypoints,
  Check,
} from 'lucide-react';
import { Button } from '@/components/new/button';
import { Input } from '@/components/new/input';
import { Dialog } from '@/components/new/dialog';
import { NodeRemoval } from '@/components/new/workspace/node-removal';
import { ago } from '@/components/new/workspace/node-model.mjs';
import { supportsTab } from './detail-model.mjs';
import s from './detail.module.css';
const definitions = [
  ['overview', 'Обзор', LayoutDashboard],
  ['monitoring', 'Доступность', Activity],
  ['metrics', 'Нагрузка', ChartLine],
  ['services', 'Службы', ServerCog],
  ['network', 'Сеть', Globe2],
  ['domains', 'Домены и TLS', ShieldCheck],
  ['events', 'События', FileClock],
  ['agent', 'Агент', MonitorDot],
  ['tasks', 'Задачи', ClipboardList],
  ['site', 'SelfSteal', PanelTop],
  ['warp', 'WARP', Cloud],
  ['relay', 'Ретранслятор', Waypoints],
  ['settings', 'Параметры', Settings2],
];
const english = {
  overview: 'Overview',
  monitoring: 'Availability',
  metrics: 'Resources',
  services: 'Services',
  network: 'Network',
  domains: 'Domains and TLS',
  events: 'Events',
  agent: 'Agent',
  tasks: 'Tasks',
  relay: 'Relay',
  settings: 'Settings',
};
export function sections(can, node, t = (ru, _english) => ru) {
  return definitions
    .filter(
      ([key]) =>
        supportsTab(node, key) &&
        {
          monitoring: canReadAvailability(can),
          site: can('selfsteal.view') || can('selfsteal.manage'),
          relay: node?.node_type === 'relay' && can('nodes.operate') && can('nodes.edit'),
        }[key] !== false,
    )
    .map(([key, label, Icon]) => [key, t(label, english[key] || label), Icon]);
}
function CopyValue({ value }) {
  const [done, set] = useState(false),
    t = useText();
  useEffect(() => {
    if (done) {
      const t = setTimeout(() => set(false), 1600);
      return () => clearTimeout(t);
    }
  }, [done]);
  if (!value) return null;
  return (
    <button
      type="button"
      aria-label={t('Скопировать ', 'Copy ') + value}
      onClick={async (e) => {
        const el = e.currentTarget;
        try {
          await navigator.clipboard.writeText(value);
          set(true);
        } catch {
          const r = document.createRange();
          r.selectNodeContents(el);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(r);
        }
      }}
    >
      <span title={value}>{value}</span>
      {done ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}
export function Pair({ label, children }) {
  return (
    <div className={s.kv}>
      <span>{label}</span>
      <span>{children || '—'}</span>
    </div>
  );
}
export function Host({ node: n, row }) {
  const t = useText();
  const m = row.directory?.metrics;
  const up = n.fresh && m?.uptime > 0 ? ago(m.uptime, t) : null;
  return (
    <>
      <Pair label={t('Название', 'Name')}>{n.name}</Pair>
      <Pair label="IP">{n.ip}</Pair>
      <Pair label={t('Домен', 'Domain')}>{n.domain}</Pair>
      <Pair label={t('Расположение', 'Location')}>
        {[n.geo, n.city, n.provider].filter(Boolean).join(' · ')}
      </Pair>
      <Pair label={t('Роль', 'Role')}>{n.role}</Pair>
      <Pair label={t('Система', 'OS')}>
        {[row.os_distro || row.os_family, row.os_version, row.arch].filter(Boolean).join(' ')}
      </Pair>
      {n.agentless ? (
        <Pair label={t('Режим', 'Mode')}>{n.agent.reason}</Pair>
      ) : (
        <>
          <Pair label={t('Время работы', 'Uptime')}>{up}</Pair>
          <Pair label={t('Версия агента', 'Agent version')}>{row.agent_version}</Pair>
          <Pair label={t('Связь с агентом', 'Heartbeat')}>
            {n.heartbeat != null ? ago(n.heartbeat, t) + t(' назад', ' ago') : n.agent.label}
          </Pair>
          <Pair label={t('Нагрузка', 'Resources')}>
            {n.elapsed != null ? ago(n.elapsed, t) + t(' назад', ' ago') : t('Нет замера', 'No samples')}
          </Pair>
        </>
      )}
    </>
  );
}
function Route({ entry, pool }) {
  const t = useText(),
    prefix = pool ? 'node-groups' : 'connection-units';
  return (
    <a className={s.route} href={'/new/' + prefix + '?show=' + encodeURIComponent(entry.id)}>
      {entry.name || entry.id}
      {entry.drained
        ? t(' · Выведена', ' · Drained')
        : entry.enabled === false
          ? t(' · Отключена', ' · Disabled')
          : ''}
      <ArrowUpRight aria-hidden size={14} />
    </a>
  );
}
export function Routes({ node: n, row }) {
  const t = useText();
  return (
    <>
      {n.isRelay && (!n.agentless || n.relay?.target) && (
        <Pair label={t('Мост', 'Bridge')}>
          {n.relay?.target}
          {n.relay?.port ? ' · TCP/' + n.relay.port : ''}
        </Pair>
      )}
      <div className={s.routeList}>
        {n.flows.length ? (
          n.flows.map((f) => <Route key={f.id} entry={f} />)
        ) : (
          <small>{t('Нет связанных Flow', 'No linked flows')}</small>
        )}
      </div>
      <Pair label={t('Пулы', 'Pools')}>
        {row.memberships?.length ? (
          <span className={s.routeList}>
            {row.memberships.map((p) => (
              <Route entry={p} pool key={p.id} />
            ))}
          </span>
        ) : null}
      </Pair>
      <Pair label={t('Роль', 'Role')}>{n.role}</Pair>
    </>
  );
}
function NodeList({ api, id, project, active }) {
  const t = useText();
  const [list, set] = useState(null),
    [query, search] = useState('');
  useEffect(() => {
    let live = true;
    api
      .get('/nodes', { timeout: 15000 })
      .then((data) => {
        if (live) set(readDirectory(data, project).items);
      })
      .catch(() => {
        if (live) set(false);
      });
    return () => {
      live = false;
    };
  }, [api, project]);
  if (!list)
    return (
      <p>
        {list === null
          ? t('Загружаем ноды…', 'Loading nodes…')
          : t('Список недоступен', 'List unavailable')}
      </p>
    );
  const matches = list.filter((n) =>
    [n.name, n.display_name, n.ip, n.domain, n.city]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <Input
        type="search"
        aria-label={t('Поиск по нодам', 'Search nodes')}
        placeholder={t('Имя, адрес или город', 'Name, address or city')}
        value={query}
        onChange={(e) => search(e.target.value)}
        leftIcon={<Search size={16} />}
      />
      {matches.length ? (
        matches.map((n) => (
          <a
            key={n.id}
            className={s.option}
            href={'/new/nodes/' + encodeURIComponent(n.id) + '?tab=' + encodeURIComponent(active)}
            aria-current={n.id === id ? 'page' : undefined}
          >
            <CountryFlag width={32} code={String(n.country_code || '').toLowerCase()} />
            <span className={s.optionText}>
              <span title={n.display_name || n.name}>{n.display_name || n.name}</span>
              <small>
                {n.ip}
                {n.city && <span title={n.city}>{n.city}</span>}
              </small>
            </span>
            {n.id === id && <Check size={16} />}
          </a>
        ))
      ) : (
        <p className={s.empty}>{t('Нод не найдено', 'No matches')}</p>
      )}
    </>
  );
}
export function NodeHeader({
  node: n,
  row,
  items,
  active,
  navigate,
  refresh,
  api,
  project,
  canView,
  busy,
  reading,
  dirty,
}) {
  const t = useText();
  const [modal, open] = useState(''),
    [width, measure] = useState(0);
  const nav = useRef(null);
  useEffect(() => {
    const observer = new ResizeObserver(([e]) => measure(e.contentRect.width));
    observer.observe(nav.current);
    return () => observer.disconnect();
  }, []);
  const count =
    width >= 1100
      ? 7
      : width >= 960
        ? 6
        : width >= 800
          ? 5
          : width >= 630
            ? 4
            : width >= 462
              ? 3
              : width >= 340
                ? 2
                : 1;
  const visible = items.slice(0, count);
  if (!visible.some(([k]) => k === active))
    visible[visible.length - 1] = items.find(([k]) => k === active);
  const select = (k) => {
    open('');
    navigate(k);
    requestAnimationFrame(() =>
      nav.current?.querySelector('[aria-selected=true]')?.focus({ preventScroll: true }),
    );
  };
  const place = [n.geo, n.city].filter(Boolean).join(', ');
  const activeTitle = items.find(([k]) => k === active)?.[1];
  const suffix = n.name.length <= 28 ? ' · ' + n.name : '';
  const titles = {
    nodes: t('Ноды', 'Nodes'),
    more: t('Разделы ноды', 'Node sections'),
    routes: t('Маршруты', 'Routes') + suffix,
    info: t('О ноде', 'Node details') + suffix,
  };
  function onKey(e) {
    const i = visible.findIndex(([k]) => k === active);
    const target = {
      ArrowRight: (i + 1) % visible.length,
      ArrowLeft: (i + visible.length - 1) % visible.length,
      Home: 0,
      End: visible.length - 1,
    }[e.key];
    if (target != null) {
      e.preventDefault();
      select(visible[target][0]);
    }
  }
  return (
    <>
      <div className={s.top}>
        <a href="/new/nodes?from=node">
          <ArrowLeft size={16} />
          {t('Ноды', 'Nodes')}
        </a>
        <button
          onClick={refresh}
          type="button"
          disabled={busy || reading}
          aria-label={t('Обновить ноду', 'Refresh node')}
          title={t('Обновить', 'Refresh')}
        >
          {row.directory?.as_of &&
            new Date(row.directory.as_of).toLocaleString(t('ru-RU', 'en-GB'), {
              day: 'numeric',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
          <RefreshCw size={16} />
        </button>
      </div>
      <SectionIntro
        compact
        className="mb-4"
        art={
          {
            monitoring: 'pulse',
            metrics: 'pulse',
            network: 'globe',
            domains: 'shield',
            events: 'book',
            agent: 'settings',
            tasks: 'folder',
            site: 'screen',
            warp: 'globe',
            relay: 'network',
          }[active] || 'server'
        }
        context={[...new Set([n.role, activeTitle].filter(Boolean))].join(' · ')}
        title={
          <span className={s.title}>
            <button
              onClick={() => open('nodes')}
              aria-label={t('Выбрать ноду, сейчас ', 'Change node, selected ') + n.name}
            >
              <CountryFlag width={32} code={n.code} />
              <span title={n.name}>{n.name}</span>
              <ChevronDown size={18} />
            </button>
          </span>
        }
        description={
          <div className={s.sub}>
            {n.agentless && <span>{n.agent.reason}</span>}
            {place && (
              <span>
                <span title={place}>{place}</span>
              </span>
            )}
            {n.provider && (
              <span>
                <span title={n.provider}>{n.provider}</span>
              </span>
            )}
            <CopyValue value={n.ip} />
            <CopyValue value={n.domain} />
          </div>
        }
        actions={
          <div className={s.actions + ' ' + s.headerActions}>
            {canView && (
              <Button variant="outline" onClick={() => open('routes')}>
                <Network size={16} />
                {n.flows.length} Flow
                <ChevronDown size={16} />
              </Button>
            )}
            <Button
              aria-label={t('О ноде', 'Node details')}
              variant="outline"
              size="icon"
              onClick={() => open('info')}
            >
              <Info size={16} />
            </Button>
            <Button
              variant="outline"
              aria-label={t('Параметры ноды', 'Node settings')}
              aria-pressed={active === 'settings'}
              size="icon"
              onClick={() => select('settings')}
            >
              <Settings2 size={16} />
            </Button>
            <NodeRemoval
              id={n.id}
              project={project}
              compact
              disabled={busy || dirty}
              refresh={refresh}
            />
          </div>
        }
      />
      <div className={s.nav} ref={nav}>
        <SectionNav role="tablist" aria-label={t('Разделы ноды', 'Node sections')} onKeyDown={onKey}>
          {visible.map(([k, label, Icon]) => (
            <button
              type="button"
              key={k}
              role="tab"
              tabIndex={active === k ? 0 : -1}
              aria-selected={active === k}
              onClick={() => select(k)}
            >
              <Icon size={16} aria-hidden />
              {label}
            </button>
          ))}
        </SectionNav>
        <button
          className={s.more}
          onClick={() => open('more')}
          aria-label={t('Все разделы', 'All sections')}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={modal === 'more'}
        >
          {t('Ещё', 'More')} <ChevronDown size={16} />
        </button>
      </div>
      <Dialog open={!!modal} title={titles[modal]} onClose={() => open('')}>
        <div className={s.modal}>
          {modal === 'more' && (
            <div className={s.menu} data-node-menu="">
              {[
                [t('Состояние', 'Status'), ['overview', 'monitoring', 'metrics', 'events']],
                [t('Управление', 'Management'), ['agent', 'tasks', 'services', 'settings']],
                [t('Подключения', 'Connections'), ['network', 'domains', 'site', 'warp', 'relay']],
              ].map(([title, keys]) => {
                const group = items.filter(([k]) => keys.includes(k));
                return (
                  group.length > 0 && (
                    <div key={title}>
                      <h3>{title}</h3>
                      {group.map(([k, label, Icon]) => (
                        <button
                          type="button"
                          className={s.option}
                          aria-current={k === active ? 'page' : undefined}
                          key={k}
                          onClick={() => select(k)}
                        >
                          <Icon aria-hidden size={17} />
                          <span>{label}</span>
                          {k === active && <Check size={16} aria-hidden />}
                        </button>
                      ))}
                    </div>
                  )
                );
              })}
            </div>
          )}
          {modal === 'nodes' && <NodeList active={active} api={api} id={n.id} project={project} />}
          {modal === 'info' && <Host row={row} node={n} />}
          {modal === 'routes' && canView && <Routes row={row} node={n} />}
        </div>
      </Dialog>
    </>
  );
}
