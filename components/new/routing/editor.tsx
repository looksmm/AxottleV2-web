'use client';
import { useState } from 'react';
import { Database, Route, Eye, RefreshCw, Radio, CircleAlert, CheckCircle2 } from 'lucide-react';
import { useText } from '@/lib/state';
import { PanelEditor } from '../editor-host';
import { Button } from '../button';
import { SectionNav, StatusLabel } from '../section-nav';
import { SectionIntro, Facts } from '../section-intro';
import { Dialog } from '../dialog';
import { keys, list, type Tab } from './model';
import { Routes, Result } from './routes';
import { Assets } from './assets';
import { DeliveryCheck } from './delivery-check';
import { Subscriptions } from './subscriptions';
import { useEditor } from './use-editor';
import s from './routing.module.css';

export function RoutingEditor({ project, name }: { project: string; name: string }) {
  const t = useText();
  const [tab, setTab] = useState<Tab>('manual');
  const { probe, verify, clearProbe, data: saved, draft: d, dirty, writing, disabled, editable, job, error, denied, notice, review,
    question: op, invalid, blocked, newer, close, ask, edit, load, check, preview, confirm, act } = useEditor(project);
  const title = t('Маршрутизация', 'Routing');
  const busy = !!job;
  if (!d || !saved) return (
    <div data-routing={denied ? 'denied' : error ? 'error' : 'loading'} aria-busy={busy}>
      <SectionIntro art="network" context={name} title={title}
        description={denied ? <span role="alert">{t('Доступ к маршрутизации закрыт. Проверьте права в этом проекте.', 'Routing access denied. Check your permissions for this project.')}</span>
          : error ? <span role="alert">{error}</span> : <span role="status">{t('Загружаем настройки…', 'Loading settings…')}</span>}
        actions={(error || denied) && <Button variant="outline" loading={busy} onClick={load}>{t('Повторить', 'Retry')}</Button>} />
    </div>
  );
  const props = { data: saved, draft: d, edit, disabled };
  const labels = { manual: t('Маршруты','Routes'), geo: 'GeoAssets', subscriptions: t('Подписки','Subscriptions') };
  const tabs = { manual: Route, geo: Database, subscriptions: Radio };
  const info = review?.snapshot;
  const syncFailed = saved.routing?.failed || saved.templates?.current === false;
  const delivery = saved.clients;
  const publication = !saved.routing?.allowed ? t('Нет данных','Unavailable') :
    delivery?.pending ? t('Нужен откат','Rollback needed') :
    !delivery ? t('Не подключена','Not connected') :
    !delivery.current ? t('Не обновлена','Out of sync') :
    delivery.options.auto ? t('Синхронизирована','In sync') : t('На паузе','Paused');
  const progress = {
    load: t('Сверяем настройки…','Checking settings…'),
    preview: t('Проверяем шаблоны Xray…','Checking Xray templates…'),
    check: t('Проверяем файлы…','Checking files…'),
    save: t('Сохраняем настройки…','Saving settings…'),
    verify: t('Сверяем выдачу с Remnawave…', 'Comparing the subscription with Remnawave…'),
    clients: t('Проверяем состояние выдачи…','Checking delivery…')
  };
  const prompts = {
    rollback: t(
      'Убрать добавленные правила выдачи и их копии шаблонов?',
      'Remove delivery rules and their template copies?',
    ),
    sync: t('Обновить подписки из сохранённых настроек?', 'Sync saved settings?'),
    pause: t('Остановить синхронизацию и ежедневную проверку баз?', 'Pause sync and daily updates?'),
    resume: t('Обновлять подписки при следующем сохранении?', 'Sync subscriptions on the next save?'),
    legacy: t('Восстановить прежнее правило Happ?', 'Restore the previous Happ rule?'),
    pin: t('Использовать закреплённую версию проекта?', 'Use the project release?'),
    daily: t(
      'Ежедневно проверять новую версию и обновлять выдачу при наличии всех групп?',
      'Check daily and update only if all groups exist?',
    ),

    discard: newer
      ? t('Загрузить настройки сервера вместо черновика? Все местные правки будут потеряны.', 'Load the server settings and discard all local edits?')
      : t('Вернуться к сохранённым настройкам? Правки во всех трёх разделах будут потеряны.', 'Restore saved settings? Edits across all three sections will be lost.'),
    clear: t('Будут очищены все шесть списков и выключен BitTorrent Direct.', 'Clear all six lists and switch off BitTorrent Direct?'),
    recommended: t('Все ручные списки, DNS, стратегия доменов и BitTorrent заменятся рекомендуемыми настройками.', 'Replace all manual lists, DNS, domain strategy and BitTorrent with recommended settings?')
  };
  return <PanelEditor tag="div" project={project} hasChanges={dirty} saving={writing}>
    <div className={s.root} data-routing={editable ? 'ready' : 'readonly'} data-dirty={dirty} data-busy={busy}>
      <SectionIntro className={s.intro} art={tab === 'geo' ? 'globe' : 'network'} compact
        context={<><span>{name}</span><StatusLabel tone={dirty || blocked ? 'warn' : 'muted'}>{blocked ? t('Нужна сверка','Check required') :
          dirty ? t('Черновик', 'Draft') : !editable ? t('Только просмотр','Read only') : saved.version ? t('Версия ', 'Version ') + saved.version : t('Первая настройка','Initial setup')}</StatusLabel></>}
        title={title}
        actions={<>
          {editable && <Button leftIcon={<Eye size={16}/>} disabled={disabled || !!invalid} onClick={() => preview()}>{t('Предпросмотр', 'Preview')}</Button>}
          {dirty ? !blocked && <Button variant="outline" disabled={disabled} onClick={() => ask('discard')}>{t('Отменить правки', 'Discard changes')}</Button>
            : !blocked && <Button variant="outline" disabled={busy} leftIcon={<RefreshCw size={15}/>} onClick={load}>{t('Обновить','Refresh')}</Button>}
        </>}
        footer={<Facts items={[
          [t('Маршруты','Routes'), saved.settings.routes_enabled ? t('Включены','Enabled') : t('Выключены','Off')],
          ['GeoAssets', saved.settings.geo_enabled ? saved.settings.tag : t('Выключены','Off')],
          [t('Шаблоны Xray','Xray templates'), !saved.templates ? t('Нет данных','Unavailable') : saved.templates.current ? t('Проверено ', 'Checked ') + saved.templates.total : t('Нужна сверка','Check required')],
          [t('Выдача','Delivery'), publication],
        ]}/>}/>
      <SectionNav className={s.tabs} aria-label={t('Разделы маршрутизации', 'Routing sections')}>
        {(Object.keys(tabs) as Tab[]).map((key) => {
          const Icon = tabs[key];
          return <button key={key} type="button" aria-pressed={tab === key} data-routing-tab={key} onClick={() => setTab(key)}>
            <Icon aria-hidden size={16}/>{labels[key]}
          </button>;
        })}
      </SectionNav>
      {!editable && <div className={s.message} role="status">
        <CircleAlert size={18}/><span>{t('Для редактирования нужен доступ к управлению GeoAssets и Remnawave, изменению Flow и публикации подписок.', 'Editing requires permission to manage GeoAssets and Remnawave, edit Flows and publish subscriptions.')}</span>
      </div>}
      {syncFailed && !blocked && <div className={s.message} role="alert"><CircleAlert size={18}/>
        <span>{saved.routing?.allowed ?
          t('Синхронизация не подтверждена. Проверьте шаблоны и выдачу, затем повторите сохранение.', 'Sync unconfirmed. Check templates and delivery, then save again.') :
          t('Не удалось проверить подключение Remnawave. Обновите данные.', 'Could not verify Remnawave. Refresh the settings.')}</span>
      </div>}
      {(error || blocked) && <div className={s.message} role="alert" data-routing-blocked={blocked}>
        <CircleAlert size={18}/><span>
          {error || (newer ? t('На сервере изменились настройки или выдача. Версия ', 'Server settings or delivery changed. Version ') + newer.version : t('Проверьте состояние на сервере.', 'Check the server state.'))}
          {dirty && ' ' + t('Черновик сохранён в этой вкладке.', 'Your draft is still in this tab.')}
        </span>
        {blocked && <Button disabled={busy} variant="outline" size="sm" onClick={newer ? () => ask('discard') : load}>
          {newer ? t('Загрузить с сервера','Load server version') : t('Сверить с сервером', 'Check server state')}
        </Button>}
      </div>}
      {invalid && !blocked && <div className={s.message} role="alert"><CircleAlert size={18}/><span>{invalid.text}</span>
        {invalid.tab !== tab && <Button size="sm" variant="outline" onClick={() => setTab(invalid.tab)}>{labels[invalid.tab]}</Button>}
      </div>}
      {(job || notice) && <div role="status" className={s.message}>{job ? <RefreshCw size={16}/> : <CheckCircle2 size={16}/>}<span>{job ? progress[job] : notice}</span></div>}
      <div className={s.layout}>
        <div className={s.stack}>
          <div className={s.stack} hidden={tab !== 'manual'}><Routes {...props} ask={ask} /></div>
          <div className={s.stack} hidden={tab !== 'geo'}><Assets {...props} check={check} busy={job === 'check'} /></div>
          <div className={s.stack} hidden={tab !== 'subscriptions'}>
            <Subscriptions {...props} dirty={dirty} act={act} invalid={!!invalid}/>
            {editable && <DeliveryCheck key={saved.project_id + '/' + saved.version} data={saved}
              {...{ probe, verify, clearProbe }} disabled={disabled || dirty} busy={job === 'verify'} />}
          </div>
        </div>
        <Result draft={d} zones={saved.russian_zones} dirty={dirty} />
      </div>
      <Dialog
        open={!!review || !!op}
        onClose={() => {
          if (!busy) close();
        }}
        panelClassName={s.dialog} title={op === 'discard' ? t('Отменить правки?', 'Discard changes?') : op === 'clear' || op === 'recommended' ? t('Заменить фильтры?', 'Replace filters?') : op ? t('Управление выдачей', 'Delivery') : t('Проверка изменений', 'Review changes')}
        footer={
          <>
            <Button variant="outline" disabled={busy} onClick={close}>
              {t('Отмена', 'Cancel')}
            </Button>
            <Button
              loading={busy}
              variant={op && ['rollback','legacy','discard','clear'].includes(op) ? 'danger' : 'primary'}
              onClick={confirm}
            >
              {op === 'discard' ? t('Сбросить', 'Discard') : op
                ? t('Подтвердить', 'Confirm')
                : review?.body.save_only
                  ? t('Сохранить и подключить', 'Save and publish')
                  : t('Сохранить', 'Save')}
            </Button>
          </>
        }
      >
        {op ? (
          <p>{prompts[op]}</p>
        ) : (
          info && (
            <div className={s.stack}>
              <p>
                {t(
                  'Обновятся только управляемые шаблоны Xray этого проекта. Новые Flow наследуют выбранные настройки.',
                  'Only managed Xray templates will be updated. New Flows inherit these settings.',
                )}
              </p>
              <div className={s.review}>
                <div>
                  {t('Профиль', 'Profile')}<b>{info.profile.name}</b>
                </div>
                <div>
                  {t('Изменится шаблонов', 'Changed templates')}
                  <b>
                    {info.templates?.changed} / {info.templates?.total}
                  </b>
                </div>
                <div>
                  {t('Ручные условия', 'Manual rules')}
                  <b>
                    {d.manual ? keys.reduce((a, k) => a + list(d.fields[k]).length, 0) : t('Выкл.', 'Off')}
                  </b>
                </div>
                <div>
                  GeoAssets
                  <b>
                    {d.geo
                      ? d.release?.tag + ' · ' + d.groups.length + t(' групп', ' groups')
                      : t('Выкл.', 'Off')}
                  </b>
                </div>
                <div>
                  BitTorrent<b>{info.policy.torrent ? 'Direct' : t('По Flow', 'Flow')}</b>
                </div>
                <div>
                  DNS<b>{d.manual ? Object.values(d.dns).join(' · ') : t('По Flow', 'Flow')}</b>
                </div>
              </div>
              {saved.version > 0 && !saved.all_flows && (
                <p>{t('Сейчас правила охватывают только выбранные Flow. После сохранения они станут общими для всего проекта.', 'Saving will extend these rules from selected Flows to the entire project.')}</p>
              )}
              {d.geo && (
                <p>
                  {t(
                    'Без подходящих геофайлов клиент Xray может не запуститься. Проверьте получение баз в приложениях.',
                    'Xray may fail without compatible geofiles. Verify delivery to client apps.',
                  )}
                </p>
              )}
              {review?.body.save_only ? (
                <p>
                  {t(
                    'Правила подписок Remnawave обновятся для выбранных приложений.',
                    'Remnawave subscription rules will change for selected clients.',
                  )}
                </p>
              ) : (
                saved.clients && (
                  <p>
                    {saved.clients.options.auto
                      ? t(
                          'Включена автоматическая синхронизация выдачи.',
                          'Delivery will sync automatically.',
                        )
                      : t(
                          'Синхронизация приостановлена. Отдельно обновите выдачу после сохранения.',
                          'Delivery paused. Sync separately after saving.',
                        )}
                  </p>
                )
              )}
              <details>
                <summary>{t('Итоговые настройки Xray', 'Effective Xray settings')}</summary>
                <pre className={s.json}>{JSON.stringify(info.policy, null, 2)}</pre>
              </details>
            </div>
          )
        )}
      </Dialog>
    </div>
  </PanelEditor>;
}
