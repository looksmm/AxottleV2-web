import React from 'react';
import { useText } from '@/lib/state';
import { Button } from '../button';

function entries(data) {
  return Array.isArray(data) ? data.filter((item) => typeof item?.node_id === 'string') : [];
}

function value(raw) {
  return (typeof raw === 'string' && raw) || (Number.isSafeInteger(raw) && raw > 0 ? String(raw) : '—');
}

export function EntryReview({ after, before, published, edit }) {
  const t = useText();
  const current = entries(after);
  if (!current.length) return null;
  const previous = new Map(entries(before).map((item) => [item.node_id, item]));
  const fields = [
    ['address', t('Адрес клиента', 'Client address')],
    ['port', t('Порт клиента', 'Client port')],
    ['xray_port', t('Порт Xray', 'Xray port')],
    ['site_target', t('Цель REALITY', 'REALITY target')],
    ['transport', t('Транспорт', 'Transport')],
    ['sni', 'SNI'],
    ['host', t('Host транспорта', 'Transport Host')],
  ];
  return (
    <div
      data-entry-review={published ? 'result' : 'plan'}
      className="grid gap-3 min-w-0 [overflow-wrap:anywhere]"
    >
      {!published && (
        <p className="text-sm text-[var(--axo-text-muted)]">
          {previous.size > 0
            ? t(
                'Изменения показаны от опубликованной версии к плану.',
                'Changes run from the published version to the plan.',
              )
            : t(
                'Нет опубликованных входов для сравнения.',
                'No published entries available for comparison.',
              )}{' '}
          {t(
            'Перед применением панель проверит занятость порта.',
            'The panel checks port availability before applying changes.',
          )}
        </p>
      )}
      {current.map((item) => {
        const old = previous.get(item.node_id);
        const changed = (key) => old && value(old[key]) !== value(item[key]);
        return (
          <section
            key={item.node_id}
            data-entry-node={item.node_id}
            className="grid min-w-0 gap-3 rounded-xl border border-[var(--axo-border)] p-3"
          >
            <div className="flex flex-wrap justify-between items-center gap-3">
              <strong>{value(item.node_name || item.node_id)}</strong>
              {edit && item.block_id && (
                <Button variant="outline" size="sm" onClick={() => edit({ block_id: item.block_id })}>
                  {t('Изменить вход', 'Edit entry')}
                </Button>
              )}
            </div>
            <dl className="grid gap-3 sm:grid-cols-2 text-sm">
              {fields.map(([key, title]) => (
                <div key={key} data-entry-field={key} data-changed={!!changed(key)} className="min-w-0">
                  <dt className="text-xs text-[var(--axo-text-muted)]">{title}</dt>
                  <dd>
                    {changed(key) && (
                      <span className="text-[var(--axo-text-muted)]">
                        <span className="sr-only">
                          {published ? t('План', 'Plan') : t('Опубликовано', 'Published')}{' '}
                        </span>
                        {value(old[key])} →{' '}
                      </span>
                    )}
                    <strong>{value(item[key])}</strong>
                  </dd>
                </div>
              ))}
            </dl>
            {!old && previous.size > 0 && (
              <p>{published ? t('Вне плана', 'Not in plan') : t('Новый вход', 'New entry')}</p>
            )}
            {published && fields.some(([key]) => changed(key)) && (
              <p className="text-[var(--axo-status-warn)]" role="status">
                {t(
                  'После объединения с действующим профилем параметры входа отличаются от плана.',
                  'The merged listener differs from the plan.',
                )}
              </p>
            )}
          </section>
        );
      })}
      {[...previous.values()]
        .filter((item) => !current.some((next) => next.node_id === item.node_id))
        .map((item) => (
          <p key={item.node_id}>
            {published
              ? t('Нет в результате', 'Missing from result')
              : t('Не входит в новый план', 'Not in new plan')}{' '}
            · {value(item.node_name || item.node_id)} · {value(item.address)} · {value(item.port)}
          </p>
        ))}
    </div>
  );
}
