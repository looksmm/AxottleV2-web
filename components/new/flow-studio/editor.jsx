'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  applyNodeChanges,
  applyEdgeChanges,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { withSites } from './entry-domain.mjs';
import {
  Globe,
  Server,
  Network,
  Radio,
  Cloud,
  Ban,
  Route,
  Satellite,
  Earth,
  MapPin,
  LogOut,
  AlertTriangle,
  ArrowLeft,
  Save,
  Settings,
  History,
  PanelRight,
} from 'lucide-react';
import { Button } from '../button';
import { Card } from '../card';
import { Dialog } from '../dialog';
import { StudioPanels } from './panels';
import { Properties } from './properties';
import { EntryReview } from './entry-review';
import { request } from '@/lib/api';
import { editorId, catalogUrl, ownsDiagram, paletteLabel } from './studio-model.mjs';
import styles from './studio.module.css';
import { useSession, useText } from '@/lib/state';
import { NginxLogs } from './nginx-logs';
import { Palette } from './palette';
import { blocks, blockMime, addBlock, relayLinkAllowed, freePosition, appearance } from './blocks';
import {
  titles,
  blockTitle,
  fixed,
  make,
  label,
  pack,
  unpack,
  allowed,
  remove,
  issueIds,
  entryCaption,
  linkedPools,
  clientPoolDraft,
  setCDNLegs,
} from './graph.mjs';
const icons = {
  globe: Globe,
  server: Server,
  network: Network,
  tower: Radio,
  cloud: Cloud,
  ban: Ban,
  route: Route,
  gateway: Satellite,
  internet: Earth,
  geo: MapPin,
  output: LogOut,
  error: AlertTriangle,
};
const title = (key) =>
  key === 'connectionUnits.palette'
    ? 'Палитра'
    : key === 'connectionUnits.paletteHint'
      ? 'Перетащите блок на схему'
      : key === 'connectionUnits.standaloneSingleTarget'
        ? 'В этом режиме доступен один вход'
        : key;
function Block({ data, selected }) {
  const t = useText();
  const type = data.blockType,
    d = data.payload;
  const style = blocks.find((b) => (b.type || b.key) === type && (!b.backend || b.backend === d.backend));
  const Icon = icons[style?.icon] || (fixed.has(type) ? Globe : AlertTriangle);
  const accent = style ? appearance(style).accent : 'text-[var(--axo-accent)]';
  return (
    <div
      className={
        'rounded-xl border bg-[var(--axo-surface)] w-[202px] px-4 py-3 shadow-sm ' +
        (selected
          ? 'border-[var(--axo-accent)] ring-2 ring-[var(--axo-accent)]'
          : 'border-[var(--axo-border)]')
      }
    >
      {!['gateway_root', 'gateway'].includes(type) && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ width: 12, height: 12, background: 'var(--axo-accent)' }}
        />
      )}
      <div className="flex items-center gap-2">
        <Icon size={18} className={accent} />
        <strong className="text-sm truncate">
          {data.label === label(type) && !d.name && !d.label ? blockTitle(type, t) : data.label}
        </strong>
      </div>
      <div className="text-xs mt-1 truncate text-[var(--axo-text-muted)]">
        {data.detail || (style?.label ? t(style.label, paletteLabel(type)) : blockTitle(type, t))}
      </div>
      {!['pool_output', 'internet', 'blackhole'].includes(type) && (
        <Handle
          type="source"
          position={Position.Right}
          style={{ width: 12, height: 12, background: 'var(--axo-accent)' }}
        />
      )}
    </div>
  );
}
const nodeTypes = { block: Block };
const rows = (doc) => doc.items || doc.nodes || doc.groups || [];
export function Studio({ pool = false }) {
  const { project, can, scope } = useSession(),
    t = useText();
  const [id, select] = useState(null);
  useEffect(() => {
    select(editorId(location.pathname, pool));
  }, [pool]);
  if (!project) return <Card>{t('Выберите проект', 'Select a project')}</Card>;
  if (!can('connection_units.view'))
    return <p role="alert">{t('Нет доступа к проекту', 'Project access denied')}</p>;
  if (id === null) return <Card role="status">{t('Открываем схему…', 'Opening diagram…')}</Card>;
  if (!id) return <Card role="alert">{t('Некорректная ссылка на схему.', 'Invalid diagram link.')}</Card>;
  return (
    <Workspace
      key={JSON.stringify([scope, id, pool, can('nodes.view'), can('connection_units.edit')])}
      project={project.id}
      id={id}
      pool={pool}
      can={can}
    />
  );
}
function OriginCheck({ host, node, domain, check }) {
  const t = useText();
  const match = check?.dns === 'match';
  const strict = check?.tls === 'strict';
  return (
    <div className="text-sm space-y-1 break-words">
      <p>
        Cloudflare · {host} → {node} ({domain})
      </p>
      <p className={match && strict ? 'text-emerald-500' : 'text-orange-500'}>
        {match
          ? t('DNS совпадает', 'DNS matches the plan')
          : check?.dns === 'mismatch'
            ? t('DNS расходится с планом', 'DNS differs from the plan')
            : t('DNS не проверен', 'DNS not checked')}
        {check?.actual && !match && t(' · В DNS указана ', ' · DNS points to ') + check.actual}
        {' · '}
        {strict
          ? t('Строгий TLS в зоне', 'Strict TLS enabled for this zone')
          : t('Строгий TLS не подтверждён', 'Strict TLS not confirmed')}
      </p>
    </div>
  );
}

