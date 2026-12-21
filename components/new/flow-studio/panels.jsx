import React, { useEffect, useMemo, useState } from 'react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Select } from '../select';
import { Input, FormField as Field } from '../input';
import { Dialog } from '../dialog';
import { Card } from '../card';
import { cascadeFamilies } from './graph.mjs';
import { createFlowPanels, flowTransport, sameTransport } from './settings';

const client = () => import(/* webpackIgnore: true */ '/axottle-assets/flow-tools.js');
const option = (value) => ({ value, label: value });
function Single({ unit, busy, api, run, updated, locked, transport, t }) {
  const [squads, set] = useState([]),
    [error, fail] = useState('');
  const [squad, choose] = useState(unit.internal_squad_id || ''),
    [mode, change] = useState(unit.mode);
  const [override, balance] = useState(null);
  const [invalid, setInvalid] = useState(null);
  const strategy = override ?? unit.balancer_settings?.strategy?.type ?? 'leastPing';
  useEffect(() => {
    if (locked) return;
    let active = true;
    api('/remnawave/internal-squads')
      .then((result) => {
        if (!active) return;
        if (
          !Array.isArray(result?.squads) ||
          result.squads.some((s) => !(s?.uuid || s?.id) || typeof s.name !== 'string')
        ) {
          fail(t('Не удалось прочитать список сквадов.', 'Could not load the list of squads.'));
          return;
        }
        set(result.squads);
        fail('');
      })
      .catch(() => {
        if (active) fail(t('Не удалось загрузить список сквадов.', 'Could not load the list of squads.'));
      });
    return () => {
      active = false;
    };
  }, [api, locked, t]);
  return (
    <Card className="space-y-3">
      <strong>{t('Выдача и балансировка', 'Delivery and load balancing')}</strong>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('Входные ноды', 'Entry nodes')}>
          <Select
            disabled={locked}
            options={[
              { value: 'standalone', label: t('Один вход', 'Single entry') },
              { value: 'balanced', label: t('Несколько входов', 'Multiple entries') },
            ]}
            value={mode}
            onChange={change}
          />
        </Field>
        <Field label={t('Сквад', 'Squad')}>
          <Select
            disabled={locked || !!error}
            value={squad}
            options={[
              { value: '', label: t('Без сквада', 'No squad') },
              ...squads.map((s) => ({ value: s.uuid || s.id, label: s.name })),
            ]}
            onChange={choose}
          />
        </Field>
        <Field label={t('Балансировка', 'Load balancing')}>
          <Select
            disabled={locked}
            value={strategy}
            options={['leastPing', 'leastLoad', 'random', 'roundRobin'].map(option)}
            onChange={balance}
          />
        </Field>
      </div>
      {error && <p role="alert">{error}</p>}
      {invalid && invalid.draft === transport.draft && <p role="alert">{invalid.message}</p>}
      {!locked && (
        <Button
          disabled={busy || transport.configSaving}
          onClick={() =>
            run(async () => {
              const body = {
                mode,
                expected_updated_at: unit.updated_at,
                internal_squad_id: squad,
                balancer_settings: {
                  ...unit.balancer_settings,
                  strategy: { ...unit.balancer_settings?.strategy, type: strategy },
                },
              };
              if (transport.draft) {
                try {
                  body.xhttp = flowTransport(transport.draft, t);
                } catch (e) {
                  setInvalid({ draft: transport.draft, message: e.message });
                  return;
                }
              }
              const result = await api('/connection-units/' + unit.id, body, 'PATCH');
              if (body.xhttp && !sameTransport(body.xhttp, result?.xhttp))
                throw Error(
                  t(
                    'Панель не подтвердила параметры XHTTP. Проверьте их перед закрытием.',
                    'The panel did not confirm the XHTTP settings. Check them before closing.',
                  ),
                );
              await updated();
            })
          }
        >
          {t('Сохранить параметры Flow', 'Save flow settings')}
        </Button>
      )}
    </Card>
  );
}
function CDNCascades({ bridges, locked, run, save, t }) {
  const [changes, setChanges] = useState({});
  const families = cascadeFamilies.map((f) =>
    f.value === 'pool' ? { ...f, label: t(f.label, 'Use pool settings') } : f,
  );
  if (!bridges?.length)
    return (
      <p>
        {t(
          'Свяжите вход с транзитным пулом и сохраните черновик.',
          'Connect the entry to a transit pool and save the draft.',
        )}
      </p>
    );
  if (bridges.some((b) => !b.cdn))
    return (
      <p role="alert">
        {t(
          'Проверьте привязку CDN-входа и обновите схему.',
          'Check the CDN entry mapping and refresh the diagram.',
        )}
      </p>
    );
  return (
    <>
      <p className="text-sm">
        {t(
          'Выберите адрес для каждого перехода. Изменения попадут только в черновик этого Flow. Настройки общих пулов сохранятся.',
          'Choose an address for each hop. Changes only affect this flow draft. Shared pool settings stay the same.',
        )}
      </p>
      {bridges.map((b) => {
        const c = b.cdn;
        const value = changes[b.key] || c.override || 'entry';
        const effective = value === 'entry' ? c.default : value;
        const v6 = effective === 'ipv6' || (effective === 'pool' && c.pool_ipv6);
        const issue = v6 ? c.ipv6_issue : effective === 'ipv4' ? c.ipv4_issue : '';
        const dest = v6
          ? b.selected_ipv6
          : effective === 'ipv4'
            ? c.ipv4
            : c.pool_address || t('По домену выхода', 'Use the exit domain');
        const title =
          ((b.sources || []).map((s) => s.name).join(', ') || t('Вход', 'Entry')) + ' → ' + b.node_name;
        return (
          <Card key={b.key} className="space-y-2">
            <strong>{title}</strong>
            {b.group_name && <span> · {b.group_name}</span>}
            <Select
              ariaLabel={title}
              options={[
                {
                  value: 'entry',
                  label:
                    t('Как у входа · ', 'Use entry settings · ') +
                    (families.find((f) => f.value === c.default)?.label ?? c.default ?? '—'),
                },
                ...families,
              ]}
              value={value}
              disabled={locked}
              onChange={(v) => setChanges((old) => ({ ...old, [b.key]: v }))}
            />
            {issue ? <p role="alert">{issue}</p> : <p className="text-sm break-words">{dest}</p>}
          </Card>
        );
      })}
      {!locked && (
        <Button disabled={!Object.keys(changes).length} onClick={() => run(() => save(changes))}>
          {t('Сохранить в черновик', 'Save to draft')}
        </Button>
      )}
    </>
  );
}

