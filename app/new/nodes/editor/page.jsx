'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useSession, useText } from '@/lib/state';
import { useI18n } from '@/lib/i18n';
import { PanelEditor } from '@/components/new/editor-host';
import { Settings } from './settings';
import { validNode, unavailable } from '@/components/new/workspace/node-workspace.mjs';
import { StatusLabel } from '@/components/new/section-nav';
import { Button } from '@/components/new/button';
import { Card } from '@/components/new/card';
import { Input, FormField as Field } from '@/components/new/input';
import { Dialog as Modal } from '@/components/new/dialog';
import { Select } from '@/components/new/select';
import { Services, Warp } from '@/components/new/operations/services';
import { createRelayService } from '@/components/new/relay-service';
import { Operations, useProjectAPI } from '@/components/new/operations/host';
import { canReadAvailability } from '@/components/new/operations/availability.cjs';
import { pollVisible } from '@/components/new/operations/poll.cjs';
import { clockSample, useNodeClock } from '@/components/new/workspace/node-clock.mjs';
import { nodeRow, percent } from '@/components/new/workspace/node-model.mjs';
import { NodeSSHAccess } from '@/components/new/workspace/node-ssh.jsx';
import { NodeHeader, Host, sections, Pair } from './node-header';
import { Tasks, TaskLink, InstallStatus } from './tasks';
import { SiteDiagnostics } from './site-diagnostics.jsx';
import { CDNCheck } from './cdn-check';
import { Overview, Panel } from './overview';
import { tabName, showInstallStatus, siteDelay, siteWait, siteReasons } from './detail-model.mjs';
import s from './detail.module.css';
const Relay = createRelayService({ Button, Input, Field, Modal, Select, useLocale: useI18n });
const path = {
  warp: 'agent/tasks',
  domains: 'domains',
  services: 'agent/services?view=current',
  network: 'network',
  site: 'selfsteal',
};
export default function Page() {
  const { project, can, scope } = useSession(),
    t = useText();
  const [id, select] = useState('');
  useEffect(() => select(location.pathname.split('/').filter(Boolean).pop()), []);
  if (!project || !can('nodes.view'))
    return <p role="alert">{t('Выберите доступный проект', 'Select an available project')}</p>;
  if (!id) return null;
  return <NodePage key={scope + ':' + id} project={project.id} id={id} can={can} />;
}
function NodePage({ project, id, can }) {
  const { lang } = useI18n(),
    t = useText();
  const [draft, setDraft] = useState(null),
    [reading, loading] = useState(false),
    [blocked, block] = useState(false);
  const generation = useRef(0),
    stamp = generation.current;
  const hasAccess = () => !revoked.current && generation.current === stamp;
  const sending = useRef(false),
    revoked = useRef(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const content = useRef(null);
  const api = useProjectAPI(project),
    base = '/nodes/' + encodeURIComponent(id);
  const [now, observeTime] = useNodeClock();
  const [node, show] = useState(null),
    [unconfirmed, markUnconfirmed] = useState(false),
    [tab, setTab] = useState(() => tabName(location.search)),
    [data, set] = useState(null),
    [error, fail] = useState(''),
    [busy, lock] = useState(false),
    [note, report] = useState(''),
    [task, linkTask] = useState(''),
    [observed, observe] = useState(0),
    [template, select] = useState(''),
    [refresh, reload] = useState(0);
  const cdn = node?.domain_config?.yandex_cdn;
  const isOrigin = (r) => cdn?.origin && cdn.origin === node.domain && r.domain === cdn.origin;
  const edit = can('nodes.operate');
  const canView = can('connection_units.view');
  const items = sections(can, node, t);
  // A direct relay link must wait for node_type before mounting the fallback
  // dashboard. The relay component still requires the loaded, authorized tab.
  const active = (!node && tab === 'relay') || items.some(([k]) => k === tab) ? tab : 'overview';
  const dashboard = ['overview', 'metrics', 'events'].includes(active);
  // Overview, resources and events share the same directory request. Switching
  // between them must not reset a pending read or start a second poll.
  const readSection = dashboard ? 'overview' : active;
  const templates = can('selfsteal.manage');
  const current = node ? nodeRow(node, canView, lang, now, unconfirmed) : null;
  const agentEdit = edit && !current?.agentless && node?.status === 'active';
  useEffect(() => {
    function back() {
      const next = tabName(location.search);
      if (next !== tab) set(null);
      report('');
      linkTask('');
      if (next === 'tasks') reload((i) => i + 1);
      setTab(next);
    }
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [tab]);
  function go(key, anchor = '') {
    if (busy || key === active || !items.some(([k]) => k === key)) return;
    const url = new URL(location.href);
    linkTask('');
    url.searchParams.delete('task');
    url.searchParams.delete('status');
    url.searchParams.set('tab', key);
    url.hash = anchor;
    window.history.pushState(history.state, '', url);
    set(null);
    report('');
    setTab(key);
    if (content.current?.getBoundingClientRect().top < 0) {
      content.current.scrollIntoView({ block: 'start' });
    }
  }
  function onDenied(e) {
    if (!hasAccess()) return;
    generation.current++;
    revoked.current = true;
    sending.current = false;
    lock(false);
    loading(false);
    show(null);
    set(null);
    setDraft(null);
    select('');
    linkTask('');
    report('');
    fail(unavailable(e, t));
  }
  useEffect(() => {
    if (!node || tab === active) return;
    const url = new URL(location.href);
    url.searchParams.delete('task');
    url.searchParams.set('tab', active);
    history.replaceState(history.state, '', url);
    setTab(active);
  }, [node, active, tab]);
  useEffect(() => {
    if (!hasAccess()) return;
    let live = true,
      timer,
      inFlight = false,
      failures = 0;
    fail('');
    set(null);
    async function read() {
      if (inFlight || sending.current || !live || !hasAccess() || document.hidden) return;
      clearTimeout(timer);
      inFlight = true;
      loading(true);
      let header = false;
      try {
        const started = clockSample();
        const n = await api.get(base + '?view=directory', { timeout: 18000 });
        if (!live || !hasAccess()) return;
        if (!validNode(n, project, id)) throw Object.assign(Error(), { status: 404 });
        const at = observeTime(n.directory?.as_of, started);
        markUnconfirmed(false);
        header = true;
        if (n.management_mode === 'agentless') select('');
        show(n);
        // A deep link or a fresh directory response may switch the visible tab.
        if (!sections(can, n, t).some(([k]) => k === readSection)) return;
        const agentless = n.management_mode === 'agentless';
        const r = path[readSection] ? await api.get(base + '/' + path[readSection], { timeout: 20000 }) : {};
        if (!live || !hasAccess()) return;
        if (readSection === 'site' && templates && !agentless) {
          const catalog = await api.get('/decoy/templates', { timeout: 15000 });
          if (!live || !hasAccess()) return;
          r.templates = (catalog.templates || []).filter((t) => ['active', 'available'].includes(t.status));
        }
        if (readSection === 'site') {
          if (!r.validation || (r.validation.node_id && r.validation.node_id !== id) ||
              (r.deployment?.node_id && r.deployment.node_id !== id)) throw Error();
          observe(at || Date.now());
          failures = 0;
          if (!agentless && r.deployment?.deploy_status === 'installing') {
            timer = setTimeout(read, siteDelay(r.deployment, at));
          } else if (!agentless && r.diagnostics && (can('health.view') || can('health.manage'))) {
            timer = setTimeout(read, 60000);
          }
        }
        if (!live || !hasAccess()) return;
        fail('');
        if (
          !r ||
          typeof r !== 'object' ||
          Array.isArray(r) ||
          (r.node_id && r.node_id !== id) ||
          (readSection === 'warp' &&
            (!Array.isArray(r.tasks) ||
              r.tasks.some((x) => x?.node_id !== id || typeof x.kind !== 'string'))) ||
          (readSection === 'network' && !Array.isArray(r.addresses)) ||
          (readSection === 'site' && !r.validation) ||
          (['services', 'domains'].includes(readSection) &&
            (!r[readSection] || typeof r[readSection] !== 'object'))
        )
          throw Error();
        set(r);
        block(false);
        if (
          readSection === 'warp' &&
          r.tasks?.some(
            (t) => t.kind?.startsWith('warp.') && ['pending', 'running', 'leased'].includes(t.status),
          )
        )
          timer = setTimeout(read, 5000);
      } catch (e) {
        if (live && hasAccess()) {
          if ([401, 403].includes(e.status) || (!header && e.status === 404)) {
            onDenied(e);
            return;
          }
          set(null);
          if (!header) markUnconfirmed(true);
          if (readSection === 'site' && ![401, 403, 404].includes(e.status)) {
            fail(t('Не удалось обновить состояние сайта.', 'Could not refresh the website.'));
            if (++failures <= 5) timer = setTimeout(read, Math.min(30000, 4000 * failures));
            return;
          }
          if (!header && !dashboard && !draftRef.current) show(null);
          fail(unavailable(e, t));
        }
      } finally {
        inFlight = false;
        if (live) loading(false);
      }
    }
    const stop = dashboard ? pollVisible(read, 30000) : null;
    // Keep active operations intact when checking access on return.
    function visible() {
      if (document.hidden) {
        clearTimeout(timer);
        return;
      }
      if (!sending.current && !revoked.current) void read();
    }
    if (!dashboard) {
      void read();
      document.addEventListener('visibilitychange', visible);
    }
    return () => {
      live = false;
      stop?.();
      document.removeEventListener('visibilitychange', visible);
      clearTimeout(timer);
    };
  }, [readSection, base, api, project, id, dashboard, refresh, templates, canView, observeTime]);
  async function send(action, body, title, method = 'post') {
    if (busy || blocked || sending.current || !confirm(title + ' · ' + node.name + '?')) return;
    sending.current = true;
    lock(true);
    linkTask('');
    fail('');
    report('');
    try {
      const r = await api[method](base + '/' + action, body, {
        timeout: action.includes('certificate/') ? 195000 : 60000,
      });
      if (!hasAccess()) return;
      if (!r || typeof r !== 'object') throw Error();
      if (action === 'selfsteal' && r?.ok !== false) select('');
      if ((action === 'agent/tasks' && !r.task_id && !r.id) || r?.ok === false)
        throw Error(r.error || t('Проверка не пройдена', 'Check failed'));
      linkTask(r?.task_id || (action === 'agent/tasks' ? r.id : '') || '');
      report(
        action.endsWith('/certificate/check-renewal')
          ? r.result?.changed
            ? t(
                'Certbot перешёл на Nginx. Пробное продление прошло.',
                'Certbot switched to Nginx. The renewal test passed.',
              )
            : t(
                'Пробное продление прошло. Таймер Certbot активен.',
                'Renewal test passed. Certbot timer is active.',
              )
          : action.endsWith('/certificate/inspect')
            ? t('Сертификат проверен.', 'Certificate checked.')
            : r?.task_id || r?.id
              ? t('Задача принята · ', 'Task accepted · ') + (r.task_id || r.id)
              : t(
                  'Запрос обработан. Обновите состояние службы.',
                  'Request processed. Refresh service status.',
                ),
      );
      reload((i) => i + 1);
    } catch (e) {
      if (!hasAccess()) return;
      linkTask(e.task_id || '');
      if ([401, 403].includes(e.status)) onDenied(e);
      else {
        fail(unavailable(e, t));
        if (!e.status || e.status < 400 || e.status === 408 || e.status >= 500) block(true);
      }
    } finally {
      if (hasAccess()) {
        sending.current = false;
        lock(false);
      }
    }
  }
  const retry = (updated) => {
    if (!hasAccess()) return;
    if (updated?.project_id === project && updated.id === id) show({ ...node, ...updated });
    if (!sending.current) reload((i) => i + 1);
  };
  if (!current)
    return error ? (
      <div className={s.notice} role="alert">
        {error}{' '}
        <Button
          variant="outline"
          onClick={() => {
            revoked.current = false;
            reload((i) => i + 1);
          }}
        >
          {t('Повторить', 'Retry')}
        </Button>{' '}
        <a href="/new/nodes?from=node">{t('К нодам', 'Back to nodes')}</a>
      </div>
    ) : (
      <p role="status">{t('Загружаем ноду…', 'Loading node…')}</p>
    );
  const records = ['services', 'domains'].includes(active)
    ? Object.values(data?.[active] || {}).filter((x) => x && typeof x === 'object')
    : [];
  const waiting = busy || blocked || reading;
  return (
    <PanelEditor tag="axo-node-editor" project={project} hasChanges={!!draft || !!template} saving={busy}>
      <div ref={content} className={s.root} data-node-section={active} data-agent-state={current.agent.tone}>
        <NodeHeader
          node={current}
          row={node}
          items={items}
          active={active}
          navigate={go}
          refresh={retry}
          busy={busy}
          reading={reading}
          dirty={!!draft || !!template}
          api={api}
          project={project}
          canView={canView}
        />
        <div className={s.content}>
          {error && (
            <div role="alert" className={s.notice}>
              <p>{error}</p>
              <Button variant="outline" onClick={retry} disabled={reading}>
                {t('Обновить', 'Refresh')}
              </Button>
            </div>
          )}
          {draft && active !== 'settings' && (
            <div role="status" className={s.notice}>
              <p>{t('Есть несохранённые параметры ноды.', 'You have unsaved node settings.')}</p>
              <Button variant="outline" onClick={() => go('settings')}>
                {t('К параметрам', 'View settings')}
              </Button>
            </div>
          )}
          {active === 'overview' && !error && (
            <NodeSSHAccess node={node} project={project} disabled={waiting} />
          )}
          {active === 'settings' && (
            <Settings
              row={node}
              node={current}
              {...{ api, base, edit, busy, lock, draft, setDraft, onDenied, hasAccess }}
              reading={reading}
              refresh={retry}
            />
          )}

          {task && <TaskLink node={id} id={task} />}
          {showInstallStatus(node, active) && (
            <InstallStatus
              onDenied={onDenied}
              key={refresh}
              api={api}
              base={base}
              node={id}
              agent={current.agent}
              subscription={current.subscription ? node : null}
            />
          )}
          {active === 'tasks' && data && (
            <Tasks onDenied={onDenied} key={refresh} api={api} base={base} node={id} />
          )}
          {note && <p role="status">{note}</p>}
          {dashboard ? (
            <Overview
              api={api}
              readAvailability={canReadAvailability(can)}
              readMutes={can('health.view')}
              node={current}
              now={now}
              row={node}
              active={active}
              items={items}
              canView={canView}
              go={go}
              refresh={refresh}
            />
          ) : (
            !data && !error && active !== 'settings' && <p role="status">{t('Загружаем…', 'Loading…')}</p>
          )}
          {data && active === 'agent' && (
            <Panel
              title={t('Агент Axottle', 'Axottle agent')}
              action={<span data-tone={current.agent.tone}>{current.agent.label}</span>}
            >
              <Host node={current} row={node} />
              <div className={s.routeList}>
                {current.metrics.map((m) => (
                  <button type="button" className={s.route} key={m.key} onClick={() => go('metrics')}>
                    {m.name} · {percent(m.value, t)}
                  </button>
                ))}
              </div>
            </Panel>
          )}
          {data &&
            active === 'monitoring' &&
            (node.status === 'active' && canReadAvailability(can) ? (
              <Operations section="monitoring" id={id} />
            ) : (
              <Card>
                {t(
                  'Историю проверок можно посмотреть для активных нод.',
                  'Check history is available for active nodes.',
                )}
              </Card>
            ))}
          {data &&
            active === 'relay' &&
            (current.relay && node.status === 'active' ? (
              <Relay project={project} nodeId={id} />
            ) : (
              <Card className={s.emptySection}>
                <strong>
                  {node.status === 'active'
                    ? t('Пара ещё не настроена', 'No pair configured')
                    : t('Нода отключена', 'Node disabled')}
                </strong>
                <p>
                  {t(
                    'Проверьте журнал установки. Для новой пары выберите ретранслятор и целевую ноду в мастере установки по SSH.',
                    'Check the installation log. To create a pair, select both a relay and target in the SSH wizard.',
                  )}
                </p>
                <a className="underline" href="/new/nodes">
                  {t('К мастеру установки', 'Open installation wizard')}
                </a>
              </Card>
            ))}
          {data && active === 'services' && (
            <Services {...{ api, base, edit: agentEdit, busy: waiting, send, onDenied }} />
          )}
          {data && active === 'warp' && (
            <Warp {...{ node, edit: agentEdit, busy: waiting, send }} tasks={data.tasks || []} />
          )}
          {data && active === 'site' && (
            <Panel
              title={data.validation?.domain || t('Домен не назначен', 'No domain assigned')}
              action={'SelfSteal'}
            >
              <div className={s.stack}>
                <div className={s.two}>
                  <div className={s.sectionRow}>
                    <Pair label="DNS">
                      <StatusLabel tone={data.validation.dns_resolves ? 'good' : 'muted'}>
                        {data.validation.dns_resolves
                          ? t('Подтверждён', 'Verified')
                          : t('Проверьте адрес', 'Check address')}
                      </StatusLabel>
                    </Pair>
                  </div>
                  <div className={s.sectionRow}>
                    <Pair label="TLS">
                      <StatusLabel tone={data.validation.ssl_valid ? 'good' : 'muted'}>
                        {data.validation.ssl_valid
                          ? t('Действителен', 'Valid')
                          : t('Не подтверждён', 'Unverified')}
                      </StatusLabel>
                    </Pair>
                  </div>
                </div>
                {!current.agentless && (can('health.view') || can('health.manage')) && (
                  <SiteDiagnostics data={data.diagnostics} now={now} />
                )}
                {data.validation?.yandex_cdn && (
                  <p>
                    {t('Публичный домен CDN · ', 'Public CDN domain · ')}
                    {data.validation.yandex_cdn.address}
                  </p>
                )}
                <p>
                  {data.deployment?.template?.name && data.deployment.deploy_status !== 'installing'
                    ? data.deployment.template.name + ' · '
                    : ''}
                  {{
                    deployed: t('Сайт установлен', 'Website deployed'),
                    installing: current.agentless
                      ? t('Управление сайтом приостановлено', 'Website management paused')
                      : data.deployment && siteDelay(data.deployment, now || undefined) === 30000
                        ? t('Нет подтверждения установки', 'Deployment unconfirmed')
                        : t('Устанавливаем сайт…', 'Deploying website…'),
                    failed: t('Ошибка установки', 'Deployment failed'),
                  }[data.deployment?.deploy_status] ||
                    data.deployment?.deploy_status ||
                    t('Сайт не установлен', 'Website not deployed')}
                </p>
                {!current.agentless && data.deployment?.deploy_status === 'installing' && (
                  <>
                    <p>
                      {siteWait(data.deployment, now || Date.now(), t)} ·{' '}
                      {t('Данные обновлены', 'Last refreshed')}{' '}
                      {new Date(observed).toLocaleTimeString(t('ru-RU', 'en-GB'))}
                    </p>
                    <Button variant="outline" type="button" onClick={retry}>
                      {t('Проверить состояние сайта', 'Check website')}
                    </Button>
                  </>
                )}
                {data.deployment && <TaskLink node={id} id={data.deployment.metadata?.last_task_id} />}
                {siteReasons(data.validation?.reasons, current.agentless).map((r, i) => (
                  <p key={i}>{r.message}</p>
                ))}
                {agentEdit && can('selfsteal.manage') && (
                  <>
                    <Select
                      ariaLabel={t('Шаблон сайта', 'Website template')}
                      value={template}
                      options={(data.templates || []).map((t) => ({ value: t.id, label: t.name }))}
                      onChange={select}
                      placeholder={t('Шаблон сайта', 'Website template')}
                    />
                    {template && (
                      <Button variant="outline" type="button" disabled={waiting} onClick={() => select('')}>
                        {t('Сбросить выбор', 'Clear selection')}
                      </Button>
                    )}
                    <Button
                      disabled={
                        !template ||
                        !data.templates?.some((row) => row.id === template) ||
                        !data.validation?.can_enable ||
                        waiting ||
                        data.deployment?.deploy_status === 'installing'
                      }
                      onClick={() =>
                        send('selfsteal', { template_id: template }, t('Установить сайт', 'Deploy website'))
                      }
                    >
                      {data.deployment?.deploy_status === 'deployed'
                        ? t('Сменить шаблон', 'Change template')
                        : t('Установить', 'Deploy')}
                    </Button>
                    {data.deployment &&
                      !data.validation?.yandex_cdn &&
                      data.deployment.deploy_status !== 'installing' && (
                        <Button
                          disabled={waiting}
                          variant="danger"
                          onClick={() =>
                            send('selfsteal', undefined, t('Удалить сайт', 'Delete website'), 'delete')
                          }
                        >
                          {t('Удалить сайт', 'Delete website')}
                        </Button>
                      )}
                  </>
                )}
              </div>
            </Panel>
          )}
          {data && active === 'network' && (
            <Panel
              title={t('Сетевые адреса', 'Network addresses')}
              action={
                agentEdit && (
                  <Button
                    variant="outline"
                    disabled={waiting}
                    onClick={() =>
                      send('network/refresh', {}, t('Запросить сетевые адреса', 'Request network addresses'))
                    }
                  >
                    {t('Запросить адреса', 'Request addresses')}
                  </Button>
                )
              }
            >
              <div className={s.stack}>
                <Pair label={t('Основной IP', 'Primary IP')}>{data.primary_ip || node.ip}</Pair>
                {data.checked_at && (
                  <small>
                    {t('Последний отчёт · ', 'Last report · ')}
                    {new Date(data.checked_at).toLocaleString(t('ru-RU', 'en-GB'))}
                  </small>
                )}
                {current.agentless && (
                  <small>
                    {t(
                      'Сохранённые адреса. Агентские проверки отключены.',
                      'Saved addresses. Agent checks are disabled.',
                    )}
                  </small>
                )}
                {!data.addresses.length && (
                  <div className={s.emptySection}>
                    {t('Дополнительных адресов нет', 'No additional addresses')}
                  </div>
                )}
                {data.addresses.map((a, i) => (
                  <div className={s.sectionRow} key={i}>
                    <div className={s.line}>
                      <b>
                        {typeof a === 'string' ? a : a.address || a.ip}
                        {Number.isInteger(a.prefix_len) ? '/' + a.prefix_len : ''}
                      </b>
                      <span>{a.interface || a.iface}</span>
                    </div>
                    {a.gateway && <Pair label={t('Шлюз', 'Gateway')}>{a.gateway}</Pair>}
                    {a.present === false && (
                      <small>{t('Нет на интерфейсе', 'Not present on the interface')}</small>
                    )}
                  </div>
                ))}
              </div>
            </Panel>
          )}
          {data && ['services', 'domains'].includes(active) && (
            <Panel
              title={
                active === 'domains'
                  ? t('Домены и TLS', 'Domains and TLS')
                  : t('Отчёты служб', 'Service reports')
              }
              action={<small>{records.length}</small>}
            >
              <div className={s.taskList}>
                {!records.length && (
                  <div className={s.emptySection}>
                    {active === 'domains'
                      ? t('Домены не привязаны', 'No domains linked')
                      : t('Нет отчётов текущего агента', 'No reports from the current agent')}
                  </div>
                )}
                {records.map((r, i) => (
                  <article key={r.id || i}>
                    <div className={s.line}>
                      <strong>{r.domain || r.kind || r.name || r.title || r.service || r.id}</strong>
                      <span>{r.status || r.state || r.cert_status}</span>
                    </div>
                    {(r.created_at || r.ts) && (
                      <small>{new Date(r.created_at || r.ts).toLocaleString(t('ru-RU', 'en-GB'))}</small>
                    )}
                    {active === 'services' && r.sub_state && <small>{r.sub_state}</small>}
                    {active === 'domains' && r.cert_not_after && (
                      <Pair label={t('Срок TLS', 'TLS expires')}>
                        {new Date(r.cert_not_after).toLocaleString(t('ru-RU', 'en-GB'))}
                      </Pair>
                    )}
                    {active === 'domains' && isOrigin(r) && (
                      <CDNCheck
                        onDenied={onDenied}
                        api={api}
                        base={base}
                        allowed={agentEdit && canView}
                        address={cdn.address}
                        domain={r}
                      />
                    )}
                    {active === 'domains' && !current.agentless && r.renewal_check && (
                      <p className="text-sm">
                        {r.renewal_check.verified && r.renewal_check.status === 'succeeded'
                          ? t('Пробное продление прошло', 'Renewal test passed')
                          : ['pending', 'leased', 'running'].includes(r.renewal_check.status)
                            ? t('Проверяем продление…', 'Testing renewal…')
                            : t(
                                'Продление не подтверждено. Проверьте журнал агента.',
                                'Renewal unconfirmed. Check the agent log.',
                              )}
                        {' · '}
                        {new Date(r.renewal_check.at).toLocaleString(t('ru-RU', 'en-GB'))}
                      </p>
                    )}
                    {active === 'domains' && r.id && edit && (
                      <div className={s.actions}>
                        <Button
                          variant="outline"
                          disabled={waiting}
                          onClick={() =>
                            send(
                              'domains/' + encodeURIComponent(r.id) + '/check',
                              {},
                              t('Проверить DNS', 'Check DNS'),
                            )
                          }
                        >
                          {t('Проверить DNS', 'Check DNS')}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={waiting}
                          onClick={() =>
                            send(
                              'domains/' + encodeURIComponent(r.id) + '/certificate/inspect',
                              {},
                              t('Проверить сертификат', 'Check certificate'),
                            )
                          }
                        >
                          {t('Проверить TLS', 'Check TLS')}
                        </Button>
                        {agentEdit && can('nodes.edit') && node.domain !== r.domain && (
                          <Button
                            variant="outline"
                            disabled={waiting}
                            onClick={() =>
                              send(
                                'domains/' + encodeURIComponent(r.id) + '/activate',
                                {},
                                t('Сделать ', 'Set ') +
                                  r.domain +
                                  t(' основным доменом', ' as primary domain'),
                              )
                            }
                          >
                            {t('Сделать основным', 'Set primary')}
                          </Button>
                        )}
                        {agentEdit && can('nodes.edit') && r.cert_not_after && !isOrigin(r) && (
                          <Button
                            variant="outline"
                            disabled={waiting}
                            onClick={() =>
                              send(
                                'domains/' + encodeURIComponent(r.id) + '/certificate/check-renewal',
                                {},
                                t('Проверить продление для ', 'Check renewal for ') +
                                  r.domain +
                                  t(
                                    ' через тестовый центр Let’s Encrypt и при конфликте порта 80 перевести Certbot на Nginx',
                                    ' via Let’s Encrypt staging and switch Certbot to Nginx if port 80 conflicts',
                                  ),
                              )
                            }
                          >
                            {t('Проверить продление', 'Test renewal')}
                          </Button>
                        )}
                        {agentEdit && can('nodes.edit') && !isOrigin(r) && (
                          <Button
                            variant="outline"
                            disabled={waiting}
                            onClick={() =>
                              send(
                                'domains/' +
                                  encodeURIComponent(r.id) +
                                  '/certificate/' +
                                  (r.cert_not_after ? 'renew' : 'issue'),
                                {},
                                t('Запросить сертификат', 'Request certificate'),
                              )
                            }
                          >
                            {t('Запросить сертификат', 'Request certificate')}
                          </Button>
                        )}
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </Panel>
          )}
        </div>
      </div>
    </PanelEditor>
  );
}
