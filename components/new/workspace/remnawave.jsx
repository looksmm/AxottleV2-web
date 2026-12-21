'use client';
import { useEffect, useRef, useState } from 'react';
import {
  Cable,
  Network,
  Trash2,
  Pencil,
  RefreshCw,
  ShieldCheck,
  CircleCheck,
  CircleAlert,
} from 'lucide-react';
import { useSession, useText } from '@/lib/state';
import { request } from '@/lib/api';
import { usePresentation } from '@/lib/presentation';
import { SectionIntro, Facts } from '../section-intro';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { FormField as Field, Input } from '../input';
import { Inspector } from './inspector';
import {
  connectionSnapshot,
  connectionDraft,
  connectionCause,
  connectionResult,
  check,
  date,
  sampleAge,
  problem,
} from './infra-model.mjs';
import { Feedback, Refresh, Stats, Heading } from './infrastructure';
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
  return <Connection key={scope} project={project} canManage={can('remnawave.manage')} />;
}

// An explicit rejection from Remnawave (including a partial sync) is a
// completed operation. Do not retry writes on transport or readback errors.
function useConnection(project, keep, dismiss) {
  const t = useText();
  const task = useRef(null);
  const [data, set] = useState(null),
    [busy, lock] = useState(''),
    [stale, mark] = useState(false);
  const [error, fail] = useState(''),
    [notice, report] = useState(''),
    [result, record] = useState(null);
  function reset() {
    fail('');
    report('');
  }
  async function run(action = 'read', write) {
    if (task.current || (write && (stale || !data?.manage))) return;
    const controller = new AbortController();
    task.current = controller;
    lock(action);
    reset();
    record(null);
    let phase = action;
    const send = async (path, body, method = body ? 'POST' : 'GET') => {
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(method === 'POST' && action === 'sync' ? 50000 : 20000),
      ]);
      const value = await request(path, { method, body, project, signal });
      signal.throwIfAborted();
      return value;
    };
    try {
      let receipt;
      if (write) {
        receipt = await write(send);
        controller.signal.throwIfAborted();
        if (typeof receipt === 'string') {
          report(receipt);
          dismiss();
        } else record(receipt);
        phase = 'read';
      }
      const snapshot = await connectionSnapshot(project, send);
      controller.signal.throwIfAborted();
      if (!snapshot.manage) record(null);
      else if (
        receipt?.id &&
        (snapshot.item?.id !== receipt.id ||
          (receipt.revision && snapshot.item.revision !== receipt.revision) ||
          (data?.item && data.item.api_url !== snapshot.item.api_url))
      ) {
        record(null);
        fail(
          t(
            'После проверки подключение изменилось. Показаны новые данные.',
            'The connection changed after the check. Showing the latest data.',
          ),
        );
      }
      keep((old) => (snapshot.manage && snapshot.item?.id === old?.id ? old : null));
      set(snapshot);
      mark(false);
    } catch (e) {
      if (controller.signal.aborted) return;
      const denied = [401, 403, 404].includes(e.status);
      if (denied || e.status === 409) {
        set(null);
        record(null);
        if (denied) {
          keep(null);
          report('');
        }
      } else if (phase === 'read' || ![400, 422, 429].includes(e.status)) mark(true);
      if (phase === 'read' || ![400, 422, 429].includes(e.status)) dismiss();
      fail(problem(t, e.status, phase === 'test' ? 'write' : phase));
    } finally {
      if (task.current === controller) {
        task.current = null;
        lock('');
      }
    }
  }
  useEffect(() => {
    run();
    return () => {
      task.current?.abort();
      task.current = null;
    };
  }, [project]);
  function denied(status) {
    task.current?.abort();
    task.current = null;
    lock('');
    set(null);
    record(null);
    report('');
    keep(null);
    dismiss();
    fail(problem(t, status, 'read'));
  }
  return { data, busy, stale, error, notice, result, reset, fail, run, denied };
}

