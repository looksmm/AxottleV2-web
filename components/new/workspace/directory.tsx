'use client';
import * as React from 'react';
import { useState } from 'react';
import { Select } from '../select';
import { Plus, Trash2 } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { useResource, useSession, useText } from '@/lib/state';
import { usePresentation } from '@/lib/presentation';
import { request } from '@/lib/api';
import { Button } from '../button';
import { FormField, Input } from '../input';
import { Dialog } from '../dialog';
import { ErrorState } from '../state';
import { PageHeader } from '../feedback';
import { createListActions } from '../flow-studio/list-actions';
import { NginxLogs, type NginxInstaller } from '../flow-studio/nginx-logs';
import { ConfigBoard } from './config-board';

const kinds = {
  flows: {
    title: 'Flow',
    action: 'Создать Flow',
    path: 'connection-units',
    read: 'connection_units.view',
    write: 'connection_units.edit',
  },
  pools: {
    title: 'Внутренние точки',
    action: 'Создать пул',
    path: 'node-groups',
    read: 'connection_units.view',
    write: 'connection_units.edit',
  },
};
type Kind = keyof typeof kinds;
type Item = {
  id: string;
  name: string;
  status: string;
  project_id: string;
  updated_at: string;
  description?: string;
  active_version_id?: string;
  revision?: string;
  member_count?: number;
  eligible_count?: number;
  flow_usage_count?: number;
  balancer_usage_count?: number;
  node_count?: number;
  ip?: string;
  domain?: string;
  agent_status?: string;
};
type Plan = {
  nginx_log_installers?: NginxInstaller[];
  status: string;
  issues?: { code: string; message?: string; severity?: string }[];
};

export function Directory({ kind, overview = false }: { kind: Kind; overview?: boolean }) {
  const { project, can, scope } = useSession();
  const t = useText();
  const { workspace_tools } = usePresentation();
  if (workspace_tools !== 'enabled' || !can(kinds[kind].read))
    return <ErrorState message={t('Раздел недоступен.', 'Section unavailable.')} />;
  if (!project) return <PageHeader title={t('Выберите проект', 'Select a project')} />;
  return (
    <DirectoryPage
      key={scope + (overview ? 'overview' : kind)}
      kind={kind}
      overview={overview}
      project={project.id}
    />
  );
}

