'use client';
import { useEffect, useRef, useState } from 'react';
import { ShieldCheck, ShieldAlert, ArrowUpRight } from 'lucide-react';
import { APIError, request } from '@/lib/api';
import { useText } from '@/lib/state';
import { Card } from '../card';
import { Button } from '../button';
import { pollVisible } from './poll.cjs';
import s from './protection.module.css';

type State = {
  settings: { revision: number; protection_paused: boolean; telegram: boolean; fail2ban_enabled?: boolean };
  ssh_guard: string;
  ssh: { at: number } | null;
  notification: string;
  storage_ok: boolean;
};
function checked(v: State) {
  if (typeof v?.settings?.protection_paused !== 'boolean' || !Number.isSafeInteger(v.settings.revision))
    throw Error();
  return v;
}
export function Protection() {
  const t = useText();
  const [data, set] = useState<State>();
  const [error, fail] = useState(false);
  const [confirm, ask] = useState<number>();
  const [sshChange, askSSH] = useState<{ revision: number; enable: boolean }>();
  const [busy, lock] = useState(false);
  const [note, say] = useState('');
  const [revision, refresh] = useState(0);
  const seq = useRef(0);
  const writing = useRef(false);
  useEffect(() => {
    const ctrl = new AbortController();
    const stop = pollVisible(async () => {
      if (writing.current) return;
      const id = ++seq.current;
      try {
        const v = checked(await request<State>('panel/security', { project: '', signal: ctrl.signal }));
        if (id === seq.current) {
          set(v);
          fail(false);
        }
      } catch {
        if (id === seq.current) {
          set(undefined);
          fail(true);
          ask(undefined);
          askSSH(undefined);
        }
      }
    }, 15000);
    return () => {
      ++seq.current;
      ctrl.abort();
      stop();
    };
  }, [revision]);
  async function change(enabled: boolean, expected: number, ssh = false) {
    if (writing.current) return;
    writing.current = true;
    const id = ++seq.current;
    ask(undefined);
    askSSH(undefined);
    lock(true);
    say('');
    try {
      const next = checked(
        await request<State>('panel/security', {
          method: 'PATCH',
          project: '',
          body: ssh ? { revision: expected, fail2ban_enabled: enabled } : { revision: expected, enabled },
        }),
      );
      if (id !== seq.current) return;
      set(next);
      say(t('Выбор сохранён.', 'Preference saved.'));
    } catch (e) {
      if (id !== seq.current) return;
      say(
        e instanceof APIError && e.status === 409
          ? t(
              'Настройки изменились в другой вкладке. Проверьте текущее состояние.',
              'Settings changed in another tab. Check the current state.',
            )
          : t(
              'Изменение не подтверждено. Проверьте состояние.',
              'Change not confirmed. Check the current state.',
            ),
      );
      refresh((n) => n + 1);
    } finally {
      writing.current = false;
      lock(false);
    }
  }
  const title = t('Автоматическая защита', 'Automatic protection');
  if (!data)
    return (
      <Card>
        <div className={s.line}>
          <b>{title}</b>
          <span role="status">
            {error ? t('Состояние недоступно', 'Status unavailable') : t('Проверяем…', 'Checking…')}
          </span>
          {error && (
            <Button variant="outline" size="sm" onClick={() => refresh((n) => n + 1)}>
              {t('Повторить', 'Retry')}
            </Button>
          )}
        </div>
      </Card>
    );
  const { settings, ssh_guard, notification } = data;
  const on = !settings.protection_paused;
  const separate = ssh_guard?.startsWith('optin_') || settings.fail2ban_enabled === true;
  const sshOn = settings.fail2ban_enabled === true;
  const pending = separate
    ? (sshOn && ssh_guard === 'optin_off') || (!sshOn && ssh_guard === 'optin_on')
    : (on && ssh_guard === 'paused') || (!on && ssh_guard === 'active');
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
            : t('Включены', 'Enabled');
  return (
    <Card className={s.root} data-protection>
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
        {separate ? t(
          'Лимиты на источник и оповещения владельца. Защита SSH включается отдельно.',
          'Per-source limits and owner alerts. SSH protection has its own switch.',
        ) : t(
          'Лимиты на источник, правило SSH от AxottleV2 и оповещения владельца. Выбор сохраняется после перезапуска.',
          'Per-source limits, the AxottleV2 SSH rule and owner alerts. Your choice persists after restart.',
        )}
      </p>
      {confirm !== undefined && (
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
              <span>{sshOn ? t('Включён', 'Enabled') : t('Выключен', 'Off')}</span>
              <button
                type="button"
                className={s.switch}
                role="switch"
                aria-label="Fail2Ban · SSH"
                aria-checked={sshOn}
                aria-describedby="ssh-protection-help"
                disabled={busy || confirm !== undefined || !!sshChange || (!sshOn && ssh_guard !== 'optin_off')}
                onClick={() => askSSH({ revision: settings.revision, enable: !sshOn })}
              >
                <span />
              </button>
            </div>
          </div>
          <p id="ssh-protection-help">
            {t(
              'После 5 ошибок входа по SSH за 10 минут IP-адрес блокируется на 15 минут. Правило действует только на сервере панели.',
              'Five failed SSH logins in 10 minutes block that IP for 15 minutes on the panel host only.',
            )}
          </p>
          {sshChange && (
            <div className={s.confirm} role="group" aria-label="Fail2Ban">
              <b>{sshChange.enable ? t('Включить Fail2Ban?', 'Enable Fail2Ban?') : t('Выключить Fail2Ban?', 'Disable Fail2Ban?')}</b>
              <p>{sshChange.enable
                ? t('Проверьте доступ к консоли хостера на случай блокировки своего IP.', 'Check that you have console access in case your own IP is blocked.')
                : t('Блокировка IP через это правило прекратится. Сбор статистики продолжится.', 'This rule will stop blocking IPs. Monitoring will continue.')}</p>
              <div className={s.line}>
                <Button size="sm" variant="outline" onClick={() => askSSH(undefined)}>
                  {t('Отмена', 'Cancel')}
                </Button>
                <Button size="sm" onClick={() => change(sshChange.enable, sshChange.revision, true)}>
                  {sshChange.enable ? t('Включить Fail2Ban', 'Enable Fail2Ban') : t('Выключить Fail2Ban', 'Disable Fail2Ban')}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <div className={s.status}>
        {[
          [
            t('Лимиты на источник', 'Per-source limits'),
            on ? t('Включены', 'Enabled') : t('На паузе', 'Paused'),
          ],
          [
            t('Сводка SSH', 'SSH summary'),
            data.ssh ? t('Поступает', 'Reporting') : t('Нет данных', 'No data'),
          ],
          ['Fail2Ban', pending ? t('Применяется…', 'Applying…') : (guard[ssh_guard] ?? guard.unknown)],
          ['Telegram', tg],
        ].map(([k, v]) => (
          <div key={k}>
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
      {pending && (
        <p>
          {t(
            'Служба сверяет правило SSH каждые 30 секунд.',
            'The host checks the SSH rule every 30 seconds.',
          )}
        </p>
      )}
      {ssh_guard === 'external' && (
        <p>
          {t(
            'Правило SSH настроено на сервере отдельно и продолжает работать при паузе.',
            'The host manages SSH separately and keeps its rule during a pause.',
          )}
        </p>
      )}
      <div className={s.line}>
        <a href="/new/security?tab=server">
          {t('Сервер, лимиты и оповещения', 'Server, limits and alerts')}
          <ArrowUpRight size={15} />
        </a>
        <span role="status">{note}</span>
      </div>
    </Card>
  );
}
