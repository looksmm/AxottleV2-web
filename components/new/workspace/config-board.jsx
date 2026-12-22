'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Network, ChartColumn, RefreshCw, Search, Workflow, AlertCircle, ArrowRight } from 'lucide-react';
import { pollVisible } from '../operations/poll.cjs';
import { request } from '@/lib/api';
import { useResource, useSession, useText } from '@/lib/state';
import { Button } from '../button';
import { Input } from '../input';
import { InlineLoader } from '../state';
import { CountryFlag } from './node-visuals';
import { configText } from './config-copy.mjs';
import { ConfigHeader } from './config-header';
import { FlowDetails, PoolDetails, Meter, Indicator, Links, Scheme } from './config-details';
import {
  checks,
  directory,
  findRows,
  filters,
  memberState,
  metric,
  poolMemberState,
  result,
  strategies,
  visiblePools,
  selection,
  validCatalog,
  validReadings,
} from './config-model.mjs';
import s from './configs.module.css';

const columns = {
  flows: ['Flow', 'Порты входов', 'Пулы', 'Состояние', 'Задержка', ''],
  pools: ['Пул', 'Серверы', 'Балансировка', 'Используется', ''],
  overview: ['Flow', ...Object.values(checks)],
};
const emptyView = { query: '', chip: 'Все', selected: '' };

