'use client';
import { SectionIntro } from '../section-intro';
import type { ReactNode } from 'react';
import { SectionNav, SectionCount } from '../section-nav';
import Link from 'next/link';
import { Archive, Box, ChartColumn, Layers, Network } from 'lucide-react';
import { useSession, useText } from '@/lib/state';
import { usePresentation } from '@/lib/presentation';
import s from './configs.module.css';

const tabs = [
  ['flows', 'Flow', 'Flows', '/new/connection-units', Layers],
  ['pools', 'Пулы', 'Pools', '/new/node-groups', Network],
  ['overview', 'Обзор', 'Overview', '/new/connection-units/verification', ChartColumn],
  ['resources', 'Ресурсы', 'Resources', '/new/haproxy', Box],
  ['archive', 'Архив', 'Archive', '/new/flows', Archive],
] as const;
type Tab = (typeof tabs)[number][0];

export function ConfigHeader({
  active,
  children,
  counts = {},
}: {
  active: Tab;
  children?: ReactNode;
  counts?: Partial<Record<Tab, number>>;
}) {
  const { can } = useSession(),
    t = useText();
  const { flow_archives, workspace_tools } = usePresentation();
  const archive = active === 'archive';
  const title = t('Конфиги', 'Configurations');
  return (
    <header className={s.header} data-config-section={active}>
      <SectionIntro
        art={active === 'resources' || archive ? 'box' : active === 'overview' ? 'pulse' : 'network'}
        title={archive ? t('Архив Flow', 'Flow archive') : title}
        description={
          {
            flows: t(
              'Схемы соединений, версии и привязки к нодам.',
              'Connection diagrams, revisions and assigned nodes.',
            ),
            pools: t(
              'Группы нод и правила распределения трафика.',
              'Node groups and traffic distribution policies.',
            ),
            resources: t(
              'Балансировщики, прокси и их связи с Flow.',
              'Load balancers, proxies and the flows that use them.',
            ),
            overview: t(
              'Состояние входов, туннелей и опубликованных конфигураций.',
              'Entry points, tunnels and deployed configurations.',
            ),
            archive: t(
              'Версии схем для восстановления. Импорт сохраняет копию без применения к нодам.',
              'Versioned diagrams for recovery. Import saves a copy without applying it to nodes.',
            ),
          }[active]
        }
        actions={children}
      />
      {workspace_tools === 'enabled' && (
        <SectionNav aria-label={title}>
          {tabs.map(
            ([id, ru, en, href, Icon]) =>
              (id === 'resources'
                ? can('connection_units.edit')
                : can('connection_units.view') && (id !== 'archive' || flow_archives === 'enabled')) && (
                <Link key={id} href={href} prefetch={false} aria-current={id === active ? 'page' : undefined}>
                  <Icon aria-hidden size={16} />
                  {t(ru, en)}
                  {counts[id] != null && <SectionCount>{counts[id]}</SectionCount>}
                </Link>
              ),
          )}
        </SectionNav>
      )}
    </header>
  );
}
