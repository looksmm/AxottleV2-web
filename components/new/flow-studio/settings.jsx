const russian = (ru) => ru;
export function localizedXHTTPFields(t = russian) {
  return [
    ['xPaddingBytes', t('Padding, байт', 'Padding, bytes'), '100-1000'],
    ['maxConnections', t('Соединений', 'Connections'), t('Например, 2-6', 'e.g. 2-6')],
    [
      'maxConcurrency',
      t('Потоков на соединение', 'Streams per connection'),
      t('Например, 16-32', 'e.g. 16-32'),
    ],
    ['cMaxReuseTimes', t('Повторных использований', 'Connection reuses'), '300-600'],
    ['hMaxRequestTimes', t('Запросов', 'Requests'), '1000-2000'],
    ['hMaxReusableSecs', t('Время использования, с', 'Reuse duration, seconds'), '180-300'],
    ['hKeepAlivePeriod', t('Keepalive, с', 'Keepalive, seconds'), '30'],
  ];
}
export const xhttpFields = localizedXHTTPFields();

const modeText = {
  inject_hosts: [
    'Direct exits and bridges',
    'Clients can connect directly or through flow entry nodes. Load balancing settings determine which route takes priority.',
  ],
  inject_hosts_relays: [
    'Entry nodes only',
    'The client selects an available entry node. Connections and rules in the diagram determine the rest of the route.',
  ],
  server_balancer: [
    'Server-side load balancing',
    'The client connects to an entry node, which selects an exit using the flow rules.',
  ],
};

const limits = ['maxConnections', 'maxConcurrency'];
const bounds = {
  xPaddingBytes: [100, 1000],
  maxConnections: [1, 64],
  maxConcurrency: [1, 1024],
  cMaxReuseTimes: [1, 100000],
  hMaxRequestTimes: [1, 100000],
  hMaxReusableSecs: [1, 86400],
};
function validRange(key, value) {
  const [min, max] = bounds[key];
  const [lo, hi = lo] = value.split('-').map(Number);
  return /^[1-9][0-9]*(?:-[1-9][0-9]*)?$/.test(value) && lo >= min && hi <= max && lo <= hi;
}

// Only an explicit edit can replace the other limit. Do not silently repair
// conflicting values from an imported JSON object or a saved configuration.
export function changeXHTTPField(values, key, value) {
  const next = { ...values, [key]: value };
  const peer =
    key === 'maxConnections' ? 'maxConcurrency' : key === 'maxConcurrency' ? 'maxConnections' : null;
  if (peer && validRange(key, String(value).trim())) delete next[peer];
  return next;
}

// Only the selected limit belongs to the Flow. Remember the inactive value
// locally, scoped to this project, Flow and block, including across reloads.
export function xmuxMemory(raw) {
  const values = {};
  for (const key of limits) {
    const v = String(raw?.[key] ?? '').trim();
    if (validRange(key, v)) values[key] = v;
  }
  return values;
}

export function selectXMUX(values, key, memory) {
  const next = { ...values };
  for (const k of limits) delete next[k];
  if (limits.includes(key)) next[key] = memory[key] ?? '';
  return next;
}

