'use client';
import { SectionIntro } from '@/components/new/section-intro';
import React, { useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock3,
  Ellipsis,
  Info,
  Layers,
  Network,
  RefreshCw,
  Search,
  Server,
} from 'lucide-react';
import { useText, useSession } from '@/lib/state';
import { useI18n } from '@/lib/i18n';
import { Button } from '../button';
import { Input } from '../input';
import { Select } from '../select';
import { SectionNav, SectionCount, StatusLabel } from '../section-nav';
import { ErrorState, InlineLoader } from '../state';
import { canReadAvailability } from '../operations/access.cjs';
import {
  metricLabel,
  agentCounts,
  ago,
  nodeRow,
  orders,
  percent,
  resources,
  selectNodes,
} from './node-model.mjs';
import { CountryFlag, ResourceMeter } from './node-visuals';
import { NodeAgentMode } from './node-agent-mode';
import { NodeRemoval } from './node-removal';
import s from './nodes.module.css';

const sorting = (t) =>
  orders.map((o) => ({
    ...o,
    label: t(
      o.label,
      {
        issues: 'Issues first',
        name: 'By name',
        cpu: 'By CPU',
        memory: 'By RAM',
        disk: 'By disk usage',
      }[o.value],
    ),
    icon: <ArrowDownWideNarrow aria-hidden size={16} />,
  }));
const icons = { all: Server, routes: Network, issues: CircleAlert, missing: Clock3, standby: Archive };
const initial = { filter: 'all', order: 'issues', query: '', flow: '', open: '' };

function State({ value, elapsed }) {
  const t = useText();
  return (
    <StatusLabel className={s.status} tone={value.tone}>
      {value.label}
      {elapsed != null && ' · ' + ago(elapsed, t) + t(' назад', ' ago')}
    </StatusLabel>
  );
}
function Load({ metrics }) {
  const t = useText();
  return (
    <span className={s.load}>
      {metrics.map((r) => (
        <span className={s.metric} data-tone={r.tone} key={r.key}>
          <span className={s.metricName}>{r.name}</span>
          <span>{percent(r.value, t)}</span>
          <ResourceMeter metric={r} />
        </span>
      ))}
    </span>
  );
}
function roleSummary(n, canView, t) {
  if (n.disabled) return t('Отключена', 'Disabled');
  if (n.draining) return t('Вывод из трафика', 'Draining');
  const count =
    canView && n.flows.length
      ? n.flows.length + ' Flow'
      : n.routed
        ? t('В трафике', 'Serving traffic')
        : n.standby
          ? t('Без трафика', 'No traffic')
          : '';
  return [n.relay?.target, count].filter(Boolean).join(' · ');
}

function Services({ node: n }) {
  const t = useText();
  const backend = { nginx: 'Nginx Stream', systemd: 'systemd' }[n.relay?.backend];
  return (
    <div className={s.group}>
      <h3>{t('Службы', 'Services')}</h3>
      <dl>
        <div>
          <dt>{n.agentless ? t('Режим', 'Mode') : t('Агент Axottle', 'Axottle agent')}</dt>
          <dd>{n.agentless ? n.agent.reason : <State value={n.agent} elapsed={n.heartbeat} />}</dd>
        </div>
        {n.expectRelay ? (
          <>
            <div>
              <dt>{backend || t('Ретранслятор', 'Relay')}</dt>
              <dd>
                <State value={n.service} elapsed={n.checked} />
              </dd>
            </div>
            <div>
              <dt>{t('Следующий мост', 'Next bridge')}</dt>
              <dd>
                {n.relay?.target || t('Не назначен', 'Not assigned')}
                {n.relay?.port ? ' · TCP/' + n.relay.port : ''}
              </dd>
            </div>
          </>
        ) : (
          <>
            {n.expectService && (
              <div>
                <dt>Remnanode</dt>
                <dd>
                  <State value={n.service} elapsed={n.checked} />
                </dd>
              </div>
            )}
            {(n.expectRW || n.snapshot != null) && (
              <div>
                <dt>Remnawave</dt>
                <dd>
                  <State value={n.rw} elapsed={n.snapshot} />
                </dd>
              </div>
            )}
          </>
        )}
      </dl>
    </div>
  );
}

