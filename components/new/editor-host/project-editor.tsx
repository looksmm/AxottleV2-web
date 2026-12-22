'use client';

import { useEffect, useState } from 'react';
import { useSession, useText } from '@/lib/state';
import Script from 'next/script';
import { FolderOpen, LockKeyhole, RefreshCw } from 'lucide-react';
import { PageHeader } from '../feedback';
import { Button } from '../button';
import { InlineLoader } from '../state';
import { PanelEditor } from './index';
import { subscriptionAsset, watchSubscriptionEditor } from './subscription-asset';

const pages = {
  statuspage: { tag: 'axottle-statuspage', permission: 'statuspage.view' },
  'subscription-page': { tag: 'axottle-subpage', permission: 'subscription_page.view' },
};

export function ProjectEditor({ page }: { page: keyof typeof pages }) {
  const { project, scope, can } = useSession();
  const t = useText();
  const { tag, permission } = pages[page];
  const [script, setScript] = useState<'pending' | 'ready' | 'error'>('pending');
  const [revision, setRevision] = useState('');
  const [outdated, setOutdated] = useState(false);
  const status = page === 'statuspage';
  const allowed = can(permission);
  const watch = !status && allowed && !!project;
  useEffect(() => {
    if (!watch) return;
    return watchSubscriptionEditor(
      version => { setRevision(version); setScript('pending'); },
      () => setOutdated(true),
      () => setScript('error'),
    );
  }, [watch]);
  const src = status ? '/axottle-assets/statuspage.js' : revision && subscriptionAsset(revision);
  const title = status ? 'Statuspage' : t('Выдача подписок', 'Subscription delivery');
  const description = status
    ? t('Состояние сети и сообщения для клиентов.', 'Network status and service notices for customers.')
    : t('Серверы выдачи, домены и оформление страниц.', 'Delivery servers, domains and page design.');
  const state = !allowed ? 'denied' : !project ? 'empty' : outdated ? 'outdated' : script;
  const Icon = !allowed ? LockKeyhole : FolderOpen;

  return (
    <div className="min-w-0" data-editor-page={page} data-editor-state={state}>
      <PageHeader title={title} description={description} />
      {!allowed || !project ? (
        <div role="status" className="flex items-center gap-3 rounded-2xl border border-[var(--axo-border)] bg-[var(--axo-surface)] p-4 text-sm">
          <Icon size={20} className="shrink-0" />
          {allowed ? t('Выберите проект в меню панели.', 'Choose a project from the panel menu.')
            : t('У вас нет доступа к этому разделу.', 'You do not have access to this section.')}
        </div>
      ) : (
        <>
          {src && <Script
            key={src}
            src={src}
            onReady={() => {
              const registered = customElements.get(tag);
              if (!registered) setScript('error');
              else if (!status && (!('assetVersion' in registered) || registered.assetVersion !== revision)) setOutdated(true);
              else setScript('ready');
            }}
            onError={() => setScript('error')}
          />}
          {(outdated || script === 'error') && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--axo-border)] bg-[var(--axo-surface)] p-4 text-sm">
                {outdated
                  ? t('Редактор обновился. Сохраните изменения и перезагрузите страницу.', 'Editor updated. Save your changes and reload the page.')
                  : t('Не удалось загрузить редактор.', 'Could not load the editor.')}
                <Button variant="outline" type="button" leftIcon={<RefreshCw size={16} />} onClick={() => location.reload()}>
                  {t('Перезагрузить страницу', 'Reload page')}
                </Button>
              </div>
          )}
          {script === 'ready' && <PanelEditor tag={tag} key={scope} project={project.id} />}
          {state === 'pending' && <div role="status"><InlineLoader label={t('Загружаем редактор…', 'Loading the editor…')} /></div>}
        </>
      )}
    </div>
  );
}