function Workspace({ project, id, pool, can }) {
  const t = useText();
  const path = (pool ? 'node-groups/' : 'connection-units/') + encodeURIComponent(id);
  const [doc, load] = useState(null),
    [graph, draw] = useState({ nodes: [], edges: [] }),
    [busy, setBusy] = useState(false),
    [error, fail] = useState(''),
    [note, report] = useState('');
  const [dirty, touch] = useState(false),
    [item, edit] = useState(null),
    [menu, popup] = useState(null),
    [tab, show] = useState(''),
    [plan, review] = useState(null);
  const [xhttpDraft, setXHTTPDraft] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [configSaving, setConfigSaving] = useState(false);
  const confirming = useRef(false);
  const view = useRef(null),
    box = useRef(null),
    writing = useRef(false),
    controller = useRef(null);
  const api = useMemo(
    () =>
      async (route = '', body, method, graphStamp) => {
        let saved;
        try {
          saved = sessionStorage.getItem('axo.workspace');
        } catch {}
        const signal = controller.current?.signal;
        if (!signal || signal.aborted || !project || (saved && saved !== project))
          throw Error(t('Проект изменился', 'The project changed.'));
        return request(route.startsWith('/') ? route.slice(1) : path + route, {
          body,
          method: method || (body ? 'POST' : 'GET'),
          project,
          graphStamp,
          signal: AbortSignal.any([signal, AbortSignal.timeout(body || method ? 60000 : 20000)]),
        });
      },
    [path, project],
  );
  async function run(task) {
    if (writing.current) return;
    const signal = controller.current?.signal;
    writing.current = true;
    setBusy(true);
    report('');
    fail('');
    try {
      await task();
    } catch (e) {
      if (signal?.aborted) return;
      if ([401, 403].includes(e.status)) {
        load(null);
        setReceipt(null);
        edit(null);
        show('');
        review(null);
        touch(false);
        popup(null);
      }
      if (e.name !== 'AbortError')
        fail(
          e.name === 'TimeoutError'
            ? t(
                'Ответ не получен. Проверьте состояние перед повтором.',
                'No response. Check the current state before retrying.',
              )
            : e.status === 409
              ? t('Конфликт изменений. ', 'Changes conflict. ') + e.message
              : e.message,
        );
    } finally {
      if (!signal?.aborted) {
        writing.current = false;
        setBusy(false);
      }
    }
  }
  async function start() {
    setReceipt(null);
    const canEdit = can('connection_units.edit');
    const signal = controller.current?.signal;
    const missing = {};
    async function catalog(key, route) {
      try {
        return await api(route);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        missing[key] = true;
        return {};
      }
    }
    const [unit, res, source, nodes, groups, ha, proxy, sites] = await Promise.all([
      api(),
      !pool || canEdit
        ? api('/' + path + '/resources')
        : Promise.resolve({ can_edit: false, block_types: [] }),
      pool ? null : api('/' + path + '/graph'),
      can('nodes.view') ? api('/nodes') : {},
      pool ? {} : api('/node-groups'),
      canEdit ? catalog('l4_relay', '/connection-units/haproxy-park/resources') : {},
      canEdit ? catalog('external_proxy', '/connection-units/proxy-park/items') : {},
      can('nodes.view') && (can('selfsteal.view') || can('selfsteal.manage'))
        ? catalog('sites', '/decoy/deployments') : {},
    ]);
    if (signal?.aborted) return;
    if (!ownsDiagram(project, id, unit, res, source) || (!pool && !source))
      throw Error(
        t(
          'Проект или версия изменились. Обновите схему.',
          'Project or revision changed. Refresh the diagram.',
        ),
      );
    const original = pool ? unit.graph : source;
    const model = unpack(original);
    load({
      unit,
      res,
      original,
      inventory: {
        missing,
        nodes: withSites(rows(nodes).filter((row) => row.node_type !== 'subscription'), sites.deployments || rows(sites)),
        pools: rows(groups),
        ha: ha.resources || [],
        proxy: proxy.items || [],
        listeners: res.listeners || [],
      },
    });
    draw(model);
    touch(false);
    popup(null);
    edit(null);
    review(null);
  }
  useEffect(() => {
    const signal = new AbortController();
    controller.current = signal;
    run(start);
    return () => {
      signal.abort();
      writing.current = false;
    };
  }, [id, project]);
  useEffect(() => {
    if (!dirty && !busy && !xhttpDraft && !configSaving) return;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy, xhttpDraft, configSaving]);
  const unit = doc?.unit;
  const supported = new Set(doc?.res.block_types || []);
  const unknown =
    !!doc?.res.can_edit &&
    graph.nodes.some((n) => !supported.has(n.data.blockType) || !titles[n.data.blockType]);
  const readOnly = !can('connection_units.edit') || !doc?.res.can_edit || unknown;
  const locked = busy || readOnly;
  const unavailable = graph.nodes.some((n) => doc?.inventory.missing[n.data.blockType]);
  const scope = {
    readOnly: locked,
    standalone: unit?.mode === 'standalone',
    pool,
    canSelectRelay: !pool,
    supported,
    poolTypes: supported,
  };
  function change(g) {
    if (locked || g === graph) return;
    draw(g);
    touch(true);
    review(null);
    fail('');
    report('');
    popup(null);
  }
  function center() {
    const b = box.current.getBoundingClientRect();
    return freePosition(
      graph.nodes,
      view.current.screenToFlowPosition({ x: b.left + b.width / 2 - 100, y: b.top + b.height / 2 - 42 }),
    );
  }
  function add(key, at) {
    if (locked || !view.current) return;
    const created = addBlock(graph, scope, key, at || center(), make, label);
    if (!created) return;
    const n = created.node;
    if (n.data.blockType === 'entry_node')
      n.data.payload = {
        protocol: 'vless',
        transport: 'xhttp',
        security: 'reality',
        flow: '',
        assigned_node_ids: [],
        advanced: { port: 443 },
        transport_settings: { mode: 'auto', path: '/' },
        reality: { shortIds: [], fingerprint: 'chrome' },
      };
    change(created.graph);
    if (created.openEditor) edit(n);
  }
  function copy(n) {
    if (locked || fixed.has(n.data.blockType)) return;
    const clone = {
      ...structuredClone(n),
      id: make.id(),
      position: freePosition(graph.nodes, { x: n.position.x + 20, y: n.position.y + 120 }),
      selected: true,
    };
    delete clone.data.original;
    delete clone.data.detail;
    if (clone.data.blockType === 'entry_node' && scope.standalone)
      return fail(t('В этом режиме доступен один вход.', 'This mode supports a single entry.'));
    change({ ...graph, nodes: [...graph.nodes.map((a) => ({ ...a, selected: false })), clone] });
  }
  function erase(n) {
    change(remove(graph, n));
  }
  useEffect(() => {
    function keys(e) {
      if (e.key === 'Escape') popup(null);
      if (
        locked ||
        tab ||
        item ||
        !box.current?.contains(e.target) ||
        e.target.closest('input,textarea,button,select,[contenteditable]')
      )
        return;
      const selected = [...graph.nodes, ...graph.edges].filter((n) => n.selected);
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (selected.length) change(selected.reduce(remove, graph));
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selected[0]?.type === 'block') {
        e.preventDefault();
        copy(selected[0]);
      }
      if (e.key === 'Escape') popup(null);
    }
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  async function save(next = graph) {
    if (locked || (!dirty && next === graph)) return;
    const data = pack(next, doc.original);
    const result = pool
      ? await api('/' + path, { graph: data, revision: unit.revision }, 'PATCH')
      : await api(
          '/' + path + '/graph',
          {
            blocks: data.blocks,
            edges: data.edges,
            layout: data.layout,
            relay_graph_version: 1,
            expected_flow_updated_at: unit.updated_at,
          },
          'PUT',
          doc.original.graphStamp,
        );
    if (
      pool
        ? !ownsDiagram(project, id, result, doc.res, null) || !result.revision || !result.graph
        : !ownsDiagram(project, id, unit, doc.res, result) ||
          !result?.blocks ||
          !result.flow_updated_at ||
          !result.graphStamp
    ) {
      throw Error(
        t(
          'Панель не подтвердила сохранение. Черновик оставлен на холсте.',
          'Save not confirmed. Your draft is still on the canvas.',
        ),
      );
    }
    const original = pool ? result.graph : result;
    draw(unpack(original));
    load({ ...doc, original, unit: pool ? result : { ...unit, updated_at: result.flow_updated_at } });
    touch(false);
    review(null);
    report(
      pool
        ? t(
            'Пул сохранён. Проверьте связанные Flow перед публикацией.',
            'Pool saved. Review linked flows before deployment.',
          )
        : t('Черновик сохранён.', 'Draft saved.'),
    );
  }
  function navigate(issue) {
    const id = issueIds(issue).find((id) => graph.nodes.some((n) => n.id === id));
    if (!id)
      return fail(
        t('Блок из проверки отсутствует в этой версии.', 'This block does not exist in this version.'),
      );
    show('');
    const node = graph.nodes.find((n) => n.id === id);
    view.current?.fitView({ nodes: [node], maxZoom: 1.15 });
    edit(node);
  }
  async function compile() {
    review(null);
    const p = await api('/' + path + '/compile', {});
    review(p);
    show('План');
  }
  async function publish() {
    if (!plan?.id || !plan.revision || dirty || unknown || unavailable || plan.bundle_id !== id) return;
    let r;
    try {
      r = await api('/' + path + '/apply', {
        expected_compile_plan_id: plan.id,
        expected_compile_revision: plan.revision,
      });
    } catch (e) {
      // The write may already have reached Remnawave. Keep the plan for
      // inspection, but require a new check before submitting again.
      review({ ...plan, status: 'failed' });
      if (e.code === 'flow.entry_port_conflict') {
        fail(
          t(
            'Входной порт занят или несовместим с действующим профилем. Измените вход, сохраните и снова проверьте план.',
            'The entry port is occupied or incompatible. Edit the entry, save and check the plan again.',
          ),
        );
        return;
      }
      throw e;
    }
    if (r?.status !== 'applied' || !r.apply_version_id) {
      review({ ...plan, status: 'failed' });
      throw Error(
        t(
          'Применение не подтверждено. Проверьте состояние Flow.',
          'The panel did not confirm the changes. Check the flow status.',
        ),
      );
    }
    review(null);
    show('');
    await start();
    if (r.entry_endpoints?.length)
      setReceipt({
        id,
        project,
        before: plan.entry_endpoints,
        after: r.entry_endpoints,
        verified: r.verified_hosts,
      });
    report(
      [t('Опубликована версия №', 'Published version #') + r.version_number, ...(r.cleanup_notes || [])].join(
        ' ',
      ),
    );
  }
  const warning = error && (
    <p role="alert" className="text-orange-500 text-sm break-words">
      {error}
    </p>
  );
  const back = () => location.assign(catalogUrl(pool, location.search));
  const controls = {
    Балансировка: t('Балансировка', 'Balancing'),
    'Связанные Flow': t('Связанные Flow', 'Linked flows'),
    Гео: t('Гео', 'Geo'),
    Настройки: t('Настройки', 'Settings'),
    Версии: t('Версии', 'Versions'),
    Выдача: t('Выдача', 'Delivery'),
    IPv6: cdnEntry() ? t('Каскады IPv4/IPv6', 'IPv4/IPv6 cascades') : 'IPv6',
    План: t('План', 'Plan'),
  };
  function cdnEntry() {
    return graph.nodes.find(
      (n) => n.data.blockType === 'entry_node' && n.data.payload?.cdn_provider === 'yandex',
    );
  }
  if (!doc)
    return (
      <Card className={styles.boot}>
        {warning || <p role="status">{t('Загружаем схему…', 'Loading diagram…')}</p>}
        {warning && (
          <Button variant="outline" onClick={back}>
            {t('К списку', 'Back to list')}
          </Button>
        )}
        {!busy && warning && <Button onClick={() => run(start)}>{t('Обновить', 'Refresh')}</Button>}
      </Card>
    );
  const inventory = doc.inventory;
  function detail(n) {
    const d = n.data.payload;
    if (n.data.blockType === 'external_ingress') {
      const connected = linkedPools(graph, n);
      if (connected)
        return connected.entry
          ? t('Пул выбирает сервер', 'Server selects the pool')
          : t('Пул выбирает клиент', 'Client selects the pool');
    }
    if (d.haproxy_resource_id) {
      const ha = inventory.ha.find((x) => x.id === d.haproxy_resource_id);
      if (!ha) return t('HAProxy · нет данных', 'HAProxy · no data');
      if (ha.kind === 'pool') return t('Пул HAProxy · ', 'HAProxy pool · ') + ha.name;
      const port = ha.spec.instance?.listeners?.find((l) => l.id === d.haproxy_listener_id);
      return (
        ha.name +
        (port ? ' · TCP ' + (port.port || port.listen_port) : t(' · проверьте порт', ' · check the port'))
      );
    }
    if (d.proxy_park_item_id) {
      const proxy = inventory.proxy.find((x) => x.id === d.proxy_park_item_id);
      return proxy
        ? proxy.name + (proxy.enabled === false ? t(' · отключён', ' · disabled') : '')
        : t('Прокси · нет данных', 'Proxy · no data');
    }
    if (d.node_group_id)
      return (
        t('Пул · ', 'Pool · ') +
        (inventory.pools.find((x) => x.id === d.node_group_id)?.name || t('Недоступен', 'Unavailable'))
      );
    if (d.relay_id) {
      const pair = inventory.listeners.find((x) => x.id === d.relay_id && x.target_id === d.target_id);
      return pair ? pair.name + ' → ' + pair.bridge : t('Проверьте привязку', 'Check the mapping');
    }
    if (d.assigned_node_ids?.length)
      return inventory.nodes
        .filter((x) => d.assigned_node_ids.includes(x.id))
        .map((x) => x.name)
        .join(', ');
    return n.data.status === 'incomplete' ? t('Заполните свойства', 'Complete the properties') : '';
  }
  const cdnEntryNode = cdnEntry();
  const options = pool
    ? ['Балансировка', 'Связанные Flow', 'Гео']
    : ['Настройки', 'IPv6', 'Версии', 'Выдача'];
  const menuAt = (e, n) => {
    e.preventDefault();
    popup({
      x: Math.max(8, Math.min(e.clientX || 8, window.innerWidth - 220)),
      y: Math.max(8, Math.min(e.clientY || 8, window.innerHeight - 185)),
      n,
    });
  };
  return (
    <div className={styles.root} data-flow-studio={pool ? 'pool' : 'flow'}>
      <section className={styles.card}>
        <div className={'core-editor-tools ' + styles.bar}>
          <Button size="icon" aria-label={t('К списку', 'Back to list')} variant="outline" onClick={back}>
            <ArrowLeft size={17} />
          </Button>
          <div className={styles.identity}>
            <div className={styles.kicker}>
              {pool ? t('Пул', 'Pool') : 'Flow Studio'} ·{' '}
              {dirty
                ? t('Есть изменения', 'Unsaved changes')
                : readOnly
                  ? t('Только просмотр', 'Read only')
                  : t('Редактирование', 'Editing')}
            </div>
            <h1>{unit.name}</h1>
            <p>
              {t('Блоки', 'Blocks')} {graph.nodes.length} · {t('Связи', 'Edges')} {graph.edges.length}
            </p>
          </div>
          <div className={styles.actions}>
            {!readOnly && (
              <Button
                variant="outline"
                leftIcon={<Save size={16} />}
                disabled={!dirty || busy}
                onClick={() => run(save)}
              >
                {t('Сохранить', 'Save')}
              </Button>
            )}
            {!pool && can('connection_units.apply') && (
              <Button disabled={busy || dirty || unknown || unavailable} onClick={() => run(compile)}>
                {t('Проверить план', 'Check plan')}
              </Button>
            )}
          </div>
        </div>
        <div className={styles.buttons}>
          {options.map((name) => (
            <Button
              variant="outline"
              size="sm"
              key={name}
              disabled={busy || dirty}
              onClick={() => {
                fail('');
                show(name);
              }}
            >
              {controls[name]}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (
                !dirty ||
                confirm(
                  t(
                    'Загрузить сохранённую схему и сбросить локальные изменения?',
                    'Reload the saved diagram and discard local changes?',
                  ),
                )
              )
                run(start);
            }}
          >
            {t('Обновить', 'Refresh')}
          </Button>
        </div>
        {dirty && (
          <p role="status">
            {t(
              'Сохраните изменения, чтобы открыть настройки и проверить план.',
              'Save your changes to access settings and check the plan.',
            )}
          </p>
        )}
      </section>
      {unknown && (
        <p role="alert">
          {t(
            'У схемы есть неизвестный блок. Сохранение отключено во избежание потери данных.',
            'This diagram contains an unknown block. Saving is disabled to prevent data loss.',
          )}
        </p>
      )}
      {Object.keys(inventory.missing).length > 0 && (
        <p role="alert">
          {t('Не удалось загрузить ', 'Could not load ')}
          {Object.keys(inventory.missing)
            .map((k) => (k === 'l4_relay' ? 'HAProxy' : t('внешние прокси', 'external proxies')))
            .join(', ')}
          .
          {unavailable &&
            t(
              ' Проверка и применение приостановлены. Привязки сохранены.',
              ' Checks and deployment are paused. Your mappings are preserved.',
            )}{' '}
          {t('Обновите схему.', 'Refresh the diagram.')}
        </p>
      )}
      {warning}
      {note && <p role="status">{note}</p>}
      {receipt?.id === id && receipt.project === project && (
        <details className="grid gap-3 rounded-xl border border-[var(--axo-border)] p-3">
          <summary className="cursor-pointer">
            {t('Результат применения', 'Deployment result')}
            {Number.isSafeInteger(receipt.verified) &&
              ' · ' + t('Проверено Host', 'Hosts verified') + ' ' + receipt.verified}
          </summary>
          <EntryReview before={receipt.before} after={receipt.after} published />
        </details>
      )}
      <div className={'grid gap-3 ' + (!readOnly ? 'lg:grid-cols-[218px_minmax(0,1fr)]' : '')}>
        {!readOnly && (
          <aside className="max-lg:max-h-44 overflow-auto">
            <Palette
              graph={graph}
              scope={scope}
              icons={icons}
              t={(key) =>
                t(
                  title(key),
                  {
                    'connectionUnits.palette': 'Blocks',
                    'connectionUnits.paletteHint': 'Click or drag a block onto the canvas',
                    'connectionUnits.standaloneSingleTarget': 'Only one entry is supported',
                  }[key] || key,
                )
              }
              label={(key) => t(label(key), paletteLabel(key))}
              select={add}
            />
          </aside>
        )}
        <div
          ref={box}
          tabIndex={0}
          className="relative min-w-0 rounded-xl border border-[var(--axo-border)] overflow-hidden h-[65vh] min-h-96"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            add(
              e.dataTransfer.getData(blockMime),
              view.current.screenToFlowPosition({ x: e.clientX, y: e.clientY }),
            );
          }}
        >
          <ReactFlow
            nodeTypes={nodeTypes}
            nodes={graph.nodes.map((n) => ({
              ...n,
              data: { ...n.data, label: entryCaption(n.data, inventory.nodes), detail: detail(n) },
            }))}
            edges={graph.edges.map((e) => ({
              ...e,
              label:
                e.data?.condition?.route_mode === 'conditions'
                  ? t('Фильтр · ', 'Filter · ') + e.data.priority
                  : undefined,
              style: { stroke: 'var(--axo-accent)', strokeWidth: e.selected ? 4 : 1.8 },
            }))}
            onInit={(instance) => {
              view.current = instance;
            }}
            fitView
            minZoom={0.1}
            maxZoom={2}
            deleteKeyCode={null}
            onNodesChange={(changes) => {
              const safe = changes.filter(
                (c) => c.type === 'select' || c.type === 'dimensions' || (c.type === 'position' && !locked),
              );
              if (safe.some((c) => c.type === 'position')) {
                touch(true);
                review(null);
              }
              draw((g) => ({ ...g, nodes: applyNodeChanges(safe, g.nodes) }));
            }}
            onEdgesChange={(c) =>
              draw((g) => ({
                ...g,
                edges: applyEdgeChanges(
                  c.filter((x) => x.type === 'select'),
                  g.edges,
                ),
              }))
            }
            onNodeDoubleClick={(_, n) => edit(n)}
            onEdgeDoubleClick={(_, e) => edit(e)}
            onNodeContextMenu={menuAt}
            onEdgeContextMenu={menuAt}
            onPaneClick={() => popup(null)}
            onNodeClick={() => {
              popup(null);
              box.current.focus();
            }}
            onEdgeClick={() => {
              popup(null);
              box.current.focus();
            }}
            nodesDraggable={!locked}
            nodesConnectable={!locked}
            onConnect={(l) => {
              if (allowed(graph, l, relayLinkAllowed))
                change({ ...graph, edges: [...graph.edges, make.edge(l.source, l.target)] });
              else
                fail(
                  t(
                    'Проверьте направление связи, повтор или цикл. Ретранслятор соединяется с входной нодой.',
                    'Check the connection direction, duplicates and cycles. Connect the relay to an entry node.',
                  ),
                );
            }}
          >
            <Background gap={20} color="var(--axo-border)" />
            <Controls showInteractive={false} />
          </ReactFlow>
          {!graph.nodes.length && (
            <div className={styles.empty}>
              <Network size={26} aria-hidden />
              <strong>{t('В схеме пока нет блоков', 'No blocks yet')}</strong>
              <p>
                {readOnly
                  ? t('Откройте настройки для просмотра параметров.', 'Open settings to view details.')
                  : t(
                      'Нажмите на блок в палитре, чтобы добавить его на холст.',
                      'Choose a block from the palette to add it here.',
                    )}
              </p>
            </div>
          )}
          {menu && (
            <Card className="fixed z-50 flex flex-col gap-1 !p-2" style={{ left: menu.x, top: menu.y }}>
              <Button
                variant="ghost"
                onClick={() => {
                  edit(menu.n);
                  popup(null);
                }}
              >
                {t('Свойства', 'Properties')}
              </Button>
              {!locked &&
                menu.n.deletable !== false &&
                !menu.n.data?.locked &&
                !fixed.has(menu.n.data?.blockType) && (
                  <>
                    {menu.n.type === 'block' && (
                      <Button variant="ghost" onClick={() => copy(menu.n)}>
                        {t('Копировать', 'Copy')}
                      </Button>
                    )}
                    <Button variant="ghost" onClick={() => erase(menu.n)}>
                      {t('Удалить', 'Delete')}
                    </Button>
                  </>
                )}
            </Card>
          )}
        </div>
      </div>
      <div className="text-sm text-[var(--axo-text-muted)]">
        {t(
          'Двойное нажатие открывает свойства. Для связи перетащите маркер между блоками.',
          'Double-click to open properties. Drag between handles to connect blocks.',
        )}
      </div>
      {[...graph.nodes, ...graph.edges]
        .filter((n) => n.selected)
        .slice(0, 1)
        .map((n) => (
          <Button key={n.id} variant="outline" onClick={(e) => menuAt(e, n)}>
            {t('Действия с выбранным элементом', 'Selected item actions')}
          </Button>
        ))}
      {item && (
        <Properties
          item={item}
          xmuxScope={[project, id, item.id]}
          pool={pool}
          locked={locked || !!inventory.missing[item.data?.blockType]}
          inventory={inventory}
          close={() => edit(null)}
          linked={!pool && linkedPools(graph, item)}
          save={(n, conversion) => {
            const key = n.type === 'block' ? 'nodes' : 'edges';
            const draft = { ...graph, [key]: graph[key].map((o) => (o.id === n.id ? n : o)) };
            change(conversion ? clientPoolDraft(draft, n, conversion.zone) : draft);
            edit(null);
          }}
        />
      )}
      {tab && (
        <Dialog
          open
          title={controls[tab] || tab}
          size="xl"
          onClose={() => {
            if (busy || configSaving || confirming.current) return;
            if (
              xhttpDraft &&
              !confirm(
                t(
                  'Закрыть настройки и сбросить несохранённые изменения XHTTP?',
                  'Close settings and discard unsaved XHTTP changes?',
                ),
              )
            )
              return;
            setXHTTPDraft(null);
            show('');
          }}
        >
          <div className="space-y-4">
            {warning}
            {tab === 'План' && plan && (
              <>
                <strong>
                  {plan.status === 'compiled'
                    ? t('План собран', 'Plan compiled')
                    : t('Требуется проверка', 'Review required')}
                </strong>
                <EntryReview
                  after={plan.entry_endpoints}
                  before={plan.applied_entries}
                  edit={readOnly || busy ? undefined : navigate}
                />
                {Object.entries(plan.palette?.yandex_cdn || {}).map(([id, y]) => (
                  <Card key={id}>
                    <div className="space-y-2 break-words">
                      <strong>Yandex Cloud CDN · XHTTP packet-up</strong>
                      <p>
                        {y.address}:443 → {y.origin}:443 → 127.0.0.1:9003
                      </p>
                      <p className="text-sm">
                        {t(
                          'Клиент получит домен CDN. Пул и правила маршрутизации применяются на источнике. Порт Xray останется локальным.',
                          'Clients receive the CDN domain. The origin server applies the pool and routing rules. The Xray port stays local.',
                        )}
                      </p>
                      {Object.entries(plan.profiles?.find((p) => p.role === 'entry')?.cdn_routes || {}).map(
                        ([tag, l]) => (
                          <p key={tag} className="text-sm">
                            {l.node} ·{' '}
                            {l.source
                              ? 'IPv6'
                              : l.family === 'ipv4'
                                ? 'IPv4'
                                : t('По настройкам пула', 'Use pool settings')}{' '}
                            · {l.address || t('Нет адреса', 'No address')}
                          </p>
                        ),
                      )}
                      <p className="text-sm">
                        {t(
                          'Проверка CDN охватывает путь до Nginx. Результат запроса через Xray появится после применения в «Конфиги → Обзор».',
                          'The CDN check covers the route to Nginx. After you apply the flow, see Configs → Overview for the Xray request result.',
                        )}
                      </p>
                    </div>
                  </Card>
                ))}
                {plan.websocket_delivery && (
                  <Card>
                    {plan.websocket_delivery.selection === 'client' ? (
                      <>
                        <strong>
                          {t('Выбор выхода на клиенте · Xray JSON', 'Client-side exit selection · Xray JSON')}
                        </strong>
                        <p className="text-sm">
                          {t('Основных путей — ', 'Primary routes · ')}
                          {plan.websocket_delivery.primary}
                          {t('. По доменным правилам — ', '. Domain-based routes · ')}
                          {plan.websocket_delivery.filtered}
                          {t(
                            '. При одном адресе подключения пути различаются по WebSocket. Отдельная ссылка содержит только основной путь.',
                            '. Routes sharing the same address use different WebSocket paths. A standalone link includes only the primary route.',
                          )}
                        </p>
                      </>
                    ) : (
                      <>
                        <strong>{t('Маршрутизация на сервере', 'Server-side routing')}</strong>
                        <p className="text-sm">
                          {t(
                            'Клиент подключается ко входу. Дальнейший маршрут выбирает Xray на принимающей ноде.',
                            'The client connects to the entry. Xray on the receiving node chooses the rest of the route.',
                          )}
                        </p>
                      </>
                    )}
                  </Card>
                )}
                <NginxLogs files={plan.nginx_log_installers} />
                {(plan.websocket_entries || []).map((w) => (
                  <Card key={[w.block_id, w.origin, w.path].join(':')}>
                    <div className="space-y-2 break-words">
                      <strong>
                        WebSocket · TLS{w.external ? t(' · Внешний вход', ' · External entry') : ''}
                        {plan.websocket_delivery?.selection === 'client' &&
                          (w.filtered
                            ? t(' · По доменам', ' · Domain rules')
                            : t(' · По умолчанию', ' · Default'))}
                      </strong>
                      <dl className="grid gap-3 sm:grid-cols-2 text-sm">
                        <div>
                          <dt className="text-[var(--axo-text-muted)]">
                            {t('Адрес в подписке', 'Subscription address')}
                          </dt>
                          <dd>
                            {w.address}:{w.port}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--axo-text-muted)]">
                            {t('Принимающая нода', 'Receiving node')}
                          </dt>
                          <dd>
                            {w.node} · {w.origin}
                            {!w.local && ':' + w.origin_port}
                            {w.local && (
                              <div>
                                {t('Локально', 'Local')} · 127.0.0.1:{w.origin_port}
                              </div>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[var(--axo-text-muted)]">{t('Host и SNI', 'Host and SNI')}</dt>
                          <dd>{w.address}</dd>
                        </div>
                        <div>
                          <dt className="text-[var(--axo-text-muted)]">{t('Путь', 'Path')}</dt>
                          <dd className="break-all">{w.path}</dd>
                        </div>
                      </dl>
                      {w.cdn_host && (
                        <OriginCheck
                          host={w.cdn_host}
                          node={w.node}
                          domain={w.origin}
                          check={plan.websocket_checks?.find(
                            (x) => x.node_id === w.node_id && x.host === w.cdn_host,
                          )}
                        />
                      )}
                    </div>
                  </Card>
                ))}
                {(plan.issues || []).map((issue, i) => (
                  <Card key={i}>
                    <p>{issue.message || issue.params?.message || issue.code}</p>
                    <small>{issue.code}</small>
                    {issueIds(issue).length > 0 && (
                      <Button variant="ghost" onClick={() => navigate(issue)}>
                        {t('Показать блок', 'Show block')}
                      </Button>
                    )}
                  </Card>
                ))}
                <details>
                  <summary>{t('Операции плана', 'Plan operations')}</summary>
                  <pre className="overflow-auto text-xs">
                    {JSON.stringify(plan.operations || plan.actions || [], null, 2)}
                  </pre>
                </details>
                {plan.status === 'compiled' && !plan.issues?.some((x) => x.severity === 'error') && (
                  <Button
                    disabled={busy || unavailable || !plan.revision || !plan.id}
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            'Применить проверенный план «' + unit.name + '»? Могут измениться общие профили.',
                            'Apply the checked plan for “' + unit.name + '”? Shared profiles may change.',
                          ),
                        )
                      )
                        run(publish);
                    }}
                  >
                    {t('Применить Flow', 'Apply flow')}
                  </Button>
                )}
              </>
            )}
            {tab !== 'План' && (
              <StudioPanels
                key={tab}
                saveCDN={
                  cdnEntryNode
                    ? async (changes) => {
                        await save(setCDNLegs(graph, cdnEntryNode, changes));
                        show('');
                      }
                    : undefined
                }
                {...{ unit, api, tab, project, pool, can, busy, run, report, locked }}
                transport={{
                  draft: xhttpDraft,
                  setDraft: setXHTTPDraft,
                  saving: setConfigSaving,
                  busy,
                  configSaving,
                  confirming,
                }}
                onConfigured={(config) => {
                  review(null);
                  load((current) => ({
                    ...current,
                    unit: {
                      ...current.unit,
                      updated_at: config.flow_updated_at,
                      balancer_settings: config.balancer_settings,
                    },
                  }));
                }}
                updated={async () => {
                  setXHTTPDraft(null);
                  show('');
                  await start();
                }}
              />
            )}
          </div>
        </Dialog>
      )}
    </div>
  );
}
