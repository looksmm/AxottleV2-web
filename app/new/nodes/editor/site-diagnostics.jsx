import React from 'react';
import { useText } from '@/lib/state';
import { StatusLabel } from '@/components/new/section-nav';
import { siteSignals } from './site-diagnostics.mjs';
import s from './detail.module.css';

export function SiteDiagnostics({ data, now }) {
  const t = useText();
  const rows = siteSignals(data, now, t);
  if (!rows.length) return null;
  return (
    <section className={s.siteSignals} data-site-signals="">
      <h3>{t('Диагностика подключения', 'Connection checks')}</h3>
      <dl>
        {rows.map(({ key, title, source, tone, result, time }) => (
          <div key={key} data-check={key}>
            <dt>{title}</dt>
            <dd>
              <StatusLabel tone={tone}>{result}</StatusLabel>
            </dd>
            <dd>
              <small>
                {source}
                {time ? ' · ' + time : ''}
              </small>
            </dd>
          </div>
        ))}
      </dl>
      {data.proxy_header === true && (
        <small>
          {t(
            'В активном профиле указан xver. Управляемый Nginx ожидает TLS без заголовка PROXY. Сверьте настройки Xray и сайта.',
            'The active profile sets xver. Managed Nginx expects TLS without a PROXY header. Check the Xray and site settings.',
          )}
        </small>
      )}
      {rows[2].status === 'failed' && rows[3].status === 'ok' && (
        <small>
          {t(
            'Проверка сайта из сети Watch не прошла. Проверенные маршруты Xray доступны.',
            'Watch could not verify the site from its network. The tested Xray routes are reachable.',
          )}
        </small>
      )}
      {['listener', 'tcp', 'certificate', 'tls'].includes(rows[1].status) && (
        <small>
          {t(
            'Проверьте локальный TLS перед новым подключением. Открытый канал XHTTP может продолжать работать.',
            'Check local TLS before reconnecting. An open XHTTP channel can still work.',
          )}
        </small>
      )}
    </section>
  );
}
