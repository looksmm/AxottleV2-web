'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/new/button';
import { Card } from '@/components/new/card';
import { PageHeader } from '@/components/new/feedback';
import { FormField, Input } from '@/components/new/input';
import { request } from '@/lib/api';
import { usePresentation } from '@/lib/presentation';
import { useSession, useText } from '@/lib/state';

import { FlowPools } from './pools';
import { BridgeConnection, BridgeCheck } from './bridge';

import { ConfigHeader } from '@/components/new/workspace/config-header';
import { Archive as ArchiveIcon, FileJson, RefreshCw, Download, Plus } from 'lucide-react';
import { validArchive, type Flow, inspectCanvas, archivedRevision, confirmedImport } from './archive';
import s from './archive.module.css';
export default function Flows() {
  const { project, can, scope } = useSession(),
    t = useText();
  const { state, flow_archives, refresh } = usePresentation();
  const archives = flow_archives === 'enabled';
  const allowed = can('connection_units.view');
  useEffect(() => {
    if (state === 'ready' && allowed && !archives) {
      window.location.replace('/new/connection-units');
    }
  }, [state, allowed, archives]);
  if (state === 'error')
    return (
      <>
        <p role="alert">
          {t('Не удалось проверить доступность архива.', 'Could not check archive availability.')}
        </p>
        <Button onClick={() => void refresh().catch(() => {})}>{t('Повторить', 'Retry')}</Button>
      </>
    );
  if (!allowed) return <p>{t('Нет доступа к Flow', 'Flow access denied')}</p>;
  if (state !== 'ready' || !archives) return <p role="status">{t('Открываем Flow…', 'Opening Flow…')}</p>;
  return project ? (
    <Archive
      key={scope + ':' + can('connection_units.edit') + ':' + can('remnawave.view')}
      project={project.id}
    />
  ) : (
    <PageHeader title={t('Выберите проект', 'Select a project')} />
  );
}

