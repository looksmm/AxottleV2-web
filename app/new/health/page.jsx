'use client';

import { useState } from 'react';
import { useSession, useText } from '@/lib/state';
import { Button } from '@/components/new/button';
import { SectionIntro } from '@/components/new/section-intro';
import { canReadAvailability } from '@/components/new/operations/access.cjs';
import { Operations } from '@/components/new/operations/host';

export default function Page() {
  const { project, ready, scope, can, refresh, error } = useSession();
  const t = useText();
  const [busy, setBusy] = useState(false);
  if (!ready) return <p role="status">{t('Загружаем проект…', 'Loading project…')}</p>;
  if (project && canReadAvailability(can)) return <Operations key={scope} section="monitoring" />;
  const reason = !project
    ? t(
        'Выберите проект, чтобы увидеть его ноды и результаты проверок.',
        'Select a project to view nodes and check results.',
      )
    : t(
        'Нужны права на просмотр нод и доступ к мониторингу или настройкам.',
        'You need permission to view nodes and access monitoring or settings.',
      );
  return (
    <SectionIntro
      compact
      art="pulse"
      title={t('Доступность', 'Availability')}
      description={error || reason}
      actions={
        <div className="av-group">
          {!project && (
            <a className="text-[var(--axo-accent)]" href="/new/projects">
              {t('Проекты', 'Projects')}
            </a>
          )}
          <Button
            variant="outline"
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await refresh();
              } catch {
                /* The session supplies the localized reason. */
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('Обновить доступ', 'Refresh access')}
          </Button>
        </div>
      }
    />
  );
}
