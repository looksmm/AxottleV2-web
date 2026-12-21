'use client';
import Link from 'next/link';
import { useSession, useText } from '@/lib/state';
import { RoutingEditor } from '@/components/new/routing/editor';
import { SectionIntro } from '@/components/new/section-intro';

export default function GeoAssetsPage() {
  const { project, scope, can } = useSession();
  const t = useText();
  if (!project || !can('geo_assets.view')) {
    return <div data-routing={project ? 'denied' : 'empty'}>
      <SectionIntro art="network" title={t('Маршрутизация','Routing')} context={project?.name}
        description={project
          ? t('Нет доступа к маршрутизации в этом проекте. Обратитесь к владельцу проекта.', 'Routing access denied. Contact the project owner.')
          : t('Выберите проект, чтобы увидеть его правила и подписки.', 'Select a project to view routing rules and subscriptions.')}
        actions={!project && <Link className="underline underline-offset-4" href="/new/projects">{t('Выбрать проект','Choose project')}</Link>}/>
    </div>;
  }
  return <RoutingEditor key={scope + project.id} project={project.id} name={project.name} />;
}
