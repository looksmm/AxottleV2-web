'use client';
import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Globe, Plus, Server, Network, RefreshCw, Pencil, ArrowUpRight } from 'lucide-react';
import { ConfigHeader } from '@/components/new/workspace/config-header';
import { Indicator } from '@/components/new/workspace/config-details';
import { useSession, useText } from '@/lib/state';
import { Button } from '@/components/new/button';
import { Card } from '@/components/new/card';
import { useProjectAPI } from '@/components/new/operations/host';
import {
  sections,
  resourceTitle,
  keyFor,
  paths,
  readDirectory,
  connections,
  listenersOf,
  membersOf,
  portOf,
  linkStatus,
  proxyMeasurement,
} from './resources.mjs';
import { ResourceForm } from './resource-form';
import s from './resources.module.css';

const icons = { instance: Server, pool: Network, proxy: Globe };
const labels = {
  resources: 'HAProxy',
  proxies: 'прокси',
  groups: 'группы прокси',
  nodes: 'ноды',
  usage: 'связи с Flow',
};
export default function Page() {
  const { project, can, scope } = useSession(),
    t = useText();
  if (!project) return <Card>{t('Выберите проект', 'Select a project')}</Card>;
  if (!can('connection_units.edit'))
    return (
      <Card role="alert">
        {t(
          'Для управления ресурсами нужно право редактирования Flow.',
          'Flow edit access is required to manage resources.',
        )}
      </Card>
    );
  const nodes = can('nodes.view'),
    operate = can('nodes.operate');
  return (
    <Park
      key={[scope, nodes, operate, can('connection_units.view')].join('/')}
      project={project.id}
      nodes={nodes}
      operate={operate}
      view={can('connection_units.view')}
    />
  );
}

