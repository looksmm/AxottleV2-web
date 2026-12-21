'use client';
import { useState } from 'react';
import { Cable, Network, Trash2 } from 'lucide-react';
import { useSession, useText } from '@/lib/state';
import { usePresentation } from '@/lib/presentation';
import { SectionIntro, Facts } from '../section-intro';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { FormField as Field, Input } from '../input';
import { Inspector } from './inspector';
import { connectionSnapshot, connectionDraft, check, date } from './infra-model.mjs';
import { useOperation, Feedback, Refresh, Stats, Heading } from './infrastructure';
import s from './infrastructure.module.css';

export function ProjectConnections() {
  const { scope, project, can } = useSession(),
    t = useText();
  if (usePresentation().workspace_tools !== 'enabled' || !can('remnawave.view') || !project?.id)
    return (
      <p className={s.hint}>
        {t('Выберите проект с доступом к Remnawave.', 'Select a project with Remnawave access.')}
      </p>
    );
  return <Connection key={scope} project={project} />;
}
function Connection({ project }) {
  const t = useText();
  const [mode, open] = useState(''),
    [confirmation, type] = useState('');
  function dismiss() {
    type('');
    open('');
  }
  // Keep a local schedule across inspector refreshes. Its original revision
  // is checked before a save, including after a separate API test.
  const [schedule, keep] = useState(null);
  const op = useOperation(
    project.id,
    async (send) => {
      const snapshot = await connectionSnapshot(project.id, send);
      if (!snapshot.manage || schedule?.id !== snapshot.item?.id) keep(null);
      return snapshot;
    },
    (status) => {
      dismiss();
      if ([401, 403, 404].includes(status)) keep(null);
    },
  );
  const { data, busy } = op;
  const { item, details, manage } = data || {};
  const path = 'remnawave/connections' + (item ? '/' + encodeURIComponent(item.id) : '');
  const connected = item?.status === 'connected',
    failed = item?.status === 'error';
  const state = connected
    ? t('Подключено', 'Connected')
    : failed
      ? t('Ошибка подключения', 'Connection error')
      : t('Ожидает проверки', 'Untested');
  function begin(action) {
    op.reset();
    open(action);
    type('');
  }
  const edit = item ? t('Изменить подключение', 'Edit connection') : t('Подключить панель', 'Connect panel');
  const remove = t('Удалить подключение', 'Remove connection');
  const names = {
    nodes: t('Ноды', 'Nodes'),
    agents: t('Агенты', 'Agents'),
    pages: t('Страницы подписок', 'Subscription pages'),
    flows: t('Действующие Flow', 'Active flows'),
    services: t('Служебные ресурсы', 'Service resources'),
    backups: t('Профили копирования', 'Backup profiles'),
  };
  const perform = (action) =>
    op.run(action, async (send) => {
      const result = await send(path + '/' + action, {});
      check(result.ok === true);
      if (action === 'test') return t('API подтвердил доступ к сквадам.', 'Squad access verified.');
      check(
        result.connection_id === item.id &&
          [result.nodes_count, result.config_profiles_count, result.squads_count].every(Number.isInteger),
      );
      return (
        t('Синхронизация завершена. Ноды, профили и сквады', 'Sync complete. Nodes, profiles and squads') +
        ' · ' +
        [result.nodes_count, result.config_profiles_count, result.squads_count].join(' / ')
      );
    });
  function submit(e) {
    e.preventDefault();
    if (mode === 'remove') {
      if (!details.can_remove || confirmation !== item.name) return;
      op.run('remove', async (send) => {
        const result = await send(
          path + '?revision=' + encodeURIComponent(details.revision),
          undefined,
          'DELETE',
        );
        check(result.id === item.id && result.ok === true);
        dismiss();
        return t('Подключение удалено.', 'Connection removed.');
      });
      return;
    }
    const input = connectionDraft(new FormData(e.currentTarget), item);
    if (!input) {
      op.fail(
        t(
          'Укажите название и адрес. При смене адреса нужен новый токен.',
          'Enter a name and URL. Changing the URL requires a new token.',
        ),
      );
      return;
    }
    op.run('save', async (send) => {
      const saved = await send(path, input, item ? 'PATCH' : 'POST');
      check(saved.id && (!item || saved.id === item.id) && saved.project_id === project.id);
      dismiss();
      return t('Настройки сохранены. Проверьте подключение к API.', 'Settings saved. Test API access.');
    });
  }
  return (
    <div data-engine-screen="connections" className={s.stack}>
      <SectionIntro
        art="network"
        title="Remnawave"
        context={project.name}
        description={t(
          'Подключение к панели, синхронизация нод и пользователей проекта.',
          'Panel connection and synchronization of project nodes and users.',
        )}
        actions={<Refresh op={op} />}
        footer={
          details && (
            <Facts
              items={[
                [t('Ноды в снимке', 'Snapshot nodes'), details.snapshot_nodes],
                [t('Пользователи', 'Users'), details.users_at ? details.total_users : '—'],
                [t('Снимок пользователей', 'User snapshot'), date(t, details.users_at)],
              ]}
            />
          )
        }
      />
      {!mode && <Feedback op={op} />}
      {data && (
        <section className={s.card}>
          <Heading
            icon={Cable}
            action={
              item && (
                <span className={s.pill} data-tone={connected ? 'ok' : failed ? 'bad' : ''}>
                  {state}
                </span>
              )
            }
          >
            {item?.name || t('Нет подключения', 'No connection')}
          </Heading>
          {item ? (
            <>
              <Stats
                items={[
                  [t('Адрес API', 'API URL'), item.api_url],
                  [t('Последняя проверка', 'Last test'), date(t, item.last_test_at)],
                  [t('Успешная синхронизация', 'Last successful sync'), date(t, item.last_sync_at)],
                ]}
              />
              {manage && (
                <p className={s.muted}>
                  {t(
                    'Проверка запрашивает список сквадов. Синхронизация обновляет снимок нод и проверяет доступ к профилям и сквадам.',
                    'The test reads squads. Sync updates the node snapshot and checks access to profiles and squads.',
                  )}
                </p>
              )}
            </>
          ) : (
            <p className={s.hint}>
              {manage
                ? t(
                    'Для подключения подготовьте адрес панели и токен API.',
                    'Have the panel URL and API token ready.',
                  )
                : t(
                    'Подключение может добавить администратор проекта.',
                    'A project administrator can add a connection.',
                  )}
            </p>
          )}
          {manage && (
            <div className={s.actions}>
              {item && (
                <>
                  <Button disabled={!!busy} loading={busy === 'test'} onClick={() => perform('test')}>
                    {t('Проверить API', 'Test API')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    loading={busy === 'sync'}
                    onClick={() => perform('sync')}
                  >
                    {t('Синхронизировать', 'Sync')}
                  </Button>
                </>
              )}
              <Button variant={item ? 'ghost' : 'primary'} disabled={!!busy} onClick={() => begin('save')}>
                {edit}
              </Button>
            </div>
          )}
        </section>
      )}
      {details && (
        <>
          <section className={s.card} data-connection-uses>
            <Heading icon={Network}>{t('Связи проекта', 'Project dependencies')}</Heading>
            <Stats
              items={Object.entries(names).map(([field, label]) => [label, details.dependencies[field]])}
            />
          </section>
          <Inspector
            key={item.id + ':' + item.revision}
            id={item.id}
            project={project.id}
            draft={manage && schedule?.id === item.id ? schedule.form : null}
            change={(form) => keep(form ? { id: item.id, form } : null)}
          />
          {manage && (
            <section className={s.card}>
              <Heading icon={Trash2}>{t('Удаление подключения', 'Connection removal')}</Heading>
              {details.can_remove ? (
                <div className={s.actions}>
                  <Button disabled={!!busy} variant="outline" onClick={() => begin('remove')}>
                    {remove}
                  </Button>
                </div>
              ) : (
                <p className={s.hint}>
                  {t(
                    'Для удаления сначала освободите связанные ресурсы проекта.',
                    'Detach linked project resources before removal.',
                  )}
                </p>
              )}
            </section>
          )}
        </>
      )}
      {mode && (
        <Dialog
          open
          title={mode === 'remove' ? remove : edit}
          onClose={() => {
            if (!busy) {
              dismiss();
              op.reset();
            }
          }}
        >
          <form className={s.form} data-connection-edit={mode} onSubmit={submit}>
            {mode === 'remove' ? (
              <>
                <p>
                  {t(
                    'AxottleV2 удалит токен и локальные снимки. Данные в Remnawave сохранятся.',
                    'AxottleV2 will remove the token and local snapshots. Remnawave data stays intact.',
                  )}
                </p>
                <Field label={t('Введите название ', 'Type the name ') + item.name}>
                  <Input name="confirmation" value={confirmation} onChange={(e) => type(e.target.value)} />
                </Field>
              </>
            ) : (
              <>
                <Field label={t('Название', 'Name')} required>
                  <Input name="name" required maxLength={120} defaultValue={item?.name} />
                </Field>
                <Field label={t('Адрес API', 'API URL')} required>
                  <Input
                    name="api_url"
                    required
                    type="url"
                    defaultValue={item?.api_url}
                    placeholder="https://panel.example.com"
                  />
                </Field>
                <Field label={t('Токен API', 'API token')} required={!item}>
                  <Input name="token" autoComplete="new-password" type="password" required={!item} />
                </Field>
                {item && (
                  <p className={s.hint}>
                    {t(
                      'Оставьте токен пустым, чтобы сохранить текущий. При смене адреса потребуется новый токен.',
                      'Leave blank to keep the current token. A new URL requires a new token.',
                    )}
                  </p>
                )}
              </>
            )}
            <Feedback op={op} />
            <Button
              type="submit"
              variant={mode === 'remove' ? 'danger' : 'primary'}
              loading={!!busy}
              disabled={mode === 'remove' && (!details.can_remove || confirmation !== item.name)}
            >
              {mode === 'remove' ? t('Удалить', 'Remove') : t('Сохранить', 'Save')}
            </Button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