export function StudioPanels(props) {
  const t = useText();
  const { unit, api, tab, project, pool, can, busy, run, updated, locked } = props;
  const [state, set] = useState(null),
    [issue, fail] = useState(''),
    [choice, choose] = useState({});
  const [policy, tune] = useState(unit.policy || {});
  const [progress, mark] = useState({});
  const alive = React.useRef(true);
  const panels = useMemo(() => {
    const c = new AbortController();
    return createFlowPanels({
      React,
      Button,
      Select,
      Input,
      Field,
      Modal: Dialog,
      useText,
      Tabs: () => null,
      client,
      current: () => ({ id: project, signal: c.signal }),
    });
  }, [project]);
  const endpoint = { Версии: 'versions', IPv6: 'ipv6-cascades', 'Связанные Flow': 'rollout' }[tab];
  const path = '/' + (pool ? 'node-groups/' : 'connection-units/') + unit.id + '/';
  useEffect(() => {
    alive.current = true;
    let active = true;
    if (endpoint) {
      const field = { versions: 'items', 'ipv6-cascades': 'bridges', rollout: 'flows' }[endpoint];
      api(path + endpoint)
        .then((data) => {
          if (!active) return;
          const rows = data?.[field];
          if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== 'object')) {
            fail(t('Неполный ответ. Откройте раздел ещё раз.', 'Incomplete response. Reopen this panel.'));
            return;
          }
          fail('');
          set(data);
        })
        .catch((e) => {
          if (active) fail(e.message || t('Не удалось получить данные.', 'Could not load data.'));
        });
    }
    return () => {
      active = false;
      alive.current = false;
    };
  }, [path, endpoint, api, t]);
  if (issue) return <p role="alert">{issue}</p>;
  if (endpoint && !state) return <p>{t('Загружаем…', 'Loading…')}</p>;
  if (tab === 'Настройки')
    return (
      <>
        <Single {...props} t={t} />
        <panels.Settings unit={unit} active onSaved={props.onConfigured} transport={props.transport} />
      </>
    );
  if (tab === 'Выдача') return <panels.Delivery unit={unit} active />;
  if (tab === 'Гео')
    return <panels.Pool id={unit.id} owner={project} value="geo" onChange={() => {}} items={[]} />;
  if (tab === 'Балансировка')
    return (
      <div className="space-y-3">
        <Field label={t('Стратегия', 'Strategy')}>
          <Select
            value={policy.strategy}
            options={['leastPing', 'leastLoad', 'roundRobin', 'random'].map(option)}
            disabled={locked}
            onChange={(strategy) => tune({ ...policy, strategy })}
          />
        </Field>
        {Object.entries({
          minimum_healthy: t('Минимум доступных серверов', 'Minimum healthy servers'),
          probe_url: t('Адрес проверки', 'Probe URL'),
          probe_interval_seconds: t('Интервал, с', 'Interval, seconds'),
          probe_timeout_seconds: t('Тайм-аут, с', 'Timeout, seconds'),
        }).map(([k, v]) => (
          <Field key={k} label={v}>
            <Input
              disabled={locked}
              value={policy[k] ?? ''}
              type={k === 'probe_url' ? 'url' : 'number'}
              min={1}
              onChange={(e) =>
                tune({ ...policy, [k]: k === 'probe_url' ? e.target.value : Number(e.target.value) })
              }
            />
          </Field>
        ))}
        {!locked && (
          <Button
            onClick={() =>
              run(async () => {
                await api('/node-groups/' + unit.id, { revision: unit.revision, policy }, 'PATCH');
                await updated();
              })
            }
          >
            {t('Сохранить', 'Save')}
          </Button>
        )}
      </div>
    );
  if (tab === 'Версии') {
    function restore(op, body) {
      if (
        confirm(
          t(
            'Заменить текущий черновик? Активная версия сохранится.',
            'Replace the current draft? The published version will stay active.',
          ),
        )
      )
        run(async () => {
          await api(path + op, body);
          await updated();
        });
    }
    return (
      <>
        {!locked && unit.active_version_id && (
          <Button variant="outline" onClick={() => restore('discard-draft', {})}>
            {t('Сбросить черновик', 'Discard draft')}
          </Button>
        )}
        {!state.items.length && <p>{t('Нет сохранённых версий.', 'No saved versions.')}</p>}
        {state.items.map((r) => (
          <Card key={r.id} className="flex items-center gap-3 flex-wrap">
            <strong>
              {t('№ ', '#')}
              {r.version_number}
            </strong>
            {new Date(r.created_at).toLocaleString(t('ru-RU', 'en-GB'))} ·{' '}
            {r.id === unit.active_version_id
              ? t('Опубликована', 'Published')
              : r.id === unit.draft_version_id
                ? t('Черновик', 'Draft')
                : {
                    archived: t('Архив', 'Archived'),
                    applied: t('Применена', 'Applied'),
                    draft: t('Черновик', 'Draft'),
                    superseded: t('Заменена', 'Replaced'),
                  }[r.status] || r.status}
            {!locked && r.id !== unit.draft_version_id && (
              <Button variant="outline" onClick={() => restore('rollback', { version_id: r.id })}>
                {t('Восстановить в черновик', 'Restore as draft')}
              </Button>
            )}
          </Card>
        ))}
      </>
    );
  }
  if (tab === 'IPv6' && props.saveCDN)
    return <CDNCascades t={t} bridges={state.bridges} locked={locked} run={run} save={props.saveCDN} />;
  if (tab === 'IPv6')
    return (
      <>
        {!state.bridges?.length && t('Нет каскадов в текущей схеме.', 'This diagram has no cascades.')}
        {state.bridges?.map((b) => (
          <Card key={b.key} className="space-y-2">
            <strong>
              {b.sources?.map((s) => s.name).join(', ')} → {b.node_name}
            </strong>{' '}
            · {b.current_address}
            <p>{b.issue}</p>
            {b.available_ipv6?.length > 0 && (
              <Select
                ariaLabel={t('IPv6 для ', 'IPv6 for ') + b.node_name}
                options={b.available_ipv6.map(option)}
                value={choice[b.key] || b.selected_ipv6 || b.available_ipv6[0]}
                onChange={(v) => choose({ ...choice, [b.key]: v })}
              />
            )}
            {!locked && (
              <Button
                disabled={b.ipv6_enabled ? !b.can_disable : !b.can_enable}
                onClick={() =>
                  run(async () => {
                    await api(
                      path + endpoint,
                      { mode: b.ipv6_enabled ? 'disable' : 'enable', keys: [b.key], choices: choice },
                      'PUT',
                    );
                    await updated();
                  })
                }
              >
                {b.ipv6_enabled ? t('Выключить IPv6', 'Disable IPv6') : t('Включить IPv6', 'Enable IPv6')}
              </Button>
            )}
          </Card>
        ))}
      </>
    );
  if (tab === 'Связанные Flow') {
    const ready = (state.flows || []).filter(
      (r) => state.can_apply && r.state === 'ready' && r.update?.pool_id === unit.id,
    );
    async function rollout() {
      for (const row of ready) {
        if (!alive.current) break;
        const url = '/connection-units/' + row.id;
        const step = (message) => mark((p) => ({ ...p, [row.id]: message }));
        step('checking');
        const p = await api(url + '/compile', {});
        if (!alive.current) return;
        if (p.bundle_id !== row.id || p.pool_versions?.[unit.id] !== row.update.digest)
          throw Error(t('Пул изменился. Откройте список заново.', 'The pool has changed. Reopen this list.'));
        if (p.status !== 'compiled' || !p.id || !p.revision || p.issues?.length) {
          step('skipped');
          continue;
        }
        step('applying');
        const r = await api(url + '/apply', {
          expected_compile_plan_id: p.id,
          expected_compile_revision: p.revision,
          pool_update: row.update,
        });
        if (r.status !== 'applied' || !r.apply_version_id)
          throw Error(
            t(
              'Результат не подтверждён. Проверьте состояние Flow.',
              'The update was not confirmed. Check the flow status.',
            ),
          );
        step('published');
      }
      if (alive.current) set(await api(path + endpoint));
    }
    const states = {
      checking: t('Проверка…', 'Checking…'),
      skipped: t('Пропущен. Проверьте план отдельно.', 'Skipped. Review this plan separately.'),
      applying: t('Применяем…', 'Applying…'),
      published: t('Опубликован', 'Published'),
      current: t('Обновлён', 'Up to date'),
      ready: t('Готов к применению', 'Ready to apply'),
      draft: t('Есть отдельный черновик', 'Separate draft exists'),
      pending: t('Операция не завершена', 'Operation pending'),
      other_pool: t('Изменён другой пул', 'Another pool has changed'),
      invalid: t('Ошибка плана', 'Plan error'),
      unpublished: t('Не опубликован', 'Unpublished'),
      review: t('Нужна проверка', 'Needs review'),
    };
    return (
      <>
        {state.flows?.length
          ? state.flows.map((r) => (
              <Card key={r.id}>
                <strong>{r.name || r.id}</strong> · {states[progress[r.id]] || states[r.state] || r.state}
              </Card>
            ))
          : t('Нет связанных Flow', 'No linked flows')}
        {ready.length > 0 && (
          <Button
            disabled={busy || Object.keys(progress).length > 0}
            onClick={() => {
              if (
                confirm(
                  t(
                    'Обновить готовые Flow (' + ready.length + ')? Возможны переподключения клиентов.',
                    'Update all ready flows (' + ready.length + ')? Clients may reconnect.',
                  ),
                )
              )
                run(rollout);
            }}
          >
            {t('Применить ко всем', 'Apply to all')} ({ready.length})
          </Button>
        )}
      </>
    );
  }
}