function Park({ project, nodes, operate, view }) {
  const api = useProjectAPI(project),
    t = useText();
  const [data, setData] = useState(null),
    [selection, select] = useState(''),
    [form, edit] = useState(null);
  const [reading, loading] = useState(true),
    [checking, check] = useState(''),
    [error, fail] = useState('');
  const sequence = useRef(0);
  async function reload() {
    const rev = ++sequence.current;
    loading(true);
    fail('');
    const next = await readDirectory(api, project, nodes);
    if (rev !== sequence.current) return;
    setData(next);
    loading(false);
  }
  useEffect(() => {
    const fromURL = () => select(new URLSearchParams(location.search).get('resource') || '');
    fromURL();
    window.addEventListener('popstate', fromURL);
    reload();
    return () => {
      window.removeEventListener('popstate', fromURL);
      ++sequence.current;
    };
  }, [api]);
  function choose(item) {
    const key = keyFor(item);
    const url = new URL(location.href);
    url.searchParams.set('resource', key);
    if (key !== selection) history.pushState(history.state, '', url);
    select(key);
    fail('');
  }
  async function saved(item) {
    edit(null);
    choose(item);
    await reload();
  }
  async function probe(item) {
    if (busy || !operate || !item.enabled) return;
    check(keyFor(item));
    fail('');
    try {
      await api.post(paths.proxies + '/' + encodeURIComponent(item.id) + '/check', {}, { timeout: 20000 });
      await reload();
    } catch (e) {
      if (e.name !== 'AbortError') fail(e.message);
    } finally {
      check('');
    }
  }
  const busy = reading || !!checking || !!form;
  const groups = sections.map((section) => ({
    ...section,
    items:
      section.kind === 'proxy'
        ? data?.proxies || []
        : data?.resources.filter((r) => r.kind === section.kind) || [],
  }));
  const all = groups.flatMap((g) => g.items);
  const current = selection ? all.find((item) => keyFor(item) === selection) : all[0];
  function allowed(kind) {
    if (kind === 'proxy') return !data.errors.proxies;
    return nodes && operate && !data.errors.resources && !data.errors.nodes;
  }
  return (
    <div className="space-y-4">
      <ConfigHeader
        active="resources"
        counts={{
          resources: data && !data.errors.resources && !data.errors.proxies ? all.length : undefined,
        }}
      >
        <Button variant="outline" leftIcon={<RefreshCw size={15} />} disabled={busy} onClick={reload}>
          {t('Обновить', 'Refresh')}
        </Button>
      </ConfigHeader>
      {error && <p role="alert">{error}</p>}
      {data && Object.keys(data.errors).length > 0 && (
        <div role="alert" className={s.problem}>
          {t('Не удалось загрузить ', 'Could not load ')}
          {Object.keys(data.errors)
            .map((k) =>
              t(
                labels[k],
                {
                  resources: 'HAProxy',
                  proxies: 'proxies',
                  groups: 'proxy groups',
                  nodes: 'nodes',
                  usage: 'flow links',
                }[k],
              ),
            )
            .join(', ')}
          {t('. Обновите список.', '. Refresh the list.')}
        </div>
      )}
      {!data ? (
        <p role="status">{t('Загружаем ресурсы…', 'Loading resources…')}</p>
      ) : (
        <div className={s.board} aria-busy={reading}>
          <div className={s.split}>
            <nav aria-label={t('Ресурсы', 'Resources')} className={s.list}>
              {groups.map(({ kind, items }) => {
                const label = resourceTitle(kind, t),
                  title = resourceTitle(kind, t, true);
                const Icon = icons[kind];
                const available = !data.errors[kind === 'proxy' ? 'proxies' : 'resources'];
                const create = allowed(kind);
                return (
                  <section key={kind}>
                    <div className={s.category}>
                      <h2>
                        <Icon size={16} /> {title}
                        {available && <span>{items.length}</span>}
                      </h2>
                      {create && (
                        <Button
                          aria-label={t('Добавить · ', 'Add · ') + label}
                          variant="ghost"
                          size="icon"
                          disabled={busy}
                          onClick={() => edit({ kind })}
                        >
                          <Plus size={16} aria-hidden />
                        </Button>
                      )}
                    </div>
                    <div className={s.options}>
                      {!items.length && (
                        <small>
                          {available ? t('Пока нет записей', 'No entries') : t('Нет данных', 'No data')}
                        </small>
                      )}
                      {items.map((item) => (
                        <button
                          type="button"
                          className={s.option}
                          key={item.id}
                          aria-pressed={current === item}
                          onClick={() => choose(item)}
                        >
                          <Icon size={16} aria-hidden />
                          <span>{item.name}</span>
                          {item.enabled === false && <small>{t('Откл.', 'Off')}</small>}
                          {current === item && <ChevronRight size={15} aria-hidden />}
                        </button>
                      ))}
                    </div>
                  </section>
                );
              })}
            </nav>
            {current ? (
              <Inspector
                {...{ data, item: current, choose, view, operate, busy, probe, checking }}
                onEdit={allowed(current.kind) ? () => edit(current) : null}
              />
            ) : (
              <Card
                className={s.empty}
                data-config-empty={Object.keys(data.errors).length ? 'incomplete' : 'resources'}
              >
                <Server size={26} aria-hidden />
                <h2 className="font-semibold">
                  {selection
                    ? t('Выбранный ресурс недоступен', 'Selected resource unavailable')
                    : Object.keys(data.errors).length
                      ? t('Неполные данные', 'Incomplete data')
                      : t('Ресурсов пока нет', 'No resources yet')}
                </h2>
                <p className={s.muted}>
                  {all.length
                    ? t('Выберите запись из списка.', 'Select a resource from the list.')
                    : Object.keys(data.errors).length
                      ? t(
                          'Часть данных недоступна. Обновите список.',
                          'Some data is unavailable. Refresh the list.',
                        )
                      : operate && nodes
                        ? t(
                            'Добавьте сервер HAProxy или внешний прокси кнопкой «+» у нужного раздела.',
                            'Use + to add an HAProxy server or external proxy.',
                          )
                        : t('Добавьте внешний прокси кнопкой «+».', 'Use + to add an external proxy.')}
                </p>
                {all.length ? (
                  <Button disabled={busy} onClick={() => choose(all[0])}>
                    {t('Выбрать первый ресурс', 'Select first resource')}
                  </Button>
                ) : allowed('proxy') ? (
                  <Button disabled={busy} variant="outline" onClick={() => edit({ kind: 'proxy' })}>
                    {t('Добавить прокси', 'Add proxy')}
                  </Button>
                ) : null}
              </Card>
            )}
          </div>
          {form && (
            <ResourceForm
              {...{ data, api, item: form, saved }}
              close={() => edit(null)}
              onGroupCreated={(group) => setData((d) => ({ ...d, groups: [...d.groups, group] }))}
            />
          )}
        </div>
      )}
    </div>
  );
}

