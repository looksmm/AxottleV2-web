'use client';
import { useState, useRef } from 'react';
import { CalendarClock, Database, Server } from 'lucide-react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { FormField as Field, Input } from '../input';
import { Dialog } from '../dialog';
import { useOperation, Feedback, Refresh, Stats, Heading } from './infrastructure';
import { date, check } from './infra-model.mjs';
import s from './infrastructure.module.css';

export function Inspector({ project, id, draft, change }) {
  const t = useText();
  const [logs, show] = useState(null),
    [pending, ask] = useState(null);
  const reopen = useRef(!!draft);
  const path = 'remnawave/connections/' + encodeURIComponent(id) + '/inspector';
  const op = useOperation(
    project,
    async (send) => {
      const value = await send(path);
      check(value?.connection_id === id && value.revision && Array.isArray(value.actions));
      show(null);
      if (!value.actions.includes('schedule')) change(null);
      return value;
    },
    (status) => {
      ask(null);
      show(null);
      if ([401, 403, 404].includes(status)) change(null);
    },
    reopen.current,
  );
  const { data, busy } = op;
  const labels = {
    schedule: t('Сохранить расписание', 'Save schedule'),
    sync: t('Синхронизировать сейчас', 'Sync now'),
    start: t('Запустить', 'Start'),
    stop: t('Остановить', 'Stop'),
    restart: t('Перезапустить', 'Restart'),
    logs: t('Открыть журнал', 'Show logs'),
    backup: t('Создать архив', 'Create archive'),
    restore: t('Восстановить в новую БД', 'Restore into a new database'),
  };
  const outcome = {
    running: t('Выполняется', 'Running'),
    failed: t('Ошибка', 'Failed'),
    done: t('Завершено', 'Completed'),
  };
  const form = draft || data;
  const conflict = draft && draft.revision !== data?.revision;
  const disabled = !!busy || data?.busy;
  function edit(field, value) {
    const { revision, hours, enabled, partial, interval } = form;
    change({ revision, hours, enabled, partial, interval, [field]: value });
  }
  function execute(action, archive) {
    ask(null);
    op.run(action, async (send) => {
      const body = {
        action,
        archive,
        confirm: id,
        revision: data.revision,
        ...(action === 'schedule' ? draft : {}),
      };
      const result = await send(path, body);
      if (action === 'logs') {
        check(Array.isArray(result.logs));
        show(result.logs);
        return false;
      }
      check(result.ok === true);
      if (action === 'schedule') change(null);
      return t('Операция завершена', 'Operation completed') + (result.result ? ' · ' + result.result : '');
    });
  }
  function button(action, archive) {
    if (!data.actions.includes(action)) return null;
    const invalid =
      action === 'schedule' &&
      (!draft ||
        conflict ||
        [form.hours, form.interval].some((n) => !Number.isInteger(n) || n < 1 || n > 168));
    return (
      <Button
        variant="outline"
        disabled={disabled || invalid}
        loading={busy === action}
        onClick={() => (action === 'logs' ? execute(action) : ask({ action, archive }))}
      >
        {labels[action]}
      </Button>
    );
  }
  const toggle = (key, title) => (
    <label className={s.check}>
      <input type="checkbox" checked={!!form[key]} onChange={(e) => edit(key, e.target.checked)} />
      {title}
    </label>
  );
  const field = (key, title) => (
    <Field label={title}>
      <Input
        type="number"
        min={1}
        max={168}
        value={form[key]}
        onChange={(e) => edit(key, e.target.value === '' ? '' : Number(e.target.value))}
      />
    </Field>
  );
  return (
    <div className={s.list} data-inspector>
      <section className={s.card}>
        <Heading
          icon={CalendarClock}
          action={
            <Refresh
              op={op}
              label={
                data
                  ? t('Обновить инспектор', 'Refresh inspector')
                  : t('Инспектор Remnawave', 'Remnawave inspector')
              }
            />
          }
        >
          {t('Синхронизация пользователей', 'User synchronization')}
        </Heading>
        <Feedback op={op} />
        {!data && !op.error && (
          <p className={s.muted}>
            {t(
              'Откройте инспектор, чтобы проверить расписание, локальную службу и архивы Remnawave.',
              'Open the inspector for scheduling, the local service and Remnawave archives.',
            )}
          </p>
        )}
        {data && (
          <>
            {data.operation && (
              <p className={s.hint}>
                {labels[data.operation]} ·{' '}
                {data.outcome === 'running' && !data.busy
                  ? t('Результат не подтверждён', 'Unconfirmed')
                  : outcome[data.outcome]}
              </p>
            )}
            <Stats
              items={[
                [t('Последняя попытка', 'Last attempt'), date(t, data.attempt)],
                [t('Полный снимок', 'Full snapshot'), date(t, data.synced)],
                [t('Активные', 'Active users'), date(t, data.active)],
                [
                  t('Следующая проверка', 'Next check'),
                  data.enabled ? date(t, data.next) : t('Выключена', 'Off'),
                ],
              ]}
            />
            {data.problem && (
              <p role="alert" className={s.issue}>
                {t(
                  'API не подтвердил данные. Сохранён предыдущий снимок.',
                  'API response unconfirmed. Previous snapshot retained.',
                )}
              </p>
            )}
            <fieldset className={s.details} disabled={disabled || !data.actions.includes('schedule')}>
              <div className={s.grid}>
                {toggle('enabled', t('Запускать по расписанию', 'Run on schedule'))}
                {field('hours', t('Полный снимок каждые, ч', 'Full snapshot every (h)'))}
              </div>
              <div className={s.grid}>
                {toggle('partial', t('Считать активных отдельно', 'Count active users separately'))}
                {(form.partial || form.interval === '') &&
                  field('interval', t('Счётчик активных каждые, ч', 'Active count every (h)'))}
              </div>
            </fieldset>
            {conflict && (
              <p role="alert" className={s.issue}>
                {t(
                  'Расписание изменилось. Сбросьте черновик, чтобы увидеть действующие значения.',
                  'Schedule changed. Reset the draft to see current values.',
                )}
              </p>
            )}
            {data.actions.includes('schedule') && (
              <div className={s.actions}>
                {button('schedule')}
                {draft && (
                  <Button variant="ghost" disabled={disabled} onClick={() => change(null)}>
                    {t('Сбросить черновик', 'Reset draft')}
                  </Button>
                )}
                {button('sync')}
              </div>
            )}
          </>
        )}
      </section>
      {data && (
        <>
          <section className={s.card}>
            <Heading icon={Server}>{t('Служба Docker Compose', 'Docker Compose service')}</Heading>
            {data.service ? (
              <>
                <Stats
                  items={[
                    [t('Служба', 'Service'), data.service],
                    [t('Состояние', 'State'), data.state],
                  ]}
                />
                <div className={s.actions}>
                  {button('logs')}
                  {data.state !== 'unknown' &&
                    (data.state === 'running' ? (
                      <>
                        {button('stop')}
                        {button('restart')}
                      </>
                    ) : (
                      button('start')
                    ))}
                </div>
                {logs && (
                  <div className={s.details}>
                    <p>{t('До 60 событий, время UTC', 'Up to 60 events, UTC')}</p>
                    <pre>{logs.join('\n') || t('Журнал пуст', 'No events')}</pre>
                  </div>
                )}
              </>
            ) : (
              <p className={s.muted}>
                {t(
                  'Нет доступа к локальной службе для этого подключения.',
                  'Local service unavailable for this connection.',
                )}
              </p>
            )}
          </section>
          <section className={s.card}>
            <Heading icon={Database} action={button('backup')}>
              {t('База Remnawave', 'Remnawave database')}
            </Heading>
            {data.source ? (
              <>
                <Stats
                  items={[
                    [t('Источник', 'Source'), data.source],
                    [
                      t('Новая база на сервере', 'New database on'),
                      data.target || t('Недоступно', 'Unavailable'),
                    ],
                  ]}
                />
                {(data.archives || []).map((name) => (
                  <div key={name} className={s.row}>
                    <code>{name}</code>
                    {button('restore', name)}
                  </div>
                ))}
              </>
            ) : (
              <p className={s.muted}>
                {t(
                  'Нужно подключение PostgreSQL на сервере Core и право просмотра архивов.',
                  'Requires PostgreSQL on Core and backup viewing permissions.',
                )}
              </p>
            )}
          </section>
        </>
      )}
      {pending && (
        <Dialog open title={labels[pending.action]} onClose={() => ask(null)}>
          <div className={s.form}>
            <p>
              {pending.archive
                ? t(
                    'Архив будет проверен и восстановлен в отдельную базу.',
                    'The archive will be checked and restored into a separate database.',
                  )
                : pending.action === 'schedule'
                  ? form.enabled
                    ? t('Проверки начнутся в течение минуты.', 'Checks will start within a minute.')
                    : t('Остановить автоматические проверки?', 'Stop scheduled checks?')
                  : ['stop', 'restart'].includes(pending.action)
                    ? t('Работа локальной службы прервётся.', 'This will interrupt the local service.')
                    : t(
                        'Выполнить операцию для текущего подключения?',
                        'Run this operation for the current connection?',
                      )}
            </p>
            {pending.archive && (
              <code>
                {pending.archive} · {data.target}
              </code>
            )}
            <Button disabled={disabled} onClick={() => execute(pending.action, pending.archive)}>
              {t('Подтвердить', 'Confirm')}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
