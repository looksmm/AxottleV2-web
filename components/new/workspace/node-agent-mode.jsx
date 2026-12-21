'use client';
import { useRef, useState } from 'react';
import { request } from '@/lib/api';
import { unavailable } from './node-workspace.mjs';
import { useSession, useText } from '@/lib/state';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { agentModeTarget, changeAgentMode } from './node-model.mjs';

export function NodeAgentMode({ node, listing }) {
  const { project, can } = useSession(),
    t = useText(),
    pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = agentModeTarget(node, project?.id, can);
  if (!target) return null;
  const withoutAgent = target === 'agentless';
  const label = withoutAgent
    ? t('Перейти в режим «Без агента»', 'Switch to agentless mode')
    : t('Вернуть режим с агентом', 'Restore agent mode');

  function close() {
    if (busy) return;
    setOpen(false);
    if (error) {
      setError('');
      listing.refresh();
    }
  }
  async function confirm() {
    if (busy || listing.loading || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await changeAgentMode(
        (url, options) => request(url, { ...options, signal: AbortSignal.timeout(20000) }),
        node,
        project.id,
        can,
        target,
      );
      setOpen(false);
      listing.refresh();
    } catch (e) {
      setError(
        e.status === 409
          ? t(
              e.message || 'Проверьте состояние агента.',
              'The node is busy or its agent was recently active. Check the latest status.',
            )
          : unavailable(e, t),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={listing.loading}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      {open && (
        <Dialog
          open
          size="sm"
          title={label + '?'}
          onClose={close}
          footer={
            error ? (
              <Button type="button" onClick={close}>
                {t('Обновить список', 'Refresh list')}
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" disabled={busy} onClick={close}>
                  {t('Отмена', 'Cancel')}
                </Button>
                <Button type="button" loading={busy} disabled={listing.loading} onClick={confirm}>
                  {t('Подтвердить', 'Confirm')}
                </Button>
              </>
            )
          }
        >
          <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
            <strong>{[node.name, node.ip || node.domain].filter(Boolean).join(' · ')}</strong>
            <p>
              {withoutAgent
                ? t(
                    'Панель отменит ожидающие задачи агента и перестанет ждать его отчёты о связи, нагрузке и службах. Внешние проверки сохранятся.',
                    'The panel will cancel pending agent tasks and stop expecting heartbeats, metrics and service reports. External checks will continue.',
                  )
                : t(
                    'Панель снова будет ждать отчёты агента и показывать предупреждения при потере связи.',
                    'The panel will expect agent reports and show alerts when the connection is lost.',
                  )}
            </p>
            <p>
              {t(
                'Нода останется в проекте. Установка и удаление агента не запускаются. Настройки SSH не изменятся.',
                'The node stays in this project. No software or SSH settings will be changed.',
              )}
            </p>
            {error && (
              <p role="alert" className="text-[var(--axo-status-crit)]">
                {error}
              </p>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