function Details({ project, node: n, canView, onFlow, remember, listing }) {
  const t = useText();
  const tab = new URLSearchParams(location.search).get('tab');
  const link =
    '/new/nodes/' + encodeURIComponent(n.id) + (['site', 'tasks'].includes(tab) ? location.search : '');
  return (
    <section id="node-details" className={s.details} aria-label={t('Сведения о ', 'Details for ') + n.name}>
      <div className={s.group}>
        <div className={s.identity}>
          <span>{n.domain || n.ip || n.name}</span>
          <a href={link} onClick={remember}>
            {t('Карточка ноды', 'Open node')}
            <ArrowUpRight size={15} aria-hidden />
          </a>
        </div>
        <p className={s.mobileMeta}>{[n.role, roleSummary(n, canView, t)].filter(Boolean).join(' · ')}</p>
        {n.description && <p>{n.description}</p>}
        {n.notices.map((notice, i) => {
          const Icon = notice.tone === 'good' ? CheckCircle2 : notice.tone === 'muted' ? Info : CircleAlert;
          return (
            <p className={s.reason} key={i} data-tone={notice.tone}>
              <Icon aria-hidden size={16} />
              <span>
                {notice.reason}
                {notice.availability && (
                  <a
                    className={s.openAvailability}
                    href={'/new/nodes/' + encodeURIComponent(n.id) + '?tab=monitoring'}
                    onClick={remember}
                    data-node-open-availability=""
                  >
                    {t('Открыть доступность', 'View availability')}
                    <ArrowUpRight size={15} aria-hidden />
                  </a>
                )}
              </span>
            </p>
          );
        })}
        <div className={s.nodeActions}>
          <NodeAgentMode key={n.agentless} node={n} listing={listing} />
          <NodeRemoval id={n.id} project={project} refresh={listing.refresh} />
        </div>
      </div>
      <Services node={n} />
      <div className={s.group}>
        <h3>{t('Маршруты', 'Routes')}</h3>
        {!canView ? (
          <p>
            {t('Для просмотра Flow нужны права на конфиги.', 'You need configuration access to view flows.')}
          </p>
        ) : n.flows.length ? (
          <div className={s.links}>
            {n.flows.map((f) => (
              <button
                type="button"
                key={f.id}
                title={t('Показать ноды Flow', 'Show flow nodes') + ' · ' + f.name}
                onClick={() => onFlow(f)}
              >
                <Layers size={15} aria-hidden />
                {f.name || f.id}
              </button>
            ))}
          </div>
        ) : (
          <p>
            {n.routed
              ? t(
                  'Есть входы в Remnawave без привязки к Flow.',
                  'Remnawave inbounds are not linked to any flow.',
                )
              : t('Нет связанных Flow.', 'No linked flows.')}
          </p>
        )}
      </div>
    </section>
  );
}
function NodeRecord({ project, node: n, open, toggle, onFlow, canView, remember, listing }) {
  const t = useText();
  return (
    <li className={s.record}>
      <button
        type="button"
        className={s.row}
        data-agentless={n.agentless}
        data-agent-state={n.agent.tone}
        data-node-availability={n.availability?.availability}
        onClick={toggle}
        aria-expanded={open}
        aria-controls={open ? 'node-details' : undefined}
      >
        <span className={s.name}>
          <CountryFlag code={n.code} />
          <span>
            <strong>{n.name}</strong>
            <small>{n.ip || n.domain || t('Без адреса', 'No address')}</small>
          </span>
        </span>
        <span className={s.place}>
          {n.geo}
          {(n.city || n.provider) && <small>{[n.city, n.provider].filter(Boolean).join(' · ')}</small>}
        </span>
        <span className={s.role}>
          {n.role}
          <small>{roleSummary(n, canView, t)}</small>
        </span>
        {n.agentless ? (
          <span className={s.modeSummary}>
            {n.notices.length > 0 && <State value={n.status} />}
            <StatusLabel className={s.status} tone={n.agent.tone}>
              {n.agent.reason}
            </StatusLabel>
          </span>
        ) : (
          <>
            <span className={s.health}>
              <State value={n.status} />
              <small>
                {n.agent.tone === 'good'
                  ? t('Агент в сети', 'Agent online')
                  : n.agent.tone === 'bad'
                    ? t('Агент недоступен', 'Agent offline')
                    : n.agent.label}
              </small>
            </span>
            <Load metrics={n.metrics} />
            <span className={s.age}>
              <span>{t('Замер', 'Sample')}</span>
              {!n.fresh && n.elapsed != null && <Clock3 size={15} aria-hidden />}
              {ago(n.elapsed, t)}
            </span>
          </>
        )}
        {open ? (
          <ChevronUp className={s.chev} size={16} aria-hidden />
        ) : (
          <ChevronDown className={s.chev} size={16} aria-hidden />
        )}
      </button>
      {open && (
        <Details
          project={project}
          remember={remember}
          node={n}
          canView={canView}
          onFlow={onFlow}
          listing={listing}
        />
      )}
    </li>
  );
}

