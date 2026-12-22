'use client';
import { useState } from 'react';
import { CloudDownload, History, Server, ArrowLeft } from 'lucide-react';
import { SectionIntro } from '@/components/new/section-intro';
import { StatusLabel } from '@/components/new/section-nav';
import { useSession, useText } from '@/lib/state';
import { Button } from '@/components/new/button';
import { useProvision, local } from '@/components/new/operations/provision';
import { selected, active } from '@/components/new/operations/provision.cjs';
import s from '@/components/new/operations/provision.module.css';
export default function Page() {
  const { project, can } = useSession();
  const t = useText();
  const edit = can('nodes.operate');
  if (!project || !can('nodes.view'))
    return (
      <SectionIntro
        art="server"
        title={t('Обновления агентов', 'Agent updates')}
        description={t(
          'Выберите проект с доступом к нодам.',
          'Select a project with permission to view nodes.',
        )}
      />
    );
  return <Updates project={project.id} key={project.id + ':' + edit} name={project.name} edit={edit} />;
}
function labels(t) {
  return {
    missing: t('Агент отсутствует', 'No agent'),
    offline: t('Нет связи', 'Offline'),
    online: t('На связи', 'Online'),
    stale: t('Нет связи более 3 минут', 'No contact in 3 minutes'),
    unsupported: t('Версия не поддерживается', 'Unsupported version'),
    unavailable: t('Нет подписанной сборки', 'No signed build'),
    already_current: t('Актуальная версия', 'Up to date'),
    registration: t('Проверьте регистрацию', 'Check registration'),
    auto_update: t('Включено автообновление', 'Auto-update enabled'),
    policy_error: t(
      'Не удалось прочитать настройки. Повторите проверку.',
      'Could not read the policy. Retry the check.',
    ),
    migration_required: t('Первый переход на V2', 'First V2 upgrade'),
    scheduled: t('Уже назначено', 'Already scheduled'),
    unchecked: t('Нет проверки', 'Not checked'),
    waiting: t('Ожидает', 'Waiting'),
    in_progress: t('Устанавливается', 'Installing'),
    succeeded: t('Готово', 'Completed'),
    failed: t('Ошибка', 'Failed'),
    blocked: t('Пропущено', 'Skipped'),
    rolling: t('Основная группа', 'Rolling out'),
    canary: t('Пробная группа', 'Canary'),
    restored: t('Возврат к предыдущей версии', 'Previous version restored'),
    'stopped after failure': t('Остановлено после сбоя', 'Stopped after failure'),
    'one or more Agent updates failed': t(
      'Не удалось обновить одного или нескольких агентов',
      'One or more agent updates failed',
    ),
    'agent registration changed': t('Регистрация изменилась', 'Registration changed'),
    'paired release changed': t('Сборка изменилась', 'Build changed'),
    'no update confirmation within one hour': t(
      'За час обновление не подтверждено',
      'No confirmation after one hour',
    ),
  };
}
function Transition({ node, target, close }) {
  const t = useText();
  const [state, set] = useState('');
  const address = typeof node.ip === 'string' ? node.ip.trim() : '';
  const port = node.ssh_port;
  async function copy() {
    try {
      await navigator.clipboard.writeText(node.migration);
      set(t('Команда скопирована', 'Command copied'));
    } catch {
      set(t('Выделите команду и скопируйте вручную.', 'Select the command and copy it manually.'));
    }
  }
  return (
    <section className={s.confirm} data-agent-transition={node.id}>
      <h3 className={s.heading}>{node.name}</h3>
      <p>
        {node.agent_version} → {target}
      </p>
      <div className={s.destination} data-agent-destination="">
        <strong>{t('Где выполнить команду', 'Where to run this command')}</strong>
        {address ? (
          <div className={s.line}>
            <code dir="ltr">{address}</code>
            {Number.isInteger(port) && port > 0 && port <= 65535 && <span>SSH · {port}</span>}
          </div>
        ) : (
          <p>{t('Сверьте адрес сервера в карточке ноды.', 'Check the server address on the node page.')}</p>
        )}
        <p>
          {t(
            'Если панель на другом сервере, откройте отдельную консоль этой ноды.',
            'If the panel runs on another server, open a separate console for this node.',
          )}
        </p>
      </div>
      <ol>
        <li>
          {t(
            'Войдите как root и проверьте резервный доступ.',
            'Sign in as root and verify backup access.',
          )}
        </li>
        <li>
          {t(
            'Выполните команду целиком. Она сверит ноду, регистрацию, версию и подпись пакета. Агент перезапустится.',
            'Run the entire command. It checks the node, enrollment, version and package signature, then restarts the agent.',
          )}
        </li>
        <li>
          {t(
            'Дождитесь статуса «Актуальная версия». Если запуск не подтвердится, установщик попробует вернуть предыдущую версию. При ошибке остановитесь и проверьте службу.',
            'Wait for “Up to date”. If startup fails, the installer attempts to restore the previous version. Stop and check the service on failure.',
          )}
        </li>
      </ol>
      <textarea
        readOnly
        value={node.migration}
        className={s.command}
        rows={7}
        aria-label={t('Команда для консоли', 'Console command')}
        onFocus={(e) => e.target.select()}
      />
      <div className={s.line}>
        <Button type="button" onClick={copy}>
          {t('Скопировать команду', 'Copy command')}
        </Button>
        <Button type="button" variant="outline" onClick={close}>
          {t('Закрыть', 'Close')}
        </Button>
      </div>
      {state && <p role="status">{state}</p>}
    </section>
  );
}
function Updates({ project, name, edit }) {
  const t = useText();
  const { data, ids, choose, busy, toggle, feedback, controls, review, ask, submit } = useProvision(
    project,
    'updates',
    edit,
  );
  const [picked, pick] = useState('');
  const transition = data?.ready && data.nodes.find((n) => n.id === picked && n.migration);
  const transfers = data?.nodes.filter((n) => n.reason === 'migration_required').length || 0;
  const format = labels(t);
  const label = (k) => (Object.hasOwn(format, k) ? format[k] : t('Нет данных', 'Unknown'));
  const eligible = data?.nodes.filter((n) => n.eligible) || [];
  const stagedCount = eligible.filter((n) => n.staged).length;
  const chosen = selected(data, ids);
  return (
    <div data-agent-updates="" className={s.root}>
      <a className={s.link} href="/new/nodes">
        <ArrowLeft size={16} aria-hidden />
        {t('Ноды', 'Nodes')}
      </a>
      <SectionIntro
        art="server"
        title={t('Обновления агентов', 'Agent updates')}
        context={name}
        description={
          !edit
            ? t(
                'Только просмотр. Для обновления нужны права управления нодами.',
                'Read only. Updating agents requires node operation permissions.',
              )
            : data?.version
              ? t('Версия для установки · ', 'Target version · ') + data.version
              : t('Подписанные сборки и история обновлений.', 'Signed builds and update history.')
        }
        actions={controls}
      />
      {feedback}
      {data && (
        <>
          <section className={s.card}>
            <header className={s.line}>
              <h2 className={s.heading}>
                <Server size={19} aria-hidden />
                {t('Ноды проекта', 'Project nodes')} · {data.nodes.length}
              </h2>
              {data.checked && (
                <small>
                  {t('Проверено', 'Checked')} · <time dateTime={data.checked}>{local(data.checked, t)}</time>
                </small>
              )}
            </header>
            {edit && !data.version && (
              <div className={s.warning}>
                {t('Подписанная версия агента недоступна', 'No signed agent build available')}
              </div>
            )}
            {edit && !!data.version && data.nodes.length > 0 && !data.live && (
              <div className={s.group} data-update-availability="">
                <strong>
                  {eligible.length
                    ? t('Доступно для очереди', 'Eligible for rollout') + ' · ' + eligible.length
                    : t('Нет нод для обновления через очередь', 'No nodes available for queued updates')}
                </strong>
                {stagedCount > 0 && (
                  <div data-staged-updates="">
                    <strong>
                      {t('Поэтапное обновление', 'Staged rollout')} · {stagedCount}
                    </strong>
                    <p>
                      {t(
                        'Автоматическая установка этой версии на паузе. Выберите ноды для обновления через очередь. Настройки автообновления сохранятся.',
                        'Automatic installation of this version is paused. Select nodes to update through the queue. Auto-update settings will be preserved.',
                      )}
                    </p>
                  </div>
                )}
                {transfers > 0 ? (
                  <p>
                    {t('Переход на V2', 'V2 migration')} · {transfers}.{' '}
                    {t(
                      'Старый установщик использует другой ключ. Владелец один раз запускает команду в консоли каждой ноды. Настройка автообновления сохранится.',
                      'The old installer uses a different key. The owner runs a command once in each node’s console. Auto-update preferences are preserved.',
                    )}
                  </p>
                ) : (
                  !eligible.length && (
                    <p>
                      {t(
                        'Посмотрите причину в карточке каждой ноды. Автообновления идут отдельно от ручной очереди.',
                        'See each card for details. Automatic upgrades run separately from the manual queue.',
                      )}
                    </p>
                  )
                )}
              </div>
            )}
            {data.live && (
              <div className={s.note} role="status">
                {t(
                  'Идёт обновление. Состояние очереди обновляется каждые 5 секунд.',
                  'Update in progress. This queue refreshes every 5 seconds.',
                )}
              </div>
            )}
            {!data.nodes.length ? (
              <p>
                {t(
                  'Нет нод для обновления. Ноды в режиме «Без агента» исключены.',
                  'No nodes available. Agentless nodes are excluded.',
                )}
              </p>
            ) : (
              <div className={s.options}>
                {data.nodes.map((n) => {
                  const ready = n.staged
                    ? t('Поэтапное обновление', 'Staged rollout')
                    : t('Готов к обновлению', 'Ready to update');
                  const state = edit
                    ? n.eligible
                      ? ready
                      : label(n.reason)
                    : label(n.agent_status === 'not_installed' ? 'missing' : n.agent_status);
                  return (
                    <article className={s.updateCard} key={n.id} data-agent-id={n.id}>
                      <label className={s.select}>
                        {edit && n.eligible && (
                          <input
                            type="checkbox"
                            checked={ids.includes(n.id)}
                            disabled={busy || !!review || !data.ready || !n.eligible}
                            onChange={(e) => toggle(n.id, e.target.checked)}
                          />
                        )}
                        <span>
                          <strong>{n.name}</strong>
                          <small>{n.agent_version || t('Версия неизвестна', 'Unknown version')}</small>
                          <span className={n.eligible || n.reason === 'already_current' ? s.ok : s.detail}>
                            {state}
                          </span>
                          {n.heartbeat && (
                            <small>
                              {t('Связь', 'Contact')} · {local(n.heartbeat, t)}
                            </small>
                          )}
                          {n.automatic !== null && (
                            <small>
                              {n.staged
                                ? t(
                                    'Автообновление включено. Для этой версии действует пауза.',
                                    'Auto-update is enabled but paused for this version.',
                                  )
                                : n.automatic
                                  ? t('Автообновление включено', 'Auto-update on')
                                  : t('Автообновление выключено', 'Auto-update off')}
                            </small>
                          )}
                          {n.reason === 'migration_required' && !n.migration && !data.live && (
                            <small>
                              {t(
                                'Обратитесь к владельцу панели. Проверьте публичный адрес Core.',
                                'Contact the panel owner. Check the Core public URL.',
                              )}
                            </small>
                          )}
                        </span>
                      </label>
                      {n.migration && !review && (
                        <Button
                          type="button"
                          disabled={busy}
                          variant="outline"
                          aria-expanded={transition?.id === n.id}
                          onClick={() => pick(picked === n.id ? '' : n.id)}
                        >
                          {t('Перейти на V2', 'Upgrade to V2')}
                        </Button>
                      )}
                      {transition?.id === n.id && !review && (
                        <Transition key={n.migration} node={n} target={data.version} close={() => pick('')} />
                      )}
                    </article>
                  );
                })}
              </div>
            )}
            {edit &&
              data.ready &&
              !!eligible.length &&
              (!review ? (
                <div className={s.line}>
                  <Button
                    type="button"
                    disabled={busy}
                    variant="outline"
                    onClick={() => choose(ids.length === eligible.length ? [] : eligible.map((n) => n.id))}
                  >
                    {ids.length === eligible.length
                      ? t('Снять выбор', 'Clear selection')
                      : t('Выбрать доступные', 'Select eligible')}
                  </Button>
                  <Button
                    type="button"
                    leftIcon={<CloudDownload size={17} aria-hidden />}
                    disabled={busy || !chosen.length}
                    onClick={() => ask('update')}
                  >
                    {t('Обновить выбранных', 'Update selected')} ({chosen.length})
                  </Button>
                </div>
              ) : (
                <div className={s.confirm} data-rollout-confirm="">
                  <strong>
                    {t('Установить версию ', 'Install version ')}
                    {data.version}?
                  </strong>
                  <p>
                    {t(
                      'Сначала обновится первый агент. После подтверждения остальные пойдут по очереди. При первом сбое процесс остановится.',
                      'The first agent updates as a canary. After confirmation, the rest update in order. The first failure stops the rollout.',
                    )}
                  </p>
                  {chosen.some((n) => n.staged) && (
                    <p data-staged-confirm="">
                      {t(
                        'Автоматическая установка этой версии на паузе. Очередь обновит только выбранные ноды. Настройки автообновления сохранятся.',
                        'Automatic installation of this version is paused. Only selected nodes will update through the queue. Auto-update settings will be preserved.',
                      )}
                    </p>
                  )}
                  <ol>
                    {chosen.map((n) => (
                      <li key={n.id}>
                        {n.name}
                        {n.staged && (
                          <small>{t('Автообновление останется включённым', 'Auto-update will stay enabled')}</small>
                        )}
                      </li>
                    ))}
                  </ol>
                  <div className={s.buttons}>
                    <Button type="button" variant="outline" disabled={busy} onClick={() => ask(null)}>
                      {t('Назад', 'Back')}
                    </Button>
                    <Button type="button" loading={busy} onClick={() => void submit()}>
                      {t('Начать обновление', 'Start update')}
                    </Button>
                  </div>
                </div>
              ))}
          </section>
          <section className={s.card}>
            <h2 className={s.heading}>
              <History size={19} aria-hidden />
              {t('История', 'History')}
            </h2>
            {!data.history.length && <p>{t('Обновлений пока нет.', 'No updates yet.')}</p>}
            {data.history.map((r) => (
              <article className={s.group} data-rollout-id={r.id} key={r.id}>
                <div className={s.line}>
                  <div>
                    <strong>{r.target_version}</strong>
                    <small>
                      <time dateTime={r.created_at}>{local(r.created_at, t)}</time>
                    </small>
                  </div>
                  <StatusLabel
                    tone={
                      r.status === 'succeeded'
                        ? 'ok'
                        : active(r)
                          ? 'warn'
                          : r.status === 'failed'
                            ? 'crit'
                            : 'muted'
                    }
                  >
                    {label(r.status)}
                  </StatusLabel>
                </div>
                {r.error_message && (
                  <div className={s.warning}>
                    {Object.hasOwn(format, r.error_message)
                      ? label(r.error_message)
                      : t('Проверьте журнал ноды.', 'Check the node log.')}
                  </div>
                )}
                {!!r.nodes?.length && (
                  <details open={active(r)}>
                    <summary>
                      {t('Ноды', 'Nodes')} · {r.nodes.filter((n) => n.status === 'succeeded').length} /{' '}
                      {r.nodes.length}
                    </summary>
                    {r.nodes.map((n) => (
                      <div className={s.row} key={n.node_id}>
                        <div>
                          <strong>
                            {n.ordinal}. {n.node_name || n.node_id}
                          </strong>
                          <small>{n.phase === 'canary' ? label('canary') : t('Очередь', 'Queue')}</small>
                        </div>
                        <div>
                          {label(n.status)}
                          {n.reason && <small>{label(n.reason)}</small>}
                        </div>
                      </div>
                    ))}
                  </details>
                )}
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