export function XMUXLimits({
  React,
  Button,
  Field,
  Input,
  locked,
  values,
  onChange,
  scope,
  technical,
  t = russian,
}) {
  const storage = 'axo.xmux.v1.' + JSON.stringify(scope);
  const [memory, remember] = React.useState(() => {
    try {
      return xmuxMemory(JSON.parse(window.localStorage.getItem(storage)));
    } catch {
      return {};
    }
  });
  const [choice, choose] = React.useState('');
  const active = limits.find((k) => values[k] && String(values[k]) !== '0') || choice;
  const select = (key) => {
    if (key && key === active) return;
    const cache = { ...memory, ...xmuxMemory(values) };
    remember(cache);
    try {
      window.localStorage.setItem(storage, JSON.stringify(cache));
    } catch {
      /* private browsing */
    }
    choose(key);
    onChange(selectXMUX(values, key, cache));
  };
  return (
    <section className="space-y-2 sm:col-span-2" style={{ gridColumn: '1 / -1' }}>
      <strong>{t('Лимит XMUX', 'XMUX limit')}</strong>
      <div role="group" aria-label={t('Лимит XMUX', 'XMUX limit')} className="flex flex-wrap gap-2">
        {[
          ['', t('По умолчанию', 'Default')],
          ['maxConnections', t('Соединения', 'Connections')],
          ['maxConcurrency', t('Потоки', 'Streams')],
        ].map(([key, title]) => (
          <Button
            type="button"
            key={key}
            size="sm"
            variant={active === key ? 'primary' : 'outline'}
            disabled={locked}
            aria-pressed={active === key}
            onClick={() => select(key)}
          >
            {title}
          </Button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {localizedXHTTPFields(t)
          .slice(1, 3)
          .map(([key, label, ph]) => {
            const selected = key === active;
            return (
              <Field key={key} label={label} hint={technical ? key : undefined}>
                <Input
                  aria-label={technical ? key : label}
                  placeholder={ph}
                  maxLength={14}
                  disabled={locked || !selected}
                  value={(selected ? values[key] : memory[key]) ?? ''}
                  onChange={(e) => {
                    choose(key);
                    onChange(changeXHTTPField(values, key, e.target.value));
                  }}
                />
              </Field>
            );
          })}
      </div>
      <p className="text-sm text-[var(--axo-text-muted)]">
        {active && values[active] && String(values[active]) !== '0'
          ? t(
              'В конфиг попадёт только выбранный лимит.',
              'Only the selected limit is saved in the configuration.',
            )
          : t(
              'Пустое поле или 0 оставляет лимиты по умолчанию.',
              'Leave the field blank or enter 0 to use the default limits.',
            )}{' '}
        {t('Второе значение запоминается в этом браузере.', 'This browser remembers the other value.')}
      </p>
    </section>
  );
}

// The Flow form uses flat fields, while a graph entry and Xray use extra.xmux.
export function clientOptions(values, t = russian) {
  const x = { managed: true };
  for (const [k, label] of localizedXHTTPFields(t)) {
    const v = String(values[k] ?? '').trim();
    if (!v) continue;
    if (k === 'hKeepAlivePeriod') {
      if (!/^(?:-1|0|[1-9][0-9]*)$/.test(v) || Number(v) > 3600)
        throw Error(
          t(
            'Keepalive должен быть целым числом от −1 до 3600.',
            'Keepalive must be an integer between −1 and 3600.',
          ),
        );
      if (Number(v) !== 0) x[k] = Number(v);
      continue;
    }
    if (v === '0' && k !== 'xPaddingBytes') continue;
    const [min, max] = bounds[k];
    if (!validRange(k, v))
      throw Error(
        t(
          label + ' · введите число или диапазон от ' + min + ' до ' + max + '.',
          label + ' · enter a number or range between ' + min + ' and ' + max + '.',
        ),
      );
    x[k] = v;
  }
  if (x.maxConnections && x.maxConcurrency)
    throw Error(
      t(
        'В XMUX указаны два лимита. Очистите maxConnections или maxConcurrency либо задайте одному из них 0.',
        'XMUX accepts one limit. Clear either maxConnections or maxConcurrency or set it to 0.',
      ),
    );
  return x;
}

export function flowTransport(values, t = russian) {
  const x = clientOptions(values, t);
  if (values.mode) x.mode = values.mode;
  return x;
}

export function sameTransport(a, b) {
  return (
    !!a &&
    !!b &&
    ['managed', 'mode', ...xhttpFields.map(([k]) => k)].every((k) => (a[k] ?? '') === (b[k] ?? ''))
  );
}

export function checkedEntryExtra(extra, t = russian) {
  if (extra == null) return extra;
  const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!object(extra) || Object.keys(extra).some((k) => !['xPaddingBytes', 'xmux'].includes(k)))
    throw Error(
      t('В extra доступны xPaddingBytes и xmux.', 'Only xPaddingBytes and xmux are allowed in extra.'),
    );
  const mux = extra.xmux === undefined ? {} : extra.xmux;
  if (!object(mux) || Object.keys(mux).some((k) => !xhttpFields.slice(1).some(([field]) => field === k)))
    throw Error(t('Проверьте поля extra.xmux.', 'Check the extra.xmux fields.'));
  if (
    [...Object.values(mux), ...('xPaddingBytes' in extra ? [extra.xPaddingBytes] : [])].some(
      (v) => typeof v !== 'number' && typeof v !== 'string',
    )
  )
    throw Error(
      t('Параметры extra должны быть числами или диапазонами.', 'Values in extra must be numbers or ranges.'),
    );
  const { managed, xPaddingBytes, ...xmux } = clientOptions(
    { ...mux, xPaddingBytes: extra.xPaddingBytes },
    t,
  );
  return { ...(xPaddingBytes ? { xPaddingBytes } : {}), ...(Object.keys(xmux).length ? { xmux } : {}) };
}

// The exported application and the source build share this editor. The host
// supplies the same React and form components as the rest of the page.
export function createFlowPanels({
  React,
  Button,
  Field,
  Select,
  Input,
  Modal,
  Tabs,
  current,
  client,
  useText = () => russian,
}) {
  const snapshot = () => current().id || '';
  function subscribe(notify) {
    let source = current().signal;
    let active = true;
    const change = () =>
      queueMicrotask(() => {
        if (!active) return;
        source = current().signal;
        source.addEventListener('abort', change, { once: true });
        notify();
      });
    source.addEventListener('abort', change, { once: true });
    return () => {
      active = false;
      source.removeEventListener('abort', change);
    };
  }
  function Scope({ id, owner, render }) {
    const t = useText();
    const project = React.useSyncExternalStore(subscribe, snapshot, snapshot);
    const [api, setApi] = React.useState(null);
    const [error, fail] = React.useState(false);
    const [retry, refresh] = React.useReducer((n) => n + 1, 0);
    React.useEffect(() => {
      let active = true;
      fail(false);
      client()
        .then((m) => {
          if (!m.studioPanels) throw Error();
          if (active) setApi(m.studioPanels);
        })
        .catch(() => active && fail(true));
      return () => {
        active = false;
      };
    }, [retry]);
    if (!project || !id || (owner && owner !== project)) return null;
    if (error)
      return (
        <Button onClick={refresh}>{t('Повторить загрузку редактора', 'Retry loading the editor')}</Button>
      );
    return api ? (
      <React.Fragment key={project + '/' + id}>{render({ project, id, api })}</React.Fragment>
    ) : (
      <p role="status">{t('Загружаем настройки…', 'Loading settings…')}</p>
    );
  }
  // Existing editors receive only their own container. React controls its
  // lifetime and a workspace change invalidates every outstanding operation.
  function Editor({ api, kind, id, project }) {
    const root = React.useRef(null);
    React.useLayoutEffect(() => {
      const parent = root.current;
      const dispose = api.mount(parent, kind, id, project);
      return () => {
        dispose?.();
        parent.replaceChildren();
      };
    }, [api, kind, id, project]);
    return <div ref={root} data-flow-panel={kind} />;
  }
  function Pool({ id, owner, value, onChange, items }) {
    const t = useText();
    return (
      <Scope
        id={id}
        owner={owner}
        render={(scope) => (
          <>
            <div className="axo-studio-bar">
              <Tabs
                value={value}
                onChange={onChange}
                items={[...items, { value: 'geo', label: t('Гео', 'Geo') }]}
              />
              <Editor {...scope} kind="rollout" />
            </div>
            {value === 'geo' && <Editor {...scope} kind="geo" />}
          </>
        )}
      />
    );
  }
  const modes = ['', 'auto', 'stream-one', 'stream-up', 'packet-up'];
  const options = (values, placeholder) => values.map((value) => ({ value, label: value || placeholder }));
  function Transport({ current, save, locked, draft, setDraft, scope }) {
    const t = useText();
    const values = draft ?? current;
    const set = (next) => {
      // Preserve an explicit reset even when the previous Flow was unmanaged.
      try {
        if (sameTransport(flowTransport(next, t), current)) {
          setDraft(null);
          return;
        }
      } catch {
        // Partial ranges stay editable until validation on save.
      }
      setDraft(next);
    };
    const [error, warn] = React.useState('');
    const change = (k, v) => {
      set(changeXHTTPField(values, k, v));
      warn('');
    };
    const apply = () => {
      let xhttp;
      try {
        xhttp = flowTransport(values, t);
      } catch (e) {
        warn(e.message);
        return;
      }
      warn('');
      save({ xhttp });
    };
    return (
      <details className="axo-cfg-presets">
        <summary>{t('XHTTP и XMUX', 'XHTTP and XMUX')}</summary>
        <p className="xj-muted">
          {t(
            'Задайте число или диапазон через дефис. Пустое поле при сохранении возвращает параметр Xray по умолчанию.',
            'Enter a number or a hyphenated range. Save an empty field to restore the Xray default.',
          )}
        </p>
        <div className="axo-studio-fields">
          <Field label={t('Режим нового входа', 'New entry mode')}>
            <Select
              options={options(modes, t('Из блока', 'Use block settings'))}
              disabled={locked}
              value={values.mode || ''}
              onChange={(v) => change('mode', v)}
            />
          </Field>
          {localizedXHTTPFields(t).map(([k, label, ph]) =>
            k === 'maxConcurrency' ? null : k === 'maxConnections' ? (
              <XMUXLimits
                key={k}
                {...{ React, Button, Field, Input, locked, scope, values, t }}
                onChange={(next) => {
                  warn('');
                  set(next);
                }}
              />
            ) : (
              <Field key={k} label={label}>
                <Input
                  disabled={locked}
                  placeholder={ph}
                  maxLength={14}
                  value={values[k] ?? ''}
                  onChange={(e) => change(k, e.target.value)}
                />
              </Field>
            ),
          )}
        </div>
        <div className="axo-studio-bar">
          <Button
            variant="outline"
            disabled={locked}
            onClick={() => {
              warn('');
              set({
                mode: 'auto',
                xPaddingBytes: '100-1000',
                maxConnections: '2-6',
                cMaxReuseTimes: '300-600',
                hMaxRequestTimes: '1000-2000',
                hMaxReusableSecs: '180-300',
                hKeepAlivePeriod: 30,
              });
            }}
          >
            {t('Мобильная сеть · 2–6 соединений', 'Mobile · 2–6 connections')}
          </Button>
          <Button
            variant="outline"
            disabled={locked}
            onClick={() => {
              warn('');
              set({});
            }}
          >
            {t('Вернуть параметры Xray', 'Restore Xray defaults')}
          </Button>
          <Button disabled={locked} onClick={apply}>
            {t('Сохранить XHTTP', 'Save XHTTP')}
          </Button>
        </div>
        {draft && (
          <p className="xj-muted" role="status">
            {t(
              'Изменения XHTTP ещё не сохранены. Нажмите «Сохранить XHTTP» или «Сохранить параметры Flow».',
              'You have unsaved XHTTP changes. Select “Save XHTTP” or “Save flow settings”.',
            )}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </details>
    );
  }
  function Configurator({ id, project, api, onSaved, revision, transport }) {
    const t = useText();
    const [doc, update] = React.useState(null);
    const [state, report] = React.useState({ busy: true });
    const [name, rename] = React.useState('');
    const [chosen, select] = React.useState('');
    const [confirm, ask] = React.useState(null);
    const [version, bump] = React.useReducer((n) => n + 1, 0);
    const operation = React.useRef(null);
    async function request(change) {
      if (operation.current || snapshot() !== project || (change && !doc?.can_edit)) return;
      if (change?.preset && transport.draft) {
        report({
          error: t(
            'Перед работой с шаблоном сохраните изменения XHTTP.',
            'Save your XHTTP changes before using a preset.',
          ),
        });
        return;
      }
      if (change) transport.saving(true);
      const controller = (operation.current = new AbortController());
      const alive = () =>
        !controller.signal.aborted && snapshot() === project && operation.current === controller;
      report({ busy: true });
      try {
        const d = await api.config(
          id,
          change && { ...change, expected_flow_updated_at: revision },
          project,
          controller.signal,
        );
        if (!alive()) return;
        if (
          !Array.isArray(d.modes) ||
          !d.modes.some((m) => m.id === d.mode) ||
          ['mode', 'fingerprint', 'disable_xhttp_ping'].some(
            (k) => change && k in change && d[k] !== change[k],
          ) ||
          (change?.xhttp && !sameTransport(change.xhttp, d.xhttp))
        )
          throw Error(
            t('Панель не подтвердила параметры Flow.', 'The panel did not confirm the flow settings.'),
          );
        const action = change?.preset?.action;
        update(d);
        if (action === 'create') {
          select(change.preset.name);
          rename('');
        }
        if (change?.xhttp || ['apply', 'recommend', 'least_ping'].includes(action)) bump();
        if (change && (!action || ['apply', 'recommend', 'least_ping'].includes(action))) {
          if (!d.flow_updated_at || d.flow_id !== id)
            throw Error(
              t(
                'Обновите схему для проверки версии Flow.',
                'Refresh the diagram to verify the flow version.',
              ),
            );
          if (change.xhttp) transport.setDraft(null);
          onSaved?.(d);
        }
        if (alive())
          report({
            message: change
              ? {
                  create: t('Шаблон сохранён.', 'Preset saved.'),
                  update: t('Шаблон обновлён.', 'Preset updated.'),
                  delete: t('Шаблон удалён.', 'Preset deleted.'),
                }[action] ||
                t(
                  'Сохранено. Перед применением пересоберите план.',
                  'Saved. Rebuild the plan before applying it.',
                )
              : '',
          });
      } catch (e) {
        if (alive())
          report({ error: e.message || t('Ошибка загрузки параметров.', 'Could not load settings.') });
      } finally {
        if (operation.current === controller) {
          operation.current = null;
          if (change) transport.saving(false);
        }
      }
    }
    React.useEffect(() => {
      request();
      return () => {
        operation.current?.abort();
        operation.current = null;
      };
    }, [project, id]);
    const locked = state.busy || transport.busy || !doc?.can_edit;
    const list = doc?.presets || [];
    const preset = list.find((p) => p.name === chosen) || list[0];
    // Escape reaches both dialogs. Keep the parent open while asking about a preset.
    React.useLayoutEffect(() => {
      const ref = transport.confirming;
      if (!ref || !confirm || !preset) return;
      ref.current = true;
      return () => {
        ref.current = false;
      };
    }, [transport.confirming, confirm, preset]);
    const act = (action, name) => request({ preset: { action, name } });
    const service = doc?.transit_service;
    const modes = doc?.modes.map((m) => {
      const en = modeText[m.id];
      return en ? { ...m, title: t(m.title, en[0]), description: t(m.description, en[1]) } : m;
    });
    return (
      <section className="axo-ext-card" data-flow-panel="configurator" aria-busy={!!state.busy}>
        <div className="xj-title">
          <h3>{t('Конфигуратор Remnawave', 'Remnawave configuration')}</h3>
        </div>
        {state.error && (
          <div role="alert" className="axo-studio-bar">
            {state.error}
            <Button variant="outline" onClick={() => request()}>
              {t('Обновить', 'Refresh')}
            </Button>
          </div>
        )}
        {doc && (
          <>
            <div className="axo-cfg-grid">
              {modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="axo-cfg-opt axo-focus-ring"
                  disabled={locked}
                  data-mode={m.id}
                  aria-pressed={doc.mode === m.id}
                  onClick={() => m.id !== doc.mode && request({ mode: m.id })}
                >
                  <strong>{m.title}</strong>
                  {m.recommended && (
                    <span className="axo-geo-pill axo-geo-pill-ok">{t('Рекомендуется', 'Recommended')}</span>
                  )}
                  <span className="axo-cfg-desc">{m.description}</span>
                </button>
              ))}
            </div>
            <div className="axo-studio-fields">
              {doc.fingerprints?.length > 0 && (
                <Field label={t('Единый fingerprint для Flow', 'Flow fingerprint')}>
                  <Select
                    disabled={locked}
                    value={doc.fingerprint || ''}
                    options={options(
                      ['', ...doc.fingerprints],
                      t('По настройкам блоков', 'Use block settings'),
                    )}
                    onChange={(fingerprint) => request({ fingerprint })}
                  />
                </Field>
              )}
              {typeof doc.disable_xhttp_ping === 'boolean' && (
                <Field label={t('Проверка соединений XHTTP', 'XHTTP connection checks')}>
                  <Select
                    disabled={locked}
                    value={doc.disable_xhttp_ping ? 'off' : 'on'}
                    options={[
                      { value: 'on', label: t('Включена · 60 с / 30 с', 'Enabled · 60 s / 30 s') },
                      { value: 'off', label: t('Выключена', 'Disabled') },
                    ]}
                    onChange={(v) => request({ disable_xhttp_ping: v === 'off' })}
                  />
                </Field>
              )}
            </div>
            {doc.xhttp && (
              <Transport
                key={version}
                current={doc.xhttp}
                scope={[project, id]}
                save={request}
                locked={locked}
                draft={transport.draft}
                setDraft={transport.setDraft}
              />
            )}
            {service?.squad === 'System' && (
              <p className="xj-muted">
                {t('Служебный доступ', 'Service access')} · System · {service.username} ·{' '}
                {t('Входов', 'Inbounds')} {service.inbounds} ·{' '}
                {new Date(service.checked_at).toLocaleString(t('ru-RU', 'en-GB'))}
              </p>
            )}
            {doc.recommended && (
              <section className="axo-cfg-presets">
                <strong>{t('Рекомендованные настройки', 'Recommended settings')}</strong>
                <p className="xj-muted">{api.summary(doc.recommended, modes, t)}</p>
                <div className="axo-studio-bar">
                  <Button disabled={locked} onClick={() => act('recommend')}>
                    {t('Использовать рекомендации', 'Use recommended settings')}
                  </Button>
                  {doc.balancer_settings?.strategy?.type !== 'leastPing' && (
                    <Button variant="outline" disabled={locked} onClick={() => act('least_ping')}>
                      {t('Сменить только стратегию на leastPing', 'Switch only the strategy to leastPing')}
                    </Button>
                  )}
                </div>
                <p className="xj-muted">
                  {t('Сохранено в Flow', 'Saved in this flow')} · {api.summary(doc, modes, t)}
                </p>
                <p className="xj-muted">
                  {t(
                    'Шаблон запоминает сохранённые настройки. Сначала сохраните изменения на остальных вкладках.',
                    'Presets capture saved settings. Save changes on other tabs first.',
                  )}
                </p>
                <div className="axo-studio-bar">
                  <Field label={t('Название нового шаблона', 'New preset name')}>
                    <Input
                      disabled={locked}
                      value={name}
                      maxLength={64}
                      onChange={(e) => rename(e.target.value)}
                    />
                  </Field>
                  <Button disabled={locked || !name.trim()} onClick={() => act('create', name.trim())}>
                    {t('Создать шаблон', 'Create preset')}
                  </Button>
                </div>
                {preset && (
                  <>
                    <div className="axo-studio-bar">
                      <Field label={t('Шаблоны проекта', 'Project presets')}>
                        <Select
                          disabled={locked}
                          options={options(list.map((p) => p.name))}
                          value={preset.name}
                          onChange={select}
                        />
                      </Field>
                      <Button disabled={locked} onClick={() => act('apply', preset.name)}>
                        {t('Использовать', 'Apply preset')}
                      </Button>
                      <Button variant="outline" disabled={locked} onClick={() => ask('update')}>
                        {t('Обновить', 'Update')}
                      </Button>
                      <Button variant="danger" disabled={locked} onClick={() => ask('delete')}>
                        {t('Удалить', 'Delete')}
                      </Button>
                    </div>
                    <p className="xj-muted">{api.summary(preset, modes, t)}</p>
                    {confirm && (
                      <Modal
                        open
                        onClose={() => ask(null)}
                        size="sm"
                        title={
                          confirm === 'delete'
                            ? t('Удалить шаблон', 'Delete preset')
                            : t('Обновить шаблон', 'Update preset')
                        }
                        footer={
                          <>
                            <Button variant="outline" onClick={() => ask(null)}>
                              {t('Отмена', 'Cancel')}
                            </Button>
                            <Button
                              variant={confirm === 'delete' ? 'danger' : 'primary'}
                              disabled={locked}
                              onClick={() => {
                                ask(null);
                                act(confirm, preset.name);
                              }}
                            >
                              {t('Подтвердить', 'Confirm')}
                            </Button>
                          </>
                        }
                      >
                        {confirm === 'delete'
                          ? t(
                              'Удалить из проекта шаблон «' + preset.name + '»? Настройки Flow сохранятся.',
                              'Delete “' +
                                preset.name +
                                '” from this project? Flow settings will stay the same.',
                            )
                          : t(
                              'Заменить шаблон «' + preset.name + '» сохранёнными настройками Flow?',
                              'Replace “' + preset.name + '” with the saved flow settings?',
                            )}
                      </Modal>
                    )}
                  </>
                )}
              </section>
            )}
          </>
        )}
        <p role="status" className="xj-feedback">
          {state.busy ? (doc ? t('Сохраняем…', 'Saving…') : t('Загружаем…', 'Loading…')) : state.message}
        </p>
      </section>
    );
  }
  function Publication({ id, project, revision }) {
    const t = useText();
    const [state, update] = React.useState({});
    const [attempt, retry] = React.useReducer((n) => n + 1, 0);
    React.useEffect(() => {
      const controller = new AbortController();
      update({});
      const alive = () => !controller.signal.aborted && snapshot() === project;
      fetch('/api/v1/connection-units/' + encodeURIComponent(id) + '/delivery', {
        headers: { 'X-Axottle-Project': project },
        cache: 'no-store',
        signal: controller.signal,
      })
        .then(async (r) => {
          if (!r.ok)
            throw Error(
              r.status === 403
                ? t(
                    'Нет доступа к выдаче этого Flow.',
                    'You do not have access to delivery details for this flow.',
                  )
                : t('Не удалось прочитать публикацию.', 'Could not load the published version.'),
            );
          const data = await r.json();
          if (!Array.isArray(data.hosts) || typeof data.active !== 'boolean')
            throw Error(t('Некорректный ответ панели.', 'The panel returned an invalid response.'));
          if (alive()) update({ data });
        })
        .catch((e) => {
          if (alive()) update({ error: e.message });
        });
      return () => controller.abort();
    }, [project, id, revision, attempt]);
    const d = state.data;
    const endpoint = (host) => {
      const address = host.address || '';
      if (!address || !host.port) return address || t('Адрес не записан', 'No address recorded');
      return (
        (address.includes(':') && !address.startsWith('[') ? '[' + address + ']' : address) + ':' + host.port
      );
    };
    return (
      <section className="axo-ext-card" data-flow-panel="delivery">
        <div className="xj-title">
          <h3>
            {t('Последняя публикация', 'Latest publication')}
            {d?.version ? t(' · №', ' · #') + d.version : ''}
          </h3>
          <Button variant="outline" disabled={!d && !state.error} onClick={retry}>
            {t('Обновить', 'Refresh')}
          </Button>
        </div>
        {state.error ? (
          <p role="alert">{state.error}</p>
        ) : !d ? (
          <p role="status">{t('Загружаем выдачу…', 'Loading delivery details…')}</p>
        ) : !d.active ? (
          <p>{t('У Flow ещё нет опубликованной версии.', 'This flow has not been published yet.')}</p>
        ) : !d.hosts.length ? (
          <p>
            {t(
              'В этой версии нет записей о клиентских хостах.',
              'No client hosts were recorded for this version.',
            )}
          </p>
        ) : (
          <>
            <p>
              {t(
                'Адреса на момент применения Flow. Изменения в черновике и ручные правки в Remnawave здесь не отображаются.',
                'These addresses were recorded when the flow was applied. Draft changes and manual edits in Remnawave are not shown.',
              )}
            </p>
            <ul>
              {d.hosts.map((host, i) => (
                <li className="axo-studio-bar" key={i}>
                  <strong>{host.name || t('Вход', 'Entry')}</strong>
                  <code>{endpoint(host)}</code>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  }
  function Delivery({ unit, active }) {
    return active ? (
      <Scope
        id={unit.id}
        owner={unit.project_id}
        render={(scope) => <Publication {...scope} revision={unit.active_version_id} />}
      />
    ) : null;
  }
  function Settings({ unit, onSaved, active, transport }) {
    return (
      <div hidden={!active}>
        <Scope
          id={unit.id}
          owner={unit.project_id}
          render={(scope) => (
            <>
              <Configurator {...scope} transport={transport} onSaved={onSaved} revision={unit.updated_at} />
              <Editor {...scope} kind="xrayjson" />
            </>
          )}
        />
      </div>
    );
  }
  return { Settings, Pool, Delivery };
}
