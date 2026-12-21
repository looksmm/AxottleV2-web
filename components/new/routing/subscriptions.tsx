import { Radio } from 'lucide-react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Input, FormField } from '../input';
import { Select } from '../select';
import { apps, hasConnection, type Props, type Delivery } from './model';
import { Switch } from './routes';
import s from './routing.module.css';

export type Operation = 'publish' | 'sync' | 'rollback' | 'resume' | 'pause' | 'legacy' | 'pin' | 'daily';
export function Subscriptions({
  data,
  draft: d,
  disabled,
  edit,
  act,
  dirty, invalid,
}: Props & { dirty: boolean; invalid: boolean; act: (v: Operation) => void }) {
  const t = useText(),
    pub = data.clients,
    pubOpts = pub?.options,
    prefs = d.delivery,
    rights = data.routing;
  const set = (opts: Partial<Delivery>) => edit({ delivery: { ...prefs, ...opts } });
  const connection = rights?.connections || [];
  const desc = pub?.pending
    ? t('Требуется откат', 'Rollback required')
    : pub
      ? pub.current
        ? t('Настройки синхронизированы', 'In sync')
        : t('Требуется обновление', 'Update required')
      : t('Выдача не подключена', 'Not connected');
  if (!rights?.allowed) return <section className={s.panel}><div className={s.part}>
    <h2>{t('Выдача подписок', 'Subscription delivery')}</h2>
    <p>{t('Для просмотра выдачи нужны права управления Remnawave, GeoAssets и публикации подписок.', 'Viewing delivery requires Remnawave and GeoAssets management and subscription publishing access.')}</p>
  </div></section>;
  const connected = hasConnection(data,d);
  return (
    <section className={s.panel} data-delivery={pub ? pub.pending ? 'pending' : pub.current ? 'current' : 'outdated' : 'off'}>
      <div className={s.row}>
        <span className={s.icon}><Radio size={18}/></span>
        <div className={s.grow}>
          <h2>{t('Выдача подписок','Subscription delivery')}</h2>
          <p>{desc}{pub && !pubOpts?.auto && !pub.pending && t(' · Синхронизация на паузе', ' · Sync paused')}</p>
        </div>
      </div>
        <div className={s.pad}>
          <FormField label={t('Имя клиентского профиля', 'Client profile name')}>
            <Input
              aria-label={t("Имя клиентского профиля", "Client profile name")}
              value={d.profile.name}
              readOnly={disabled}
              onChange={(e) => edit({ profile: { ...d.profile, name: e.target.value } })}
            />
          </FormField>
          <p>
            {t(
              'В полные JSON Xray входят все правила. Happ и INCY могут получать адреса геобаз. Для Mihomo, Stash, Clash и sing-box публикуются только списки Direct.',
              'Full Xray JSON includes all rules. Happ and INCY support geofile URLs. Mihomo, Stash, Clash and sing-box receive only Direct lists.',
            )}
          </p>
          {pub && pubOpts ? (
            <>
              <b>{(pubOpts.clients || []).map((k) => apps[k as keyof typeof apps] || k).join(' · ')}</b>
              {pub.note && <p>{t('При последней синхронизации появились замечания. Проверьте состояние подписок.', 'The last sync reported issues. Check subscriptions.')}</p>}
              {!!pub.skipped?.length && <p>{t('Пропущено при публикации ', 'Skipped during publication ')}{pub.skipped.length}</p>}
              {dirty && (
                <p>
                  {t(
                    'Для управления выдачей сохраните или отмените правки.',
                    'Save or discard changes to manage subscriptions.',
                  )}
                </p>
              )}
              {pub.tag !== 'inline' && (
                <p>
                  {t('Версия в выдаче', 'Published version')} {pub.tag} ·{' '}
                  {pubOpts.updates
                    ? t('Ежедневная проверка', 'Daily updates')
                    : t('Версия закреплена', 'Pinned version')}
                </p>
              )}
              <div className={s.actions}>
                {!pub.pending && (
                  <>
                    {(!pubOpts.auto || !pub.current) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled || dirty}
                        onClick={() => act('sync')}
                      >
                        {t('Обновить подписки', 'Sync subscriptions')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={disabled || dirty}
                      onClick={() => act(pubOpts.auto ? 'pause' : 'resume')}
                    >
                      {pubOpts.auto
                        ? t('Остановить синхронизацию', 'Pause sync')
                        : t('Обновлять при сохранении', 'Sync on save')}
                    </Button>
                    {pub.current && pubOpts.auto && pub.tag !== 'inline' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={disabled || dirty}
                        onClick={() => act(pubOpts.updates ? 'pin' : 'daily')}
                      >
                        {pubOpts.updates
                          ? t('Закрепить выбранную версию', 'Pin selected version')
                          : t('Обновлять базы ежедневно', 'Update geofiles daily')}
                      </Button>
                    )}
                  </>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled || dirty}
                  onClick={() => act('rollback')}
                >
                  {pub.pending
                    ? t('Откатить подключение', 'Roll back')
                    : t('Отключить правила выдачи', 'Disconnect delivery rules')}
                </Button>
              </div>
            </>
          ) : (
            <>
              {connection.length > 0 ? (
                <FormField label="Remnawave">
                  <Select
                    ariaLabel="Remnawave"
                    value={prefs.connection}
                    disabled={disabled}
                    options={connection.map((c) => ({ value: c.id, label: c.name }))}
                    onChange={(v) => set(v === data.delivery?.connection ? { connection:v, sources:data.delivery.sources || {}, page:data.delivery.page } : { connection: v, sources: {}, page:undefined })}
                  />
                </FormField>
              ) : (
                <p>
                  {t(
                    'Подключите Remnawave в проекте для выдачи клиентам.',
                    'Connect Remnawave to enable delivery.',
                  )}
                </p>
              )}
              {!!connection.length && !connected && <p>{t('Выберите действующее подключение Remnawave для публикации.', 'Choose an available Remnawave connection to publish.')}</p>}
              <div className={s.row}>
                {t('Все совместимые приложения', 'All supported clients')}
                <Switch
                  name={t('Все приложения', 'All apps')}
                  disabled={disabled}
                  on={prefs.all}
                  change={(all) => set({ all })}
                />
              </div>
              {!prefs.all && (
                <div className={s.apps}>
                  {Object.entries(apps).map(([id, name]) => (
                    <label key={id}>
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={prefs.clients.includes(id)}
                        onChange={(e) =>
                          set({
                            clients: e.target.checked
                              ? [...prefs.clients, id]
                              : prefs.clients.filter((v) => v !== id),
                          })
                        }
                      />{' '}
                      {name}
                    </label>
                  ))}
                </div>
              )}
              <div className={s.row}>
                {t('Обновлять при сохранении', 'Sync on save')}
                <Switch
                  name={t('Синхронизация', 'Auto sync')}
                  disabled={disabled}
                  on={prefs.auto}
                  change={(auto) => set({ auto })}
                />
              </div>
              <div className={s.actions}>
                <Button
                  variant="outline"
                  disabled={disabled || invalid || !connected || (!prefs.all && !prefs.clients.length)}
                  onClick={() => act('publish')}
                >
                  {t('Подключить выдачу', 'Connect subscriptions')}
                </Button>
                {rights.link && (
                  <Button variant="outline" disabled={disabled || dirty} onClick={() => act('legacy')}>
                    {t('Отключить отдельное правило Happ', 'Disconnect standalone Happ rule')}
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
    </section>
  );
}
