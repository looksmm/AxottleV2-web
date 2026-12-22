// Localise only labels produced by the UI. Never translate user-supplied names.
const labels = {
  Все: 'All',
  Сбои: 'Issues',
  'Без замера': 'No readings',
  Черновики: 'Drafts',
  'Порты входов': 'Entry ports',
  Пулы: 'Pools',
  Состояние: 'Status',
  Задержка: 'Latency',
  Пул: 'Pool',
  Серверы: 'Servers',
  Балансировка: 'Balancing',
  Используется: 'Usage',
  Развёртывание: 'Deployment',
  Резерв: 'Redundancy',
  Конфигурация: 'Configuration',
  Ресурсы: 'Resources',
  Регионы: 'Regions',
  'Мало доступных': 'Too few available',
  'Мало участников': 'Too few members',
  'Низкая задержка': 'Low latency',
  'Стабильные пути': 'Stable paths',
  'По кругу': 'Round robin',
  Случайно: 'Random',
  'Не задана': 'Not set',
  'Не применено': 'Not applied',
  'Нужна сверка': 'Review needed',
  Применяется: 'Applying',
  Частично: 'Partial',
  'Нет резерва': 'No fallback',
  'Есть резерв': 'Redundant',
  Расхождение: 'Drift',
  Совпадает: 'In sync',
  'Пул удалён': 'Pool removed',
  'Есть изменения': 'Changes pending',
  'Есть сбой': 'Issues',
  Истёк: 'Expired',
  Истекает: 'Expiring',
  'Не заданы': 'Not configured',
  'Сбой туннеля': 'Tunnel failed',
  'Частичный сбой': 'Partial failure',
  'Неполный замер': 'Incomplete',
  'Нет данных': 'No data',
  'Не требуется': 'Not applicable',
  Внимание: 'Warning',
  Норма: 'Healthy',
  Сбой: 'Failed',
  Устарело: 'Stale',
  Память: 'Memory',
  Диск: 'Disk',
  ОЗУ: 'RAM',
  'Без агента': 'Agentless',
  'Агент в сети': 'Agent online',
  'Агент не в сети': 'Agent offline',
  'Служба остановлена': 'Service stopped',
  'Порт не слушает': 'Port not listening',
  'Нет замера': 'No reading',
  Слушает: 'Listening',
  Выключен: 'Disabled',
  Выведен: 'Drained',
  'В сети': 'Online',
  'Нет связи': 'Offline',
  Черновик: 'Draft',
  Работает: 'Healthy',
  'Замер устарел': 'Stale reading',
  Опубликовано: 'Published',
  'В черновике': 'Draft',
  'Требует сверки': 'Review needed',
  Опубликован: 'Published',
  'Черновик · нужна сверка': 'Draft · review needed',
  Отключён: 'Disabled',
  Доступен: 'Available',
  'Сбой HTTPS': 'HTTPS failed',
  сверка: 'review needed',
  'Основной вход': 'Main entry',
  'Подключение Remnawave': 'Remnawave connection',
  'Шаблон подписки': 'Subscription template',
  Маршрут: 'Route',
  'Прямой выход': 'Direct exit',
  Вход: 'Entry',
  'Привязка по входу': 'Entry fallback',
  'Вход IPv6': 'IPv6 entry',
  'Вход IPv4': 'IPv4 entry',
  'Главная страница не ответила по HTTPS': 'Home page did not respond over HTTPS',
  'Главная страница': 'Home page',
};
export function configText(text, t) {
  if (!text) return text;
  return t(
    text,
    labels[text] ||
      text
        .split(' · ')
        .map(
          (part) =>
            labels[part] ||
            part
              .replace('Локальный Xray', 'Local Xray')
              .replace('TLS в туннеле', 'Tunnel TLS')
              .replace('Ответ ', 'Response ')
              .replace(' мс', ' ms')
              .replace(' (обрыв)', ' (failed)'),
        )
        .join(' · '),
  );
}

