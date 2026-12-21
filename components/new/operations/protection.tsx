'use client';
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ShieldAlert, ArrowUpRight } from 'lucide-react';
import { APIError, request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Card } from '../card';
import { Button } from '../button';
import { pollVisible } from './poll.cjs';
import s from './protection.module.css';

type Sample = {
  at: number;
  ssh: {
    at: number;
    partial: boolean;
    failed: number;
    accepted: number;
    peak: number;
    sources: number;
  } | null;
};
type State = Sample & {
  settings: { revision: number; protection_paused: boolean; telegram: boolean; fail2ban_enabled?: boolean };
  ssh_guard: string;
  notification: string;
  storage_ok: boolean;
};
type Text = ReturnType<typeof useText>;
const stamp = (value: number) =>
  Number.isSafeInteger(value) && value > 0 && Number.isFinite(value * 1000) && value <= 8640000000000;
const coreWindow = 90;
const sshWindow = 150;

// Keep the inclusive Core and SSH cutoffs independent of HTTP response times.
export function useSampleClock(sample?: Sample) {
  const [, recheck] = useState(0);
  const now = Math.floor(Date.now() / 1000);
  const core = sample?.at ?? 0;
  const ssh = sample?.ssh?.at ?? 0;
  useEffect(() => {
    if (!stamp(core)) return;
    const update = () => recheck((n) => n + 1);
    const visible = () => {
      if (!document.hidden) update();
    };
    const deadlines = [core + coreWindow + 1];
    if (stamp(ssh)) deadlines.push(ssh + sshWindow + 1);
    const next = Math.min(...deadlines.filter((at) => at > now));
    const timer =
      Number.isFinite(next) && next - now <= 2 * coreWindow + 1
        ? setTimeout(update, Math.max(0, next * 1000 - Date.now()))
        : undefined;
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [core, ssh, now]);
  return now;
}

export function sampleStatus({ at, ssh }: Sample, now: number) {
  const stale = at > 0 && Math.abs(now - at) > coreWindow;
  if (!ssh || !at) return { stale, status: 'missing' as const };
  if (stale || Math.max(now, at) - ssh.at > sshWindow) return { stale, status: 'stale' as const };
  if (
    !stamp(ssh.at) ||
    ssh.at > at ||
    ![ssh.failed, ssh.accepted, ssh.sources, ssh.peak].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    ssh.failed + ssh.accepted > 5000 ||
    ssh.sources > ssh.failed ||
    ssh.peak > ssh.failed
  )
    return { stale, status: 'invalid' as const };
  return { stale, status: ssh.partial === false ? ('fresh' as const) : ('partial' as const) };
}

export function guardPending({ settings, ssh_guard }: State) {
  switch (ssh_guard) {
    case 'optin_off':
      return settings.fail2ban_enabled === true;
    case 'optin_on':
      return !settings.fail2ban_enabled;
    case 'active':
      return settings.protection_paused;
    case 'paused':
      return !settings.protection_paused;
    default:
      return false;
  }
}
export function guardHint(t: Text, guard: string, pending: boolean) {
  if (pending)
    return t(
      'Служба сверяет правило SSH каждые 30 секунд. Проверьте статус после следующего опроса.',
      'The host checks the SSH rule every 30 seconds. Review its status after the next poll.',
    );
  switch (guard) {
    case 'external':
      return t(
        'Fail2Ban управляется на сервере. Пауза в панели не меняет его правила.',
        'The host manages Fail2Ban. Pausing panel protection leaves its rules unchanged.',
      );
    case 'optin_error':
      return t(
        'Панель не смогла подтвердить работу отдельной службы. Проверьте axottlev2-fail2ban.service на сервере панели.',
        'The separate service could not be verified. Check axottlev2-fail2ban.service on the panel host.',
      );
    case 'unavailable':
      return t(
        'Правило SSH недоступно. Проверьте службу Fail2Ban и её правила на сервере панели.',
        'The SSH rule is unavailable. Check the Fail2Ban service and its rules on the panel host.',
      );
    case 'active':
    case 'paused':
    case 'optin_on':
    case 'optin_off':
      return '';
    default:
      return t(
        'Нет свежего подтверждения правила SSH. Проверьте axottlev2-guard.timer и доступ Core к статусу службы.',
        'No recent SSH rule confirmation. Check axottlev2-guard.timer and Core’s access to service status.',
      );
  }
}
function checked(v: State) {
  const p = v?.settings;
  if (
    !p ||
    typeof p.protection_paused !== 'boolean' ||
    !Number.isSafeInteger(p.revision) ||
    p.revision < 1 ||
    typeof p.telegram !== 'boolean' ||
    (p.fail2ban_enabled !== undefined && typeof p.fail2ban_enabled !== 'boolean') ||
    typeof v.ssh_guard !== 'string' ||
    typeof v.storage_ok !== 'boolean' ||
    (v.at !== 0 && !stamp(v.at))
  )
    throw Error();
  return v;
}
type Change = { revision: number; enable: boolean; guard: string };
type Result = 'conflict' | 'unknown' | number;

export function Protection() {
  const t = useText();
  const [data, set] = useState<State>();
  const [error, fail] = useState<'access' | 'read'>();
  const [confirm, ask] = useState<number>();
  const [sshChange, askSSH] = useState<Change>();
  const [busy, lock] = useState(false);
  const [note, say] = useState<Result>();
  const [revision, refresh] = useState(0);
  const seq = useRef(0);
  const writing = useRef(false);
  const now = useSampleClock(data);
  const conflict = t(
    'Настройки изменились. Проверьте текущее состояние.',
    'Settings changed. Check the current state.',
  );
  function clear() {
    ask(undefined);
    askSSH(undefined);
  }
  function accessDenied(e: unknown) {
    return e instanceof APIError && [401, 403].includes(e.status);
  }
  useEffect(() => {
    const ctrl = new AbortController();
    const stop = pollVisible(async () => {
      if (writing.current) return;
      const id = ++seq.current;
      try {
        const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(15000)]);
        const v = checked(await request<State>('panel/security', { project: '', signal }));
        if (id === seq.current) {
          set(v);
          fail(undefined);
        }
      } catch (e) {
        const denied = accessDenied(e);
        if (ctrl.signal.aborted || (id !== seq.current && !denied)) return;
        // A server-side denial also invalidates a concurrent PATCH confirmation.
        if (denied) {
          ++seq.current;
          say(undefined);
        }
        set(undefined);
        fail(denied ? 'access' : 'read');
        clear();
      }
    }, 15000);
    return () => {
      ++seq.current;
      ctrl.abort();
      stop();
    };
  }, [revision]);
  const invalid =
    (confirm !== undefined && confirm !== data?.settings.revision) ||
    (sshChange && (sshChange.revision !== data?.settings.revision || sshChange.guard !== data?.ssh_guard));
  useEffect(() => {
    if (invalid) {
      clear();
      say('conflict');
    }
  }, [invalid]);
  async function change(enabled: boolean, expected: number, ssh = false) {
    if (
      !data ||
      writing.current ||
      invalid ||
      data.settings.revision !== expected ||
      (ssh && enabled && data.ssh_guard !== 'optin_off')
    )
      return;
    writing.current = true;
    const id = ++seq.current;
    clear();
    lock(true);
    say(undefined);
    try {
      const next = checked(
        await request<State>('panel/security', {
          method: 'PATCH',
          project: '',
          body: ssh ? { revision: expected, fail2ban_enabled: enabled } : { revision: expected, enabled },
          signal: AbortSignal.timeout(15000),
        }),
      );
      if (id !== seq.current) return;
      const p = next.settings;
      if (
        p.revision !== expected + 1 ||
        p.protection_paused !== (ssh ? data.settings.protection_paused : !enabled) ||
        (ssh ? p.fail2ban_enabled !== enabled : !!p.fail2ban_enabled !== !!data.settings.fail2ban_enabled)
      )
        throw Error();
      set(next);
      say(p.revision);
    } catch (e) {
      if (id !== seq.current) return;
      set(undefined);
      if (accessDenied(e)) {
        fail('access');
      } else {
        say(e instanceof APIError && e.status === 409 ? 'conflict' : 'unknown');
        refresh((n) => n + 1);
      }
    } finally {
      writing.current = false;
      lock(false);
    }
  }
  const message =
    note === 'conflict'
      ? conflict
      : note === 'unknown'
        ? t(
            'Изменение не подтверждено. Проверьте текущее состояние.',
            'Change not confirmed. Check the current state.',
          )
        : note && note === data?.settings.revision
          ? t('Выбор сохранён.', 'Preference saved.')
          : '';
  const title = t('Автоматическая защита', 'Automatic protection');
  if (!data)
    return (
      <Card className={s.root} data-protection-state={error || 'loading'}>
        <div className={s.line}>
          <b>{title}</b>
          <span role="status">
            {error === 'access'
              ? t('Требуется доступ владельца панели.', 'Panel owner access required.')
              : error
                ? t('Состояние недоступно', 'Status unavailable')
                : t('Проверяем…', 'Checking…')}
          </span>
          {error && (
            <Button variant="outline" size="sm" onClick={() => refresh((n) => n + 1)}>
              {t('Повторить', 'Retry')}
            </Button>
          )}
        </div>
        {message && <p role="status">{message}</p>}
      </Card>
    );
  const { settings, ssh_guard, notification } = data;
  const on = !settings.protection_paused;
  const separate = ssh_guard?.startsWith('optin_') || settings.fail2ban_enabled === true;
  const sshOn = settings.fail2ban_enabled === true;
  const pending = guardPending(data);
  const hint = guardHint(t, ssh_guard, pending);
  const { status } = sampleStatus(data, now);
  const sample = status === 'invalid' ? 'missing' : status;
  const summary = {
    fresh: t('Поступает', 'Reporting'),
    partial: t('Неполная', 'Partial'),
    stale: t('Устарела', 'Stale'),
    missing: t('Нет данных', 'No data'),
  };
  const GuardIcon = on ? ShieldCheck : ShieldAlert;
  const guard: Record<string, string> = {
    active: t('Правило включено', 'Rule enabled'),
    paused: t('Правило на паузе', 'Rule paused'),
    external: t('Управляет сервер', 'Managed by host'),
    unavailable: t('Правило недоступно', 'Rule unavailable'),
    unknown: t('Нет подтверждения', 'Unconfirmed'),
    optin_on: t('Правило включено', 'Rule enabled'),
    optin_off: t('Выключен', 'Off'),
    optin_error: t('Ошибка службы', 'Service error'),
  };
  const tg =
    notification === 'unconfigured'
      ? t('Нет канала', 'No channel')
      : !settings.telegram
        ? t('Выключены', 'Disabled')
        : !on
          ? t('На паузе', 'Paused')
          : notification === 'failed'
            ? t('Ошибка доставки', 'Delivery failed')
            : notification === 'ready' || notification === 'sent'
              ? t('Включены', 'Enabled')
              : t('Нет данных', 'No data');
  const rows: [string, string, boolean][] = [
    [
      t('Лимиты на источник', 'Per-source limits'),
      on ? t('Включены', 'Enabled') : t('На паузе', 'Paused'),
      !on,
    ],
    [t('Сводка SSH', 'SSH summary'), summary[sample], sample !== 'fresh'],
    [
      'Fail2Ban',
      pending
        ? t('Применяется…', 'Applying…')
        : Object.hasOwn(guard, ssh_guard)
          ? guard[ssh_guard]
          : guard.unknown,
      !!hint && ssh_guard !== 'external',
    ],
    ['Telegram', tg, settings.telegram && on && notification === 'failed'],
  ];
  return (
    <Card
      className={s.root}
      data-protection
      data-protection-sample={sample}
      data-protection-guard={ssh_guard}
    >
      <div className={s.heading}>
        <div className={s.name}>
          <GuardIcon size={22} className={on ? s.good : s.attention} />
          <h2>{title}</h2>
        </div>
        <div className={s.toggle}>
          <span>
            {busy ? t('Сохраняем…', 'Saving…') : on ? t('Включена', 'Enabled') : t('На паузе', 'Paused')}
          </span>
          <button
            type="button"
            className={s.switch}
            role="switch"
            aria-label={title}
            aria-checked={on}
            aria-describedby="protection-help"
            disabled={busy || confirm !== undefined || !!sshChange}
            onClick={() => (on ? ask(settings.revision) : void change(true, settings.revision))}
          >
            <span />
          </button>
        </div>
      </div>
      <p id="protection-help">
        {['active', 'paused'].includes(ssh_guard)
          ? t(
              'Лимиты на источник, правило SSH от AxottleV2 и оповещения владельца.',
              'Per-source limits, the AxottleV2 SSH rule and owner alerts.',
            )
          : separate
            ? t(
                'Лимиты на источник и оповещения владельца. Защита SSH включается отдельно.',
                'Per-source limits and owner alerts. SSH protection has its own switch.',
              )
            : t(
                'Лимиты на источник и оповещения владельца во всех проектах.',
                'Per-source limits and owner alerts for every project.',
              )}
      </p>
      {confirm !== undefined && !invalid && (
        <div className={s.confirm} role="group" aria-label={t('Подтвердите паузу', 'Confirm pause')}>
          <b>{t('Приостановить защиту для всех проектов?', 'Pause protection across all projects?')}</b>
          <p>
            {t(
              'Продолжат работать проверка входа, общие лимиты и мониторинг. Сторонние правила Fail2Ban сохранятся.',
              'Login checks, overall limits and monitoring stay on. External Fail2Ban rules are unaffected.',
            )}
          </p>
          <div className={s.line}>
            <Button size="sm" variant="outline" onClick={() => ask(undefined)}>
              {t('Отмена', 'Cancel')}
            </Button>
            <Button size="sm" variant="danger" onClick={() => change(false, confirm)}>
              {t('Приостановить', 'Pause')}
            </Button>
          </div>
        </div>
      )}
      {separate && (
        <>
          <div className={s.heading}>
            <b>Fail2Ban · SSH</b>
            <div className={s.toggle}>
              <span>
                {sshOn
                  ? ssh_guard === 'optin_on'
                    ? t('Включён', 'Enabled')
                    : t('Запрошено включение', 'Enable requested')
                  : t('Выключен', 'Off')}
              </span>
              <button
                type="button"
                className={s.switch}
                role="switch"
                aria-label="Fail2Ban · SSH"
                aria-checked={sshOn}
                aria-describedby={hint ? 'ssh-protection-help guard-help' : 'ssh-protection-help'}
                disabled={
                  busy || confirm !== undefined || !!sshChange || (!sshOn && ssh_guard !== 'optin_off')
                }
                onClick={() => askSSH({ revision: settings.revision, enable: !sshOn, guard: ssh_guard })}
              >
                <span />
              </button>
            </div>
          </div>
          <p id="ssh-protection-help">
            {t(
              'После включения правила пять ошибок SSH за 10 минут блокируют IP на 15 минут только на сервере панели.',
              'When the rule is active, five SSH failures in 10 minutes block that IP for 15 minutes on the panel host only.',
            )}
          </p>
          {sshChange && !invalid && (
            <div className={s.confirm} role="group" aria-label="Fail2Ban">
              <b>
                {sshChange.enable
                  ? t('Включить Fail2Ban?', 'Enable Fail2Ban?')
                  : t('Выключить Fail2Ban?', 'Disable Fail2Ban?')}
              </b>
              <p>
                {sshChange.enable
                  ? t(
                      'Проверьте доступ к консоли хостера на случай блокировки своего IP.',
                      'Check that you have console access in case your own IP is blocked.',
                    )
                  : t(
                      'Блокировка IP через это правило прекратится. Сбор статистики продолжится.',
                      'This rule will stop blocking IPs. Monitoring will continue.',
                    )}
              </p>
              <div className={s.line}>
                <Button size="sm" variant="outline" onClick={() => askSSH(undefined)}>
                  {t('Отмена', 'Cancel')}
                </Button>
                <Button size="sm" onClick={() => change(sshChange.enable, sshChange.revision, true)}>
                  {sshChange.enable
                    ? t('Включить Fail2Ban', 'Enable Fail2Ban')
                    : t('Выключить Fail2Ban', 'Disable Fail2Ban')}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <div className={s.status}>
        {rows.map(([k, v, warn]) => (
          <div key={k} data-warning={warn}>
            <p>{k}</p>
            <b>{v}</b>
          </div>
        ))}
      </div>
      {!data.storage_ok && (
        <p role="alert">
          {t('Проверьте хранилище настроек и истории Core.', 'Check Core settings and history storage.')}
        </p>
      )}
      {hint && (
        <div role="status" id="guard-help" className={s.hint}>
          {hint}
        </div>
      )}
      <div className={s.line}>
        <a href="/new/security?tab=server">
          {t('Сервер, лимиты и оповещения', 'Server, limits and alerts')}
          <ArrowUpRight size={15} />
        </a>
        {message && <span role="status">{message}</span>}
      </div>
    </Card>
  );
}
