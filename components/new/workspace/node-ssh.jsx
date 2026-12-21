'use client';
import { useEffect, useRef, useState } from 'react';
import { request } from '@/lib/api';
import { useSession, useText } from '@/lib/state';
import { Button } from '../button';
import { Dialog } from '../dialog';
import {
  addresses,
  sshAccess,
  sshAdvance,
  sshBody,
  sshEligibility,
  sshManaged,
  sshResult,
} from './node-ssh.mjs';
import s from './node-ssh.module.css';

export function NodeSSHAccess({ project, node, rows, disabled }) {
  const { can } = useSession(),
    t = useText();
  const [open, show] = useState(false);
  const nodes = (node ? [node] : rows || []).filter((n) => sshManaged(n, project));
  if (!sshAccess(can) || !nodes.length) return null;
  const button = (
    <Button
      type="button"
      variant="outline"
      data-ssh-open={node ? 'single' : 'batch'}
      disabled={disabled}
      onClick={() => show(true)}
    >
      {t('Ограничить SSH', 'Limit SSH')}
    </Button>
  );
  return (
    <>
      {node ? (
        <div className={s.launch}>
          <strong>SSH · TCP/{node.ssh_port || '—'}</strong>
          {button}
        </div>
      ) : (
        button
      )}
      {open && (
        <SSHDialog key={project} project={project} nodes={nodes} single={!!node} close={() => show(false)} />
      )}
    </>
  );
}