export function NodeBoard({ project, listing, saved, busy, actions, create, feedback }) {
  const t = useText();
  const { can, scope: key } = useSession();
  const { lang } = useI18n();
  const canView = can('connection_units.view');
  const canMonitor = canReadAvailability(can);
  const { data, error, loading, refresh, now } = listing;
  // The return link and browser Back both restore the list for this tab.
  // Never reuse a saved search after a project, account or access change.
  function remember() {
    try {
      sessionStorage.setItem('axo.nodeListReturn', JSON.stringify({ key, view, at: Date.now() }));
    } catch {}
  }
  const [view, setView] = useState(() => {
    try {
      const prior = JSON.parse(sessionStorage.getItem('axo.nodeListReturn'));
      // Core suppresses the referrer. The link carries only an intent, never the search itself.
      const fromCard = new URLSearchParams(location.search).get('from') === 'node';
      const back = performance.getEntriesByType('navigation')[0]?.type === 'back_forward';
      if (
        prior?.key === key &&
        (fromCard || back) &&
        Date.now() - prior.at < 1800000 &&
        Object.keys(initial).every((k) => typeof prior.view?.[k] === 'string')
      )
        return prior.view;
    } catch {}
    return initial;
  });
  useEffect(() => {
    try {
      sessionStorage.removeItem('axo.nodeListReturn');
    } catch {}
  }, []);
  const [expanded, setExpanded] = useState(false);
  const [deadline, expire] = useState(null);
  const asOf = deadline?.base === now ? deadline.at : now;
  const rows = useMemo(
    () =>
      (data?.items || [])
        .filter((n) => n.project_id === project)
        .map((n) => nodeRow(n, canView, lang, asOf, false, canMonitor)),
    [data, project, canView, lang, asOf, canMonitor],
  );
  // The directory clock already updates every 15 seconds. Batch earlier
  // incident deadlines to one timer per list, never a request per card.
  useEffect(() => {
    if (!asOf || document.hidden) return;
    let next = Infinity;
    for (const n of rows) if (n.availability?.expires < next) next = n.availability.expires;
    const delay = Math.ceil((next - asOf) / 1000) * 1000;
    if (!(delay > 0 && delay < 15000)) return;
    const timer = setTimeout(() => expire({ base: now, at: asOf + delay }), delay);
    return () => clearTimeout(timer);
  }, [rows, asOf, now]);
  const { groups, display } = useMemo(() => selectNodes(rows, view), [rows, view]);
  const agents = agentCounts(rows);
  const withoutAgent = rows.filter((n) => n.agentless).length;
  const stats = [
    [
      t('Агенты в сети', 'Agents online'),
      agents.online + ' / ' + agents.total,
      agents.total > agents.online ? 'warn' : '',
      Server,
    ],
    [t('Без агента', 'Agentless'), withoutAgent, '', Archive],
    [t('В маршрутах', 'Routed'), rows.filter((n) => n.routed).length, '', Network],
    [
      t('Требуют проверки', 'Need attention'),
      rows.filter((n) => n.problem).length,
      rows.some((n) => n.problem) ? 'bad' : '',
      CircleAlert,
    ],
  ];
  const searchHint = canView
    ? t('Нода, адрес, локация, хостер или Flow', 'Node, address, location, provider or flow')
    : t('Нода, адрес, локация или хостер', 'Node, address, location or provider');
  const change = (patch) => setView((prev) => ({ ...prev, open: '', ...patch }));
  useEffect(() => {
    if (saved) setView(initial);
  }, [saved]);
  // Wait for the previous read to settle and pause in hidden tabs.
  useEffect(() => {
    if (loading || busy || listing.denied) return;
    function cancel() {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    }
    function update() {
      if (document.hidden) return;
      cancel();
      refresh();
    }
    const timer = setTimeout(update, 30000);
    document.addEventListener('visibilitychange', update);
    return cancel;
  }, [loading, busy, error, refresh, data, listing.denied]);
  function onFlow(flow) {
    change({ flow: flow.id, query: flow.name || flow.id, filter: 'all' });
    document.getElementById('node-search')?.focus();
  }
  return (
    <div className={s.board} data-node-directory="">
      <SectionIntro
        art="server"
        title={t('Ноды', 'Nodes')}
        description={
          data && !error
            ? rows.length
              ? t(
                  'Выберите ноду для просмотра служб, маршрутов и настроек.',
                  'Select a node to review services, routes and settings.',
                )
              : t(
                  'Добавьте первую ноду или подключите сервер по SSH.',
                  'Add a node or connect a server over SSH.',
                )
            : undefined
        }
        actions={
          <div className={s.heading}>
            <Button
              type="button"
              className={s.more}
              variant="outline"
              size="icon"
              aria-label={t('Установка и обновления', 'Installation and updates')}
              aria-expanded={expanded}
              aria-controls="node-tools"
              onClick={() => setExpanded(!expanded)}
            >
              <Ellipsis size={18} />
            </Button>
            <div id="node-tools" className={s.actions} data-open={expanded}>
              {actions}
            </div>
            {create}
          </div>
        }
      />
      {feedback}
      {error ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !data ? (
        <div role="status">
          <InlineLoader />
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <dl className={s.stats} data-node-summary="">
              {stats.map(([name, value, tone, Icon]) => (
                <div key={name}>
                  <dt>
                    <Icon size={16} aria-hidden />
                    {name}
                  </dt>
                  <dd data-tone={tone}>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          <SectionNav className={s.tabs} aria-label={t('Фильтр нод', 'Filter nodes')}>
            {groups.map((g) => {
              const Icon = icons[g.id];
              return (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={view.filter === g.id}
                  onClick={() => change({ filter: g.id })}
                >
                  <Icon aria-hidden size={16} />
                  {t(
                    g.label,
                    {
                      all: 'All',
                      routes: 'Routed',
                      issues: 'Issues',
                      missing: 'No fresh data',
                      standby: 'Standby',
                    }[g.id],
                  )}
                  <SectionCount>{g.items.length}</SectionCount>
                </button>
              );
            })}
          </SectionNav>
          <div className={s.table}>
            <div className={s.tools}>
              <div className={s.search}>
                <Input
                  id="node-search"
                  type="search"
                  aria-label={t('Поиск по нодам', 'Search nodes')}
                  placeholder={t('Поиск ноды', 'Search nodes')}
                  title={searchHint}
                  aria-description={searchHint}
                  leftIcon={<Search size={16} />}
                  value={view.query}
                  onChange={(e) => change({ query: e.target.value, flow: '' })}
                />
              </div>
              <div className={s.sort}>
                <Select
                  ariaLabel={t('Сортировка нод', 'Sort nodes')}
                  value={view.order}
                  align="end"
                  minMenuWidth={218}
                  options={sorting(t)}
                  onChange={(order) => change({ order })}
                />
              </div>
              <Button
                variant="outline"
                aria-label={t('Обновить ноды', 'Refresh nodes')}
                title={t('Обновить', 'Refresh')}
                size="icon"
                disabled={busy || loading}
                onClick={refresh}
              >
                <RefreshCw size={16} />
              </Button>
            </div>
            {!rows.length ? (
              <div className="p-5">{t('В этом проекте пока нет нод.', 'No nodes in this project yet.')}</div>
            ) : !display.length ? (
              <div className="p-5">
                <p>{t('Подходящих нод нет', 'No matches')}</p>
                <Button variant="outline" className="mt-3" onClick={() => setView(initial)}>
                  {t('Сбросить фильтры', 'Reset filters')}
                </Button>
              </div>
            ) : (
              <>
                <div className={s.head}>
                  <span>{t('Нода', 'Node')}</span>
                  <span>{t('Локация и хостер', 'Location and provider')}</span>
                  <span>{t('Роль', 'Role')}</span>
                  <span>{t('Состояние', 'Status')}</span>
                  <div className={s.load}>
                    {resources.map(({ name, key }) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={view.order === key}
                        title={t('Сначала наибольшая нагрузка · ', 'Highest usage first · ') + name}
                        onClick={() => change({ order: view.order === key ? 'issues' : key })}
                      >
                        {metricLabel({ key, name }, t)}
                        {view.order === key && <ArrowDown size={14} aria-hidden />}
                      </button>
                    ))}
                  </div>
                  <span>{t('Замер', 'Sample')}</span>
                </div>
                <ul aria-label={t('Список нод', 'Node list')} aria-busy={loading}>
                  {display.map((n) => (
                    <NodeRecord
                      key={n.id}
                      project={project}
                      listing={listing}
                      node={n}
                      canView={canView}
                      open={view.open === n.id}
                      toggle={() => change({ open: view.open === n.id ? '' : n.id })}
                      remember={remember}
                      onFlow={onFlow}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
