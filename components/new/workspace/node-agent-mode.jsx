'use client';
import { useState } from 'react';
import { request } from '@/lib/api';
import { useSession } from '@/lib/state';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { agentModeTarget, changeAgentMode } from './node-model.mjs';

export function NodeAgentMode({ node, listing }) {
  const { project, can } = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = agentModeTarget(node, project?.id, can);
  if (!target) return null;
  const withoutAgent = target === 'agentless';
  const label = withoutAgent ? 'Перейти в режим «Без агента»' : 'Вернуть режим с агентом';

  function close() {
    if (busy) return;
    setOpen(false);
    if (error) {
      setError('');
      listing.refresh();
    }
  }
  async function confirm() {
    if (busy || listing.loading) return;
    setBusy(true);
    try {
      await changeAgentMode(request, node, project.id, can, target);
      setOpen(false);
      listing.refresh();
    } catch (e) {
      setError(e.message || 'Не удалось изменить режим ноды.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={listing.loading} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && (
        <Dialog
          open
          size="sm"
          title={label + '?'}
          onClose={close}
          footer={error ? (
            <Button type="button" onClick={close}>Обновить список</Button>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>Отмена</Button>
              <Button type="button" loading={busy} disabled={listing.loading} onClick={confirm}>
                Подтвердить
              </Button>
            </>
          )}
        >
          <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
            <strong>{[node.name, node.ip || node.domain].filter(Boolean).join(' · ')}</strong>
            <p>
              {withoutAgent
                ? 'Панель отменит ожидающие задачи агента и перестанет ждать его отчёты о связи, нагрузке и службах. Внешние проверки сохранятся.'
                : 'Панель снова будет ждать отчёты агента и показывать предупреждения при потере связи.'}
            </p>
            <p>Нода останется в проекте. Установка и удаление агента не запускаются. Настройки SSH не изменятся.</p>
            {error && <p role="alert" className="text-[var(--axo-status-crit)]">{error}</p>}
          </div>
        </Dialog>
      )}
    </>
  );
}