const initial = { ips: '', name: '', backup: false, second: false };
const stamp = () => ({ wall: Date.now(), mono: performance.now() });
function SSHDialog({ project, nodes, single, close }) {
  const t = useText();
  const [selected, select] = useState(single ? [nodes[0].id] : []);
  const [queue, setQueue] = useState(null),
    [form, setForm] = useState(initial);
  const [busy, lock] = useState(false),
    [error, setError] = useState('');
  const pending = useRef(null);
  const [clock, setClock] = useState(stamp);
  const current = queue?.current;
  const phase = current?.phase;
  const chosen = queue?.nodes || nodes.filter((n) => selected.includes(n.id));
  const target = queue && chosen[queue.index];
  const live = target && nodes.find((n) => n.id === target.id);
  const changed =
    target &&
    (sshEligibility(live, project) !== 'eligible' ||
      live.name !== target.name ||
      target.ssh_port !== live.ssh_port ||
      target.node_port !== live.node_port ||
      target.agent_version !== live.agent_version);
  const halted = queue?.halted || changed;
  const canStart =
    chosen.length > 0 &&
    chosen.length === selected.length &&
    chosen.every((n) => sshEligibility(n, project) === 'eligible');
  const seconds =
    phase === 'pending'
      ? Math.max(
          0,
          current.until -
            current.now -
            Math.ceil(
              Math.max(0, clock.wall - current.started.wall, clock.mono - current.started.mono) / 1000,
            ),
        )
      : 0;
  const operation = target && queue.states[queue.index];
  const status = {
    unsupported: t('Агент не поддерживает локальный откат', 'Agent lacks local rollback'),
    offline: t('Нет связи с агентом', 'Agent offline'),
    ports: t('Проверьте порты SSH и API', 'Check SSH and API ports'),
    eligible: t('Можно проверить', 'Ready to check'),
    ready: t('Ожидает подтверждения', 'Awaiting approval'),
    pending: t('Ожидает проверки входа', 'Verify a new login'),
    confirmed: t('Ограничение подтверждено', 'Restriction confirmed'),
    restored: t('Доступ восстановлен', 'Access restored'),
    unknown: t('Результат не подтверждён', 'Unconfirmed result'),
    skipped: t('Пропущено', 'Skipped'),
    next: t('В очереди', 'Queued'),
  };
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  useEffect(() => {
    if (phase !== 'pending') return;
    const update = () => setClock(stamp());
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [phase]);
  function edit(name, value) {
    setForm((old) => ({ ...old, [name]: value }));
  }
  function begin() {
    if (!canStart || busy || queue) return;
    setQueue({ nodes: chosen, index: 0, current: null, states: chosen.map(() => 'next'), halted: false });
  }
  function advance() {
    setQueue(sshAdvance(queue, 'next'));
    setForm({ ...initial, ips: form.ips });
    setError('');
  }
  async function run(step) {
    if (!target || pending.current || changed || (halted && step !== 'status')) return;
    const controller = new AbortController();
    pending.current = controller;
    lock(true);
    setError('');
    const started = stamp();
    try {
      const body = sshBody(live, project, current, step, form);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(75000)]);
      const res = await request('security/readiness', { method: 'POST', project, body, signal });
      signal.throwIfAborted();
      const guard = { ...sshResult(body, res), started };
      setClock(stamp());
      setQueue(sshAdvance(queue, step, guard));
      setForm((old) => ({ ...initial, ips: old.ips }));
    } catch (e) {
      if (controller.signal.aborted) return;
      if ([401, 403, 404].includes(e?.status)) {
        setForm(initial);
        setQueue(null);
        select([]);
        setError('denied');
        return;
      }
      setQueue(sshAdvance(queue, step, null));
      setError('failed');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        lock(false);
      }
    }
  }
  const canApply = !!addresses(form.ips) && form.backup && form.name === target?.name;
  const action = (key, label, allowed = true) => (
    <Button type="button" data-ssh-step={key} disabled={busy || !allowed} onClick={() => run(key)}>
      {label}
    </Button>
  );
  function dismiss() {
    if (busy) return;
    if (
      (phase === 'pending' || operation === 'unknown') &&
      !confirm(
        t(
          'Закрыть окно? Неподтверждённое ограничение откатит локальный таймер. Проверьте доступ на ноде.',
          'Close this window? The local timer will roll back an unconfirmed restriction. Check access on the node.',
        ),
      )
    )
      return;
    close();
  }
  return (
    <Dialog open size="lg" title={t('Ограничить SSH', 'Limit SSH')} onClose={dismiss}>
      <div className={s.content} data-ssh-dialog="" aria-busy={busy}>
        <p>
          {t(
            'UFW заменит общее разрешение SSH правилами для указанных IP. Порт остаётся открытым для этих адресов. Настройки входа по паролю сохраняются.',
            'UFW replaces the public SSH rule with rules for the listed IPs. The port remains open to them. Password settings stay unchanged.',
          )}
        </p>
        {error === 'denied' ? (
          <p role="alert">
            {t('Доступ изменился. Обновите список нод.', 'Access changed. Refresh the node list.')}
          </p>
        ) : (
          <>
            <div className={s.list} role="group" aria-label={t('Ноды и результаты', 'Nodes and results')}>
              {(queue ? chosen : nodes).map((n, i) => {
                const state = queue
                  ? halted && i > queue.index
                    ? 'skipped'
                    : queue.states[i]
                  : sshEligibility(n, project);
                return (
                  <label key={n.id} data-ssh-node={n.id} data-state={state}>
                    {!queue && !single && (
                      <input
                        type="checkbox"
                        checked={selected.includes(n.id)}
                        disabled={state !== 'eligible'}
                        onChange={(e) =>
                          select(
                            e.target.checked ? [...selected, n.id] : selected.filter((id) => id !== n.id),
                          )
                        }
                      />
                    )}
                    <strong>
                      {n.name} · TCP/{n.ssh_port || '—'}
                    </strong>
                    <span>{status[state]}</span>
                  </label>
                );
              })}
            </div>
            {!queue ? (
              <>
                <p>
                  {t(
                    'Проверяйте по одной ноде. Для каждой потребуется резервная консоль и новое SSH-подключение. Если проверка не пройдёт, очередь остановится.',
                    'Proceed one node at a time. Each node requires a backup console and a new SSH connection. A failed check stops the queue.',
                  )}
                </p>
                <Button type="button" data-ssh-step="select" disabled={!canStart} onClick={begin}>
                  {t('Продолжить', 'Continue')} · {chosen.length}
                </Button>
              </>
            ) : (
              <>
                <h3>
                  {queue.index + 1} / {chosen.length} · {target.name} · TCP/{target.ssh_port}
                </h3>
                {busy && <p role="status">{t('Ожидаем ответ агента…', 'Waiting for the agent…')}</p>}
                {halted && (
                  <p role="alert">
                    {t(
                      'Очередь остановлена. Сверьте результат и журнал ноды. При потере связи используйте резервную консоль.',
                      'Queue stopped. Review the result and node log. Use your backup console if disconnected.',
                    )}
                  </p>
                )}
                {!halted && !current && action('plan', t('Проверить доступы', 'Inspect access'))}
                {!halted && phase === 'ready' && (
                  <>
                    <p>
                      {t(
                        'Оставьте текущий SSH-сеанс открытым. Проверьте независимый вход через консоль хостера. Выполните в резервной консоли на этой ноде',
                        'Keep the current SSH session open. Verify independent access through your hosting console. In that console on this node run',
                      )}
                    </p>
                    <code>sudo /usr/bin/touch /run/axottle-ssh-backup-{current.id}</code>
                    <label className={s.check}>
                      <input
                        type="checkbox"
                        checked={form.backup}
                        disabled={busy}
                        onChange={(e) => edit('backup', e.target.checked)}
                      />
                      {t(
                        'Консоль работает, команда выполнена',
                        'Console access verified and command completed',
                      )}
                    </label>
                    <label>
                      {t(
                        'Разрешённые IP, включая Core и все текущие подключения SSH',
                        'Allowed IPs, including Core and all connected SSH clients',
                      )}
                      <input
                        type="text"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        value={form.ips}
                        onChange={(e) => edit('ips', e.target.value)}
                      />
                      <small>
                        {t(
                          'До 16 отдельных IPv4 или IPv6 через запятую, без повторов и масок.',
                          'Up to 16 unique IPv4 or IPv6 addresses, separated by commas. No prefixes.',
                        )}
                      </small>
                    </label>
                    <label>
                      {t('Подтвердите название ноды', 'Confirm the node name')}
                      <input
                        type="text"
                        autoComplete="off"
                        disabled={busy}
                        value={form.name}
                        onChange={(e) => edit('name', e.target.value)}
                      />
                    </label>
                    <p>
                      {t(
                        'До изменения агент запустит таймер. Если за 4 минуты новый вход не подтверждён, UFW вернёт исходное общее разрешение.',
                        'The agent starts a timer before changing access. If a new login is not confirmed within 4 minutes, UFW restores the original public rule.',
                      )}
                    </p>
                    {action('apply', t('Ограничить на 4 минуты', 'Limit for 4 minutes'), canApply)}
                  </>
                )}
                {phase === 'pending' && (
                  <>
                    <strong>
                      {seconds > 0
                        ? t('До отката примерно ', 'Estimated rollback in ') + seconds + t(' с', ' s')
                        : t('Срок истёк. Проверьте откат.', 'Time elapsed. Verify rollback.')}
                    </strong>
                    {!halted && seconds > 20 && (
                      <>
                        <p>
                          {t(
                            'Откройте второе SSH-подключение с разрешённого IP без повторного использования соединения. Выполните в новом сеансе',
                            'Open a separate SSH connection from an allowed IP without connection sharing. In that session run',
                          )}
                        </p>
                        <code>sudo /usr/bin/touch /run/axottle-ssh-confirm-{current.id}</code>
                        <label className={s.check}>
                          <input
                            type="checkbox"
                            checked={form.second}
                            disabled={busy}
                            onChange={(e) => edit('second', e.target.checked)}
                          />
                          {t(
                            'Проверил второе подключение и выполнил команду',
                            'New connection verified and command completed',
                          )}
                        </label>
                        {action('confirm', t('Подтвердить новый вход', 'Confirm new login'), form.second)}
                      </>
                    )}
                  </>
                )}
                {!changed &&
                  current &&
                  (phase === 'pending' || operation === 'unknown') &&
                  action('status', t('Проверить результат', 'Check result'))}
                {current?.task && (
                  <small>
                    {t('Задание в журнале · ', 'Task in log · ')}
                    {current.task}
                  </small>
                )}
                {!halted && phase === 'confirmed' && queue.index + 1 < chosen.length && (
                  <Button type="button" data-ssh-step="next" disabled={busy} onClick={advance}>
                    {t('К следующей ноде', 'Next node')}
                  </Button>
                )}
              </>
            )}
          </>
        )}
        <Button type="button" variant="outline" disabled={busy} onClick={dismiss}>
          {t('Закрыть', 'Close')}
        </Button>
      </div>
    </Dialog>
  );
}
