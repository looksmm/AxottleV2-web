'use client';
import React, { useState, useRef } from 'react';
import { useText } from '@/lib/state';
import { Button } from '../button';
import { Input } from '../input';
import { StatusLabel } from '../section-nav';
import { unavailable } from '../workspace/node-workspace.mjs';
import s from '@/app/new/nodes/editor/detail.module.css';

export function Services({ api, base, edit, busy, send, onDenied }) {
  const t = useText(),
    [report, set] = useState(null),
    [filter, search] = useState(''),
    [detail, show] = useState(null),
    [lines, log] = useState(null),
    [loading, lock] = useState(false),
    [error, fail] = useState('');
  const pending = useRef(false);
  async function inspect(name, logs = false) {
    if (pending.current || busy || (logs && !edit)) return;
    pending.current = true;
    lock(true);
    fail('');
    log(null);
    if (!name) set(null);
    if (!logs) show(null);
    try {
      const query = logs
        ? '/journal?lines=60&unit=' + encodeURIComponent(name)
        : name
          ? '?unit=' + encodeURIComponent(name)
          : '';
      const r = await api.get(base + '/agent/systemd' + query, { timeout: 22000 });
      if (!Number.isFinite(Date.parse(r?.captured_at))) throw Error();
      if (logs) {
        if (!Array.isArray(r.entries)) throw Error();
        log(r.entries.map((e) => e.message).join('\n'));
        return;
      }
      if (!name) {
        if (!Array.isArray(r.units) || !r.units.every((u) => typeof u?.name === 'string')) throw Error();
        set(r);
        return;
      }
      if (r.unit?.name !== name) throw Error();
      show(r);
    } catch (e) {
      if ([401, 403].includes(e.status)) {
        set(null);
        show(null);
        onDenied(e);
      } else
        fail(
          e.status === 503
            ? t('Проверьте связь с агентом.', 'Check agent connectivity.')
            : unavailable(e, t),
        );
    } finally {
      lock(false);
      pending.current = false;
    }
  }
  const units = report?.units.filter((u) => u.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const actions = {
    start: t('Запустить', 'Start'),
    stop: t('Остановить', 'Stop'),
    restart: t('Перезапустить', 'Restart'),
    reload: t('Перечитать настройки', 'Reload'),
    enable: t('Включить автозапуск', 'Enable'),
    disable: t('Отключить автозапуск', 'Disable'),
  };
  return (
    <section className={s.panel} data-node-services="">
      <div className={s.line}>
        <h2>systemd</h2>
        <Button
          variant="outline"
          loading={loading && !report}
          disabled={loading || busy}
          onClick={() => inspect()}
        >
          {t('Запросить службы', 'Request services')}
        </Button>
      </div>
      <div className={s.stack}>
        {error && <p role="alert">{error}</p>}
        {!report && !error && (
          <small>
            {t(
              'Запросите у агента список служб. Выберите службу для просмотра её состояния и доступных действий.',
              'Request the latest service list. Select a service to view its status and available actions.',
            )}
          </small>
        )}
        {report && (
          <>
            <small>
              {t('Снимок · ', 'Snapshot · ')}
              {new Date(report.captured_at).toLocaleString(t('ru-RU', 'en-GB'))}
            </small>
            <Input
              value={filter}
              type="search"
              aria-label={t('Поиск службы', 'Search services')}
              placeholder={t('Поиск службы', 'Search services')}
              onChange={(e) => {
                search(e.target.value);
                show(null);
                log(null);
              }}
              disabled={loading}
            />
            <div className={s.unitList}>
              {units.length === 0 && (
                <div className={s.emptySection}>{t('Службы не найдены', 'No services found')}</div>
              )}
              {units.map((u) => (
                <button
                  type="button"
                  className={s.route}
                  aria-pressed={detail?.unit.name === u.name}
                  key={u.name}
                  disabled={loading || busy}
                  onClick={() => inspect(u.name)}
                >
                  <strong>{u.name}</strong>
                  <span>{[u.active_state, u.sub_state].filter(Boolean).join(' · ')}</span>
                </button>
              ))}
            </div>
          </>
        )}
        {detail && (
          <div className={s.sectionRow}>
            <div className={s.line}>
              <strong>{detail.unit.name}</strong>
              <span>{detail.unit.active_state}</span>
            </div>
            <p>{detail.unit.description}</p>
            <div className={s.actions}>
              {edit && (
                <Button
                  variant="outline"
                  disabled={loading || busy}
                  onClick={() => inspect(detail.unit.name, true)}
                >
                  {t('Журнал', 'Log')}
                </Button>
              )}
              {edit &&
                !detail.protected &&
                Array.isArray(detail.actions) &&
                detail.actions.map((a) => (
                  <Button
                    key={a}
                    disabled={loading || busy}
                    variant="outline"
                    onClick={() =>
                      send(
                        'agent/tasks',
                        {
                          kind: 'systemd.action',
                          payload: { unit: detail.unit.name, action: a, confirmed: true },
                        },
                        (actions[a] || a) + ' · ' + detail.unit.name,
                      )
                    }
                  >
                    {actions[a] || a}
                  </Button>
                ))}
            </div>
            {lines !== null && (
              <pre className={s.logs}>{lines || t('Записей пока нет.', 'No entries yet.')}</pre>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function Warp({ tasks, edit, busy, send, node }) {
  const t = useText();
  const latest = tasks.find((r) => r.kind === 'warp.status');
  const value = latest?.status === 'succeeded' ? latest.result : null;
  const pending = tasks.some(
    (r) => r.kind?.startsWith('warp.') && ['pending', 'running', 'leased'].includes(r.status),
  );
  const online = node.agent_status === 'online';
  const action = (kind, title, payload = {}) => (
    <Button
      variant="outline"
      disabled={busy || pending || !online}
      onClick={() => send('agent/tasks', { kind: 'warp.' + kind, payload }, title)}
    >
      {title}
    </Button>
  );
  return (
    <section className={s.panel} data-node-warp="">
      <div className={s.line}>
        <h2>WARP</h2>
        <StatusLabel tone={online ? 'good' : 'muted'}>
          {online
            ? t('Агент в сети', 'Agent online')
            : t('Нужна связь с агентом', 'Agent connection required')}
        </StatusLabel>
      </div>
      <div className={s.stack}>
        {pending && <p role="status">{t('Ожидаем ответ агента', 'Waiting for the agent')}</p>}
        {value ? (
          <>
            <div className={s.two}>
              <div className={s.sectionRow}>
                <small>WARP · {value.backend}</small>
                <b>{value.human || value.status || t('Нет статуса', 'No status')}</b>
              </div>
              <div className={s.sectionRow}>
                <small>Psiphon</small>
                <b>{value.psiphon?.status || t('Нет замера', 'No reading')}</b>
              </div>
            </div>
            {latest.finished_at && (
              <small>
                {t('Последняя проверка · ', 'Last check · ')}
                {new Date(latest.finished_at).toLocaleString(t('ru-RU', 'en-GB'))}
              </small>
            )}
          </>
        ) : (
          !pending && (
            <div className={s.emptySection}>
              {latest?.status === 'failed'
                ? t('Проверка не удалась.', 'Check failed.')
                : t('Нет подтверждённого отчёта.', 'No confirmed report.')}
            </div>
          )
        )}
        {edit && (
          <div className={s.actions}>
            {action('status', t('Проверить WARP', 'Check WARP'))}
            {node.capabilities?.can_manage_psiphon && (
              <>
                {value?.installed && (
                  <>
                    {action('connect', t('Подключить', 'Connect'))}
                    {action('disconnect', t('Отключить', 'Disconnect'))}
                  </>
                )}
                {action('install', t('Установить WARP', 'Install WARP'), { backend: 'auto' })}
                {action('install', t('Установить WARP и Psiphon', 'Install WARP and Psiphon'), {
                  backend: 'auto',
                  with_psiphon: true,
                })}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
