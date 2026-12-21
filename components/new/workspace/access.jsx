'use client';
import { useEffect, useState } from 'react';
import { Archive, History, KeyRound, Link2, Plus } from 'lucide-react';
import { useText, useSession } from '@/lib/state';
import { usePresentation } from '@/lib/presentation';
import { SectionIntro, Facts } from '../section-intro';
import { Button } from '../button';
import { FormField as Field, Input } from '../input';
import { Dialog } from '../dialog';
import { useOperation, Refresh, Feedback, Heading, Stats } from './infrastructure';
import { check, archiveIssue, date, size, decodeList } from './infra-model.mjs';
import s from './infrastructure.module.css';

export function ProjectKeys() {
  return <Access keysOnly />;
}
export function ArchivePanel() {
  return <Access />;
}
function Access({ keysOnly = false }) {
  const { scope, project, can } = useSession(),
    t = useText();
  const enabled = usePresentation().workspace_tools === 'enabled';
  if (!enabled || (keysOnly && (!project?.id || !can('nodes.view') || !can('connection_units.view'))))
    return (
      <p role="status" className={s.hint}>
        {t('Выберите проект и проверьте права доступа.', 'Select a project and check your permissions.')}
      </p>
    );
  return <Workspace key={scope} keysOnly={keysOnly} project={project} />;
}
function Copy({ value, label }) {
  const t = useText(),
    [status, set] = useState('');
  useEffect(() => {
    if (status) {
      const id = setTimeout(() => set(''), 3000);
      return () => clearTimeout(id);
    }
  }, [status]);
  return (
    <Button
      type="button"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          set(t('Скопировано', 'Copied'));
        } catch {
          set(t('Скопируйте вручную', 'Copy manually'));
        }
      }}
    >
      {status || label}
    </Button>
  );
}
function Workspace({ keysOnly, project }) {
  const t = useText(),
    [modal, open] = useState(null),
    [secret, reveal] = useState(null);
  const kind = keysOnly ? 'keys' : 'archives',
    path = 'workspace/' + kind;
  const op = useOperation(
    keysOnly ? project.id : '',
    async (send) => {
      const data = await send(path);
      return {
        rows: decodeList(kind, data),
        create: keysOnly || data.can_create === true,
        restore: data.can_restore === true,
        createIssue: data.create_issue,
        restoreIssue: data.restore_issue,
      };
    },
    (status) => {
      open(null);
      if ([401, 403].includes(status)) reveal(null);
    },
  );
  const { data, busy } = op;
  const begin = (action, row) => {
    op.reset();
    open({ action, row });
  };
  const create = keysOnly ? t('Создать ключ', 'Create key') : t('Создать копию', 'Create backup');
  const revoke = t('Отозвать ключ', 'Revoke key'),
    restore = t('Восстановить копию', 'Restore a copy');
  const { action, row } = modal || {};
  const endpoint = typeof location === 'undefined' ? '' : location.origin + '/api/v1/workspace/mcp';
  const close = () => {
    if (!busy) {
      open(null);
      op.reset();
    }
  };
  function submit(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const input = { password: form.get('password'), totp_code: form.get('totp_code')?.trim() };
    if (action === 'create' && keysOnly) {
      const label = form.get('label').trim();
      if (!label) {
        op.fail(t('Укажите название ключа.', 'Enter a key name.'));
        return;
      }
      Object.assign(input, { label, days: Number(form.get('days')) });
    }
    op.run(action, async (send) => {
      const id = row && encodeURIComponent(row.id);
      if (action === 'revoke') {
        const result = await send(path + '/' + id, undefined, 'DELETE');
        check(result.revoked === true);
        open(null);
        return t('Ключ отозван.', 'Key revoked.');
      }
      if (action === 'restore') {
        const result = await send(path + '/' + id + '/restore', { ...input, confirm: row.id });
        check(result.database);
        open(null);
        return t('Создана отдельная база ', 'Created a separate database ') + result.database;
      }
      const result = await send(path, input);
      check(result.id);
      if (keysOnly) {
        check(result.token && result.expires_at);
        reveal(result);
      }
      open(null);
      return keysOnly ? t('Ключ создан.', 'Key created.') : t('Резервная копия создана.', 'Backup created.');
    });
  }
  return (
    <div className={s.stack} data-engine-screen={keysOnly ? 'mcp' : 'backups'}>
      <SectionIntro
        art={keysOnly ? 'key' : 'box'}
        title={keysOnly ? t('Доступ MCP', 'MCP access') : t('Резервные копии', 'Backups')}
        description={
          keysOnly
            ? t(
                'Клиент может читать названия, идентификаторы и состояние нод и Flow выбранного проекта.',
                'Clients can read names, IDs and status of nodes and flows in the selected project.',
              )
            : t(
                'Зашифрованные архивы PostgreSQL для всей панели. Храните ключ установки отдельно от копий.',
                'Encrypted PostgreSQL archives for the whole panel. Store the installation key separately.',
              )
        }
        actions={
          <>
            <Refresh op={op} />
            {data?.create && (
              <Button leftIcon={<Plus size={16} />} disabled={!!busy} onClick={() => begin('create')}>
                {create}
              </Button>
            )}
          </>
        }
        footer={
          data && (
            <Facts
              items={
                keysOnly
                  ? [
                      [t('Проект', 'Project'), project.name],
                      [t('Доступ', 'Access'), t('Только чтение', 'Read only')],
                      [t('Активные ключи', 'Active keys'), data.rows.length],
                    ]
                  : [
                      [t('В списке', 'Listed'), data.rows.length],
                      [t('Последний архив', 'Last archive'), date(t, data.rows[0]?.created_at)],
                      [t('Размер архива', 'Archive size'), size(t, data.rows[0]?.size_bytes)],
                    ]
              }
            />
          )
        }
      />
      {!modal && <Feedback op={op} />}
      {secret && (
        <Dialog open title={t('Сохраните ключ MCP', 'Save your MCP key')} onClose={() => reveal(null)}>
          <div className={s.form} data-key-once>
            <p>
              {t(
                'Скопируйте ключ в клиент. После закрытия окна его нельзя будет посмотреть снова.',
                'Copy the key into your client. It cannot be viewed again after closing.',
              )}
            </p>
            <div className={s.details}>
              <code>{secret.token}</code>
            </div>
            <div className={s.actions}>
              <Copy value={secret.token} label={t('Скопировать ключ', 'Copy key')} />
              <Button onClick={() => reveal(null)}>{t('Скрыть', 'Hide')}</Button>
            </div>
          </div>
        </Dialog>
      )}
      {keysOnly && data && (
        <section className={s.card}>
          <Heading icon={Link2}>{t('Подключение клиента', 'Client connection')}</Heading>
          <div className={s.row}>
            <div>
              <strong>Streamable HTTP · Bearer</strong>
              <p>
                <code>{endpoint}</code>
              </p>
            </div>
            <Copy value={endpoint} label={t('Копировать адрес', 'Copy URL')} />
          </div>
        </section>
      )}
      {data && (
        <section className={s.card}>
          <Heading icon={keysOnly ? KeyRound : Archive}>
            {keysOnly ? t('Мои ключи', 'My keys') : t('Архивы панели', 'Panel archives')}
          </Heading>
          {!keysOnly && (!data.create || !data.restore) && (
            <div className={s.list}>
              {[
                [data.create, t('Создание', 'Creation'), data.createIssue],
                [data.restore, t('Восстановление', 'Restore'), data.restoreIssue],
              ].map(
                ([ready, title, issue]) =>
                  !ready && (
                    <div className={s.hint} key={title}>
                      <strong>{title}</strong> · {archiveIssue(t, issue)}
                    </div>
                  ),
              )}
            </div>
          )}
          {!data.rows.length && (
            <p className={s.hint}>
              {keysOnly
                ? t(
                    'Нет активных ключей. Для каждого клиента можно создать отдельный ключ на срок до 90 дней.',
                    'No active keys. Create a separate key for each client for up to 90 days.',
                  )
                : t(
                    'Здесь появятся дата, размер и результат восстановления каждой копии.',
                    'Each backup will show its date, size and restore result here.',
                  )}
            </p>
          )}
          {data.rows.map((r) => (
            <div key={r.id} className={s.row} data-record-id={r.id}>
              {keysOnly ? (
                <>
                  <div>
                    <strong>{r.label}</strong>
                    <p className={s.muted}>
                      {t('Действует до ', 'Valid until ')}
                      {date(t, r.expires_at)}
                    </p>
                  </div>
                  <span className={s.muted}>
                    {r.last_used_at
                      ? t('Последний запрос · ', 'Last request · ') + date(t, r.last_used_at)
                      : t('Ещё не использован', 'Unused')}
                  </span>
                  <Button disabled={!!busy} variant="outline" onClick={() => begin('revoke', r)}>
                    {revoke}
                  </Button>
                </>
              ) : (
                <>
                  <div>
                    <strong>{date(t, r.created_at)}</strong>
                    <p className={s.muted}>
                      {size(t, r.size_bytes)} · {r.id}
                    </p>
                    {r.restored_db && (
                      <p>
                        {t('Копия базы', 'Database copy')} · {r.restored_db} · {date(t, r.restored_at)}
                      </p>
                    )}
                  </div>
                  {data.restore && (
                    <Button disabled={!!busy} variant="outline" onClick={() => begin('restore', r)}>
                      {restore}
                    </Button>
                  )}
                </>
              )}
            </div>
          ))}
        </section>
      )}
      {!keysOnly && data && <BackupHistory key={data.rows[0]?.id} />}
      {modal && (
        <Dialog
          open
          title={
            {
              create: keysOnly
                ? t('Создать ключ MCP', 'Create an MCP key')
                : t('Создать резервную копию', 'Create a backup'),
              restore,
              revoke,
            }[action]
          }
          onClose={close}
        >
          <form className={s.form} onSubmit={submit} data-access-action={action}>
            {action === 'revoke' ? (
              <p>
                {t('Клиенты с этим ключом потеряют доступ.', 'Clients using this key will lose access.')}{' '}
                <strong>{row.label}</strong>
              </p>
            ) : (
              <>
                {keysOnly ? (
                  <>
                    <Field label={t('Название ключа', 'Key name')}>
                      <Input name="label" required maxLength={80} />
                    </Field>
                    <Field label={t('Срок действия в днях', 'Validity in days')}>
                      <Input name="days" type="number" defaultValue={30} min={1} max={90} required />
                    </Field>
                  </>
                ) : action === 'restore' ? (
                  <>
                    <p>
                      {t(
                        'Архив восстановится в отдельную базу на этом сервере. Рабочая база останется прежней. Проверьте свободное место.',
                        'Restore into a separate database on this server. The live database stays unchanged. Check available disk space.',
                      )}
                    </p>
                    <div className={s.details}>
                      {date(t, row.created_at)} · {size(t, row.size_bytes)}
                      <code>{row.id}</code>
                    </div>
                  </>
                ) : (
                  <p>
                    {t(
                      'В архив попадёт вся база панели, включая другие проекты.',
                      'The archive includes the entire panel database, including other projects.',
                    )}
                  </p>
                )}
                <Field label={t('Пароль аккаунта', 'Account password')}>
                  <Input name="password" autoComplete="current-password" type="password" required />
                </Field>
                <Field label={t('Код 2FA, если включена', '2FA code, if enabled')}>
                  <Input name="totp_code" autoComplete="one-time-code" inputMode="numeric" />
                </Field>
              </>
            )}
            <Feedback op={op} />
            <div className={s.actions}>
              <Button type="submit" variant={action === 'revoke' ? 'danger' : 'primary'} loading={!!busy}>
                {t('Подтвердить', 'Confirm')}
              </Button>
              <Button type="button" variant="outline" disabled={!!busy} onClick={close}>
                {t('Отмена', 'Cancel')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </div>
  );
}
function BackupHistory() {
  const t = useText();
  const op = useOperation('', async (send) => {
    const result = await send('engine/backups');
    return { profiles: decodeList('profiles', result), runs: decodeList('runs', result) };
  });
  const { data } = op;
  const names = new Map(data?.profiles.map((p) => [p.id, p.name]));
  const ok = t('Готово', 'Completed'),
    canceled = t('Отменено', 'Canceled');
  const labels = {
    pending: t('В очереди', 'Queued'),
    running: t('В работе', 'Running'),
    success: ok,
    succeeded: ok,
    failed: t('Ошибка', 'Failed'),
    cancelled: canceled,
    canceled,
  };
  return (
    <section className={s.card} data-engine-screen="backup-history">
      <Heading icon={History} action={<Refresh op={op} label={t('Обновить журнал', 'Refresh history')} />}>
        {t('История прежних резервных копий', 'Imported backup history')}
      </Heading>
      <Feedback op={op} />
      {data && (
        <>
          <Stats
            items={[
              [t('Профили', 'Profiles'), data.profiles.length],
              [t('Операции', 'Operations'), data.runs.length],
              [t('Доступ', 'Access'), t('Только чтение', 'Read only')],
            ]}
          />
          {data.profiles.map((p) => (
            <div className={s.row} key={p.id}>
              <div>
                <strong>{p.name}</strong>
                <p className={s.muted}>{p.target_type}</p>
              </div>
              <span className={s.pill}>
                {p.encrypted ? t('С шифрованием', 'Encrypted') : t('Без шифрования', 'Unencrypted')}
              </span>
            </div>
          ))}
          {data.runs.map((r) => (
            <div key={r.id} className={s.row}>
              <div>
                <strong>{names.get(r.profile_id) || t('Профиль удалён', 'Deleted profile')}</strong>
                <p className={s.muted}>
                  {date(t, r.created_at)} · {size(t, r.size_bytes)}
                </p>
              </div>
              <span className={s.pill} data-tone={r.status === 'failed' ? 'bad' : ''}>
                {labels[r.status] || r.status}
              </span>
            </div>
          ))}
        </>
      )}
    </section>
  );
}
