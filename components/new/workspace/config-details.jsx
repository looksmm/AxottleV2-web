import { Button } from '../button';
import { StatusLabel } from '../section-nav';
import React from 'react';
import { ArrowUpRight, ArrowRight, Server } from 'lucide-react';
import { useResource, useSession, useText } from '@/lib/state';
import {
  tunnelLabel,
  siteLabel,
  traceLabel,
  checks,
  coverage,
  flowEvidence,
  memberState,
  agentReading,
  probeMember,
  setupProbe,
  passedProbe,
  showProbe,
  poolMemberState,
  result,
  visiblePools,
  routeHistory,
} from './config-model.mjs';
import { configText, failure } from './config-copy.mjs';
import { HostComparison } from './host-comparison';
import s from './configs.module.css';

export function Indicator({ info: [tone, text] }) {
  const t = useText();
  return (
    <StatusLabel tone={tone} className={s.indicator}>
      {configText(text, t)}
    </StatusLabel>
  );
}
export function Meter({ values, label }) {
  const t = useText();
  const text = configText(coverage(values), t);
  const title = label + ' · ' + text;
  return (
    <span className={s.meter} title={title} aria-label={title}>
      <span aria-hidden>
        {values.slice(0, 12).map(([tone, status], i) => (
          <i key={i} data-tone={tone} title={configText(status, t)} />
        ))}
      </span>
      {text}
    </span>
  );
}
export function Scheme({ row, pool = false, full = false, overview = false }) {
  const t = useText();
  return (
    <a
      className={full ? s.open : s.scheme}
      href={
        '/new/' +
        (pool ? 'node-groups/' : 'connection-units/') +
        encodeURIComponent(row.id) +
        (overview ? '?from=overview' : '')
      }
    >
      {full ? t('Открыть схему', 'Open diagram') : t('Схема', 'Diagram')}
      <ArrowUpRight size={14} aria-hidden />
    </a>
  );
}
function caption(link) {
  if (link.sources.has('active')) return 'Опубликовано';
  if (link.sources.has('draft')) return 'В черновике';
  return 'Требует сверки';
}
export function Links({ items, pool = false, describe = false }) {
  const t = useText();
  return (
    <span className={s.links}>
      {items?.length
        ? items.map((link) => (
            <a
              key={link.id}
              href={
                (pool ? '/new/node-groups' : '/new/connection-units') + '?show=' + encodeURIComponent(link.id)
              }
            >
              {link.name}
              {describe && <small>{configText(caption(link), t)}</small>}
            </a>
          ))
        : '—'}
    </span>
  );
}
function NodeName({ member }) {
  const { can } = useSession();
  return can('nodes.view') ? (
    <a href={'/new/nodes/' + encodeURIComponent(member.node_id)}>{member.node_name}</a>
  ) : (
    <span>{member.node_name}</span>
  );
}
function ProbeNode({ member }) {
  const { can } = useSession();
  const t = useText();
  const label = member.node_name || member.node_id;
  return (
    <span className={s.probeNode} data-probe-node={member.node_id}>
      {can('nodes.view') ? (
        <a href={'/new/nodes/' + encodeURIComponent(member.node_id) + '#flow-checks'}>
          {t('Проверки ноды', 'Node checks')} · {label} <span aria-hidden>→</span>
        </a>
      ) : (
        label
      )}
    </span>
  );
}
function when(value, t) {
  return value && Number.isFinite(Date.parse(value))
    ? new Date(value).toLocaleString(t('ru-RU', 'en-GB'), {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}
function Member({ m }) {
  const t = useText();
  return (
    <div className={s.member}>
      <span>
        {m.relay_name && <>{m.relay_name} → </>}
        <NodeName member={m} />
      </span>
      {memberState(m)[1] === 'Без агента' ? (
        <>
          <span>{t('Без агента', 'Agentless')}</span>
          <span>{t('Проверка портов отключена', 'Port checks disabled')}</span>
        </>
      ) : (
        <>
          <span>
            {m.online == null
              ? t('Нет замера', 'No reading')
              : m.online
                ? t('Агент в сети', 'Agent online')
                : t('Агент не в сети', 'Agent offline')}{' '}
            ·{' '}
            {{
              active: t('Служба работает', 'Service active'),
              inactive: t('Служба остановлена', 'Service stopped'),
            }[m.service] || t('Служба не проверена', 'Service not checked')}
          </span>
          <span>
            {m.inlets?.length
              ? m.inlets.map((i) => (
                  <span
                    key={i.port + i.protocol}
                    className="block"
                    data-tone={{ listening: 'ok', missing: 'crit' }[i.status] || 'muted'}
                  >
                    {i.protocol?.toUpperCase()}/{i.port} ·{' '}
                    {{ listening: t('Слушает', 'Listening'), missing: t('Не слушает', 'Not listening') }[
                      i.status
                    ] || t('Нет замера', 'No reading')}{' '}
                    {when(i.checked_at, t)}
                  </span>
                ))
              : t('Нет проверяемых портов', 'No ports to check')}
          </span>
        </>
      )}
    </div>
  );
}
function History({ id, stamp, row }) {
  const t = useText();
  const [open, toggle] = React.useState(false);
  const { data, error, loading, refresh } = useResource(
    open ? 'health/connection-units/' + encodeURIComponent(id) + '/diagnostics' : null,
  );
  const last = React.useRef(stamp);
  React.useEffect(() => {
    if (open && last.current !== stamp) refresh();
    last.current = stamp;
  }, [stamp, open, refresh]);
  const probes = routeHistory(data, id);
  return (
    <details className={s.timings} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{t('Последние проверки маршрутов', 'Recent route checks')}</summary>
      {error || (open && !loading && !probes) ? (
        <div role="alert">
          <p>
            {error ||
              t('Не удалось подтвердить историю этого Flow.', 'Could not verify the history for this flow.')}
          </p>
          <Button size="sm" variant="outline" disabled={loading} onClick={refresh}>
            {t('Повторить', 'Retry')}
          </Button>
        </div>
      ) : loading ? (
        t('Загрузка…', 'Loading…')
      ) : probes?.length ? (
        <ul>
          {probes.map((p) => {
            const member = probeMember(row, p);
            const site = siteLabel(p.details.site_http);
            return (
              <li key={p.id}>
                <span>
                  {when(p.checked_at, t)} · {configText(tunnelLabel(p.details.path), t)}
                  {member && <ProbeNode member={member} />}
                  {traceLabel(p.details) && (
                    <small className="block">{configText(traceLabel(p.details), t)}</small>
                  )}
                </span>
                <span className={s.record}>
                  <strong>{probeTitle(p, t)}</strong>
                  <span data-tone={p.status === 'failed' ? 'crit' : passedProbe(p) ? 'ok' : 'muted'}>
                    {passedProbe(p) ? t('Прошёл', 'Passed') : failure(p.error_code, p.status, t)}
                  </span>
                  {site && <SiteReading status={p.details.site_http} label={site} />}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        t('Нет записей', 'No records')
      )}
    </details>
  );
}
function probeTitle(check, t) {
  return setupProbe(check)
    ? t('Подготовка проверки', 'Check setup')
    : t('HTTPS через Xray', 'HTTPS through Xray');
}
function siteExplanation(status, t) {
  if (status === -1)
    return t('Проверьте HTTPS и сертификат входа.', 'Check HTTPS and the entry certificate.');
  if (status >= 500)
    return t(
      'Сайт вернул ошибку сервера. Проверьте веб-сервер и его источник.',
      'The site returned a server error. Check the web server and its upstream.',
    );
  if (status === 405)
    return t(
      'Веб-сервер ответил, но отклонил метод HEAD.',
      'The web server responded but rejected the HEAD method.',
    );
  if (status >= 400)
    return t(
      'Сайт отклонил запрос к главной странице. Проверьте путь и права доступа.',
      'The site rejected the home page request. Check the path and access settings.',
    );
  return t(
    'Сайт ответил на отдельный запрос. Для проверки туннеля нужен ответ через Xray.',
    'The site answered a separate request. The tunnel check requires a response through Xray.',
  );
}
function SiteReading({ status, label }) {
  const t = useText();
  return (
    <>
      <strong>{t('Сайт входа', 'Entry website')}</strong>
      <span data-tone={status === -1 || status >= 400 ? 'warn' : 'muted'}>{configText(label, t)}</span>
      <small>{siteExplanation(status, t)}</small>
    </>
  );
}
function agentExplanation([tone, label], t) {
  if (tone === 'warn')
    return t(
      'Нет свежего отчёта. Проверьте службу агента и связь с панелью.',
      'No recent report. Check the agent service and its connection to the panel.',
    );
  if (tone === 'ok')
    return t(
      'Агент отвечает панели. Трафик туннеля проверяется отдельно.',
      'The agent is in contact with the panel. Tunnel traffic is checked separately.',
    );
  if (label === 'Без агента')
    return t('Для этой ноды отчёты агента не ожидаются.', 'No agent reports are expected for this node.');
  return t('Связь с агентом не подтверждена.', 'The agent connection is unconfirmed.');
}
export function ProbeReading({ row, check }) {
  const t = useText();
  const member = probeMember(row, check);
  const agent = member && agentReading(member);
  const site = siteLabel(check.site_http);
  const failed = check.status === 'failed';
  const ready = passedProbe(check);
  const setup = setupProbe(check);
  return (
    <section className={s.probe} data-flow-probe={check.name}>
      <h3>{configText(tunnelLabel(check.name), t)}</h3>
      <div data-probe-part="tunnel">
        <strong>{probeTitle(check, t)}</strong>
        <span data-tone={failed ? 'crit' : ready ? 'ok' : 'muted'}>
          {ready ? t('Запрос прошёл', 'Request succeeded') : failure(check.code, check.status, t)}
        </span>
        {!ready && !failed && (
          <small>{t('Результат проверки туннеля неизвестен.', 'The tunnel check is inconclusive.')}</small>
        )}
        {failed && !setup && !site && (
          <small>
            {t(
              'Сбой относится к этому маршруту. Отдельного результата для сайта нет.',
              'This check failed on this route. No separate website result is available.',
            )}
          </small>
        )}
      </div>
      {site && (
        <div data-probe-part="site">
          <SiteReading status={check.site_http} label={site} />
        </div>
      )}
      {member && (
        <div data-probe-part="agent">
          <strong>{t('Связь с агентом', 'Agent connection')}</strong>
          <Indicator info={agent} />
          <ProbeNode member={member} />
          <small>{agentExplanation(agent, t)}</small>
        </div>
      )}
      {!member && !setup && (
        <small>
          {t(
            'По этой пробе нельзя однозначно определить ноду. Откройте «Последние проверки маршрутов».',
            'This result does not identify a node. Open “Recent route checks” to look for a binding.',
          )}
        </small>
      )}
      {traceLabel(check) && <small>{configText(traceLabel(check), t)}</small>}
    </section>
  );
}
function Tunnel({ tunnel, id, row }) {
  const t = useText();
  const passed = tunnel?.checks?.filter(passedProbe) || [];
  return (
    <>
      {tunnel && (
        <div className={s.tunnel} data-failed={!!tunnel.failed}>
          <h3>
            {t('Туннель', 'Tunnel')} <Indicator info={result(tunnel)} />{' '}
            {tunnel.checks?.length > 0 && (
              <small>
                {t('Проверено', 'Checked')} {tunnel.checked_paths ?? tunnel.successful + tunnel.failed}
                {tunnel.expected_paths
                  ? (tunnel.paths_known ? t(' из ', ' of ') : t(' · ранее путей ', ' · previous paths ')) +
                    tunnel.expected_paths
                  : ''}{' '}
                · {t('Успешно', 'Passed')} {tunnel.successful}
                {(tunnel.paths_known === false || tunnel.checks.some((c) => c.status === 'unknown')) &&
                  t(' · Неполная проверка', ' · Incomplete')}
              </small>
            )}
            <small>{when(tunnel.observed_at, t)}</small>
          </h3>
          {tunnel.checks
            ?.filter((c) => showProbe(row, c))
            .map((c, i) => (
              <ProbeReading key={i} row={row} check={c} />
            ))}
          {passed.length > 0 && (
            <details className={s.timings}>
              <summary>{t('Время HTTPS-запроса по маршрутам', 'HTTPS request duration by route')}</summary>
              <ul>
                {passed.map((c, i) => (
                  <li key={i}>
                    <span>{configText(tunnelLabel(c.name), t)}</span>
                    <span>
                      {c.latency_ms.toLocaleString(t('ru-RU', 'en-GB'))} {t('мс', 'ms')}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      <History id={id} stamp={tunnel?.observed_at} row={row} />
    </>
  );
}
function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function FlowEvidence({ row }) {
  const t = useText();
  const evidence = flowEvidence(row);
  if (!evidence.length) return null;
  return (
    <div className={s.evidence}>
      {evidence.map(({ kind, cell, nodes }, index) => {
        const pool = kind === 'pool';
        const title = pool ? t('Пул', 'Pool') : t('Нагрузка', 'Load');
        const excluded = count(pool ? cell.agentless_members : cell.agentless_nodes);
        const metrics = pool
          ? [
              [t('Доступно', 'Available'), count(cell.healthy_runtime_members)],
              [t('Минимум', 'Minimum'), count(cell.minimum_healthy)],
              [t('Сбой', 'Failed'), count(cell.failed_runtime_members) || null],
              [t('Нет замера', 'No reading'), count(cell.unknown_runtime_members) || null],
            ]
          : [
              [t('Свежих замеров', 'Fresh readings'), count(cell.available_evidence)],
              [t('Ожидается', 'Expected'), count(cell.expected_evidence)],
            ];
        return (
          <section data-flow-evidence={kind} className={s.evidenceItem} key={kind + index}>
            <h3>
              <span>
                {title}
                {pool && typeof cell.group_name === 'string' && cell.group_name && ' · ' + cell.group_name}
              </span>
              <Indicator info={result(cell)} />
            </h3>
            <dl>
              {metrics.map(
                ([label, value]) =>
                  value != null && (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </div>
                  ),
              )}
            </dl>
            {!!excluded && (
              <small>
                {t('Без агента', 'Agentless')} · {excluded}.{' '}
                {pool
                  ? t(
                      'Доступность этих нод не подтверждается агентом.',
                      'Agent checks do not cover these nodes.',
                    )
                  : t('Метрики этих нод не ожидаются.', 'No metrics expected from these nodes.')}
              </small>
            )}
            {nodes.length > 0 && (
              <div className={s.targets}>
                <strong>
                  {pool ? t('Сбой на нодах', 'Failed nodes') : t('Пик нагрузки', 'Highest usage')}
                </strong>
                {nodes.map((member) => (
                  <span key={member.node_id} data-flow-node={member.node_id}>
                    <NodeName member={member} />
                  </span>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
function Analytics({ cells }) {
  const t = useText();
  return (
    <>
      <div className={s.cells}>
        {Object.entries(checks).map(([key, title]) => {
          const cell = cells?.[key];
          return (
            <div key={key} title={when(cell?.observed_at, t)}>
              <span>{configText(title, t)}</span>
              {key === 'capacity' &&
                cell?.status === 'ok' &&
                cell.freshness !== 'stale' &&
                Number.isFinite(cell.max_utilization_percent) && (
                  <small>
                    {configText(
                      { memory: 'ОЗУ', cpu: 'CPU', disk: 'Диск' }[cell.max_utilization_resource],
                      t,
                    )}{' '}
                    {Math.round(cell.max_utilization_percent)}%
                  </small>
                )}
              <Indicator info={result(cell)} />
            </div>
          );
        })}
      </div>
      {cells?.latency?.p95_latency_ms > 0 && (
        <small>
          {t(
            'Задержка P95 за последние 24 часа после применения · успешных замеров ',
            'P95 latency over 24 hours since deployment · successful probes ',
          )}
          {cells.latency.latency_sample_count} · {t('последний', 'latest')}{' '}
          {when(cells.latency.observed_at, t)}
        </small>
      )}
    </>
  );
}
export function FlowDetails({ row, health, tab }) {
  const t = useText();
  const { can, scope } = useSession();
  const applied = !!row.active_version_id,
    links = visiblePools(row);
  const transit = row.members.filter((m) => m.role !== 'entry');
  const extra = row.links.filter((l) => !links.includes(l));
  return (
    <>
      <h3>
        {applied ? t('Опубликовано', 'Published') : t('Ещё не опубликовано', 'Not published yet')}
        {row.node_count > 0 && (
          <small>
            {t('Нод', 'Nodes')} · {row.node_count}
          </small>
        )}
        {applied && row.draft && <small>{t('Есть неприменённые изменения', 'Unapplied changes')}</small>}
        {row.state?.observed?.last_checked_at && (
          <small>
            {t('Проверено', 'Checked')} {when(row.state.observed.last_checked_at, t)}
          </small>
        )}
      </h3>
      {row.ready?.pending && (
        <p data-tone="warn">
          {t('Нужно сверить результат незавершённого применения.', 'Review the incomplete deployment.')}
        </p>
      )}
      {applied && can('connection_units.view') && can('remnawave.view') && (
        <HostComparison
          key={JSON.stringify([scope, tab, row.project_id, row.id, row.active_version_id])}
          row={row}
        />
      )}
      {applied && row.entries.length > 0 && (
        <div className={s.route}>
          <div>
            <Server size={17} />
            {t('Порты входов', 'Entry ports')}{' '}
            <Meter
              label={t('Подтверждённые порты', 'Verified ports')}
              values={row.entries.map(memberState)}
            />
          </div>
          {links.length > 0 && (
            <>
              <ArrowRight size={18} />
              <Links pool items={links} />
            </>
          )}
        </div>
      )}
      {health && applied && <FlowEvidence row={row} />}
      {health && applied && <Tunnel id={row.id} tunnel={row.cells?.tunnel} row={row} />}
      {extra.length > 0 && <Links pool items={extra} describe />}
      {applied && (
        <>
          {row.entries.length > 0 && (
            <div className={s.block}>
              <h3>{t('Входные ноды', 'Entry nodes')}</h3>
              {row.entries.map((m) => (
                <Member key={m.node_id} m={m} />
              ))}
            </div>
          )}
          {transit.length > 0 && (
            <details className={s.block}>
              <summary>
                {t('Остальные участники', 'Other members')} · {transit.length}
              </summary>
              {transit.map((m) => (
                <Member key={m.node_id + m.role} m={m} />
              ))}
            </details>
          )}
          {!row.members.length && (
            <p>
              {t('Нет сведений об активных входах этой версии.', 'No active entry data for this version.')}
            </p>
          )}
          {health && <Analytics cells={row.cells} />}
        </>
      )}
    </>
  );
}
export function PoolDetails({ row }) {
  const t = useText();
  return (
    <>
      <div className={s.block}>
        <h3>
          {row.eligible_count != null && row.member_count != null
            ? t('Допущено к работе · ', 'Eligible · ') +
              row.eligible_count +
              t(' из ', ' of ') +
              row.member_count
            : t('Участники · ', 'Members · ') + row.members.length}
        </h3>
        {!row.members.length && (
          <p>
            {t(
              'В пуле ещё нет нод. Добавьте участников на схеме.',
              'This pool has no nodes. Add members on the diagram.',
            )}
          </p>
        )}
        {row.members.map((m) => (
          <div className={s.member} key={m.node_id}>
            <NodeName member={m} />
            <Indicator info={poolMemberState(m)} />
          </div>
        ))}
      </div>
      <h3>
        {t('Связанные Flow', 'Linked flows')} · {row.flow_usage_count ?? row.links.length}
      </h3>
      {row.flow_usage_count > 0 && <Links items={row.links} describe />}
      {row.flow_usage_count > row.links.length && (
        <small>
          {t(
            'Часть привязок вне текущего списка Flow. До их снятия пул используется.',
            'Some links are outside this list. The pool remains in use until they are removed.',
          )}
        </small>
      )}
      {row.balancer_usage_count > 0 && (
        <small>
          {t('Балансировщиков', 'Balancers')} · {row.balancer_usage_count}
        </small>
      )}
    </>
  );
}
