import { useState } from 'react';
import { ChevronDown, ScanLine } from 'lucide-react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { FormField, Input } from '../input';
import { Select } from '../select';
import { StatusLabel } from '../section-nav';
import { apps, type Snapshot } from './model';
import {
  pathGroups,
  positionRanges,
  platforms,
  validQuery,
  verifyApps,
  type Mux,
  type Probe,
  type Query,
} from './probe';
import s from './routing.module.css';

function describe(code: string, t: ReturnType<typeof useText>) {
  const labels: Record<string, string> = {
    account: t('Выберите активного пользователя', 'Choose an active account'),
    geo_header: t(
      'В заголовках остался внешний маршрут или геобаза',
      'External routing or geofiles in headers',
    ),
    geo_file: t('В профиле осталась зависимость от геобаз', 'Profile still requires geofiles'),
    format: t('Проверьте формат ответа и лимит устройств', 'Check the response format and device limit'),
    catalog: t('Не удалось получить список Host', 'Host list unavailable'),
    catalog_limit: t('Каталог проверен не полностью', 'Incomplete catalog check'),
    host_binding: t('Не удалось однозначно определить Host', 'Ambiguous or missing Host'),
    template: t('Шаблон недоступен', 'Template unavailable'),
    routing: t('Правила маршрутизации', 'Routing rules'),
    dns: 'DNS',
    observatory: 'Observatory',
    burstObservatory: 'Burst Observatory',
    source_binding: t(
      'Проверьте привязки Host и настройки входа',
      'Check host bindings and inbound settings',
    ),
    outbounds: t('Список выходов', 'Outbound list'),
    outbound_tag: t('Пустой или повторный тег', 'Missing or duplicate tag'),
    selector: t('Селектор', 'Selector'),
    coverage: t('Состав маршрутов', 'Route coverage'),
    transport: t('Формат транспорта', 'Transport format'),
    address: t('Адрес', 'Address'),
    port: t('Порт', 'Port'),
    account_route: t('Пользователь или маршрут VLESS', 'User or VLESS route'),
    network: t('Транспорт', 'Transport'),
    security: t('Защита', 'Security'),
    reality: 'REALITY',
    vision: 'Vision',
    sni: 'SNI',
    host: 'Host',
    path: t('Путь', 'Path'),
    mode: t('Режим XHTTP', 'XHTTP mode'),
    alpn: 'ALPN',
    fingerprint: 'Fingerprint',
    grpc: 'gRPC',
    xmux: 'XMUX',
  };
  return Object.hasOwn(labels, code) ? labels[code] : t('Требуется проверка', 'Check required');
}
function MuxValues({ mux }: { mux: Mux }) {
  const t = useText(),
    v = mux.values;
  const source =
    mux.source === 'extra'
      ? 'extra'
      : mux.source === 'engine'
        ? t('ядро клиента', 'client core')
        : 'xhttpSettings';
  const values = [
    ['maxConnections', v.maxConnections],
    ['maxConcurrency', v.maxConcurrency],
    ['cMaxReuseTimes', v.cMaxReuseTimes],
    ['hMaxRequestTimes', v.hMaxRequestTimes],
    ['hMaxReusableSecs', v.hMaxReusableSecs ? v.hMaxReusableSecs + t(' с', ' s') : undefined],
    [
      'hKeepAlivePeriod',
      v.hKeepAlivePeriod === -1
        ? t('выключен', 'disabled')
        : v.hKeepAlivePeriod
          ? v.hKeepAlivePeriod + t(' с', ' s')
          : t('по умолчанию', 'default'),
    ],
  ];
  return (
    <div className={s.mux}>
      <small>XMUX · {source}</small>
      {mux.shadowed && (
        <StatusLabel tone="warn">
          {t('Секция extra перекрывает внешний XMUX', 'The extra section overrides the outer XMUX')}
        </StatusLabel>
      )}
      {mux.defaults ? (
        <p>
          {t('Лимиты выбирает версия Xray на устройстве.', 'Limits depend on the device’s Xray version.')}
        </p>
      ) : (
        <dl>
          {values.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v ?? t('не задано', 'unset')}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
export function IssuedReport({ probe: p }: { probe: Probe }) {
  const t = useText(),
    d = p.delivery;
  if (!d || d.issue)
    return (
      <p role="alert">
        {p.http > 0 && <>HTTP {p.http} · </>}
        {d?.issue
          ? describe(d.issue, t)
          : t(
              'Проверьте доступ к подписке, формат ответа и лимит устройств.',
              'Check access, the response format and device limit.',
            )}
      </p>
    );
  return (
    <>
      <div className={s.part} role="status">
        <StatusLabel tone={p.matched ? (d.legacy ? 'warn' : 'good') : 'bad'}>
          {!p.matched
            ? t('Есть расхождения', 'Differences found')
            : d.legacy
              ? t('Параметры совпали · старый формат', 'Settings match · legacy format')
              : t('Параметры совпали', 'Settings match')}
        </StatusLabel>
        <p className={s.probeStats}>
          <span>
            {t('Профилей', 'Profiles')} — {d.profiles?.length}
          </span>
          <span>HTTP {p.http}</span>
          <span>
            {t('Совпало маршрутов', 'Matching routes')} — {d.matched}/{d.checked}
          </span>
        </p>
        {!!d.legacy && (
          <p>
            {t('Выходов с vnext', 'Outbounds with vnext')} — {d.legacy}.{' '}
            {t(
              'Xray 26.12.22 и 26.12.31 отклоняют этот формат.',
              'Xray 26.12.22 and 26.12.31 reject this format.',
            )}
          </p>
        )}
        {d.flat_copy !== undefined && (
          <p>
            {d.flat_copy
              ? t(
                  'Core смог преобразовать все выходы в памяти. Проверка не меняет подписку и не сохраняет копию. Для отдельного файла используйте axottle xray-copy.',
                  'Core converted all outbounds in memory. The check leaves the subscription unchanged and saves no copy. Use axottle xray-copy to convert an exported file.',
                )
              : t(
                  'Безопасно преобразовать весь ответ не удалось. Проверьте нестандартные параметры шаблона и Host.',
                  'The full response could not be converted safely. Check custom settings in the template and Hosts.',
                )}
          </p>
        )}
      </div>
      {d.profiles?.map((row) => {
        const good = row.routes.filter((r) => !r.differences?.length).length;
        const bad =
          row.issues?.length ||
          row.expected !== good ||
          row.routes.length !== good ||
          row.routes.some((r) => r.legacy);
        return (
          <details key={row.index}>
            <summary>
              <b className={s.grow}>
                {t('Профиль', 'Profile')} {row.index}
              </b>
              <StatusLabel tone={bad ? 'warn' : 'good'}>
                {good}/{row.expected}
              </StatusLabel>
              <ChevronDown size={16} />
            </summary>
            <div className={s.pad}>
              {!!row.issues?.length && (
                <p role="alert">{row.issues.map((k) => describe(k, t)).join(' · ')}</p>
              )}
              {(row.shared_entry || row.shared_target) && (
                <p>
                  {row.shared_entry &&
                    t(
                      'В Remnawave совпадает адрес или вход. ',
                      'Remnawave reports a shared address or inbound. ',
                    )}
                  {row.shared_target &&
                    t(
                      'У маршрутов общая внешняя цель REALITY. ',
                      'Routes share an external REALITY target. ',
                    )}
                  {row.shared_with?.length ? (
                    <>
                      {t('Связанные профили', 'Related profiles')} · {positionRanges(row.shared_with)}
                    </>
                  ) : (
                    t(
                      'При сбое могут пострадать сразу несколько маршрутов.',
                      'Several paths may fail together.',
                    )
                  )}
                </p>
              )}
              {pathGroups(row.routes).map(({ route: r, positions }) => (
                <div className={s.routeCheck} key={r.index}>
                  <b>
                    {!r.network
                      ? t('Неизвестный транспорт', 'Unknown transport')
                      : r.network === 'grpc'
                        ? 'gRPC'
                        : r.network.toUpperCase()}{' '}
                    {r.security.toUpperCase()}
                    {r.vision ? ' · Vision' : ''}
                    {r.mode ? ' · ' + r.mode + (r.mode !== r.effective ? ' → ' + r.effective : '') : ''}
                    {r.legacy ? ' · vnext' : ''}
                  </b>
                  <small>
                    {t('Позиции в outbounds', 'Positions in outbounds')} · {positionRanges(positions)}
                  </small>
                  {!!r.differences?.length && (
                    <p role="alert">
                      {t('Расхождения', 'Differences')} ·{' '}
                      {r.differences.map((k) => describe(k, t)).join(' · ')}
                    </p>
                  )}
                  {r.xmux && <MuxValues mux={r.xmux} />}
                </div>
              ))}
            </div>
          </details>
        );
      })}
    </>
  );
}

type Props = {
  data: Snapshot;
  disabled: boolean;
  busy: boolean;
  probe?: Probe;
  verify: (q: Query) => void;
  clearProbe: () => void;
};
export function DeliveryCheck({ data, disabled, busy, probe, verify, clearProbe }: Props) {
  const t = useText(),
    available = verifyApps(data);
  const [user, setUser] = useState(''),
    [choice, setChoice] = useState(''),
    [os, setOS] = useState('android');
  const app = available.find((v) => v === choice) ?? available[0];
  if (!app) return null;
  const query = { username: user.trim(), app, os: app === 'xray' ? 'android' : os };
  const allowed = !disabled && validQuery(data, query);
  return (
    <section className={s.panel} aria-busy={busy} data-issued-check="">
      <div className={s.row}>
        <span className={s.icon}>
          <ScanLine size={18} />
        </span>
        <div className={s.grow}>
          <h2>{t('Проверка выдачи', 'Delivery check')}</h2>
          <p>
            {t(
              'Сверьте готовый JSON с шаблоном, Host и входами Remnawave. Номера профилей идут в порядке подписки.',
              'Compare the issued JSON with the Remnawave template, Hosts and inbounds. Profile numbers follow the subscription order.',
            )}
          </p>
        </div>
      </div>
      <form
        className={s.pad}
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          if (allowed) verify(query);
        }}
      >
        <FormField label={t('Логин тестового пользователя Remnawave', 'Remnawave test username')}>
          <Input
            aria-label={t('Логин тестового пользователя Remnawave', 'Remnawave test username')}
            autoCapitalize="none"
            spellCheck={false}
            autoComplete="off"
            maxLength={64}
            disabled={disabled}
            value={user}
            onChange={(e) => {
              clearProbe();
              setUser(e.target.value);
            }}
          />
        </FormField>
        <div className={s.probePicker}>
          <FormField label={t('Приложение', 'App')}>
            <Select
              ariaLabel={t('Приложение', 'App')}
              disabled={disabled}
              options={available.map((k) => ({ label: k === 'xray' ? 'v2rayNG' : apps[k], value: k }))}
              value={app}
              onChange={(v) => {
                clearProbe();
                setChoice(v);
              }}
            />
          </FormField>
          <FormField label={t('Платформа', 'Platform')}>
            <Select
              ariaLabel={t('Платформа', 'Platform')}
              disabled={disabled || app === 'xray'}
              value={query.os}
              options={Object.entries(platforms).map(([value, label]) => ({ value, label }))}
              onChange={(v) => {
                clearProbe();
                setOS(v);
              }}
            />
          </FormField>
        </div>
        <p>
          {t(
            'Сервер запросит подписку без HWID. Проверяются параметры JSON. Доступность туннеля и расход памяти проверяйте на устройстве.',
            'The server requests the subscription without a HWID and checks JSON settings. Test connectivity and memory use on the device.',
          )}
        </p>
        <div className={s.actions}>
          <Button size="sm" type="submit" variant="outline" loading={busy} disabled={!allowed}>
            {t('Проверить выдачу', 'Check delivery')}
          </Button>
        </div>
      </form>
      {probe && <IssuedReport probe={probe} />}
    </section>
  );
}