function DirectoryPage({ kind, project, overview }: { kind: Kind; project: string; overview: boolean }) {
  const { can } = useSession();
  const { path, write } = kinds[kind];
  const t = useText();
  const action = t(kinds[kind].action, kind === 'flows' ? 'Create flow' : 'Create pool');
  const active = React.useRef(false);
  const listing = useResource<{ items: Item[] }>(kind === 'flows' ? path : path + '?view=directory');
  const { refresh } = listing;
  const [edit, select] = useState<Partial<Item> | null>(null);
  const [busy, lock] = useState(false),
    [problem, fail] = useState(''),
    [note, report] = useState('');
  const [mode, setMode] = useState('balanced');
  const [saved, markSaved] = useState(0);
  const [plan, show] = useState<(Plan & { name: string }) | null>(null);
  const pool = kind === 'pools',
    flow = kind === 'flows';
  const Actions = React.useMemo(() => {
    const send = (url: string, method: string, body?: unknown) =>
      request(url.replace(/^\/api\/v1\//, ''), { project, method, body });
    return createListActions({
      React,
      Button,
      Modal: Dialog,
      Field: FormField,
      Input,
      Trash: Trash2,
      useRights: useSession,
      useLanguage: useI18n,
      api: {
        get: (u: string) => send(u, 'GET'),
        patch: (u: string, b: unknown) => send(u, 'PATCH', b),
        delete: (u: string) => send(u, 'DELETE'),
      },
    });
  }, [project]);
  function begin(item: Partial<Item>) {
    fail('');
    report('');
    if (!item.id) setMode('balanced');
    select(item);
  }
  async function run(task: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    lock(true);
    fail('');
    report('');
    try {
      await task();
    } catch (e) {
      fail(
        e instanceof Error && e.name === 'TimeoutError'
          ? t(
              'Нет подтверждения операции. Сначала обновите список.',
              'Operation not confirmed. Refresh the list first.',
            )
          : e instanceof Error
            ? e.message
            : t('Не удалось выполнить операцию.', 'Operation failed.'),
      );
    } finally {
      active.current = false;
      lock(false);
    }
  }
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!edit || !can(write)) return;
    const fd = new FormData(e.currentTarget);
    const field = (key: string) => String(fd.get(key) || '').trim();
    const name = field('name');
    if (!name) {
      fail(t('Укажите название.', 'Enter a name.'));
      return;
    }
    const body = pool
      ? { name, type: 'transit_pool' }
      : edit.id
        ? { name, description: field('description'), expected_updated_at: edit.updated_at }
        : { name, description: field('description'), mode: field('mode') || 'balanced' };
    await run(async () => {
      await request(path + (edit.id ? '/' + encodeURIComponent(edit.id) : ''), {
        method: edit.id ? 'PATCH' : 'POST',
        body,
        project,
        signal: AbortSignal.timeout(20000),
      });
      markSaved((n) => n + 1);
      report(t('Сохранено.', 'Saved.'));
      select(null);
      refresh();
    });
  }
  async function verify(item: Item) {
    await run(async () => {
      const result = await request<Plan>(path + '/' + encodeURIComponent(item.id) + '/compile', {
        project,
        method: 'POST',
        body: {},
        signal: AbortSignal.timeout(30000),
      });
      show({ ...result, name: item.name });
      refresh();
    });
  }
  return (
    <>
      <ConfigBoard
        project={project}
        tab={overview ? 'overview' : kind}
        listing={listing}
        saved={saved}
        create={
          can(write) &&
          !overview && (
            <Button disabled={busy} leftIcon={<Plus size={16} />} onClick={() => begin({})}>
              {action}
            </Button>
          )
        }
        feedback={
          <>
            {problem && !edit && <p role="alert">{problem}</p>}
            {note && <p role="status">{note}</p>}
          </>
        }
        actions={(item: Item) => (
          <>
            {flow && can(write) && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => begin(item)}>
                {t('Изменить', 'Edit')}
              </Button>
            )}
            {flow && can('connection_units.apply') && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => verify(item)}>
                {t('Проверить план', 'Check plan')}
              </Button>
            )}
            <Actions item={item} refresh={refresh} point={pool} />
          </>
        )}
      />
      {edit && can(write) && (
        <Dialog
          open
          title={edit.id ? t('Изменить', 'Edit') : action}
          onClose={() => {
            if (!busy) {
              select(null);
              fail('');
            }
          }}
        >
          <form onSubmit={save}>
            <fieldset disabled={busy} className="grid gap-4 min-w-0">
              {flow && !edit.id && (
                <FormField label={t('Входные ноды', 'Entry nodes')}>
                  <input type="hidden" name="mode" value={mode} />
                  <Select
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'balanced', label: t('Несколько входов', 'Multiple entries') },
                      { value: 'standalone', label: t('Один вход', 'Single entry') },
                    ]}
                  />
                </FormField>
              )}
              <FormField required label={t('Название', 'Name')}>
                <Input
                  name="name"
                  aria-label={t('Название', 'Name')}
                  required
                  defaultValue={edit.name}
                  maxLength={120}
                />
              </FormField>
              {flow && (
                <FormField label={t('Описание', 'Description')}>
                  <Input name="description" defaultValue={edit.description} />
                </FormField>
              )}
              {problem && <p role="alert">{problem}</p>}
              <div className="flex flex-wrap gap-3">
                <Button type="submit" loading={busy} disabled={busy}>
                  {t('Сохранить', 'Save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    fail('');
                    select(null);
                  }}
                >
                  {t('Отмена', 'Cancel')}
                </Button>
              </div>
            </fieldset>
          </form>
        </Dialog>
      )}
      {plan && can('connection_units.apply') && (
        <Dialog open title={t('План · ', 'Plan · ') + plan.name} onClose={() => show(null)}>
          <p>
            {plan.status === 'compiled'
              ? t('План собран', 'Plan compiled')
              : t('План требует проверки', 'Review the plan')}
            . {t('Конфигурация не применялась.', 'Configuration has not been applied.')}
          </p>
          <NginxLogs files={plan.nginx_log_installers} />
          <ul className="space-y-2">
            {plan.issues?.map((i, n) => (
              <li className="break-words" key={n}>
                {i.message || i.code}
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </>
  );
}