function Inspector({ data, item, choose, view, onEdit, operate, busy, probe, checking }) {
  const t = useText();
  const kind = item.kind,
    Icon = icons[kind],
    label = resourceTitle(kind, t);
  const instance = item.spec?.instance;
  const proxy = kind === 'proxy';
  const related = connections(item, data.resources);
  const nodes = data.nodes.find((n) => n.id === instance?.node_id);
  const group = data.groups.find((g) => g.id === item.group_id);
  const links = data.usage.filter((l) => l.resource === keyFor(item));
  const listeners = listenersOf(item);
  const subtitle = instance
    ? [nodes?.name, instance.address].filter(Boolean).join(' · ')
    : proxy
      ? (item.proxy_type === 'socks' ? 'SOCKS5' : 'HTTP') + ' · ' + item.address + ' · ' + item.port
      : t('Участников ', 'Members ') +
        membersOf(item).length +
        ' · ' +
        (item.spec?.pool?.balance || 'leastconn');
  return (
    <section className={s.details} aria-label={t('Сведения о ресурсе', 'Resource details')}>
      <header className={s.title}>
        <span className={s.icon}>
          <Icon size={21} aria-hidden />
        </span>
        <div>
          <h2>{item.name}</h2>
          <p>
            {label} · {subtitle}
          </p>
        </div>
        {onEdit && (
          <Button
            disabled={busy}
            size="sm"
            variant="outline"
            leftIcon={<Pencil size={14} />}
            onClick={onEdit}
          >
            {t('Изменить', 'Edit')}
          </Button>
        )}
      </header>
      <div className={s.main}>
        {proxy ? (
          <div>
            <h3>
              {!item.group_id
                ? t('Без группы', 'Ungrouped')
                : group
                  ? t('Группа · ', 'Group · ') + group.name
                  : t('Группа недоступна', 'Group unavailable')}
            </h3>
            <div className={s.measure}>
              <Indicator info={proxyMeasurement(item)} />
              {item.last_checked_at && item.enabled && item.health_status !== 'unknown' && (
                <small>
                  {t('С панели · ', 'From panel · ')}
                  {new Date(item.last_checked_at).toLocaleString(t('ru-RU', 'en-GB'))}
                </small>
              )}
              {operate && item.enabled && (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => probe(item)}>
                  {checking === keyFor(item)
                    ? t('Проверяем…', 'Checking…')
                    : t('Проверить с панели', 'Check from panel')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            {instance && (
              <div>
                <h3>{t('Порты TCP', 'TCP listeners')}</h3>
                <div className={s.ports}>
                  {listeners.map((l) => (
                    <span key={l.id}>
                      {portOf(l)}
                      <small>
                        {l.bind_address || '0.0.0.0'}
                        {l.max_connections > 0 ? t(' · лимит ', ' · limit ') + l.max_connections : ''}
                      </small>
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div>
              <h3>{instance ? t('Пулы HAProxy', 'HAProxy pools') : t('Участники пула', 'Pool members')}</h3>
              {related.length === 0 && (
                <p className={s.muted}>
                  {instance
                    ? t('В пулы HAProxy не входит.', 'Not in an HAProxy pool.')
                    : t('В пуле нет серверов.', 'No servers in this pool.')}
                </p>
              )}
              <div className={s.related}>
                {related.map(({ item: target, port, member }, i) => {
                  const title = target?.name || t('Сервер недоступен', 'Server unavailable');
                  const Target = target ? icons[target.kind] : Server;
                  return (
                    <button type="button" key={i} disabled={!target} onClick={() => choose(target)}>
                      <Target size={16} aria-hidden />
                      <span>{title}</span>
                      <small>
                        {!port ? t('Порт недоступен', 'Port unavailable') : 'TCP ' + port}
                        {member.backup ? t(' · резерв', ' · backup') : ''}
                      </small>
                      <ArrowUpRight size={15} aria-hidden />
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
        <div>
          <h3>{t('Связанные Flow', 'Linked flows')}</h3>
          {data.errors.usage ? (
            <p className={s.warn}>{t('Связи не проверены.', 'Links were not checked.')}</p>
          ) : links.length === 0 ? (
            <p className={s.muted}>
              {t('Связей с текущими версиями Flow не найдено.', 'No links to current flows.')}
            </p>
          ) : (
            links.map((link) => {
              const Row = view ? 'a' : 'div';
              return (
                <Row
                  className={s.flow}
                  key={link.flow_id}
                  href={
                    view
                      ? '/new/connection-units/' +
                        encodeURIComponent(link.flow_id) +
                        '?from=resources&resource=' +
                        encodeURIComponent(keyFor(item))
                      : undefined
                  }
                >
                  <span>{link.name}</span>
                  <Indicator info={linkStatus(link)} />
                  {view && <ChevronRight size={16} aria-hidden />}
                </Row>
              );
            })
          )}
          {links.some((l) => l.unverified || l.pending) && (
            <p className={s.muted}>
              {t(
                'Для части связей нет подтверждённого плана. Сверьте результат применения в Flow.',
                'Some links have no confirmed plan. Verify the deployment in Flows.',
              )}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
