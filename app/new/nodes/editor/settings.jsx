'use client';
import React, { useState, useRef } from 'react';
import { useText } from '@/lib/state';
import { Input, FormField } from '@/components/new/input';
import { Button } from '@/components/new/button';
import { NodeAgentMode } from '@/components/new/workspace/node-agent-mode';
import { NodeCountry } from '@/components/new/workspace/node-country';
import {
  nodeFields,
  nodeChanges,
  validNode,
  unavailable,
} from '@/components/new/workspace/node-workspace.mjs';
import { Panel } from './overview';
import { Host } from './node-header';
import s from './detail.module.css';

export function Settings({
  row,
  node,
  api,
  base,
  edit,
  busy,
  reading,
  lock,
  draft,
  setDraft,
  refresh,
  onDenied,
  hasAccess,
}) {
  const t = useText(),
    running = useRef(false);
  const [error, fail] = useState(''),
    [note, report] = useState('');
  const uncertain = draft?.uncertain;
  const source = draft?.base || row,
    values = draft?.fields || nodeFields(row);
  const conflict =
    !!draft && (source.updated_at !== row.updated_at || source.management_mode !== row.management_mode);
  const locked = busy || !edit || uncertain || conflict || !Number.isFinite(Date.parse(row.updated_at));
  function change(k, v) {
    if (locked) return;
    const fields = { ...values, [k]: v };
    setDraft(
      Object.keys(fields).some((x) => fields[x] !== nodeFields(source)[x])
        ? { base: source, fields }
        : null,
    );
    fail('');
    report('');
  }
  const body = nodeChanges(source, values),
    dirty = Object.keys(body).length > 0;
  const review = edit && (uncertain || conflict);
  const refreshed =
    review && row !== draft?.unconfirmedRow && Number.isFinite(Date.parse(row.updated_at));
  const proposed = { ...nodeFields(row), ...body };
  const needsSave = Object.keys(nodeChanges(row, proposed)).length > 0;
  function reconcile() {
    if (!review || !hasAccess() || busy || reading) return;
    if (!refreshed) return refresh();
    // Keep only the operator's intentional changes. Never send a second PATCH
    // until the new server values have been reviewed in the form.
    setDraft(needsSave ? { base: row, fields: proposed } : null);
    fail('');
    report(
      needsSave
        ? t('Проверьте перенесённые правки перед сохранением.', 'Review your edits before saving.')
        : t('Эти значения уже сохранены.', 'These values are already saved.'),
    );
  }
  async function save(e) {
    e.preventDefault();
    if (!dirty || locked || running.current) return;
    running.current = true;
    lock(true);
    fail('');
    report('');
    try {
      const r = await api.patch(
        base,
        { ...body, expected_updated_at: source.updated_at },
        { timeout: 20000 },
      );
      if (!hasAccess()) return;
      if (
        !validNode(r, source.project_id, source.id) ||
        !Number.isFinite(Date.parse(r.updated_at)) ||
        Object.entries(body).some(([k, v]) => !(k === 'country_code' && !v) && r[k] !== v)
      )
        throw Error();
      setDraft(null);
      report(t('Параметры сохранены.', 'Settings saved.'));
      refresh(r);
    } catch (e) {
      if (!hasAccess()) return;
      if ([401, 403, 404].includes(e.status)) {
        onDenied(e);
        return;
      }
      if (!e.status || e.status < 400 || e.status === 408 || e.status === 409 || e.status >= 500)
        setDraft({ ...draft, uncertain: true, unconfirmedRow: row });
      fail(unavailable(e, t));
    } finally {
      running.current = false;
      if (hasAccess()) lock(false);
    }
  }
  return (
    <div data-node-settings="" className={s.dashboard}>
      <Panel
        title={t('Параметры ноды', 'Node settings')}
        action={draft && <small>{t('Не сохранено', 'Unsaved')}</small>}
      >
        <form onSubmit={save} className={s.stack}>
          <fieldset className={s.stack} disabled={locked}>
            <FormField label={t('Отображаемое название', 'Display name')}>
              <Input
                aria-label={t('Отображаемое название', 'Display name')}
                name="display_name"
                maxLength={120}
                value={values.display_name}
                placeholder={row.name}
                onChange={(e) => change('display_name', e.target.value)}
              />
            </FormField>
            <div className={s.two}>
              <NodeCountry
                value={values.country_code}
                onChange={(value) => change('country_code', value)}
              />
              <FormField label={t('Город', 'City')}>
                <Input
                  aria-label={t('Город', 'City')}
                  name="city"
                  value={values.city}
                  maxLength={120}
                  onChange={(e) => change('city', e.target.value)}
                />
              </FormField>
            </div>
            <label className={s.stack}>
              {t('Заметка', 'Notes')}
              <textarea
                name="notes"
                rows="4"
                maxLength={2000}
                value={values.notes}
                onChange={(e) => change('notes', e.target.value)}
              />
            </label>
          </fieldset>
          {(!edit || !row.updated_at) && (
            <small>
              {edit
                ? t('Обновите данные для проверки версии.', 'Refresh to verify the current version.')
                : t('Доступно только чтение.', 'Read-only access.')}
            </small>
          )}
          {(conflict || error || uncertain) && (
            <p role="alert">
              {error ||
                t(
                  'Версия карточки изменилась. Местные правки сохранены в форме.',
                  'The node was changed elsewhere. Your edits are still in this form.',
                )}
            </p>
          )}
          {note && <p role="status">{note}</p>}
          {review && (
            <section className={s.sectionRow} data-node-reconcile="">
              {refreshed && (
                <>
                  <strong>{t('Сейчас на сервере', 'Current server values')}</strong>
                  {Object.keys(body).map((field) => (
                    <div key={field}>
                      <small>
                        {
                          {
                            display_name: t('Отображаемое название', 'Display name'),
                            city: t('Город', 'City'),
                            country_code: t('Страна', 'Country'),
                            notes: t('Заметка', 'Notes'),
                          }[field]
                        }
                      </small>
                      <span>{nodeFields(row)[field] || '—'}</span>
                    </div>
                  ))}
                </>
              )}
              <Button type="button" disabled={busy || reading} variant="outline" onClick={reconcile}>
                {!refreshed
                  ? t('Сверить с сервером', 'Compare with server')
                  : needsSave
                    ? t('Перенести правки', 'Keep my edits')
                    : t('Принять данные', 'Accept server values')}
              </Button>
            </section>
          )}
          {edit && (
            <div className={s.actions}>
              <Button type="submit" disabled={!dirty || locked}>
                {t('Сохранить параметры', 'Save settings')}
              </Button>
              {draft && (
                <Button
                  type="button"
                  disabled={busy}
                  variant="outline"
                  onClick={() => {
                    if (!confirm(t('Сбросить местные правки?', 'Discard your edits?'))) return;
                    setDraft(null);
                    fail('');
                    refresh();
                  }}
                >
                  {t('Сбросить', 'Discard')}
                </Button>
              )}
            </div>
          )}
        </form>
      </Panel>
      <div className={s.stack}>
        <Panel title={t('Режим управления', 'Management mode')}>
          <div className={s.stack}>
            <p>
              {node.agentless
                ? t(
                    'Панель не ждёт агентских отчётов. Внешние проверки сохраняются.',
                    'The panel does not expect agent reports. External checks remain available.',
                  )
                : node.managed
                  ? t(
                      'Агент передаёт состояние служб и нагрузку.',
                      'The agent reports service health and resource usage.',
                    )
                  : t('Агент не управляется панелью.', 'The panel does not manage this agent.')}
            </p>
            <NodeAgentMode
              key={node.agentless}
              node={node}
              listing={{ loading: !!draft || busy || reading, refresh }}
            />
          </div>
        </Panel>
        <Panel title={t('Данные сервера', 'Server details')}>
          <Host node={node} row={row} />
        </Panel>
      </div>
    </div>
  );
}
