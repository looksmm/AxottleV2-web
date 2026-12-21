'use client';

import { useState } from 'react';
import { useSession, useText } from '@/lib/state';
import Script from 'next/script';
import { FolderOpen, LockKeyhole, RefreshCw } from 'lucide-react';
import { PageHeader } from '../feedback';
import { Button } from '../button';
import { InlineLoader } from '../state';
import { PanelEditor } from './index';

const pages = {
  statuspage: { tag: 'axottle-statuspage', permission: 'statuspage.view' },
  'subscription-page': { tag: 'axottle-subpage', permission: 'subscription_page.view' },
};

export function ProjectEditor({ page }: { page: keyof typeof pages }) {
  const { project, scope, can } = useSession();
  const t = useText();
  const { tag, permission } = pages[page];
  const [script, setScript] = useState<'pending' | 'ready' | 'error'>('pending');
  const status = page === 'statuspage';
  const allowed = can(permission);
  const title = status ? 'Statuspage' : t('Выдача подписок', 'Subscription delivery');
  const description = status
    ? t('Состояние сети и сообщения для клиентов.', 'Network status and service notices for customers.')
    : t('Основной сервер, домены партнёров и оформление страниц.', 'Main server, partner domains and page design.');
  const state = !allowed ? 'denied' : !project ? 'empty' : script;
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
          <Script
            src={'/axottle-assets/' + page + '.js'}
            onReady={() => setScript(customElements.get(tag) ? 'ready' : 'error')}
            onError={() => setScript('error')}
          />
          {script === 'ready' ? <PanelEditor tag={tag} key={scope} project={project.id} /> :
            script === 'error' ? (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--axo-border)] bg-[var(--axo-surface)] p-4 text-sm">
                {t('Не удалось загрузить редактор.', 'Could not load the editor.')}
                <Button variant="outline" type="button" leftIcon={<RefreshCw size={16} />} onClick={() => location.reload()}>
                  {t('Перезагрузить страницу', 'Reload page')}
                </Button>
              </div>
            ) : <div role="status"><InlineLoader label={t('Загружаем редактор…', 'Loading the editor…')} /></div>}
        </>
      )}
    </div>
  );
}
