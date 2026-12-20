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
  settings: { revision: number; protection_paused: boolean; telegram: boolean };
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
        }
      }
    }, 15000);
    return () => {
      ++seq.current;
      ctrl.abort();
      stop();
    };
  }, [revision]);
  async function change(enabled: boolean, expected: number) {
    if (writing.current) return;
    writing.current = true;
    const id = ++seq.current;
    ask(undefined);
    lock(true);
    say('');
    try {
      const next = checked(
        await request<State>('panel/security', {
          method: 'PATCH',
          project: '',
          body: { revision: expected, enabled },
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
  const pending = (on && ssh_guard === 'paused') || (!on && ssh_guard === 'active');
  const GuardIcon = on ? ShieldCheck : ShieldAlert;
  const guard: Record<string, string> = {
    active: t('Правило включено', 'Rule enabled'),
    paused: t('Правило на паузе', 'Rule paused'),
    external: t('Управляет сервер', 'Managed by host'),
    unavailable: t('Правило недоступно', 'Rule unavailable'),
    unknown: t('Нет подтверждения', 'Unconfirmed'),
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
            disabled={busy || confirm !== undefined}
            onClick={() => (on ? ask(settings.revision) : void change(true, settings.revision))}
          >
            <span />
          </button>
        </div>
      </div>
      <p id="protection-help">
        {t(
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
