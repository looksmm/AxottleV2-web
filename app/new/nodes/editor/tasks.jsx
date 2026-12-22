'use client';
import React, { useEffect, useState } from 'react';
import { Button } from '@/components/new/button';
import { Input } from '@/components/new/input';
import { useSession, useText } from '@/lib/state';
import { StatusLabel } from '@/components/new/section-nav';
import { unavailable } from '@/components/new/workspace/node-workspace.mjs';
import { taskRows, taskFilter } from './detail-model.mjs';
import s from './detail.module.css';
import { Select } from '@/components/new/select';
import { pollVisible } from '@/components/new/operations/poll.cjs';
import { canManageSubscription, subscriptionURL } from '@/components/new/operations/provision.cjs';

const labelsFor = (t) => ({
  pending: t('В очереди', 'Queued'),
  leased: t('Получена агентом', 'Leased'),
  running: t('Выполняется', 'Running'),
  succeeded: t('Готово', 'Succeeded'),
  failed: t('Ошибка', 'Failed'),
  canceled: t('Отмена', 'Cancelled'),
});
const valid = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
export function TaskLink({ node, id }) {
  const t = useText();
  if (!valid(id)) return null;
  return (
    <a
      className="underline break-all"
      href={'/new/nodes/' + encodeURIComponent(node) + '?tab=tasks&task=' + encodeURIComponent(id)}
    >
      {t('Задача · ', 'Task · ')}
      {id}
    </a>
  );
}
function SubscriptionSetup({ row, recipe, agent }) {
  const { me, can, project } = useSession();
  const t = useText();
  const pool = row.domain === '';
  const url = subscriptionURL(row.connection_id, row.id, row.domain);
  if (!url || row.project_id !== project?.id || recipe.node_id !== row.id ||
      row.status !== 'active' || row.management_mode !== 'axottle_managed' || !canManageSubscription(me, can))
    return null;
  return (
    <section className={s.install} data-subscription-setup="">
      <header>
        <h2>{t('Сервер подписок (SUB)', 'Subscription server (SUB)')}</h2>
        <StatusLabel tone={agent.tone}>{t('Агент · ', 'Agent · ')}{agent.label}</StatusLabel>
      </header>
      <p>
        {pool
          ? t('Сервер добавлен в пул. Подключите домен в разделе «Агенты и домены».', 'Server added to the pool. Connect a domain in Agents and domains.')
          : t(
              'Подготовка завершена. В разделе «Выдача подписок» проверьте привязку агента и установку роли.',
              'Preparation complete. Open Subscription delivery to check the agent binding and role installation.',
            )}
      </p>
      <a className={s.link} href={url}>
        {pool ? t('Подключить домен', 'Connect a domain') : t('Перейти к выдаче подписок', 'Open subscription delivery')}
      </a>
    </section>
  );
}
export function InstallStatus({ api, base, node, agent, onDenied, subscription }) {
  const t = useText(),
    labels = labelsFor(t);
  const [recipe, set] = useState(null),
    [error, fail] = useState('');
  useEffect(() => {
    let live = true,
      done = false;
    const stop = pollVisible(async () => {
      if (done) return;
      try {
        const r = await api.get(base + '/recipes/latest', { timeout: 15000 });
        if (!live) return;
        set(r.recipe);
        fail('');
        done = r.recipe?.status !== 'running';
        if (done) stop();
      } catch (e) {
        if (live) {
          set(null);
          if ([401, 403].includes(e.status)) {
            stop();
            onDenied?.(e);
          } else {
            fail(unavailable(e, t));
            if (e.status === 404) stop();
          }
        }
      }
    }, 6000);
    return () => {
      live = false;
      stop();
    };
  }, [api, base]);
  const step = recipe?.steps?.find((s) => s.status === 'failed' || s.status === 'running');
  if (!error && subscription && recipe?.status === 'success')
    return <SubscriptionSetup row={subscription} recipe={recipe} agent={agent} />;
  if (!error && (!recipe || recipe.status === 'success')) return null;
  const remnanode = step?.type === 'remnanode.install';
  return (
    <section className={s.install} data-node-install={recipe?.status || 'unknown'}>
      <header>
        <h2>
          {t('Установка · ', 'Installation · ')}
          {recipe?.status === 'running'
            ? t('в процессе', 'running')
            : labels[recipe?.status] || recipe?.status || t('нет данных', 'unknown')}
        </h2>
        <StatusLabel tone={agent.tone}>
          {t('Агент · ', 'Agent · ')}
          {agent.label}
        </StatusLabel>
      </header>
      {(step?.title || remnanode) && (
        <div className={s.installInfo}>
          {step?.title && (
            <dl data-install-step="">
              <dt>{t('Этап установки', 'Installation step')}</dt>
              <dd>{step.title}</dd>
            </dl>
          )}
          {remnanode && (
            <p data-install-note="">
              {agent.tone === 'good'
                ? t(
                    'Сверьте состояние Remnanode с журналом задач перед повторной установкой.',
                    'Check Remnanode and the task log before reinstalling.',
                  )
                : t(
                    'Результат установки нельзя подтвердить без связи с агентом. Дождитесь его отчёта перед повтором.',
                    'Wait for the agent to confirm installation before retrying.',
                  )}
            </p>
          )}
        </div>
      )}
      {!step?.error && recipe?.error && <p role="alert">{recipe.error}</p>}
      {error && (
        <p role="alert">
          {t('Журнал установки недоступен. ', 'Installation log unavailable. ')}
          {error}
        </p>
      )}
      {step?.error && <p role="alert">{step.error}</p>}
      {step?.result?.code && (
        <small className="block">
          {step.type} · {step.result.code}
        </small>
      )}
      <TaskLink node={node} id={step?.result?.task_id} />
      {step?.type === 'cdn.site' && (
        <a className="block underline" href={'?tab=site'}>
          {t('Состояние сайта', 'Website status')}
        </a>
      )}
    </section>
  );
}
export function Tasks({ api, base, node, onDenied }) {
  const t = useText(),
    labels = labelsFor(t);
  const when = (at) =>
    Number.isFinite(Date.parse(at)) ? new Date(at).toLocaleString(t('ru-RU', 'en-GB')) : '—';
  const initial = new URLSearchParams(location.search).get('task') || '';
  const [search, edit] = useState(initial),
    [id, select] = useState(initial),
    [status, filter] = useState(() => taskFilter(location.search));
  const [rows, set] = useState(null),
    [error, fail] = useState(''),
    [revision, retry] = useState(0);
  useEffect(() => {
    let live = true,
      failures = 0;
    set(null);
    fail('');
    if (id && !valid(id)) {
      fail(t('Проверьте ID задачи.', 'Check the task ID.'));
      return;
    }
    const endpoint =
      base +
      '/agent/tasks' +
      (id ? '/' + encodeURIComponent(id) : '') +
      '?view=summary' +
      (!id && status ? '&status=' + status : '');
    const stop = pollVisible(async () => {
      try {
        const result = await api.get(endpoint, { timeout: 16000 });
        if (!live) return;
        const items = taskRows(result, node, id, status);
        fail('');
        set(items);
        failures = 0;
        if (!items.some((r) => ['pending', 'running', 'leased'].includes(r.status))) stop();
      } catch (e) {
        if (!live) return;
        set(null);
        if ([401, 403].includes(e.status)) onDenied?.(e);
        fail(
          e.status === 404
            ? t('Задача не найдена на этой ноде.', 'No such task on this node.')
            : unavailable(e, t),
        );
        if ([400, 401, 403, 404].includes(e.status) || ++failures >= 3) stop();
      }
    }, 5000);
    return () => {
      live = false;
      stop();
    };
  }, [api, base, id, status, node, revision]);
  function open(next, nextStatus = status) {
    const url = new URL(location.href);
    if (next) url.searchParams.set('task', next);
    else url.searchParams.delete('task');
    if (nextStatus) url.searchParams.set('status', nextStatus);
    else url.searchParams.delete('status');
    filter(nextStatus);
    history.replaceState(history.state, '', url);
    edit(next);
    select(next);
    retry((i) => i + 1);
  }
  return (
    <section className={s.panel} data-node-tasks="">
      <div className={s.line}>
        <h2>{t('История задач', 'Task history')}</h2>
        <small>
          {id ? t('Одна задача', 'Single task') : t('Последние 50 задач', 'Latest 50 tasks')}
        </small>
      </div>
      <form
        className={s.taskBar}
        onSubmit={(e) => {
          e.preventDefault();
          open(search.trim());
        }}
      >
        <Input
          value={search}
          maxLength={128}
          placeholder={t('ID задачи', 'Task ID')}
          aria-label={t('ID задачи', 'Task ID')}
          onChange={(e) => edit(e.target.value)}
        />
        <Button type="submit">{search.trim() ? t('Найти', 'Find') : t('Обновить', 'Refresh')}</Button>
        {id ? (
          <Button type="button" variant="outline" onClick={() => open('')}>
            {t('К списку задач', 'All tasks')}
          </Button>
        ) : (
          <Select
            ariaLabel={t('Статус задачи', 'Task status')}
            value={status}
            onChange={(value) => open('', value)}
            options={[
              { value: '', label: t('Все статусы', 'All statuses') },
              ...Object.entries(labels).map(([value, label]) => ({ value, label })),
            ]}
          />
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      {!error && !rows && <p>{t('Загрузка…', 'Loading…')}</p>}
      {rows?.length === 0 && (
        <div className={s.emptySection}>
          <b>
            {status
              ? t('Нет задач по выбранному фильтру', 'No tasks match the selected status')
              : t('Задач пока нет', 'No tasks yet')}
          </b>
          {status && (
            <Button type="button" variant="outline" onClick={() => open('', '')}>
              {t('Сбросить фильтр', 'Reset filter')}
            </Button>
          )}
        </div>
      )}
      <div className={s.taskList}>
        {rows?.map((r) => (
          <article key={r.id}>
            <div className={s.line}>
              <strong>{r.kind}</strong>
              <StatusLabel
                tone={r.status === 'failed' ? 'bad' : r.status === 'succeeded' ? 'good' : 'muted'}
              >
                {labels[r.status] || r.status}
              </StatusLabel>
            </div>
            <p className="break-all">
              <TaskLink node={node} id={r.id} />
            </p>
            <small>
              {t('Создана', 'Created')} {when(r.created_at)}
              {r.finished_at
                ? t(' · Завершена ', ' · Finished ') + when(r.finished_at)
                : r.started_at
                  ? t(' · Начата ', ' · Started ') + when(r.started_at)
                  : ''}
            </small>
            {r.error_message && (
              <p data-tone={r.status === 'canceled' ? 'muted' : 'bad'}>
                {t(
                  r.error_message,
                  r.status === 'canceled'
                    ? 'Task cancelled. Check node status before retrying.'
                    : 'The task failed. Check node permissions and connectivity.',
                )}
              </p>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
