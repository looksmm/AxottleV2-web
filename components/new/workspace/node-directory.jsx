'use client';
import { useEffect, useRef, useState, useCallback } from 'react';
import { CloudDownload, Plus } from 'lucide-react';
import { useSession, useText } from '@/lib/state';
import { request, readResource } from '@/lib/api';
import { Installation, useInstallation } from '../operations/install';
import { FleetPanel } from './embedded';
import { clockSample, useNodeClock } from './node-clock.mjs';
import { NodeBoard } from './node-board';
import { NodeSSHAccess } from './node-ssh.jsx';
import { NodeCountry } from './node-country';
import { Dialog } from '../dialog';
import { Input, FormField } from '../input';
import { Button } from '../button';
import { ErrorState } from '../state';
import { PanelEditor } from '../editor-host';
import { newNode, readDirectory, validNode, unavailable } from './node-workspace.mjs';
import s from './nodes.module.css';

export function NodesDirectory() {
  const { project, scope, can } = useSession(),
    t = useText();
  if (!project || !can('nodes.view'))
    return (
      <ErrorState
        message={
          !project
            ? t('Выберите проект', 'Select a project')
            : t('Нет доступа к нодам проекта.', 'No access to project nodes.')
        }
      />
    );
  return <NodeDirectory project={project.id} key={scope} />;
}
const blank = { name: '', ip: '', domain: '', country: '' };
function NodeDirectory({ project }) {
  const { can } = useSession(),
    t = useText();
  const installation = useInstallation(project);
  const [state, set] = useState({ loading: true }),
    [revision, bump] = useState(0);
  const [draft, edit] = useState(null),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [note, report] = useState(''),
    [saved, mark] = useState(0),
    [uncertain, check] = useState(false);
  const pending = useRef(null);
  const retrying = useRef(false);
  const [now, observe] = useNodeClock();
  const refresh = useCallback(() => {
    // Disarm the board's visibility listener before the next read starts.
    set((old) => ({ ...old, loading: true, error: null }));
    bump((n) => n + 1);
  }, []);
  const retry = useCallback(() => {
    // Merge repeated retries without suppressing a refresh after a successful mutation.
    if (retrying.current) return;
    retrying.current = true;
    refresh();
  }, [refresh]);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', read);
      const start = clockSample();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
      try {
        const raw = await readResource('nodes?view=directory', { project, signal });
        signal.throwIfAborted();
        const data = readDirectory(raw, project);
        observe(data.items[0]?.directory?.as_of, start);
        set({ data, loading: false });
      } catch (e) {
        if (controller.signal.aborted) return;
        const denied = [401, 403].includes(e.status);
        // A temporary retry failure cannot restore actions after an explicit denial.
        set((previous) => ({ loading: false, error: e, denied: denied || !!previous.denied }));
        if (denied) {
          edit(null);
          report('');
          pending.current?.abort();
          lock(false);
        }
      } finally {
        if (!controller.signal.aborted) retrying.current = false;
      }
    }
    if (document.hidden) document.addEventListener('visibilitychange', read);
    else void read();
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', read);
    };
  }, [project, revision, observe]);
  const dirty = !!draft && Object.values(draft).some(Boolean);
  const field = (name) => ({
    name,
    value: draft[name],
    onChange: (e) => edit({ ...draft, [name]: e.target.value }),
  });
  function close() {
    if (busy || (!uncertain && dirty && !confirm(t('Закрыть без сохранения?', 'Discard the new node?'))))
      return;
    if (uncertain) refresh();
    edit(null);
  }
  async function save(e) {
    e.preventDefault();
    if (!draft || pending.current || uncertain || !can('nodes.create')) return;
    const { body, error } = newNode(draft, t);
    if (error) return fail(error);
    const c = new AbortController();
    pending.current = c;
    lock(true);
    fail('');
    try {
      const created = await request('nodes', {
        method: 'POST',
        project,
        body,
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(30000)]),
      });
      if (c.signal.aborted) return;
      if (!validNode(created, project) || created.name !== body.name || created.ip !== body.ip) throw Error();
      edit(null);
      mark((n) => n + 1);
      report(
        t(
          'Карточка создана. Установка агента не запускалась.',
          'Node added. Agent installation has not started.',
        ),
      );
      refresh();
    } catch (e) {
      if (c.signal.aborted) return;
      if ([401, 403].includes(e.status)) {
        edit(null);
        refresh();
        report(unavailable(e, t));
        return;
      }
      const lost = !e.status || e.status < 400 || e.status === 408 || e.status >= 500;
      check(lost);
      fail(
        lost
          ? t(
              'Создание не подтверждено. Проверьте список, прежде чем добавлять ноду снова.',
              'Creation unconfirmed. Check the directory before adding this node again.',
            )
          : t(
              'Не удалось создать карточку. Проверьте название и адрес.',
              'Could not create this node. Check its name and address.',
            ),
      );
    } finally {
      pending.current = null;
      lock(false);
    }
  }
  return (
    <PanelEditor tag="axo-node-directory" project={project} hasChanges={dirty} saving={busy}>
      <NodeBoard
        project={project}
        listing={{
          ...state,
          now,
          refresh: state.error ? retry : refresh,
          error: state.error && unavailable(state.error, t),
        }}
        saved={saved}
        busy={busy || !!draft}
        create={
          !state.denied &&
          can('nodes.create') && (
            <Button
              leftIcon={<Plus size={16} />}
              disabled={busy}
              onClick={() => {
                fail('');
                report('');
                check(false);
                edit(blank);
              }}
            >
              {t('Добавить ноду', 'Add node')}
            </Button>
          )
        }
        actions={
          !state.denied && (
            <>
              <Button
                variant="outline"
                leftIcon={<CloudDownload size={16} />}
                onClick={() => location.assign('/new/agent-updates')}
              >
                {t('Обновления агентов', 'Agent updates')}
              </Button>
              <Installation {...installation} />
              <FleetPanel />
              <NodeSSHAccess
                project={project}
                rows={state.error ? [] : state.data?.items}
                disabled={busy || state.loading}
              />
            </>
          )
        }
        feedback={
          note && (
            <p role="status" className={s.feedback}>
              {note}
            </p>
          )
        }
      />
      {draft && can('nodes.create') && (
        <Dialog open size="sm" title={t('Добавить ноду', 'Add node')} onClose={close}>
          <form className={s.nodeForm} onSubmit={save} data-node-create="">
            <p>
              {t(
                'Создайте карточку существующего сервера. Для установки агента выберите «Установить по SSH» в списке нод.',
                'Register an existing server. To install an agent, use “Install via SSH” in the directory.',
              )}
            </p>
            {installation.subscription && !uncertain && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  if (pending.current) return;
                  installation.show({ ...draft, remnawave_attach_mode: 'subscription' });
                  edit(null);
                }}
              >
                {t('Сервер подписок (SUB)', 'Subscription server (SUB)')}
              </Button>
            )}
            <fieldset disabled={busy || uncertain}>
              <FormField required label={t('Название', 'Name')}>
                <Input
                  {...field('name')}
                  aria-label={t('Название', 'Name')}
                  maxLength={120}
                  required
                  placeholder="NL-1"
                />
              </FormField>
              <FormField required label="IP">
                <Input {...field('ip')} aria-label="IP" required placeholder="192.0.2.1" />
              </FormField>
              <FormField label={t('Домен', 'Domain')}>
                <Input
                  {...field('domain')}
                  aria-label={t('Домен', 'Domain')}
                  placeholder="node.example.com"
                />
              </FormField>
              <NodeCountry value={draft.country} onChange={(country) => edit({ ...draft, country })} />
            </fieldset>
            {error && <p role="alert">{error}</p>}
            <div className={s.controls}>
              <Button type="button" disabled={busy} variant="outline" onClick={close}>
                {uncertain ? t('Обновить список', 'Refresh list') : t('Отмена', 'Cancel')}
              </Button>
              {!uncertain && (
                <Button type="submit" disabled={busy} loading={busy}>
                  {t('Сохранить', 'Save')}
                </Button>
              )}
            </div>
          </form>
        </Dialog>
      )}
    </PanelEditor>
  );
}
