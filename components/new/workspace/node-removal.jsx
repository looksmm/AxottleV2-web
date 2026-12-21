'use client';
import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { request } from '@/lib/api';
import s from './nodes.module.css';
import { removalBody, removalPreview, unavailable } from './node-workspace.mjs';
import { useSession, useText } from '@/lib/state';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { Input } from '../input';

export function NodeRemoval({ id, project, compact = false, disabled = false, refresh }) {
  const { can, project: current } = useSession(),
    t = useText();
  const label = t('Удалить ноду', 'Remove node');
  const [open, setOpen] = useState(false);
  if (current?.id !== project || !can('nodes.view') || !can('nodes.delete') || !project || !id)
    return null;
  return (
    <>
      <Button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        variant="outline"
        data-node-delete=""
        size={compact ? 'icon' : 'sm'}
        onClick={() => setOpen(true)}
      >
        <Trash2 size={16} aria-hidden />
        {!compact && label}
      </Button>
      {open && (
        <RemovalDialog
          key={project + '/' + id}
          id={id}
          project={project}
          close={(reload = false) => {
            setOpen(false);
            if (reload) refresh?.();
          }}
        />
      )}
    </>
  );
}

function RemovalDialog({ id, project, close }) {
  const { can } = useSession(),
    t = useText(),
    pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  const path = 'nodes/' + encodeURIComponent(id);
  const [attempt, retry] = useState(0);
  const [preview, show] = useState(null);
  const [choice, choose] = useState('');
  const [input, type] = useState('');
  const [busy, saving] = useState(false);
  const [problem, fail] = useState(null);
  const error = problem && unavailable(problem, t);
  useEffect(() => {
    const controller = new AbortController();
    request(path + '/removal', {
      project,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (!removalPreview(data, id)) throw Error();
        show(data);
        choose(data.remote_id ? '' : 'local');
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail({ status: e?.status });
      });
    return () => controller.abort();
  }, [id, project, path, attempt]);

  const remote = choice === 'both';
  const body = removalBody(preview, choice, input, can);
  const allowed = !!body && !busy && !error;
  async function remove() {
    if (!allowed || pending.current) return;
    const c = new AbortController();
    pending.current = c;
    saving(true);
    try {
      const result = await request(path + (remote ? '?remnawave=true' : '?remnawave=false'), {
        method: 'DELETE',
        project,
        body,
        signal: AbortSignal.any([c.signal, AbortSignal.timeout(25000)]),
      });
      if (c.signal.aborted) return;
      if (result?.ok !== true || result.id !== id || result.remnawave_deleted !== remote)
        throw new Error('Проверьте состояние ноды в списке.');
      window.location.replace('/new/nodes?from=node');
    } catch (e) {
      if (c.signal.aborted) return;
      pending.current = null;
      saving(false);
      fail({ status: e?.status });
    }
  }
  function refresh() {
    show(null);
    choose('');
    type('');
    fail(null);
    retry((i) => i + 1);
  }
  function option(value, title, description, disabled = false) {
    return (
      <label className={s.removeOption}>
        <input
          type="radio"
          name="removal-scope"
          disabled={busy || disabled}
          className="mt-1"
          checked={choice === value}
          onChange={() => {
            choose(value);
            type('');
          }}
        />
        <span>
          <strong>{title}</strong>
          <span className="block text-[var(--axo-text-muted)]">{description}</span>
        </span>
      </label>
    );
  }
  return (
    <Dialog
      open
      size="sm"
      title={t('Удаление ноды', 'Remove node')}
      onClose={() => !busy && close(!!error)}
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={() => close(!!error)}>
            {t('Отмена', 'Cancel')}
          </Button>
          {error || preview?.blockers.length > 0 ? (
            <Button type="button" onClick={refresh}>
              {t('Проверить снова', 'Check again')}
            </Button>
          ) : (
            <Button type="button" variant="danger" loading={busy} disabled={!allowed} onClick={remove}>
              {remote
                ? t('Удалить из обеих панелей', 'Remove from both panels')
                : t('Удалить карточку', 'Remove node record')}
            </Button>
          )}
        </>
      }
    >
      <div className={s.removal} data-node-removal="">
        {error ? (
          <p role="alert">{error}</p>
        ) : !preview ? (
          <p role="status">{t('Проверяем связи ноды…', 'Checking dependencies…')}</p>
        ) : (
          <>
            <div>
              <strong>{preview.name}</strong>
              <p className="text-[var(--axo-text-muted)]">
                {[...new Set([preview.address, preview.domain].filter(Boolean))].join(' · ')}
              </p>
              {preview.remote_name && (
                <p>
                  Remnawave · {preview.remote_name} · {preview.remote_address}
                </p>
              )}
            </div>
            {preview.blockers.length ? (
              preview.blockers.map((message) => (
                <p role="alert" key={message}>
                  {t(
                    message,
                    {
                      'Сначала уберите ноду из связанных Flow и их черновиков.':
                        'Remove this node from linked flows and drafts first.',
                      'Сначала уберите ноду из пулов.': 'Remove this node from pools first.',
                      'Сначала отключите связанные TCP-ретрансляторы.':
                        'Disconnect linked TCP relays first.',
                      'Дождитесь завершения установки или задачи агента.':
                        'Wait for installation or agent tasks to finish.',
                      'Сначала перенесите бота франшизы на другую ноду.':
                        'Move the franchise bot to another node first.',
                      'Перенесите связанный HAProxy или страницу подписки.':
                        'Move the linked HAProxy or subscription page first.',
                    }[message] || message,
                  )}
                </p>
              ))
            ) : (
              <>
                {preview.remote_id ? (
                  <>
                    {option(
                      'both',
                      t('Из AxottleV2 и Remnawave', 'From AxottleV2 and Remnawave'),
                      !can('remnawave.manage')
                        ? t(
                            'Нет прав на управление Remnawave',
                            'Remnawave management permission required',
                          )
                        : (preview.remote_blocker &&
                            t(preview.remote_blocker, 'Check the node and connection in Remnawave.')) ||
                            t(
                              'Удалится отключённая нода и её карточка. Повторная регистрация создаст новый UUID.',
                              'The disabled node and its record will be removed. Re-registration creates a new UUID.',
                            ),
                      !!preview.remote_blocker || !can('remnawave.manage'),
                    )}
                    {option(
                      'local',
                      t('Только из AxottleV2', 'AxottleV2 only'),
                      t(
                        'Запись в Remnawave может по-прежнему занимать имя или адрес.',
                        'The Remnawave entry may still occupy this name or address.',
                      ),
                    )}
                  </>
                ) : (
                  <p>
                    {t(
                      'Удалится только карточка AxottleV2. Связи с Remnawave нет.',
                      'Only the AxottleV2 record will be removed. There is no Remnawave link.',
                    )}
                  </p>
                )}
                {preview.profile_hosts > 0 && (
                  <p>
                    {t('Связанные хосты · ', 'Linked hosts · ')}
                    {preview.profile_hosts}.{' '}
                    {t(
                      'Профиль и хосты сохранятся. На новую ноду они автоматически не перенесутся.',
                      'The profile and hosts will be kept. They will not migrate to another node automatically.',
                    )}
                  </p>
                )}
                <p className="text-[var(--axo-text-muted)]">
                  {t(
                    'Файлы и службы на сервере останутся.',
                    'Server files and services will remain in place.',
                  )}
                  {preview.agent &&
                    t(' Агент потеряет доступ к панели.', ' The agent will lose access to this panel.')}
                </p>
                {choice && (
                  <label className="block">
                    {t('Для подтверждения введите', 'Type to confirm')} <strong>{preview.name}</strong>
                    <Input
                      className="mt-2"
                      aria-label={t('Название ноды для подтверждения', 'Node name to confirm')}
                      autoComplete="off"
                      disabled={busy}
                      value={input}
                      onChange={(e) => type(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
