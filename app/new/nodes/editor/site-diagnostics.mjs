// Only server time can establish freshness. Never render task output or
// turn incomplete measurements into a healthy route count.
export function siteSignals(d, now, t) {
  if (!d || typeof d !== 'object') return [];
  const labels = {
    missing: t('Нет замера', 'No sample'),
    stale: t('Данные устарели', 'Stale'),
    unknown: t('Не подтверждено', 'Unverified'),
    unverified: t('Нет подтверждения', 'Unverified'),
    unsupported: t('Нужен новый агент', 'Agent update required'),
    not_used: t('Не используется', 'Not used'),
    unavailable: t('Данные недоступны', 'Unavailable'),
    binding: t('Изменилась привязка сайта', 'Site binding changed'),
    drift: t('Файл сайта изменён', 'Site file changed'),
    listener: t('Не подтверждён Nginx', 'Nginx unverified'),
    tcp: t('Нет соединения', 'Connection failed'),
    certificate: t('Ошибка сертификата', 'Invalid certificate'),
    tls: t('Ошибка TLS', 'TLS failed'),
    http: t('Ошибка HTTP', 'HTTP failed'),
    index: t('Другая страница', 'Different page'),
  };
  const neutral = ['missing', 'unknown', 'not_used', 'stale', 'unsupported', 'unavailable', 'unverified'];
  const rows = [];
  function push(key, title, source, ok, failed) {
    const v = d[key];
    const at = Date.parse(v?.at),
      until = Date.parse(v?.expires);
    let status = v?.status;
    const route = key === 'routes';
    const dateOK = at > 0 && until > at;
    if (!['ok', 'failed'].includes(status) && !Object.hasOwn(labels, status)) status = 'missing';
    if (route) {
      const valid =
        [v?.ok, v?.failed, v?.total, v?.retried ?? 0].every((n) => Number.isSafeInteger(n) && n >= 0) &&
        v.total > 0 &&
        v.ok + v.failed <= v.total &&
        (!v.retried || v.retried <= v.ok);
      if (!valid || (status === 'ok' && v.ok !== v.total) || (status === 'failed' && !v.failed)) {
        status = status === 'unavailable' ? status : 'missing';
      } else {
        source += ' · ' + v.ok + '/' + v.total;
        if (v.retried) source += ' · ' + t('со второй попытки ', 'succeeded on retry ') + v.retried;
      }
    }
    if (!neutral.includes(status)) {
      if (!dateOK || !now || at > now + 60000) status = 'unknown';
      else if (now >= until || (!route && !(Date.parse(d.watch_until) > now))) status = 'stale';
    }
    const tone =
      status === 'ok' ? 'good' : neutral.includes(status) ? 'muted' : status === 'failed' ? 'bad' : 'warn';
    const result = status === 'ok' ? ok : status === 'failed' ? failed : labels[status];
    const time =
      at > 0
        ? new Date(at).toLocaleString(t('ru-RU', 'en-GB'), {
            hour: '2-digit',
            minute: '2-digit',
            day: '2-digit',
            month: '2-digit',
          })
        : '';
    rows.push({ key, title, source, tone, status, result, time });
  }
  push(
    'listeners',
    t('Входы Xray', 'Xray listeners'),
    t('Агент · владелец порта', 'Agent · port owner'),
    t('Подтверждены', 'Verified'),
    t('Проверьте владельца', 'Check owner'),
  );
  push(
    'local',
    t('Локальный TLS и страница', 'Local TLS and page'),
    '127.0.0.1:8443 · SNI',
    t('Страница совпала', 'Page verified'),
    t('Нет ответа', 'Failed'),
  );
  push(
    'public',
    t('Публичный HTTPS', 'Public HTTPS'),
    t('Watch · из сети сервера', 'Watch · server network'),
    t('Сайт отвечает', 'Site verified'),
    t('Ошибка проверки', 'Check failed'),
  );
  push(
    'routes',
    t('Маршруты Xray', 'Xray routes'),
    t('Core · новый процесс', 'Core · fresh process'),
    t('Доступны', 'Reachable'),
    t('Есть сбои', 'Failures'),
  );
  return rows;
}