const reasons = {
  connection_token: [
    'Проверьте доступ панели к токену подключения Remnawave.',
    'Check panel access to the Remnawave connection token.',
  ],
  hosts_lookup: [
    'Не удалось получить хосты Remnawave. Проверьте подключение.',
    'Unable to read Remnawave hosts. Check the connection.',
  ],
  profile_lookup: [
    'Не удалось загрузить профиль. Проверьте привязку входа.',
    'Unable to load the profile. Check the inbound assignment.',
  ],
  squad_lookup: ['Проверьте доступ к скваду мониторинга.', 'Check access to the monitoring squad.'],
  service_account: [
    'Проверьте срок действия и сквад служебного пользователя.',
    'Check the service account expiry date and squad.',
  ],
  user_lookup: ['Проверьте служебного пользователя в Remnawave.', 'Check the service user in Remnawave.'],
  template_missing: [
    'У хоста нет шаблона. Проверьте привязку подписки.',
    'The host has no template. Check the subscription assignment.',
  ],
  template_id: [
    'Некорректный ID шаблона. Проверьте привязку подписки.',
    'Invalid template ID. Check the subscription assignment.',
  ],
  template_timeout: [
    'Истекло время ожидания шаблона. Проверьте доступность Remnawave.',
    'The template request timed out. Check Remnawave availability.',
  ],
  template_mismatch: [
    'Вернулся другой шаблон. Сверьте ID в Remnawave.',
    'An unexpected template was returned. Verify the template ID in Remnawave.',
  ],
  template_format: [
    'Проверьте тип и содержимое шаблона Xray JSON.',
    'Check the Xray JSON template type and contents.',
  ],
  template_lookup: [
    'Не удалось прочитать шаблон. Проверьте доступ в Remnawave.',
    'Unable to read the template. Check Remnawave permissions.',
  ],
  cdn_identity: [
    'CDN · параметры хоста и входа не совпадают. Проверьте назначение, домен и путь XHTTP.',
    'CDN host and inbound settings differ. Check the destination, domain and XHTTP path.',
  ],
  cdn_origin: [
    'CDN · не удалось подтвердить свежий ответ Nginx. Проверьте HTTPS и источник CDN.',
    'No recent Nginx response. Check HTTPS and the CDN origin.',
  ],
  cdn_large_request: [
    'CDN · малый запрос прошёл, запрос с заголовком 16 КиБ не прошёл. Проверьте лимиты CDN и Nginx.',
    'Small requests succeeded but a request with a 16 KiB header failed. Check CDN and Nginx limits.',
  ],
  cdn_tunnel: [
    'CDN и Nginx отвечают, но HTTPS через Xray не прошёл. Проверьте локальный вход 9003, права и доступность выхода.',
    'CDN and Nginx responded but HTTPS via Xray failed. Check the local inbound on port 9003, permissions and exit availability.',
  ],
  ws_identity: [
    'WebSocket · проверьте адрес, Host, SNI и путь в подписке',
    'Check the WebSocket address, Host, SNI and path in the subscription.',
  ],
  ws_tls: ['WebSocket · ошибка подключения или TLS', 'WebSocket connection or TLS error'],
  ws_tcp: ['Не удалось установить TCP-соединение с входом', 'TCP connection to the entry failed'],
  ws_tcp_timeout: ['Истекло время подключения к входу по TCP', 'TCP connection to the entry timed out'],
  ws_certificate: ['Не удалось проверить сертификат входа', 'Unable to verify the entry certificate'],
  ws_handshake: ['Ошибка согласования TLS с входом', 'TLS handshake with the entry failed'],
  ws_tls_timeout: ['Истекло время согласования TLS с входом', 'TLS handshake with the entry timed out'],
  ws_response: [
    'Вход не вернул корректный ответ на запрос WebSocket',
    'The entry returned an invalid WebSocket response',
  ],
  ws_response_timeout: [
    'TLS установлен, но вход не ответил на запрос WebSocket за отведённое время',
    'TLS connected but the WebSocket request timed out',
  ],
  ws_http_404: ['Сервер не нашёл путь WebSocket (HTTP 404)', 'WebSocket path not found (HTTP 404)'],
  ws_http_429: ['Сервер ограничил частоту запросов (HTTP 429)', 'Request rate limited (HTTP 429)'],
  ws_http_502: [
    'Шлюз не получил корректный ответ следующего сервера (HTTP 502)',
    'The gateway received an invalid response from the upstream server (HTTP 502)',
  ],
  ws_http_503: ['Сервис временно недоступен (HTTP 503)', 'Service unavailable (HTTP 503)'],
  ws_http_504: [
    'Шлюз не дождался ответа следующего сервера (HTTP 504)',
    'The gateway timed out waiting for the upstream server (HTTP 504)',
  ],
  ws_http_522: [
    'Истекло время соединения CDN с сервером (HTTP 522)',
    'The CDN connection to the origin timed out (HTTP 522)',
  ],
  ws_http_524: [
    'CDN не дождалась ответа сервера (HTTP 524)',
    'The CDN timed out waiting for the origin response (HTTP 524)',
  ],
  ws_http_525: [
    'Ошибка согласования TLS между CDN и сервером (HTTP 525)',
    'TLS handshake between the CDN and origin failed (HTTP 525)',
  ],
  ws_http_526: [
    'CDN не смогла проверить сертификат сервера (HTTP 526)',
    'The CDN could not verify the origin certificate (HTTP 526)',
  ],
  ws_forbidden: ['WebSocket · сервер отказал в доступе (HTTP 403)', 'WebSocket access denied (HTTP 403)'],
  ws_upgrade: [
    'WebSocket · сервер не подтвердил переключение протокола',
    'The server did not confirm the WebSocket protocol upgrade',
  ],
  ws_tunnel: [
    'WebSocket подключён, запрос через туннель не прошёл',
    'WebSocket connected but the tunnel request failed',
  ],
  dns: ['Не удалось определить адрес входа', 'Unable to resolve the entry address'],
  invalid_address: ['У входа нет допустимого публичного адреса', 'The entry has no valid public address'],
  local: ['Панель не смогла подготовить локальную проверку.', 'The panel could not set up the local check.'],
  xray_start: ['На панели не запустилась проверка Xray', 'The panel could not start the Xray check'],
  xray_exit: ['Проверка Xray завершилась раньше времени', 'The Xray check exited early'],
  unsupported: ['Проверка этого транспорта недоступна', 'Checks are unavailable for this transport'],
  timeout: ['Истекло время ожидания ответа через туннель.', 'The tunnel request timed out.'],
  no_access: ['Нет доступа', 'Access denied'],
  https: ['Не удалось выполнить HTTPS-запрос через туннель.', 'The HTTPS request through the tunnel failed.'],
  entry_changed: ['Вход изменён', 'The entry has changed'],
  unexpected_response: ['Контрольный адрес не вернул HTTP 204.', 'The test endpoint did not return HTTP 204.'],
  route_missing: ['Маршрут отсутствует', 'Route missing'],
};

export function failure(code, status, t) {
  if (!code || typeof code !== 'string')
    return status === 'failed' ? t('Сбой', 'Failed') : t('Нет замера', 'No reading');
  return Object.hasOwn(reasons, code) ? t(...reasons[code]) : code.replaceAll('_', ' ');
}
