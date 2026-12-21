import React, { useState } from 'react';
import { useText } from '@/lib/state';
import { unavailable } from '@/components/new/workspace/node-workspace.mjs';
import { Button } from '@/components/new/button';

export function CDNCheck({ api, base, allowed, address, domain, onDenied }) {
  const t = useText();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  async function check() {
    if (busy || !allowed) return;
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const report = await api.post(base + '/cdn-check', {}, { timeout: 60000 });
      if (
        typeof report?.origin_page?.status !== 'string' ||
        typeof report?.edge_page?.status !== 'string' ||
        typeof report.pending !== 'boolean' ||
        (report.exits !== null && !Array.isArray(report.exits))
      )
        throw Error();
      setResult({ ...report, time: new Date().toLocaleTimeString(t('ru-RU', 'en-GB')) });
    } catch (e) {
      if ([401, 403].includes(e.status)) onDenied?.(e);
      else setError(unavailable(e, t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-2" aria-label="Yandex Cloud CDN">
      <p>Yandex Cloud CDN · {address}</p>
      <small>
        {domain.cert_not_after && (
          <>
            {t('Сертификат источника до ', 'Origin certificate expires ')}
            {new Date(domain.cert_not_after).toLocaleDateString(t('ru-RU', 'en-GB'))}.{' '}
          </>
        )}
        {t('За продление отвечает Certbot на ноде.', 'Certbot on the node handles renewal.')}
      </small>
      {domain.cert_last_error && <p data-tone="bad">{domain.cert_last_error}</p>}
      {allowed && (
        <Button type="button" variant="outline" onClick={check} disabled={busy}>
          {busy
            ? t('Проверяем CDN и выходы…', 'Checking CDN and exits…')
            : t('Проверить CDN и выходы', 'Check CDN and exits')}
        </Button>
      )}
      <div role="status" className="space-y-1">
        {error && <p data-tone="bad">{error}</p>}
        {result && (
          <>
            <small>
              {t('Проверено в ', 'Checked at ')}
              {result.time}
            </small>
            <p data-tone={result.origin_error ? 'bad' : 'good'}>
              Nginx · {result.origin_error || t('HTTPS работает', 'HTTPS available')}
            </p>
            <p data-tone={result.pending ? 'warn' : result.edge_error ? 'bad' : 'good'}>
              CDN · {result.edge_error || t('Ответ источника подтверждён', 'Origin response confirmed')}
            </p>
            {[
              [result.origin_page, t('Сайт у источника', 'Origin website')],
              [result.edge_page, t('Сайт через CDN', 'Website via CDN')],
            ].map(
              ([page, label]) =>
                page && (
                  <p
                    key={label}
                    data-tone={
                      page.status === 'ok'
                        ? 'good'
                        : ['pending', 'unknown'].includes(page.status)
                          ? 'warn'
                          : 'bad'
                    }
                  >
                    {label} · {page.message}
                  </p>
                ),
            )}
            {result.origin_page?.status === 'ok' && result.edge_page?.status === 'mismatch' && (
              <small>
                {t(
                  'Проверьте выбранный источник и кэш главной страницы в CDN.',
                  'Check the selected origin and CDN homepage cache.',
                )}
              </small>
            )}
            {result.exit_error && <p data-tone="warn">{result.exit_error}</p>}
            {result.exits?.map((row) => (
              <p key={row.address} data-tone={row.code === 'ok' ? 'good' : 'bad'}>
                {row.name} · {row.address} · TCP/2053{' '}
                {row.code === 'ok' ? t('доступен', 'reachable') : t('недоступен', 'unreachable')}
              </p>
            ))}
            <small>
              {t(
                'Доступность портов проверяется с ноды. Результат проверки туннеля Xray смотрите в «Конфиги → Обзор».',
                'Ports are checked from this node. See Configs → Overview for Xray tunnel results.',
              )}
            </small>
          </>
        )}
      </div>
    </section>
  );
}