function Archive({ project }: { project: string }) {
  const session = useSession(),
    t = useText();
  const path = 'projects/' + encodeURIComponent(project) + '/flow-archives';
  const [flows, setFlows] = useState<Flow[] | null>(null);
  const [editing, setEditing] = useState<Flow | null>(null);
  const [file, setFile] = useState<File | null>(null),
    [name, setName] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<string | null>(null),
    [error, setError] = useState(''),
    [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true),
    [problem, readError] = useState<'denied' | 'failed' | 'unknown' | ''>('');
  const [versions, setVersions] = useState<Record<string, string>>({});
  const active = useRef<AbortController | null>(null),
    read = useRef<AbortController | null>(null);
  const [revoked, revoke] = useState(false);
  const editable = session.can('connection_units.edit') && !revoked;
  const busy = pending !== null || loading;
  const refresh = useCallback(async () => {
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    setLoading(true);
    try {
      const data = await request<{ flows: Flow[] }>(path, {
        project,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (controller.signal.aborted) return;
      if (!validArchive(data)) throw Error('archive');
      setFlows(data.flows);
      readError('');
    } catch (e) {
      if (controller.signal.aborted) return;
      const denied = [401, 403].includes((e as { status: number })?.status);
      if (denied) {
        setFlows(null);
        revoke(true);
        setEditing(null);
        setName('');
        setFile(null);
        setError('');
        setStatus('');
      }
      readError(denied ? 'denied' : 'failed');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [project, path]);
  useEffect(() => {
    void refresh();
    return () => {
      read.current?.abort();
      active.current?.abort();
      active.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    if (!file && !pending) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [file, pending]);
  function select(flow: Flow | null) {
    setEditing(flow);
    setName(flow?.name ?? '');
    setFile(null);
    setError('');
    setStatus('');
    if (input.current) input.current.value = '';
  }
  function denied() {
    select(null);
    revoke(true);
    void refresh();
  }
  const base = editing && flows?.find((f) => f.id === editing.id);
  const conflict = editing && editing.revision !== base?.revision;
  const canSave = editable && !busy && !problem && !conflict && !!file && !!name.trim();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave || !file || active.current) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setPending('save');
    setError('');
    setStatus('');
    try {
      const invalid = await inspectCanvas(file);
      if (ctrl.signal.aborted) return;
      if (invalid) {
        setError(
          {
            format: t(
              'Нужен JSON с массивами blocks и edges.',
              'Choose a JSON file with blocks and edges arrays.',
            ),
            size: t('Выберите непустой файл до 4 МиБ.', 'Choose a non-empty file up to 4 MiB.'),
            edges: t(
              'У каждой связи должен быть уникальный ID и два существующих блока.',
              'Each edge needs a unique ID and two existing blocks.',
            ),
            blocks: t(
              'Проверьте пустые или повторяющиеся ID блоков.',
              'Check for missing or duplicate block IDs.',
            ),
          }[invalid],
        );
        return;
      }
      const res = await fetch('/api/v1/' + path + '?name=' + encodeURIComponent(name.trim()), {
        method: 'POST',
        credentials: 'same-origin',
        body: file,
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(30000)]),
        headers: {
          'Content-Type': 'application/json',
          'X-Axottle-Project': project,
          'X-Axottle-Base-Revision': String(editing?.revision ?? 0),
        },
      });
      if (ctrl.signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        denied();
        return;
      }
      if (res.status === 409) {
        setError(
          t(
            'Версия изменилась или имя занято. Файл сохранён в форме. Сверьте версии перед повтором.',
            'The version changed or the name is taken. Your file is still selected. Review the versions first.',
          ),
        );
        await refresh();
        return;
      }
      if ([400, 413, 422].includes(res.status)) {
        setError(t('Проверьте название и структуру файла.', 'Check the name and file structure.'));
        return;
      }
      const data = await res.json();
      if (!confirmedImport(res.status, data, editing)) throw Error('unconfirmed');
      if (ctrl.signal.aborted) return;
      select(null);
      setVersions((v) => ({ ...v, [data.id]: String(data.revision) }));
      setStatus(
        (res.status === 201
          ? t('Сохранена версия', 'Saved version')
          : t('Этот файл уже сохранён', 'Already saved')) +
          ' · v' +
          data.revision,
      );
      await refresh();
    } catch {
      if (!ctrl.signal.aborted) readError('unknown');
    } finally {
      if (!ctrl.signal.aborted) {
        active.current = null;
        setPending(null);
      }
    }
  }
  async function download(flow: Flow) {
    if (busy || active.current || !editable) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setError('');
    setStatus('');
    setPending('download/' + flow.id);
    try {
      const revision = archivedRevision(flow, versions[flow.id]);
      const res = await fetch('/api/v1/' + path + '/' + encodeURIComponent(flow.id) + '/' + revision, {
        credentials: 'same-origin',
        headers: { 'X-Axottle-Project': project },
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(30000)]),
      });
      if (ctrl.signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        denied();
        return;
      }
      if (!res.ok) throw Error('download');
      const blob = await res.blob();
      if (await inspectCanvas(blob)) throw Error('format');
      if (ctrl.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = flow.name.replace(/[^\p{L}\p{N}_. -]/gu, '_') + '-v' + revision + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!ctrl.signal.aborted)
        setError(
          t(
            'Не удалось скачать схему. Проверьте выбранную версию.',
            'Unable to download the diagram. Check the selected version.',
          ),
        );
    } finally {
      if (!ctrl.signal.aborted) {
        active.current = null;
        setPending(null);
      }
    }
  }
  return (
    <div className={s.root} data-flow-archive="">
      <ConfigHeader active="archive" counts={{ archive: flows?.length }}>
        <Button
          disabled={busy}
          onClick={() => void refresh()}
          variant="outline"
          leftIcon={<RefreshCw size={16} />}
        >
          {t('Обновить архив', 'Refresh archive')}
        </Button>
      </ConfigHeader>
      {problem && (
        <div role="alert" className={s.feedback}>
          <p>
            {problem === 'denied'
              ? t('Нет доступа к архиву.', 'Archive access denied.')
              : problem === 'unknown'
                ? t(
                    'Результат не подтверждён. Обновите архив и проверьте версии перед повтором.',
                    'Save not confirmed. Refresh the archive and check the versions before retrying.',
                  )
                : flows
                  ? t(
                      'Не удалось обновить архив. Отображается предыдущий список.',
                      'Refresh failed. Showing the previous list.',
                    )
                  : t('Не удалось открыть архив.', 'Could not load the archive.')}
          </p>
          <Button variant="outline" disabled={busy} onClick={() => void refresh()}>
            {problem === 'unknown' ? t('Сверить версии', 'Check versions') : t('Повторить', 'Retry')}
          </Button>
        </div>
      )}
      {revoked && problem !== 'denied' && (
        <p role="alert">{t('Нет прав на изменение и скачивание.', 'Edit and download access denied.')}</p>
      )}
      {status && (
        <p className={s.feedback} role="status">
          {status}
        </p>
      )}
      {loading && !flows && <p role="status">{t('Загрузка…', 'Loading…')}</p>}
      {flows && (
        <>
          {editable && (
            <Card className={s.upload}>
              <form onSubmit={save}>
                <div className={s.header}>
                  <span>
                    <FileJson aria-hidden size={21} />
                  </span>
                  <div>
                    <h2>
                      {editing
                        ? t('Новая версия', 'New version') + ' · ' + editing.name
                        : t('Импорт схемы', 'Import diagram')}
                    </h2>
                    <p>
                      {t('JSON с блоками и связями · до 4 МиБ', 'JSON with blocks and edges · up to 4 MiB')}
                      {editing ? ' · ' + t('на основе ', 'based on ') + 'v' + editing.revision : ''}
                    </p>
                  </div>
                </div>
                <div className={s.fields}>
                  <FormField label={t('Название Flow', 'Flow name')} htmlFor="flow-name">
                    <Input
                      id="flow-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      readOnly={!!editing}
                      maxLength={120}
                      required
                      disabled={!!pending}
                    />
                  </FormField>
                  <FormField label={t('JSON холста', 'Canvas JSON')} htmlFor="flow-file">
                    <div className={s.picker} data-flow-picker="">
                      <span aria-hidden="true">
                        {file ? t('Заменить файл', 'Change file') : t('Выбрать файл', 'Choose file')}
                      </span>
                      <span aria-live="polite">{file?.name ?? t('Файл не выбран', 'No file selected')}</span>
                      <input
                        ref={input}
                        id="flow-file"
                        type="file"
                        accept=".json,application/json"
                        disabled={!!pending}
                        onChange={(e) => {
                          const next = e.target.files?.[0] ?? null;
                          setFile(next);
                          setError('');
                          setStatus('');
                          if (next && !name.trim()) setName(next.name.replace(/\.json$/i, '').slice(0, 120));
                        }}
                        required
                      />
                    </div>
                  </FormField>
                </div>
                {error && <p role="alert">{error}</p>}
                {conflict && base && (
                  <div className={s.feedback}>
                    <p>
                      {t('Доступна более новая версия', 'A newer version is available')} · v{base.revision}
                    </p>
                    <Button
                      type="button"
                      disabled={busy}
                      variant="outline"
                      onClick={() => {
                        setEditing(base);
                        setError('');
                      }}
                    >
                      {t('Использовать как основу', 'Use as base')}
                    </Button>
                  </div>
                )}
                <div className={s.actions}>
                  <Button type="submit" loading={pending === 'save'} disabled={!canSave}>
                    {editing ? t('Сохранить версию', 'Save version') : t('Импортировать', 'Import')}
                  </Button>
                  {(editing || file || name) && (
                    <Button disabled={busy} type="button" variant="outline" onClick={() => select(null)}>
                      {t('Отмена', 'Cancel')}
                    </Button>
                  )}
                </div>
              </form>
            </Card>
          )}
          <div className={s.list}>
            <h2>
              {t('Сохранённые схемы', 'Saved diagrams')} · {flows.length}
            </h2>
            {!flows.length && (
              <div className={s.empty} data-config-empty="archive">
                <ArchiveIcon size={28} />
                <div>
                  <strong>
                    {t('В проекте ещё нет сохранённых Flow', 'No archived flows in this project')}
                  </strong>
                  <p>
                    {editable
                      ? t(
                          'Выберите JSON выше, чтобы сохранить первую версию.',
                          'Choose a JSON file above to save the first version.',
                        )
                      : t('Здесь появятся сохранённые версии схем.', 'Saved versions will appear here.')}
                  </p>
                </div>
              </div>
            )}
            {flows.map((f) => {
              const revision = archivedRevision(f, versions[f.id]);
              return (
                <section key={f.id} data-flow-id={f.id} className={s.entry}>
                  <div className={s.header}>
                    <span>
                      <FileJson size={19} />
                    </span>
                    <div>
                      <h3>{f.name}</h3>
                      <p>
                        {f.restored_active
                          ? t('Импортирована активная v', 'Imported active v') + f.restored_active + ' · '
                          : ''}
                        {t('Последняя версия', 'Latest version')} v{f.revision} ·{' '}
                        <time dateTime={f.saved_at}>
                          {new Date(f.saved_at).toLocaleString(t('ru-RU', 'en-GB'))}
                        </time>
                      </p>
                      <p>
                        {t('Блоки', 'Blocks')} {f.blocks} · {t('Связи', 'Edges')} {f.edges}
                      </p>
                    </div>
                  </div>
                  {editable && (
                    <div className={s.actions}>
                      <label>
                        {t('Версия', 'Version')}{' '}
                        <select
                          disabled={busy}
                          value={revision}
                          onChange={(e) => {
                            const version = e.target.value;
                            setVersions((v) => ({ ...v, [f.id]: version }));
                          }}
                        >
                          {f.revisions.map((rev) => (
                            <option key={rev} value={rev}>
                              v{rev}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button
                        variant="outline"
                        loading={pending === 'download/' + f.id}
                        disabled={busy}
                        leftIcon={<Download size={16} />}
                        onClick={() => void download(f)}
                      >
                        {t('Скачать JSON', 'Download JSON')}
                      </Button>
                      <Button
                        variant="subtle"
                        disabled={busy || !!problem}
                        leftIcon={<Plus size={16} />}
                        onClick={() => {
                          if (
                            (file || name.trim()) &&
                            !confirm(
                              t('Заменить текущий черновик импорта?', 'Replace the current import draft?'),
                            )
                          )
                            return;
                          select(f);
                          input.current?.focus();
                        }}
                      >
                        {t('Новая версия', 'New version')}
                      </Button>
                    </div>
                  )}
                  {f.bridge_host && session.can('remnawave.view') && (
                    <FlowPools
                      key={'p-' + f.revision + '-' + revision + '-' + f.bridge_host}
                      project={project}
                      path={path + '/' + encodeURIComponent(f.id) + '/' + revision + '/pool-members'}
                      editable={editable && revision === f.revision}
                      onSaved={async (revision) => {
                        setVersions((v) => ({ ...v, [f.id]: String(revision) }));
                        setStatus(t('Черновик сохранён', 'Draft saved') + ' · v' + revision);
                        await refresh();
                      }}
                    />
                  )}
                  {session.can('remnawave.view') && (
                    <BridgeCheck
                      key={f.revision + '-' + revision}
                      project={project}
                      flow={f.id}
                      revision={revision}
                      host={f.bridge_host}
                      refresh={refresh}
                    />
                  )}
                </section>
              );
            })}
          </div>
          {session.can('remnawave.view') && <BridgeConnection project={project} />}
        </>
      )}
    </div>
  );
}