function Receipt({ result }) {
  const t = useText();
  const { action, status, code, saved, counts } = result;
  const ok = status === 'connected',
    sync = action === 'sync';
  const Icon = ok ? CircleCheck : CircleAlert;
  const title = sync
    ? ok
      ? t('Снимок нод обновлён', 'Node snapshot updated')
      : status === 'partial'
        ? t('Получена часть данных', 'Partial response')
        : t('Синхронизация не удалась', 'Sync failed')
    : ok
      ? t('API подтвердил доступ к сквадам', 'Squad access verified')
      : t('Проверка API не пройдена', 'API test failed');
  const labels = {
    nodes: t('Ноды', 'Nodes'),
    profiles: t('Профили', 'Profiles'),
    squads: t('Сквады', 'Squads'),
  };
  return (
    <div
      data-connection-result={action}
      data-outcome={status}
      role={ok ? 'status' : 'alert'}
      className={s.receipt}
    >
      <strong>
        <Icon size={18} aria-hidden />
        {title}
      </strong>
      {!ok && <p>{connectionCause(t, code)}</p>}
      {saved === false && <p>{t('Снимок нод не изменён.', 'Node snapshot unchanged.')}</p>}
      {counts && (
        <dl>
          {Object.entries(counts).map(([key, count]) => (
            <div key={key} data-resource={key}>
              <dt>{labels[key]}</dt>
              <dd data-missing={count === null}>{count ?? t('Недоступно', 'Unavailable')}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function Milestones({ item, manage, busy, perform }) {
  const t = useText();
  const [now, update] = useState(Date.now);
  useEffect(() => {
    function tick() {
      if (!document.hidden) update(Date.now());
    }
    tick();
    const timer = setInterval(tick, 30000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [item]);
  const steps = [
    [
      'test',
      ShieldCheck,
      t('Последняя проверка', 'Last check'),
      item.last_test_at || item.last_sync_at,
      t('Запрашивает список сквадов через API.', 'Reads the squad list through the API.'),
      t('Проверить API', 'Test API'),
    ],
    [
      'sync',
      RefreshCw,
      t('Последняя успешная синхронизация', 'Last successful sync'),
      item.last_sync_at,
      t(
        'Обновляет снимок нод, проверяет профили и сквады.',
        'Updates the node snapshot and checks profiles and squads.',
      ),
      t('Синхронизировать', 'Sync'),
    ],
  ];
  return (
    <div className={s.stages}>
      {steps.map(([action, Icon, name, stamp, hint, label]) => {
        const age = sampleAge(t, stamp, now);
        return (
          <div key={action} data-connection-stage={action}>
            <h3>
              <Icon size={18} aria-hidden />
              {name}
            </h3>
            {age ? (
              <time dateTime={stamp}>
                {date(t, stamp)} <span>{age}</span>
              </time>
            ) : (
              <strong>{t('Нет данных', 'No data')}</strong>
            )}
            {manage && (
              <>
                <p>{hint}</p>
                <Button
                  type="button"
                  disabled={!!busy}
                  loading={busy === action}
                  variant={action === 'test' ? 'primary' : 'outline'}
                  onClick={() => perform(action)}
                >
                  {label}
                </Button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Connection({ project, canManage }) {
  const t = useText();
  const [inspecting, inspect] = useState(false),
    [mode, open] = useState(''),
    [confirmation, type] = useState('');
  function dismiss() {
    type('');
    open('');
  }
  // Keep a local schedule across inspector refreshes. Its original revision
  // is checked before a save, including after a separate API test.
  const [schedule, keep] = useState(null);
  const op = useConnection(project.id, keep, dismiss);
  const { data, stale, result } = op;
  const busy = op.busy || (inspecting ? 'inspector' : '');
  const { item, details } = data || {};
  const manage = canManage && data?.manage && !stale;
  const path = 'remnawave/connections' + (item ? '/' + encodeURIComponent(item.id) : '');
  const connected = item?.status === 'connected' && !!Date.parse(item.last_test_at || item.last_sync_at),
    failed = item?.status === 'error';
  const checking = op.busy === 'test' || op.busy === 'sync';
  const state = checking
    ? t('Обновляем сведения', 'Updating details')
    : stale
      ? t('Сохранённые данные', 'Previous data')
      : connected
        ? t('Проверка пройдена', 'Last check passed')
        : failed
          ? t('Ошибка проверки', 'Last check failed')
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
      try {
        return connectionResult(action, item, await send(path + '/' + action, {}));
      } catch (e) {
        if (action === 'sync' && e.status === 502 && e.sync)
          return connectionResult(action, item, e.sync, e.code);
        throw e;
      }
    });
  function submit(e) {
    e.preventDefault();
    if (!manage || busy) return;
    if (mode === 'remove') {
      if (!details.can_remove || confirmation !== item.name) return;
      op.run('remove', async (send) => {
        const result = await send(
          path + '?revision=' + encodeURIComponent(details.revision),
          undefined,
          'DELETE',
        );
        check(result.id === item.id && result.ok === true);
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
      check(
        saved.id &&
          (!item || saved.id === item.id) &&
          saved.project_id === project.id &&
          saved.name === input.name &&
          saved.api_url === input.api_url &&
          saved.ok !== false,
      );
      return t('Настройки сохранены. Проверьте подключение к API.', 'Settings saved. Test API access.');
    });
  }
  return (
    <div data-engine-screen="connections" data-connection-stale={stale} className={s.stack}>
      <SectionIntro
        art="network"
        title="Remnawave"
        context={project.name}
        description={t(
          'Снимки нод и пользователей проекта. «Обновить» читает сохранённые данные.',
          'Node and user snapshots for this project. Refresh reads saved data.',
        )}
        actions={<Refresh op={{ ...op, busy }} />}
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
                <span
                  className={s.health}
                  data-tone={stale || checking ? '' : connected ? 'ok' : failed ? 'bad' : ''}
                >
                  {state}
                </span>
              )
            }
          >
            {item?.name || t('Нет подключения', 'No connection')}
          </Heading>
          {item ? (
            <>
              <div className={s.endpoint}>
                <div>
                  <span className={s.muted}>{t('Адрес API', 'API URL')}</span>
                  <strong>{item.api_url}</strong>
                </div>
                {manage ? (
                  <Button
                    variant="outline"
                    leftIcon={<Pencil size={15} />}
                    disabled={!!busy}
                    onClick={() => begin('save')}
                  >
                    {edit}
                  </Button>
                ) : (
                  !stale && <span className={s.pill}>{t('Только просмотр', 'Read only')}</span>
                )}
              </div>
              <Milestones {...{ item, manage, busy, perform }} />
              {result && <Receipt result={result} />}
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
          {manage && !item && (
            <div className={s.actions}>
              <Button disabled={!!busy} onClick={() => begin('save')}>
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
          {!stale && (
            <Inspector
              key={item.id + ':' + item.revision + ':' + manage}
              id={item.id}
              project={project.id}
              manage={manage}
              locked={!!op.busy}
              inspect={inspect}
              denied={op.denied}
              refresh={() => op.run()}
              draft={manage && schedule?.id === item.id ? schedule.form : null}
              change={(form) => keep(form ? { id: item.id, form } : null)}
            />
          )}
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
      {mode && manage && (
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
            <fieldset disabled={!!busy} className={s.form}>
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
            </fieldset>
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
