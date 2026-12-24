import React, { useState } from 'react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Input, FormField as Field } from '../input';
import { Select } from '../select';
import { changeXHTTPField, checkedEntryExtra, localizedXHTTPFields, XMUXLimits } from './settings';
import { Dialog } from '../dialog';
import { entryCaption, blockTitle, label, cdnEntry, cascadeFamilies } from './graph.mjs';
import { bindEntryDomain, entryDomain, manualReality, strings } from './entry-domain.mjs';
const pairs = (rows) => rows.map((row) => ({ value: row.id, label: row.name || row.id }));
function Choice({ title, items, value, onChange, disabled }) {
  const t = useText();
  const options = items.map((i) => (typeof i === 'string' ? { label: i, value: i } : i));
  if (value && !options.some((o) => o.value === value))
    options.push({ label: value + t(' · нет в списке', ' · not listed'), value });
  return (
    <Field label={title}>
      <Select
        ariaLabel={title}
        searchable={options.length > 7}
        disabled={disabled}
        value={value || ''}
        options={options}
        onChange={onChange}
      />
    </Field>
  );
}
function EntryExtra({ settings, onChange, locked, scope }) {
  const t = useText();
  const extra = settings.extra;
  const local = extra != null;
  const previous = React.useRef(null);
  const switchSource = (value) => {
    if ((value === 'local') === local) return;
    if (local) previous.current = extra;
    onChange(value === 'flow' ? null : previous.current || {});
  };
  const update = (k, v) => {
    const next = { ...extra };
    if (k === 'xPaddingBytes') next[k] = v;
    else next.xmux = changeXHTTPField(extra?.xmux, k, v);
    onChange(next);
  };
  return (
    <div className="space-y-2 sm:col-span-2">
      <Choice
        title="XHTTP · extra"
        value={local ? 'local' : 'flow'}
        disabled={locked}
        onChange={switchSource}
        items={[
          { value: 'flow', label: t('Из настроек Flow', 'Use Flow settings') },
          { value: 'local', label: t('Задать для этого входа', 'Customize this entry') },
        ]}
      />
      {local && (
        <>
          <p className="text-sm text-[var(--axo-text-muted)]">
            {t(
              'После «Готово» нажмите «Сохранить» на схеме. Клиенты получат параметры после применения Flow.',
              'Select Done, then Save on the diagram. Clients receive the new settings when you apply the Flow.',
            )}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {localizedXHTTPFields(t).map(([k, label, ph], i) =>
              k === 'maxConcurrency' ? null : k === 'maxConnections' ? (
                <XMUXLimits
                  t={t}
                  key={k}
                  {...{ React, Button, Field, Input, locked, scope }}
                  technical
                  values={extra.xmux ?? {}}
                  onChange={(xmux) => onChange({ ...extra, xmux })}
                />
              ) : (
                <Field key={k} label={label} hint={k}>
                  <Input
                    aria-label={k}
                    disabled={locked}
                    maxLength={14}
                    placeholder={ph}
                    value={(i === 0 ? extra?.[k] : extra?.xmux?.[k]) ?? ''}
                    onChange={(e) => update(k, e.target.value)}
                  />
                </Field>
              ),
            )}
          </div>
        </>
      )}
    </div>
  );
}
export function Properties({ item, inventory, save, close, locked, pool, linked, xmuxScope }) {
  const t = useText();
  const type = item.data?.blockType;
  const transit = type === 'transit_node';
  const nodeBlock = type === 'entry_node' || transit;
  const resolveEntry = (data) =>
    nodeBlock && !data.node_group_id ? bindEntryDomain(data, inventory.nodes) : data;
  const [payload, update] = useState(() => resolveEntry(item.data?.payload || item.data?.condition || {}));
  const [priority, rank] = useState(item.data?.priority ?? 100);
  const [raw, setRaw] = useState(null);
  const [problem, fail] = useState('');
  const [convert, setConvert] = useState(false);
  const [zone, setZone] = useState('');
  const transports = React.useRef(new Map());
  const ws = type === 'entry_node' && payload.transport === 'ws';
  const set = (fields) => {
    fail('');
    update((old) => resolveEntry({ ...old, ...fields }));
  };
  const text = (key, title, kind = 'text') => (
    <Field label={title}>
      <Input
        type={kind}
        value={payload[key] ?? ''}
        onChange={(e) => set({ [key]: kind === 'number' ? Number(e.target.value) : e.target.value })}
      />
    </Field>
  );
  const choose = (key, title, items) => (
    <Choice title={title} items={items} value={payload[key]} onChange={(v) => set({ [key]: v })} />
  );
  const ids = payload.assigned_node_ids || [];
  const domain = nodeBlock && entryDomain(payload, inventory.nodes);
  const directTLS = type === 'entry_node' && payload.transport === 'xhttp' && payload.security === 'tls';
  const tlsDomain = ids.length === 1 && inventory.nodes.find((n) => n.id === ids[0])?.domain;
  const cdn = type === 'entry_node' && payload.cdn_provider === 'yandex';
  const binding = cdn && inventory.nodes.find((n) => n.id === ids[0])?.domain_config?.yandex_cdn;
  const kind = type === 'transit_node' && !pool && payload.node_group_id ? 'pool' : 'nodes';
  const listeners = (inventory.listeners || []).filter(
    (r) => r.backend === payload.backend || !payload.backend,
  );
  const ha = inventory.ha.find((x) => x.id === payload.haproxy_resource_id);
  function apply() {
    try {
      let next = raw === null ? payload : JSON.parse(raw);
      if (!next || Array.isArray(next) || typeof next !== 'object')
        throw Error(t('Ожидается объект JSON.', 'Enter a JSON object.'));
      if (type === 'external_ingress' || type === 'warp') {
        const port = type === 'warp' ? next.psiphon_port : next.port;
        if (
          (type !== 'warp' ||
            port !== undefined ||
            next.backend === 'psiphon' ||
            next.backend === 'hybrid' ||
            next.with_psiphon) &&
          (!Number.isInteger(port) || port < 1 || port > 65535)
        )
          throw Error(t('Укажите целый порт от 1 до 65535.', 'Enter a whole port number from 1 to 65535.'));
        if (type === 'warp') {
          const backend = next.backend || 'native_wireguard';
          if (!['native_wireguard', 'psiphon', 'hybrid'].includes(backend))
            throw Error(t('Выберите режим WARP.', 'Select a WARP mode.'));
          next = {
            ...next,
            backend,
            with_psiphon: backend !== 'native_wireguard' || next.with_psiphon === true,
          };
        }
      }
      if (
        (!type || type === 'route_rule') &&
        (next.route_mode === 'conditions' || next.condition_type === 'conditions')
      ) {
        const conditions = (next.conditions || []).map((r) => ({ ...r, values: strings(r.values) }));
        if (!conditions.length || conditions.some((r) => !r.values.length))
          throw Error(
            t(
              'Заполните значения каждого условия или удалите пустую строку.',
              'Fill in each condition or remove empty rows.',
            ),
          );
        next = { ...next, conditions };
      }
      if (
        type === 'openflux' &&
        (!next.instance_id?.trim() ||
          !next.entry_node_id?.trim() ||
          !strings(next.deployment_ids).length ||
          !Number.isInteger(next.bridge_port) ||
          next.bridge_port < 1 ||
          next.bridge_port > 65535)
      )
        throw Error(
          t('Проверьте параметры OpenFlux и порт моста.', 'Check OpenFlux settings and the bridge port.'),
        );
      if (type === 'openflux') next = { ...next, deployment_ids: strings(next.deployment_ids) };
      if (nodeBlock && !next.cdn_provider && !next.node_group_id) {
        if (
          transit &&
          ((next.protocol || 'vless') !== 'vless' ||
            (next.security || 'reality') !== 'reality' ||
            !['tcp', 'raw', 'grpc', 'xhttp', 'splithttp'].includes(next.transport || 'tcp'))
        )
          throw Error(
            t(
              'Для транзита выберите VLESS + REALITY и TCP, gRPC или XHTTP.',
              'Use VLESS + REALITY over TCP, gRPC or XHTTP for transit.',
            ),
          );
        if (typeof next.advanced?.port === 'string' && /^\d+$/.test(next.advanced.port))
          next = { ...next, advanced: { ...next.advanced, port: Number(next.advanced.port) } };
        if (
          next.advanced?.port != null &&
          (!Number.isInteger(next.advanced.port) || next.advanced.port < 1 || next.advanced.port > 65535)
        )
          throw Error(t('Порт входа должен быть от 1 до 65535.', 'Use an entry port from 1 to 65535.'));
        if (next.protocol === 'hysteria2' || next.security === 'tls' || next.transport === 'ws') {
          next = {
            ...next,
            node_domain: undefined,
            reality: undefined,
            manual_reality: undefined,
            protocol_template: next.protocol === 'hysteria2' ? 'hysteria2' : undefined,
          };
        } else {
          const names = strings(next.reality?.serverNames);
          const dest = next.reality?.dest?.trim();
          const reality = {
            ...next.reality,
            dest: dest || undefined,
            serverNames: names.length ? names : undefined,
          };
          if (
            raw !== null &&
            next.manual_reality === false &&
            (dest !== payload.reality?.dest ||
              names.join(',') !== (payload.reality?.serverNames || []).join(','))
          )
            next = { ...next, manual_reality: true };
          // Reset when both fields are cleared, or just the generated target is left.
          if (!names.length && (!dest || (domain && [domain + ':443', domain + ':8443'].includes(dest))))
            next = { ...next, manual_reality: false };
          next = resolveEntry({ ...next, reality, tls: undefined });
        }
        const rawTCP = ['tcp', 'raw'].includes(next.transport || 'tcp');
        next = {
          ...next,
          flow:
            rawTCP && next.protocol !== 'hysteria2' && next.flow !== 'none'
              ? 'xtls-rprx-vision'
              : rawTCP && next.flow === 'none'
                ? 'none'
                : '',
        };
      }
      if (
        type === 'entry_node' &&
        next.transport === 'xhttp' &&
        next.cdn_provider !== 'yandex' &&
        next.transport_settings &&
        'extra' in next.transport_settings
      ) {
        next = {
          ...next,
          transport_settings: {
            ...next.transport_settings,
            extra: checkedEntryExtra(next.transport_settings.extra, t),
          },
        };
      }
      if (type === 'external_ingress' && !next.cloudflare) next = { ...next, cloudflare_origin: undefined };
      if (type === 'transit_node' && next.pool_transport === 'ws_tls') {
        if (next.ws_listener === 'cloudflare' && !next.ws_zone?.trim())
          throw Error(
            t(
              'Укажите зону Cloudflare без протокола и пути.',
              'Enter the Cloudflare zone without the protocol or path.',
            ),
          );
        if (
          !next.node_group_id ||
          !Number.isInteger(next.ws_port) ||
          next.ws_port < 1024 ||
          next.ws_port > 65535
        )
          throw Error(
            t(
              'Выберите пул и локальный порт от 1024 до 65535.',
              'Select a pool and a local port from 1024 to 65535.',
            ),
          );
        if (
          !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(next.ws_prefix || '') ||
          next.ws_prefix.length > 200
        )
          throw Error(
            t(
              'Укажите префикс пути, например /pool. Допустимы латинские буквы, цифры, дефис и подчёркивание.',
              'Enter a path prefix such as /pool. Use Latin letters, digits, hyphens and underscores.',
            ),
          );
      }
      if (
        type === 'entry_node' &&
        !cdn &&
        next.protocol !== 'hysteria2' &&
        raw === null &&
        (next.transport === 'ws' || directTLS)
      ) {
        const path = next.transport_settings?.path || '/';
        if (
          path.length > 1024 ||
          /[^\x21-\x7e]/.test(path) ||
          !path.startsWith('/') ||
          path.includes('//') ||
          /[?#%\\\s]/.test(path) ||
          path.split('/').some((v) => v === '.' || v === '..')
        )
          throw Error(
            t('Проверьте путь ', 'Check the ') +
              (directTLS ? 'XHTTP' : 'WebSocket') +
              t(
                '. Укажите путь от / без пробелов и параметров.',
                ' path. Start with / and omit spaces and query parameters.',
              ),
          );
        if (directTLS) {
          if (ids.length > 1)
            throw Error(
              t('Для XHTTP + TLS выберите одну ноду на блок.', 'Select one node per XHTTP + TLS block.'),
            );
          next = {
            ...next,
            flow: '',
            protocol_template: undefined,
            reality: undefined,
            manual_reality: undefined,
            tls: next.tls?.minVersion === '1.3' ? { minVersion: '1.3' } : undefined,
            node_domain: undefined,
            transport_settings: {
              ...next.transport_settings,
              host: undefined,
              path,
              mode: next.transport_settings?.mode || 'auto',
            },
          };
        } else {
          const host = next.transport_settings?.host?.trim() || '';
          const sni = next.tls?.serverName?.trim() || '';
          if (host && sni && sni.toLowerCase() !== host.toLowerCase())
            throw Error(
              t('Host и SNI должны совпадать с доменом входа.', 'Host and SNI must match the entry domain.'),
            );
          next = {
            ...next,
            security: 'tls',
            tls: { serverName: sni },
            flow: '',
            reality: undefined,
            node_domain: undefined,
            manual_reality: undefined,
            protocol_template: undefined,
            transport_settings: { host, path },
          };
        }
      }
      if (type === 'entry_node' && next.transport === 'ws' && !next.label) {
        const name = entryCaption({ blockType: type, label: next.name, payload: next }, inventory.nodes);
        if (name && next.name && next.name !== name) next = { ...next, name };
      }
      if (type) {
        save(
          {
            ...item,
            data: {
              ...item.data,
              payload: next,
              status: 'ok',
              label: next.label || next.name || label(type),
            },
          },
          convert && raw === null && next.cloudflare && linked?.entry ? { zone } : undefined,
        );
      } else {
        if (!Number.isSafeInteger(priority) || priority < 1)
          throw Error(t('Проверьте приоритет.', 'Check the priority.'));
        save({ ...item, data: { ...item.data, priority, condition: { ...next, priority } } });
      }
    } catch (e) {
      fail(e.message);
    }
  }
  return (
    <Dialog
      open
      size="lg"
      title={type ? blockTitle(type, t) : t('Условия перехода', 'Connection conditions')}
      onClose={close}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t('Закрыть', 'Close')}
          </Button>
          {!locked && <Button onClick={apply}>{t('Готово', 'Done')}</Button>}
        </>
      }
    >
      <fieldset className="space-y-3 min-w-0" disabled={locked}>
        {problem && <p role="alert">{problem}</p>}
        {raw === null ? (
          <>
            {type && text(type === 'tcp_relay' ? 'name' : 'label', t('Подпись блока', 'Block label'))}
            {['entry_node', 'transit_node'].includes(type) && (
              <>
                {type === 'transit_node' && !pool && (
                  <Choice
                    title={t('Назначение', 'Destination')}
                    value={kind}
                    items={[
                      { value: 'nodes', label: t('Ноды', 'Nodes') },
                      { value: 'pool', label: t('Внутренняя точка', 'Internal endpoint') },
                    ]}
                    onChange={(v) =>
                      set({
                        node_group_id: v === 'pool' ? inventory.pools[0]?.id || '' : undefined,
                        assignment_mode: v === 'pool' ? 'node_group' : 'nodes',
                        pool_transport: undefined,
                        ws_zone: undefined,
                        ws_listener: undefined,
                        ws_port: undefined,
                        ws_prefix: undefined,
                        assigned_node_ids: [],
                      })
                    }
                  />
                )}
                {kind === 'pool' ? (
                  <>
                    {choose(
                      'node_group_id',
                      t('Внутренняя точка', 'Internal endpoint'),
                      pairs(inventory.pools),
                    )}
                    <Choice
                      title={t('Транспорт в этом Flow', 'Transport in this Flow')}
                      value={payload.pool_transport || 'inherit'}
                      items={[
                        { value: 'inherit', label: t('Из настроек пула', 'Use pool settings') },
                        { value: 'ws_tls', label: 'WebSocket + TLS' },
                      ]}
                      onChange={(v) =>
                        set(
                          v === 'ws_tls'
                            ? { pool_transport: v, ws_port: 9444, ws_prefix: '/pool' }
                            : {
                                pool_transport: undefined,
                                ws_port: undefined,
                                ws_prefix: undefined,
                                ws_listener: undefined,
                                ws_zone: undefined,
                              },
                        )
                      }
                    />
                    {payload.pool_transport === 'ws_tls' && (
                      <>
                        <p className="text-sm text-[var(--axo-text-muted)]">
                          {t(
                            'Соедините внешний вход с пулом, затем пул с интернетом. Для второго пула задайте домены на связи от входа. У каждого сервера будет свой путь в плане.',
                            'Connect the external entry to a pool and the pool to the internet. For a second pool, set domains on the link from the entry. Each server gets its own path in the plan.',
                          )}
                        </p>
                        {text('ws_prefix', t('Префикс пути', 'Path prefix'))}
                        <Choice
                          title={t('Приём на выходной ноде', 'Traffic at the exit node')}
                          value={payload.ws_listener || 'local'}
                          items={[
                            { value: 'local', label: t('Локально за Nginx', 'Locally behind Nginx') },
                            {
                              value: 'cloudflare',
                              label: t('От Cloudflare · TCP/2087', 'From Cloudflare · TCP/2087'),
                            },
                          ]}
                          onChange={(v) =>
                            set({
                              ws_listener: v,
                              ws_zone: v === 'cloudflare' ? '' : undefined,
                              ws_port: v === 'cloudflare' ? 2087 : 9444,
                            })
                          }
                        />
                        {payload.ws_listener === 'cloudflare' ? (
                          <>
                            {text('ws_zone', t('Зона Cloudflare', 'Cloudflare zone'))}
                            <p className="text-sm text-[var(--axo-text-muted)]">
                              {t(
                                'Включите проверку Cloudflare на внешнем входе. Создайте проксируемые CNAME из плана и проверьте Full (strict). Для TCP/2087 нужны правила UFW только для адресов Cloudflare. Панель проверит правила при применении.',
                                'Enable Cloudflare checks at the external entry. Create the proxied CNAME records from the plan and verify Full (strict) mode. UFW rules for TCP/2087 must allow only Cloudflare addresses. The panel checks these rules when applying the Flow.',
                              )}
                            </p>
                          </>
                        ) : (
                          <>
                            {text('ws_port', t('Локальный порт Xray', 'Local Xray port'), 'number')}
                            <p className="text-sm text-[var(--axo-text-muted)]">
                              {t(
                                'Xray откроет порт только на 127.0.0.1. Настройте пересылку в Nginx для каждого пути до выдачи подписки.',
                                'Xray listens only on 127.0.0.1. Configure Nginx forwarding for each path before issuing subscriptions.',
                              )}
                            </p>
                          </>
                        )}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    <div className="text-sm">{t('Серверы', 'Servers')}</div>
                    <div className="max-h-40 overflow-auto grid sm:grid-cols-2 gap-2">
                      {inventory.nodes.map((n) => (
                        <label key={n.id} className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={ids.includes(n.id)}
                            disabled={
                              !ids.includes(n.id) &&
                              (cdn ||
                                (!!n.domain_config?.yandex_cdn && (type !== 'entry_node' || ids.length > 0)))
                            }
                            onChange={(e) => {
                              if (type === 'entry_node' && (cdn || n.domain_config?.yandex_cdn)) {
                                transports.current.clear();
                                set({
                                  ...cdnEntry(e.target.checked ? n.id : null),
                                  manual_reality: undefined,
                                });
                                return;
                              }
                              const list = e.target.checked ? [...ids, n.id] : ids.filter((k) => k !== n.id);
                              set({ assigned_node_ids: list });
                            }}
                          />
                          {n.name}
                          {n.domain_config?.yandex_cdn && ' · Yandex CDN'}
                        </label>
                      ))}
                      {!inventory.nodes.length && (
                        <p>{t('Нет доступных серверов', 'No servers available')}</p>
                      )}
                    </div>
                    {cdn ? (
                      <div className="space-y-2 break-words">
                        <strong>Yandex Cloud CDN · VLESS XHTTP</strong>
                        <p className="text-sm">
                          {binding
                            ? binding.address + ' → ' + binding.origin + ' → 127.0.0.1:9003'
                            : t(
                                'Привязка недоступна. Выберите установленную ноду CDN.',
                                'Binding unavailable. Select an installed CDN node.',
                              )}
                        </p>
                        <p className="text-sm">
                          {t(
                            'HTTPS · HTTP/2 · packet-up. Подключите обычный пул к этому входу. Xray выберет маршрут по правилам Flow.',
                            'HTTPS · HTTP/2 · packet-up. Connect a regular pool to this entry. Xray selects the route using Flow rules.',
                          )}
                        </p>
                        <Choice
                          title={t('От входа до выходов', 'From entry to exits')}
                          items={cascadeFamilies.map((o) =>
                            o.value === 'pool' ? { ...o, label: t(o.label, 'Use pool settings') } : o,
                          )}
                          value={payload.cdn_family || 'pool'}
                          onChange={(v) => set({ cdn_family: v })}
                          disabled={locked}
                        />
                        <p className="text-sm">
                          {t(
                            'Для каждого выхода можно выбрать другой вариант в «Каскадах IPv4/IPv6» после сохранения черновика.',
                            'After saving the draft, you can configure each exit separately in IPv4/IPv6 cascades.',
                          )}{' '}
                          {Object.keys(payload.cdn_routes || {}).length > 0 &&
                            t(
                              'Индивидуальные настройки сохранят приоритет.',
                              'Individual settings take priority.',
                            )}
                        </p>
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Choice
                          title={t('Протокол', 'Protocol')}
                          value={payload.protocol || 'vless'}
                          items={transit ? ['vless'] : ['vless', 'hysteria2']}
                          onChange={(v) =>
                            set({
                              protocol: v,
                              transport: v === 'vless' ? 'xhttp' : 'hysteria2',
                              security: v === 'vless' ? 'reality' : 'tls',
                              flow: '',
                              protocol_template: v === 'vless' ? 'vless_xhttp_reality' : 'hysteria2',
                            })
                          }
                        />
                        <Field label={t('Порт', 'Port')}>
                          <Input
                            type="number"
                            min={1}
                            max={65535}
                            value={payload.advanced?.port ?? (transit ? 2053 : 443)}
                            onChange={(e) =>
                              set({
                                advanced: {
                                  ...payload.advanced,
                                  port: Number(e.target.value),
                                },
                              })
                            }
                          />
                        </Field>
                        {payload.protocol !== 'hysteria2' && (
                          <>
                            <Choice
                              title={t('Транспорт', 'Transport')}
                              items={
                                transit
                                  ? ['tcp', 'xhttp', 'grpc']
                                  : ['tcp', 'xhttp', 'grpc', { value: 'ws', label: 'WebSocket' }]
                              }
                              value={payload.transport}
                              onChange={(v) => {
                                if (v === payload.transport) return;
                                const {
                                  transport_settings,
                                  security,
                                  flow,
                                  tls,
                                  reality,
                                  protocol_template,
                                } = payload;
                                transports.current.set(payload.transport, {
                                  node_domain: payload.node_domain,
                                  manual_reality: payload.manual_reality,
                                  transport_settings,
                                  security,
                                  flow,
                                  tls,
                                  reality,
                                  protocol_template,
                                });
                                const previous = transports.current.get(v);
                                if (previous) return set({ transport: v, ...previous });
                                const next = {
                                  transport: v,
                                  flow: '',
                                  protocol_template: undefined,
                                  transport_settings: {},
                                };
                                if (type === 'entry_node' && v === 'ws') {
                                  Object.assign(next, {
                                    security: 'tls',
                                    reality: undefined,
                                    node_domain: undefined,
                                    manual_reality: undefined,
                                    tls: undefined,
                                    transport_settings: { path: '/' },
                                  });
                                } else if (ws) {
                                  Object.assign(next, {
                                    tls: undefined,
                                    security: 'reality',
                                  });
                                }
                                set(next);
                              }}
                            />
                            {ws ? (
                              <>
                                <Choice
                                  title={t('Защита', 'Security')}
                                  items={['tls']}
                                  value="tls"
                                  disabled
                                  onChange={() => {}}
                                />
                                <Field label={t('Путь WebSocket', 'WebSocket path')}>
                                  <Input
                                    aria-label={t('Путь WebSocket', 'WebSocket path')}
                                    placeholder="/"
                                    value={payload.transport_settings?.path ?? ''}
                                    onChange={(e) =>
                                      set({
                                        transport_settings: {
                                          ...payload.transport_settings,
                                          path: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                <Field label="Host">
                                  <Input
                                    aria-label="Host"
                                    placeholder={t('Домен входа', 'Entry domain')}
                                    value={payload.transport_settings?.host ?? ''}
                                    onChange={(e) =>
                                      set({
                                        transport_settings: {
                                          ...payload.transport_settings,
                                          host: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                <Field label="SNI">
                                  <Input
                                    aria-label="SNI"
                                    placeholder={t('Домен входа', 'Entry domain')}
                                    value={payload.tls?.serverName ?? ''}
                                    onChange={(e) =>
                                      set({
                                        tls: {
                                          ...payload.tls,
                                          serverName: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                <p className="text-sm text-[var(--axo-text-muted)] sm:col-span-2">
                                  {t(
                                    'Оставьте Host и SNI пустыми для автоматического выбора публичного домена. На принимающей ноде нужен действующий сертификат её домена. Xray помечает WebSocket как устаревающий транспорт.',
                                    'Leave Host and SNI empty to use the public domain automatically. The receiving node needs a valid certificate for its domain. Xray marks WebSocket as a deprecated transport.',
                                  )}
                                </p>
                                {(payload.transport_settings?.host || payload.tls?.serverName) && (
                                  <div
                                    className="sm:col-span-2 grid gap-3 justify-items-start"
                                    data-entry-domain="manual"
                                  >
                                    <p className="text-sm text-[var(--axo-status-warn)]">
                                      {t(
                                        'Host или SNI заданы вручную. Сверьте их с публичным доменом.',
                                        'Manual Host or SNI. Check the public domain.',
                                      )}
                                    </p>
                                    <Button
                                      variant="outline"
                                      onClick={() =>
                                        set({
                                          transport_settings: {
                                            ...payload.transport_settings,
                                            host: undefined,
                                          },
                                          tls: { ...payload.tls, serverName: undefined },
                                        })
                                      }
                                    >
                                      {t('Взять из ноды', 'Use node domain')}
                                    </Button>
                                  </div>
                                )}
                              </>
                            ) : (
                              choose(
                                'security',
                                t('Защита', 'Security'),
                                transit ? ['reality'] : ['reality', 'tls'],
                              )
                            )}
                            {['tcp', 'raw'].includes(payload.transport || 'tcp') && (
                              <Choice
                                title="Flow"
                                value={payload.flow || 'xtls-rprx-vision'}
                                items={[
                                  { value: 'xtls-rprx-vision', label: 'XTLS Vision' },
                                  { value: 'none', label: t('Без Vision', 'No Vision') },
                                ]}
                                onChange={(flow) => set({ flow })}
                              />
                            )}
                            {payload.transport === 'grpc' &&
                              ['serviceName', 'authority'].map((key) => (
                                <Field key={key} label={'gRPC · ' + key}>
                                  <Input
                                    value={payload.transport_settings?.[key] ?? ''}
                                    placeholder={key === 'serviceName' ? 'grpc' : ''}
                                    onChange={(e) =>
                                      set({
                                        transport_settings: {
                                          ...payload.transport_settings,
                                          [key]: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                              ))}
                            {directTLS && !cdn && (
                              <>
                                <Choice
                                  title={t('Версии TLS', 'TLS versions')}
                                  items={[
                                    {
                                      value: '1.2',
                                      label: t('TLS 1.2–1.3 · по умолчанию', 'TLS 1.2–1.3 · default'),
                                    },
                                    { value: '1.3', label: t('Только TLS 1.3', 'TLS 1.3 only') },
                                  ]}
                                  value={payload.tls?.minVersion || '1.2'}
                                  onChange={(minVersion) => set({ tls: { minVersion } })}
                                />
                                <p className="text-sm text-[var(--axo-text-muted)] sm:col-span-2">
                                  {tlsDomain
                                    ? t('Host и SNI берутся из домена ', 'Host and SNI use the domain ') +
                                      tlsDomain +
                                      t(
                                        '. Проверьте срок действия сертификата.',
                                        '. Check the certificate expiry date.',
                                      )
                                    : t(
                                        'Выберите одну ноду с доменом и действующим сертификатом TLS.',
                                        'Select a single node with a domain and a valid TLS certificate.',
                                      )}{' '}
                                  {t(
                                    'При выборе TLS 1.3 старые клиенты без его поддержки не подключатся. Для прямого выхода соедините этот блок с «Интернетом».',
                                    'Older clients without TLS 1.3 support will be unable to connect if you select TLS 1.3 only. For direct internet access, connect this block to Internet.',
                                  )}
                                </p>
                              </>
                            )}
                            {payload.transport === 'xhttp' && (
                              <>
                                <Choice
                                  title={t('Режим XHTTP', 'XHTTP mode')}
                                  items={['auto', 'packet-up', 'stream-up', 'stream-one']}
                                  value={payload.transport_settings?.mode || 'auto'}
                                  onChange={(v) =>
                                    set({
                                      transport_settings: {
                                        ...payload.transport_settings,
                                        mode: v,
                                      },
                                    })
                                  }
                                />
                                <Field label={t('Путь', 'Path')}>
                                  <Input
                                    value={payload.transport_settings?.path || ''}
                                    onChange={(e) =>
                                      set({
                                        transport_settings: {
                                          ...payload.transport_settings,
                                          path: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                {type === 'entry_node' && !cdn && (
                                  <EntryExtra
                                    scope={xmuxScope}
                                    settings={payload.transport_settings || {}}
                                    locked={locked}
                                    onChange={(extra) =>
                                      set({ transport_settings: { ...payload.transport_settings, extra } })
                                    }
                                  />
                                )}
                              </>
                            )}
                            {!ws && (payload.security || 'reality') === 'reality' && (
                              <>
                                {nodeBlock && (
                                  <div
                                    className="sm:col-span-2 grid gap-3 justify-items-start rounded-xl border border-[var(--axo-border)] p-3 text-sm [overflow-wrap:anywhere]"
                                    data-entry-domain={manualReality(payload) ? 'manual' : 'auto'}
                                  >
                                    <strong>
                                      {t('Домен ноды', 'Node domain')} · {domain || t('Не указан', 'Not set')}
                                    </strong>
                                    {manualReality(payload) ? (
                                      <>
                                        <p className="text-[var(--axo-status-warn)]">
                                          {t(
                                            'Цель и SNI заданы вручную. При смене ноды они сохранятся.',
                                            'The manual target and SNI will stay unchanged when you switch nodes.',
                                          )}
                                        </p>
                                        <Button
                                          disabled={!domain}
                                          variant="outline"
                                          onClick={() => set(bindEntryDomain(payload, inventory.nodes, true))}
                                        >
                                          {t('Взять из ноды', 'Use node domain')}
                                        </Button>
                                      </>
                                    ) : (
                                      <p>
                                        {!domain
                                          ? t(
                                              'Выберите ноду с доменом или задайте цель и SNI вручную.',
                                              'Select a node with a domain or set a target and SNI manually.',
                                            )
                                          : ids.length > 1
                                            ? t(
                                                'Показана первая нода. При сборке каждая нода получит собственный домен.',
                                                'Showing the first node. Each node will use its own domain.',
                                              )
                                            : t(
                                                'Цель и SNI обновятся при смене ноды.',
                                                'Target and SNI follow the selected node.',
                                              )}
                                      </p>
                                    )}
                                  </div>
                                )}
                                <Field label={t('Цель REALITY', 'REALITY target')}>
                                  <Input
                                    value={payload.reality?.dest || ''}
                                    onChange={(e) =>
                                      set({
                                        manual_reality: true,
                                        reality: {
                                          ...payload.reality,
                                          dest: e.target.value,
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                <Field label="SNI">
                                  <Input
                                    value={payload.reality?.serverNames?.join(',') || ''}
                                    onChange={(e) =>
                                      set({
                                        manual_reality: true,
                                        reality: {
                                          ...payload.reality,
                                          serverNames: e.target.value.split(',').map((s) => s.trim()),
                                        },
                                      })
                                    }
                                  />
                                </Field>
                                <Choice
                                  title="Fingerprint"
                                  items={['chrome', 'firefox', 'safari', 'ios', 'edge', 'android']}
                                  value={payload.reality?.fingerprint}
                                  onChange={(v) =>
                                    set({
                                      reality: {
                                        ...payload.reality,
                                        fingerprint: v,
                                      },
                                    })
                                  }
                                />
                              </>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {type === 'tcp_relay' && (
              <>
                <Choice
                  title={t('Сервер и входной порт', 'Server and listening port')}
                  value={payload.relay_id ? payload.relay_id + '/' + payload.target_id : ''}
                  items={listeners.map((r) => ({
                    value: r.id + '/' + r.target_id,
                    label: r.name + ' · ' + r.port + ' → ' + r.bridge,
                  }))}
                  onChange={(v) => {
                    const [relay_id, target_id] = v.split('/');
                    set({ relay_id, target_id });
                  }}
                />
                {!listeners.length && (
                  <p>
                    {t(
                      'Нет проверенных пар для этой службы. Настройте ретранслятор в карточке ноды.',
                      'No verified pairs for this service. Configure a relay in the node details.',
                    )}
                  </p>
                )}
                <p>
                  {t(
                    'Проведите связь от точки выдачи через этот блок к входной ноде выбранного моста.',
                    'Connect the subscription endpoint through this block to the entry node of the selected bridge.',
                  )}
                </p>
              </>
            )}
            {type === 'l4_relay' && (
              <>
                <Choice
                  title={t('Сервер или пул HAProxy', 'HAProxy server or pool')}
                  items={inventory.ha.map((r) => ({
                    value: r.id,
                    label:
                      r.name + (r.kind === 'pool' ? t(' · пул', ' · pool') : t(' · сервер', ' · server')),
                  }))}
                  value={payload.haproxy_resource_id}
                  onChange={(v) => set({ haproxy_resource_id: v, haproxy_listener_id: '' })}
                />
                {ha?.spec?.instance &&
                  choose(
                    'haproxy_listener_id',
                    t('Порт', 'Port'),
                    (ha.spec.instance.listeners || []).map((i) => ({
                      value: i.id,
                      label: (i.address || i.bind_address || '') + ':' + (i.port || i.listen_port),
                    })),
                  )}
              </>
            )}
            {type === 'external_ingress' && (
              <>
                {text('address', t('Адрес', 'Address'))}
                {text('port', t('Порт', 'Port'), 'number')}
                <Choice
                  title={t('Проверка внешнего входа', 'External entry check')}
                  items={[
                    { value: 'external', label: t('Внешний вход', 'External entry') },
                    {
                      value: 'cloudflare',
                      label: 'Cloudflare · WebSocket + TLS',
                    },
                  ]}
                  value={payload.cloudflare ? 'cloudflare' : 'external'}
                  onChange={(v) => {
                    setConvert(false);
                    set({
                      cloudflare: v === 'cloudflare',
                      cloudflare_origin: v === 'cloudflare' ? payload.cloudflare_origin : undefined,
                    });
                  }}
                />
                <p className="text-sm text-[var(--axo-text-muted)]">
                  {t(
                    'В подписку попадёт этот адрес. Службой и сертификатом внешнего входа вы управляете самостоятельно. Агент здесь не требуется.',
                    'Subscriptions use this address. You manage the external entry service and its certificate. No agent is required.',
                  )}
                </p>
                {payload.cloudflare && (
                  <>
                    {linked?.entry && (
                      <Choice
                        title={t('Где выбирать выход', 'Exit selection')}
                        items={[
                          { value: 'server', label: t('На входной ноде', 'On the entry node') },
                          {
                            value: 'client',
                            label: t('На клиенте · Xray JSON', 'On the client · Xray JSON'),
                          },
                        ]}
                        value={convert ? 'client' : 'server'}
                        onChange={(v) => setConvert(v === 'client')}
                      />
                    )}
                    {convert ? (
                      <>
                        <Field label={t('Зона Cloudflare', 'Cloudflare zone')}>
                          <Input value={zone} onChange={(e) => setZone(e.target.value)} />
                        </Field>
                        <p className="text-sm">
                          {t(
                            'Из черновика исчезнет блок входной ноды. Связи с пулами и фильтры сохранятся. Участники получат отдельные пути WebSocket на TCP/2087. Проверьте план до публикации.',
                            'The entry node block will be removed from the draft. Pool connections and filters will stay in place. Each member gets a separate WebSocket path on TCP/2087. Review the plan before publishing.',
                          )}
                        </p>
                      </>
                    ) : linked && !linked.entry ? (
                      <p className="text-sm">
                        {t(
                          'Выход выбирает клиент. Домен для каждого пути рассчитывается из настроек пула.',
                          'The client selects the exit. Each path uses a domain derived from its pool settings.',
                        )}
                      </p>
                    ) : (
                      <>
                        {text(
                          'cloudflare_origin',
                          t('Домен за внешним входом', 'Domain behind the external entry'),
                        )}
                        <p className="text-sm text-[var(--axo-text-muted)]">
                          {t(
                            'Если Nginx отправляет запросы дальше, укажите имя, к которому он обращается. Пустое поле означает проверку адреса из подписки.',
                            'If Nginx forwards requests, enter the upstream host name. Leave this blank to check the address from the subscription.',
                          )}
                        </p>
                      </>
                    )}
                    <p className="text-sm">
                      {t(
                        'Core сверит DNS и режим TLS подключённой зоны перед применением. Настройки Cloudflare не изменятся.',
                        'Core checks DNS and the TLS mode of the linked zone before applying the Flow. Cloudflare settings stay unchanged.',
                      )}
                    </p>
                  </>
                )}
              </>
            )}
            {type === 'external_transit_node' &&
              text('vless_uri', t('Ссылка VLESS', 'VLESS link'), 'password')}
            {type === 'external_proxy' &&
              choose(
                'proxy_park_item_id',
                t('Внешний прокси', 'External proxy'),
                inventory.proxy.map((p) => ({
                  value: p.id,
                  label: p.name + (p.enabled === false ? t(' · отключён', ' · disabled') : ''),
                  disabled: p.enabled === false,
                })),
              )}
            {['l4_relay', 'external_proxy'].includes(type) && inventory.missing?.[type] && (
              <p role="alert">
                {t(
                  'Справочник недоступен. Обновите схему перед изменением привязки.',
                  'Inventory unavailable. Refresh the diagram before changing the binding.',
                )}
              </p>
            )}
            {type === 'warp' && (
              <>
                <Choice
                  title={t('Служба', 'Service')}
                  value={
                    payload.backend === 'psiphon'
                      ? 'psiphon'
                      : payload.with_psiphon
                        ? 'hybrid'
                        : payload.backend || 'native_wireguard'
                  }
                  items={[
                    { value: 'native_wireguard', label: 'WARP · WireGuard' },
                    { value: 'psiphon', label: 'Psiphon' },
                    { value: 'hybrid', label: 'WARP + Psiphon · Google / Gemini' },
                  ]}
                  onChange={(backend) =>
                    set({
                      backend,
                      with_psiphon: backend !== 'native_wireguard',
                      psiphon_port:
                        backend === 'native_wireguard' ? undefined : (payload.psiphon_port ?? 1080),
                    })
                  }
                />
                {(payload.backend === 'psiphon' || payload.backend === 'hybrid' || payload.with_psiphon) &&
                  text('psiphon_port', t('Порт Psiphon', 'Psiphon port'), 'number')}
              </>
            )}
            {type === 'openflux' && (
              <>
                {text('instance_id', t('ID экземпляра', 'Instance ID'))}
                {text('entry_node_id', t('ID входной ноды', 'Entry node ID'))}
                <Field label={t('ID развёртываний через запятую', 'Deployment IDs, comma-separated')}>
                  <Input
                    value={payload.deployment_ids?.join(',') || ''}
                    onChange={(e) => set({ deployment_ids: e.target.value.split(',') })}
                  />
                </Field>
                {text('bridge_port', t('Порт моста', 'Bridge port'), 'number')}
              </>
            )}
            {type === 'blackhole' && choose('response_type', t('Ответ', 'Response'), ['none', 'http'])}
            {type === 'internet' &&
              choose('domainStrategy', t('Стратегия адресов', 'Address strategy'), [
                'AsIs',
                'UseIP',
                'ForceIP',
                'ForceIPv4',
                'ForceIPv6',
              ])}
            {(!type || type === 'route_rule') && (
              <>
                {!type && (
                  <Field label={t('Приоритет', 'Priority')}>
                    <Input
                      type="number"
                      min={1}
                      value={priority}
                      onChange={(e) => rank(Number(e.target.value))}
                    />
                  </Field>
                )}
                {choose(type ? 'condition_type' : 'route_mode', t('Условие', 'Condition'), [
                  { value: 'all', label: t('Весь трафик', 'All traffic') },
                  { value: 'conditions', label: t('По списку', 'Match list') },
                ])}
                {(payload.route_mode === 'conditions' || payload.condition_type === 'conditions') && (
                  <>
                    {(payload.conditions || []).map((r, i) => {
                      function change(p) {
                        set({
                          conditions: payload.conditions.map((v, j) => (i === j ? { ...v, ...p } : v)),
                        });
                      }
                      return (
                        <div key={i} className="grid gap-2 sm:grid-cols-[140px_1fr_auto]">
                          <Select
                            value={r.type}
                            options={['domain', 'ip', 'geosite', 'geoip', 'protocol', 'port'].map((v) => ({
                              label: v,
                              value: v,
                            }))}
                            onChange={(type) => change({ type })}
                          />
                          <Input
                            aria-label={t('Значения через запятую', 'Comma-separated values')}
                            value={(r.values || []).join(',')}
                            onChange={(e) =>
                              change({
                                values: e.target.value.split(',').map((v) => v.trim()),
                              })
                            }
                          />
                          <Button
                            variant="ghost"
                            onClick={() =>
                              set({
                                conditions: payload.conditions.filter((_, j) => j !== i),
                              })
                            }
                          >
                            {t('Убрать', 'Remove')}
                          </Button>
                        </div>
                      );
                    })}
                    <Button
                      variant="outline"
                      onClick={() =>
                        set({
                          conditions: [...(payload.conditions || []), { type: 'domain', values: [] }],
                        })
                      }
                    >
                      {t('Добавить условие', 'Add condition')}
                    </Button>
                  </>
                )}
              </>
            )}
            <Button variant="ghost" onClick={() => setRaw(JSON.stringify(payload, null, 2))}>
              {t('Дополнительные параметры JSON', 'Advanced JSON settings')}
            </Button>
          </>
        ) : (
          <Field label={t('Параметры JSON', 'JSON settings')}>
            <textarea
              className="w-full font-mono p-3 text-xs bg-transparent border rounded-xl"
              rows={12}
              value={raw}
              onChange={(e) => {
                fail('');
                setRaw(e.target.value);
              }}
            />
          </Field>
        )}
      </fieldset>
    </Dialog>
  );
}