// Keep browsing context per project and section. A direct link always
// reveals its target, even if an old search would otherwise hide the row.
function useView(key, loaded, savedRevision) {
  const [view, set] = useState(null);
  const restore = useRef(false);
  const position = useRef(null);
  const restoredKey = useRef(null);
  useEffect(() => {
    if (savedRevision > 0) set(emptyView);
  }, [savedRevision]);
  useEffect(() => {
    const capture = () => {
      try {
        sessionStorage.setItem(key + '.position', String(window.scrollY));
      } catch {}
    };
    window.addEventListener('pagehide', capture);
    return () => window.removeEventListener('pagehide', capture);
  }, [key]);
  useEffect(() => {
    if (restoredKey.current === key) return;
    restoredKey.current = key;
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(key));
    } catch {}
    const url = new URL(location.href);
    const target = url.searchParams.get('show');
    if (target) {
      url.searchParams.delete('show');
      history.replaceState(history.state, '', url);
    }
    if (!target) {
      try {
        position.current = sessionStorage.getItem(key + '.position');
        sessionStorage.removeItem(key + '.position');
      } catch {}
    }
    restore.current = true;
    set(selection(saved, target));
  }, [key]);
  useEffect(() => {
    if (!view) return;
    try {
      sessionStorage.setItem(key, JSON.stringify(view));
    } catch {}
    if (loaded && restore.current) {
      const frame = requestAnimationFrame(() => {
        restore.current = false;
        if (position.current !== null) window.scrollTo(0, Number(position.current));
        else if (view.selected)
          document.getElementById('config-' + view.selected)?.scrollIntoView({ block: 'start' });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [view, key, loaded]);
  return [view || emptyView, (patch) => set({ ...view, selected: '', ...patch })];
}

function RowName({ row, expanded, toggle }) {
  const t = useText();
  const flag = row.name.match(/^\p{Regional_Indicator}{2}/u)?.[0];
  return (
    <button type="button" className={s.name} aria-expanded={expanded} onClick={toggle}>
      {flag ? <CountryFlag emoji={flag} /> : <Workflow size={19} aria-hidden />}
      <span>
        {flag ? row.name.slice(flag.length).trim() || row.name : row.name}
        {row.draft && row.active_version_id && <small>{t('Есть черновик', 'Draft available')}</small>}
      </span>
    </button>
  );
}
function RowCells({ row, tab, toggle, poolsReady }) {
  const t = useText(),
    labelFor = (value) => configText(value, t);
  if (tab === 'pools')
    return (
      <>
        <Meter values={row.members.map(poolMemberState)} label={t('Серверы в сети', 'Servers online')} />
        <span className={s.policy}>
          {labelFor(strategies[row.policy?.strategy] || row.policy?.strategy || 'Не задана')}
        </span>
        <span className={s.usage}>
          {row.flow_usage_count ?? row.links.length} Flow
          {row.balancer_usage_count > 0 && (
            <small>
              {t('Балансировщиков', 'Balancers')} {row.balancer_usage_count}
            </small>
          )}
        </span>
        <Scheme pool row={row} />
      </>
    );
  if (tab === 'overview')
    return Object.entries(checks).map(([k, label]) => {
      const [tone, value] = result(row.cells?.[k]);
      const text = labelFor(value);
      label = labelFor(label);
      return (
        <button
          key={k}
          type="button"
          className={s.test}
          title={label + ' · ' + text}
          aria-label={label + ' · ' + text}
          onClick={toggle}
        >
          <small>{label}</small>
          <span data-tone={tone}>{text}</span>
        </button>
      );
    });
  return (
    <>
      <Meter
        values={row.entries.map(memberState)}
        label={t('Входы с подтверждёнными портами', 'Entries with confirmed ports')}
      />
      <Links items={poolsReady ? visiblePools(row) : null} pool />
      <Indicator info={row.statusInfo} />
      <span
        className={s.latency}
        title={
          row.cells?.latency?.p95_latency_ms
            ? t(
                'P95 успешных проверок туннеля за 24 часа после применения · последний замер ',
                'P95 of successful tunnel checks over 24 hours since deployment · last sample ',
              ) + new Date(row.cells.latency.observed_at).toLocaleString(t('ru-RU', 'en-GB'))
            : t('Нет актуальной задержки', 'No current latency data')
        }
      >
        {labelFor(metric(row.cells?.latency))}
      </span>
      <Scheme row={row} />
    </>
  );
}

export function ConfigBoard({ project, tab, listing, saved, create, feedback, actions }) {
  const pool = tab === 'pools',
    overview = tab === 'overview';
  const { can, scope } = useSession(),
    t = useText();
  const id = tab;
  const emptyLabel = pool
    ? t('Нет пулов', 'No pools yet')
    : overview
      ? t('Пока нет схем для проверки', 'No flows to check yet')
      : t('В проекте ещё нет Flow', 'No flows in this project');
  const EmptyIcon = pool ? Network : overview ? ChartColumn : Workflow;
  const health = can('health.view') || can('health.manage');
  const related = useResource(pool ? 'connection-units' : 'node-groups?view=directory');
  const flowList = pool ? related : listing,
    poolList = pool ? listing : related;
  const verify = useResource(pool ? null : 'connection-units/verification');
  const analytics = useResource(!pool && health ? 'health/connection-units/analytics' : null);
  const sourceError = t(
    'Получен неполный список или данные другого проекта.',
    'The list is incomplete or belongs to another project.',
  );
  const errorFor = (res, field) => {
    if (res.error) return res.error;
    if (res.loading && res.data == null) return '';
    return (field ? validReadings(res.data, project, field) : validCatalog(res.data, project))
      ? ''
      : sourceError;
  };
  const listProblem = errorFor(listing);
  const relatedProblem = errorFor(related);
  const verifyProblem = pool ? '' : errorFor(verify, 'flows');
  const healthProblem = pool || !health ? '' : errorFor(analytics, 'items');
  const [pending, setPending] = useState(false),
    [queue, report] = useState(''),
    [problem, fail] = useState('');
  const busy = pending || [listing, related, verify, analytics].some((x) => x.loading);
  const [now, tick] = useState(Date.now);
  const poll = useRef(null);
  poll.current = () => {
    if (!busy) reload();
  };
  useEffect(() => {
    if (pool) return;
    const stop = pollVisible(async (first) => {
      tick(Date.now());
      if (!first) poll.current();
    }, 60000);
    const timer = setInterval(() => {
      if (!document.hidden) tick(Date.now());
    }, 10000);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [pool, project, tab]);
  const stamp = analytics.data?.generated_at;
  const stale =
    !pool &&
    health &&
    !!(healthProblem || (stamp && (!Number.isFinite(Date.parse(stamp)) || now - Date.parse(stamp) > 120000)));
  const model = useMemo(
    () =>
      directory(
        project,
        (pool ? relatedProblem : listProblem) ? [] : flowList.data?.items || [],
        (pool ? listProblem : relatedProblem) ? [] : poolList.data?.items || [],
        verifyProblem ? [] : verify.data?.flows || [],
        !health || pool || healthProblem ? [] : analytics.data?.items || [],
        now,
        stale,
      ),
    [
      project,
      flowList.data,
      poolList.data,
      verify.data,
      analytics.data,
      listProblem,
      relatedProblem,
      verifyProblem,
      healthProblem,
      health,
      pool,
      now,
      stale,
    ],
  );
  const [{ chip, query, selected }, change] = useView(
    'axo.configs.' + scope + '.' + tab,
    !busy && !!listing.data,
    saved,
  );
  const matching = findRows(pool ? model.pools : model.flows, query);
  const rows = pool ? matching : matching.filter(filters[chip]);
  const ready = !!listing.data && !listProblem;
  const empty = ready && !(pool ? model.pools : model.flows).length;
  function reload() {
    listing.refresh();
    related.refresh();
    if (!pool) {
      verify.refresh();
      if (health) analytics.refresh();
    }
  }
  const inspecting = useRef(false);
  async function inspect() {
    if (inspecting.current || busy || verifyProblem || !verify.data?.can_check || !can('nodes.operate'))
      return;
    inspecting.current = true;
    setPending(true);
    fail('');
    report('');
    try {
      const res = await request('connection-units/verification', {
        project,
        method: 'POST',
        body: {},
        signal: AbortSignal.timeout(20000),
      });
      if (![res?.queued, res?.waiting].every(Number.isSafeInteger))
        throw new Error(
          t('Панель не подтвердила запуск. Проверьте очередь.', 'Request not confirmed. Check the queue.'),
        );
      report(
        t('В очереди ', 'Queued ') +
          res.queued +
          t(' · ожидается ', ' · waiting ') +
          res.waiting +
          t('. Обновите результаты после выполнения.', '. Refresh when complete.'),
      );
      reload();
    } catch (e) {
      fail(
        e.name === 'TimeoutError'
          ? t(
              'Панель не ответила. Обновите результаты перед повторным запуском.',
              'The panel did not respond. Refresh results before trying again.',
            )
          : e.message,
      );
    } finally {
      inspecting.current = false;
      setPending(false);
    }
  }
  return (
    <div className={s.board} data-config-board={id}>
      <ConfigHeader
        active={tab}
        counts={{
          flows: flowList.data && !(pool ? relatedProblem : listProblem) ? model.flows.length : undefined,
          pools: poolList.data && !(pool ? listProblem : relatedProblem) ? model.pools.length : undefined,
        }}
      >
        {create}
        {overview && ready && !empty && !verifyProblem && verify.data?.can_check && can('nodes.operate') && (
          <Button disabled={busy} onClick={inspect}>
            {t('Проверить активные входы', 'Check active entries')}
          </Button>
        )}
      </ConfigHeader>
      <div className={s.panel}>
        <div className={s.tools} data-summary={empty || !ready}>
          {(empty || !ready) && (
            <strong>
              {pool
                ? t('Пулы', 'Pools')
                : overview
                  ? t('Проверки', 'Checks')
                  : t('Схемы Flow', 'Flow diagrams')}
            </strong>
          )}
          {ready && !empty && !pool && (
            <div className={s.filters} role="group" aria-label={t('Состояние Flow', 'Flow status')}>
              {Object.entries(filters).map(([label, predicate]) => (
                <button
                  type="button"
                  aria-pressed={chip === label}
                  key={label}
                  onClick={() => change({ chip: label })}
                >
                  {configText(label, t)}
                  <span>{matching.filter(predicate).length}</span>
                </button>
              ))}
            </div>
          )}
          <div className={s.search}>
            {ready && !empty && (
              <Input
                type="search"
                value={query}
                aria-label={t('Поиск', 'Search')}
                placeholder={t('Flow, нода или пул', 'Flow, node or pool')}
                leftIcon={<Search size={16} />}
                onChange={(e) => change({ query: e.target.value })}
              />
            )}
            <Button
              size="icon"
              variant="outline"
              aria-label={t('Обновить', 'Refresh')}
              title={t('Обновить', 'Refresh')}
              disabled={busy}
              onClick={reload}
            >
              <RefreshCw size={16} />
            </Button>
          </div>
        </div>
        {feedback}
        {problem && <p role="alert">{problem}</p>}
        {queue && <p role="status">{queue}</p>}
        {ready && !empty && (
          <>
            {relatedProblem && (
              <p role="alert">
                {pool
                  ? t('Связи с Flow недоступны.', 'Flow links unavailable.')
                  : t('Связи с пулами недоступны.', 'Pool links unavailable.')}{' '}
                {relatedProblem}
              </p>
            )}
            {!pool && verifyProblem && (
              <p role="alert">
                {t('Проверки портов недоступны.', 'Port checks unavailable.')} {verifyProblem}
              </p>
            )}
            {!pool && healthProblem && (
              <p role="alert">
                {t('Аналитика недоступна.', 'Analytics unavailable.')} {healthProblem}
              </p>
            )}
            {!pool && health && !healthProblem && stamp && (
              <p role="status" className={s.timestamp} data-stale={stale}>
                {stale && t('Сводка устарела. ', 'Snapshot expired. ')}
                {Number.isFinite(Date.parse(stamp)) &&
                  t('Последний срез · ', 'Latest snapshot · ') +
                    new Date(stamp).toLocaleString(t('ru-RU', 'en-GB'))}
              </p>
            )}
            {overview && !health && (
              <p>
                {t(
                  'Для расширенной диагностики нужны права на просмотр доступности. Откройте строку для проверки входов.',
                  'Extended diagnostics require Health access. Expand a row to inspect entries.',
                )}
              </p>
            )}
            {selected && !matching.some((x) => x.id === selected) && (
              <p role="status">
                {t(
                  'Выбранная запись недоступна в этом проекте.',
                  'The selected item is unavailable in this project.',
                )}
              </p>
            )}
          </>
        )}
        {listProblem ? (
          <div className={s.zero} role="alert">
            <AlertCircle aria-hidden size={24} />
            <div>
              <h2>{t('Не удалось загрузить список', 'Could not load the list')}</h2>
              <p>{listProblem}</p>
            </div>
            <Button variant="outline" disabled={busy} onClick={reload}>
              {t('Повторить', 'Retry')}
            </Button>
          </div>
        ) : !listing.data ? (
          <InlineLoader />
        ) : empty ? (
          <div className={s.zero} data-config-empty={tab}>
            <EmptyIcon aria-hidden size={26} />
            <div>
              <h2>{emptyLabel}</h2>
              <p>
                {pool
                  ? t(
                      'Пул объединяет ноды для распределения трафика. После создания откройте схему и выберите участников.',
                      'A pool distributes traffic across nodes. Open its diagram after creation to select members.',
                    )
                  : overview
                    ? t(
                        'Откройте список Flow и добавьте схему. Результаты проверок появятся после публикации.',
                        'Add a diagram in Flows. Check results appear after deployment.',
                      )
                    : t(
                        'Схема описывает путь от входной ноды до выхода. Добавьте Flow или посмотрите доступные пулы.',
                        'A diagram connects entry nodes to exits. Add a flow or explore available pools.',
                      )}
              </p>
            </div>
            <a href={pool || overview ? '/new/connection-units' : '/new/node-groups'}>
              {pool || overview ? t('К списку Flow', 'View flows') : t('Открыть пулы', 'View pools')}
              <ArrowRight size={16} />
            </a>
          </div>
        ) : !rows.length ? (
          <div className={s.zero} data-config-empty="search">
            <Search size={24} aria-hidden />
            <div>
              <h2>{t('Ничего не найдено', 'No matches')}</h2>
              <p>{t('Измените запрос или сбросьте фильтры.', 'Try another search or clear the filters.')}</p>
            </div>
            <Button variant="outline" onClick={() => change(emptyView)}>
              {t('Сбросить фильтры', 'Clear filters')}
            </Button>
          </div>
        ) : (
          <div className={s.table} data-tab={tab}>
            <div className={s.head}>
              {columns[tab].map((label) => (
                <span key={label}>{configText(label, t)}</span>
              ))}
            </div>
            {rows.map((row) => {
              const expanded = selected === row.id;
              const toggle = () => change({ selected: expanded ? '' : row.id });
              return (
                <section className={s.entry} key={row.id} data-open={expanded} id={'config-' + row.id}>
                  <div
                    className={s.row}
                    onClick={(event) => {
                      if (!event.target.closest('button,a') && !window.getSelection()?.toString()) toggle();
                    }}
                  >
                    <RowName row={row} expanded={expanded} toggle={toggle} />
                    <RowCells
                      tab={tab}
                      row={row}
                      toggle={toggle}
                      poolsReady={!!poolList.data && !(pool ? listProblem : relatedProblem)}
                    />
                  </div>
                  {expanded && (
                    <div className={s.detail}>
                      {row.description && <p>{row.description}</p>}
                      {pool ? (
                        <PoolDetails row={row} />
                      ) : (
                        <FlowDetails row={row} health={health} tab={tab} />
                      )}
                      <div className={s.actions}>
                        <Scheme row={row} pool={pool} full overview={overview} />
                        {actions(row)}
                      </div>
                      <button className={s.collapse} onClick={toggle}>
                        {t('Свернуть', 'Collapse')}
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
