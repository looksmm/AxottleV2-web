'use strict';

const base = '/api/v1/security/readiness';
const reportLifetime = 180000;
const validText = s => typeof s === 'string' && s.trim();
const identity = ({ node, settings }) => JSON.stringify([node.ip, node.host, node.relay, node.name,
  settings.api_port, settings.ssh_port, settings.ipv6, settings.used]);
const received = () => ({ wall: Date.now(), mono: performance.now() });
const age = at => Math.max(Date.now() - at.wall, performance.now() - at.mono);
const port = value => Number.isInteger(value) && value > 0 && value <= 65535;
const list = value => Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()) : [];
const ratio = r => Number.isInteger(r?.total) && r.total > 0 && Number.isInteger(r.ok) && r.ok >= 0 && r.ok <= r.total;
const measured = r => !r?.stale && ratio(r) && r.at > 0 && Number.isFinite(new Date(r.at * 1000).getTime());
const passed = r => measured(r) && r.ok === r.total && !r.alarm;
const managed = mode => mode == null || mode === 'axottle_managed';

function retainResults(results, nodes) {
  const keys = Object.keys(results);
  if (!keys.length) return results;
  const byID = new Map(nodes.map(row => [row.node.id, row]));
  const keep = {};
  let changed = false;
  for (const id of keys) {
    const row = byID.get(id), old = results[id];
    if (!row || old.target !== identity(row)) { changed = true; continue; }
    const next = { target: old.target };
    for (const key of ['inspect', 'front', 'ipv6']) {
      const reading = old[key];
      if (!reading) continue;
      const available = key === 'inspect' ? row.node.live : !row.node.paused && row[key + '_available'];
      if (available && age(reading.receivedAt) < reportLifetime) next[key] = reading;
      else changed = true;
    }
    if (next.inspect || next.front || next.ipv6) keep[id] = next;
  }
  return changed ? keep : results;
}

function validAddress(ip) {
  if (!ip.includes(':')) {
    const bytes = ip.split('.');
    return bytes.length === 4 && bytes.every(b => /^(0|[1-9]\d{0,2})$/.test(b) && Number(b) <= 255);
  }
  if (!/^[\da-f:.]+$/i.test(ip)) return false;
  try { return !!new URL('http://[' + ip + ']/').hostname; }
  catch { return false; }
}

function inventory(data, project) {
  if (data?.project && data.project !== project) throw Object.assign(Error('Project changed'), { foreign: true });
  if (!Array.isArray(data?.nodes) || data.project !== project) throw Error('Invalid inventory');
  const ids = new Set();
  const nodes = data.nodes.filter(row => {
    const n = row?.node;
    if (!managed(n?.management_mode) || !managed(row?.management_mode)) return false;
    if (n?.state?.project && n.state.project !== project)
      throw Object.assign(Error('Project changed'), { foreign: true });
    if (!validText(n?.id) || !validText(n.name) || ids.has(n.id) || !row.settings ||
        (n.ip && typeof n.ip !== 'string'))
      throw Error('Invalid node');
    ids.add(n.id);
    return true;
  });
  return { nodes, project, edit: data.edit === true, at: received() };
}

// The role and access policy are independent of connectivity measurements.
// Never infer that a management port is publicly reachable from a local UFW rule.
function accessActions({ node: n, settings: d }, info) {
  const rules = list(info.open_rules);
  const peers = list(info.api_peers);
  const active = n.live && info.active === true;
  return {
    rules, peers,
    api: active && rules.includes(d.api_port + '/tcp') && peers.length > 0 && peers.length <= 16 &&
      peers.length === info.api_peers.length && peers.every(validAddress),
    ssh: active && rules.includes(d.ssh_port + '/tcp'),
    cleanup: active && d.used && d.api_port !== 1234 && d.ssh_port !== 1234 && info.free_1234 === true &&
      rules.some(rule => rule === '1234/tcp' || rule === '1234/udp'),
  };
}

function Readiness({ React, api, project, manage, ui }) {
  const { h, t, btn, time } = ui;
  const [report, setReport] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [notice, notify] = React.useState(null);
  const [results, setResults] = React.useState({});
  const [drafts, setDrafts] = React.useState({});
  const [confirm, ask] = React.useState(null);
  const [query, search] = React.useState('');
  const request = React.useRef(null);
  const poll = React.useRef(null);
  const last = React.useRef(null);
  const rows = report?.project === project && report.manage === manage ? report.nodes : null;
  const canEdit = !!rows && manage && report.edit;
  const roles = {
    universal: t('Универсальная', 'Universal'), entry: t('Вход', 'Entry'),
    transit: t('Транзит', 'Transit'), exit: t('Выход', 'Exit'), standby: t('Резерв', 'Standby'),
  };
  const labels = {
    refresh: t('Обновить данные', 'Refresh data'),
    front: 'HTTPS IPv4', ipv6: 'HTTPS IPv6',
    inspect: t('Проверить доступы', 'Inspect access'),
    region: t('Проверить регион', 'Check region'),
    role: t('Сохранить роль', 'Save role'),
    api: t('Ограничить API', 'Limit API'), ssh: t('Ограничить SSH', 'Limit SSH'),
    cleanup: t('Убрать разрешения 1234', 'Remove public 1234 rules'),
  };
  function label(action, n) {
    if (n?.ip?.includes(':')) {
      if (action === 'front') return 'HTTPS IPv6';
      if (action === 'ipv6') return t('HTTPS IPv6 по адресу', 'HTTPS IPv6 by address');
    }
    return labels[action];
  }

  function reset(clear = true) {
    setResults({});
    if (clear) {
      setDrafts({});
      search('');
    }
    ask(null);
    setReport(null);
  }
  async function run(action, item, fields = {}) {
    const n = item?.node;
    const changing = ['api', 'ssh', 'cleanup'].includes(action);
    const background = action === 'poll';
    const loading = background || action === 'refresh';
    if (request.current || (item && (!manage || !rows?.includes(item)))) return;
    if ((changing || action === 'role') && !canEdit) return;
    if (action === 'role' && (drafts[n.id]?.blocked || drafts[n.id]?.base !== item.settings.role)) return;
    if (changing && (!results[n.id]?.inspect || age(results[n.id].inspect.receivedAt) >= reportLifetime)) {
      ask(null);
      setResults({});
      notify({ id: n.id, error: true, text: t('Проверьте доступы ещё раз.', 'Inspect access again.') });
      return;
    }
    const task = { id: n?.id, action, node: n, started: received() };
    request.current = task;
    const current = () => request.current === task;
    const post = (op, body) => api.post(base, { project, node_id: n.id, action: op, ...body },
      { timeout: ['api', 'ssh', 'cleanup', 'inspect'].includes(op) ? 75000 : 30000 });
    const result = (key, value) => {
      const reading = value && { ...value, receivedAt: received() };
      setResults(old => ({ ...old, [n.id]: { ...old[n.id], [key]: reading, target: identity(item) } }));
    };
    const done = text => notify({ id: n.id, text });
    setBusy(task);
    if (!background) notify(null);
    if (!background) ask(null);
    let verifying = false;
    try {
      if (loading) {
        const data = inventory(await api.get(base, { timeout: 20000 }), project);
        if (!current()) return;
        if (age(task.started) >= reportLifetime) {
          reset(false);
          last.current = received();
          notify({ error: true, text: t('Ответ устарел. Обновите данные.', 'Response expired. Refresh the data.') });
          return;
        }
        last.current = data.at;
        // A refresh may acknowledge a saved role or reveal an edit made elsewhere.
        // Never silently rebase a local change on a different server value.
        setDrafts(old => {
          const keep = {};
          if (manage && data.edit) for (const { node, settings } of data.nodes) {
            const draft = old[node.id];
            if (draft?.value && draft.value !== settings.role)
              keep[node.id] = { ...draft, blocked: false };
          }
          return keep;
        });
        setResults(old => background && manage && data.edit === report?.edit
          ? retainResults(old, data.nodes) : {});
        ask(null);
        if (background) notify(old => old?.id ? old : null);
        setReport({ ...data, manage });
        return;
      }
      if (changing || action === 'inspect') result('inspect', null);
      if (action === 'front' || action === 'ipv6') result(action, null);
      let data = await post(action, fields);
      if (!current()) return;
      if (age(task.started) >= reportLifetime) {
        reset(false);
        notify({ error: true, text: t('Ответ устарел. Проверьте результат перед повтором.',
          'Response expired. Verify the result before retrying.') });
        return;
      }
      if (action === 'front' || action === 'ipv6') {
        if (!validText(data?.code)) throw Error('Missing sample');
        result(action, data);
      } else if (action === 'role') {
        if (data?.role !== fields.role) throw Error('Role not confirmed');
        setDrafts(old => ({ ...old, [n.id]: null }));
        setReport(old => old && ({ ...old, nodes: old.nodes.map(row => row === item
          ? { ...row, settings: { ...row.settings, role: data.role } } : row) }));
        done(t('Роль сохранена', 'Role saved'));
      } else if (action === 'region') {
        if (!data?.state) throw Error('Missing region');
        setReport(old => old && ({ ...old, nodes: old.nodes.map(row => row === item ? { ...row, region: data } : row) }));
      } else {
        if (changing) {
          verifying = true;
          data = await post('inspect');
          if (!current()) return;
        }
        if (typeof data?.active !== 'boolean') throw Error('Missing inspection');
        result('inspect', data);
        if (changing) done(t('Проверка после изменения завершена. Сверьте правила ниже.', 'Access rechecked. Review the rules below.'));
      }
    } catch (error) {
      if (!current()) return;
      const denied = error?.status === 401 || error?.status === 403;
      const invalid = loading || denied || error?.status === 404;
      if (invalid) {
        const lost = denied || error?.foreign || error?.status === 404;
        reset(!!lost);
        last.current = lost ? null : received();
      } else if (action === 'role') {
        setDrafts(old => ({ ...old, [n.id]: { ...old[n.id], blocked: true } }));
      }
      const text = denied ? t('Недостаточно прав. Проверьте доступ к проекту.', 'Check your project permissions.')
        : invalid ? t('Отчёт недоступен. Обновите данные.', 'Report unavailable. Refresh the data.')
        : verifying ? t('Правила отправлены, но повторная проверка не удалась. Проверьте доступы.', 'Rules submitted, but verification failed. Inspect access again.')
        : (action === 'front' || action === 'ipv6') && error?.status === 409
          ? t('Проверка HTTPS недоступна. Обновите данные и проверьте паузу наблюдения, публичный адрес и привязку ноды.',
            'HTTPS check unavailable. Refresh and check monitoring, the public address and node binding.')
        : action === 'role' ? error?.status === 409
          ? t('Роль изменилась. Обновите данные перед сохранением.', 'Role changed. Refresh before saving.')
          : t('Сохранение не подтверждено. Обновите данные перед повтором.', 'Save not confirmed. Refresh before retrying.')
          : changing ? t('Изменение не подтверждено. Проверьте журнал и доступы.', 'Change unconfirmed. Review the log and inspect access.')
          : t('Операция недоступна. Проверьте состояние ноды и обновите данные.', 'Operation unavailable. Check the node and refresh.');
      notify({ id: invalid ? undefined : n.id, text, error: true });
    } finally {
      if (current()) {
        request.current = null;
        setBusy(null);
      }
    }
  }
  // The readiness endpoint has its own inventory. Only refresh its GET, never a
  // manual probe or mutation. Pause while confirming a change to the access rules.
  poll.current = visible => {
    if (!last.current || document.hidden) return;
    const elapsed = age(last.current);
    const pending = rows?.some(item => item.region?.state === 'pending');
    if (elapsed >= reportLifetime && report) reset(false);
    else if (rows && Object.keys(results).length) {
      const recent = retainResults(results, rows);
      if (recent !== results) {
        setResults(recent);
        if (confirm && !recent[confirm.id]?.inspect) ask(null);
      }
    }
    if (request.current || (confirm && elapsed < reportLifetime)) return;
    if (visible || elapsed >= (pending ? 10000 : 60000)) void run('poll');
  };
  React.useEffect(() => {
    reset();
    last.current = null;
    run('refresh');
    const onVisible = () => poll.current(true);
    const timer = typeof document !== 'undefined' && setInterval(() => poll.current(false), 10000);
    if (timer) document.addEventListener('visibilitychange', onVisible);
    return () => {
      request.current = null;
      if (timer) {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [project, manage]);

  const muted = (...children) => h('div', { className: 'sr-note' }, ...children);
  const chip = (label, tone = 'neutral') => h('span', { className: 'sr-chip', 'data-tone': tone }, label);
  const line = (...children) => h('div', { className: 'sr-line' }, ...children);
  const actions = (...children) => h('div', { className: 'sr-actions' }, ...children);
  const stamp = at => {
    const date = new Date(typeof at === 'number' ? at * 1000 : at);
    return date.getTime() > 0 && h('time', { dateTime: date.toISOString() }, time(date.toISOString()));
  };
  const message = id => {
    if (busy && !id && !rows && busy.action !== 'refresh') return h('div', { role: 'status' }, t('Уточняем данные…', 'Refreshing…'));
    if (busy && busy.action !== 'poll' && busy.id === id)
      return h('div', { role: 'status' }, label(busy.action, busy.node) + '…');
    if (notice && (notice.id || undefined) === id)
      return h('div', { role: notice.error ? 'alert' : 'status' }, notice.text);
  };
  const title = h('header', { className: 'sr-line' },
    h('h2', null, t('Готовность нод', 'Node readiness')),
    btn(labels.refresh, () => run('refresh'), !!busy),
  );
  function shell(...children) {
    return h('div', { className: 'sr-root', 'data-readiness': true },
      h('section', { className: 'sr-summary' }, title, message(), ...children));
  }
  if (!rows) return shell(!busy && !notice && muted(t('Загрузка…', 'Loading…')));
  if (!rows.length) return shell(muted(t('В проекте нет управляемых нод для проверки.', 'No managed nodes to check in this project.')));
  const names = new Map(rows.map(({ node }) => [node.id, node.name]));
  const stages = {
    dns: t('Ошибка DNS', 'DNS failed'), dns_mismatch: t('Другой IP в DNS', 'DNS mismatch'),
    tcp: t('TCP недоступен', 'TCP failed'), certificate: t('Ошибка сертификата', 'Certificate error'),
    tls_timeout: t('Тайм-аут TLS', 'TLS timeout'), tls: t('Ошибка TLS', 'TLS failed'),
    http: t('Ошибка HTTP', 'HTTP failed'), unsupported: t('Проверка недоступна', 'Check unavailable'),
    tunnel: t('Сбой туннеля', 'Tunnel failed'), failed: t('Сбой', 'Failed'),
  };
  function sample(r, manual = false) {
    const missing = t('Нет замера', 'No sample');
    if (!r) return chip(missing);
    if (r.stale) return chip(t('Замер устарел', 'Stale sample'));
    if (!manual && !measured(r)) return chip(stages[r.code] || missing);
    if (!manual && r.alarm && r.ok === r.total) return chip(t('Восстановление', 'Recovering'), 'warn');
    if (r.http >= 500) return chip(t('Ошибка сервера', 'Server error'), 'warn');
    if (manual ? r.code === 'ok' : passed(r)) return r.http >= 400
      ? chip(t('Есть ответ', 'Response received')) : chip(t('Доступно', 'Available'), 'ok');
    if (!manual && !r.alarm && r.failed > 0) return chip(t('Ожидает подтверждения', 'Unconfirmed'), 'warn');
    if (manual && !Object.hasOwn(stages, r.code)) return chip(missing);
    return chip(stages[r.code] || t('Есть сбои', 'Failures'), 'warn');
  }
  function metrics(r) {
    if (!r) return null;
    const parts = [r.tcp_ms && 'TCP ' + r.tcp_ms + ' ms', r.tls_ms && 'TLS ' + r.tls_ms + ' ms', r.http && 'HTTP ' + r.http];
    return muted(parts.filter(Boolean).join(' · '));
  }
  const cell = (source, name, ...children) =>
    h('div', { className: 'sr-check', 'data-source': source }, h('dt', null, name), h('dd', null, ...children));
  function regionInfo(region, country) {
    const g = region || {};
    const codes = Object.entries(g.codes || {}).filter(([, code]) => code);
    const labels = {
      pending: t('Идёт проверка', 'Checking'), no_agent: t('Нет агента', 'No agent'),
      timeout: t('Нет ответа', 'Timed out'), canceled: t('Проверка отменена', 'Check canceled'),
      failed: t('Ошибка проверки', 'Check failed'),
    };
    return cell('region', t('Регион выхода', 'Exit region'),
      g.state === 'done' && codes.length
        ? g.mismatch ? chip(t('Страны расходятся', 'Country mismatch'), 'warn')
          : chip(country ? t('Совпадает', 'Matches') : t('Регион определён', 'Region detected'))
        : chip(labels[g.state] || t('Нет данных', 'No data')),
      country && muted(t('В карточке · ', 'Configured · ') + country),
      g.state === 'done' && codes.length > 0 && muted(codes.map(([k, code]) => k + ' ' + code).join(' · ')),
      g.state === 'pending' ? muted(t('Результат появится автоматически.', 'Results will update automatically.')) : g.state === 'done' && stamp(g.at),
    );
  }
  function accessPanel(item, info) {
    const { node: n, settings: d } = item;
    const allowed = list(info.allowed_api);
    const targets = accessActions(item, info);
    const editable = canEdit && info.active && n.live;
    const editing = confirm?.id === n.id && editable && targets[confirm.action];
    function propose(action) {
      return targets[action] && btn(labels[action], () => ask({ action, id: n.id, ips: '', name: '' }), !!busy);
    }
    function confirmation() {
      const { action, name, ips } = confirm;
      const ssh = action === 'ssh';
      const sources = ssh ? ips.trim().split(/[\s,]+/).filter(Boolean) : targets.peers;
      const addressesValid = sources.length > 0 && sources.length <= 16 &&
        new Set(sources).size === sources.length && sources.every(validAddress);
      const valid = name === n.name && (action === 'cleanup' || addressesValid);
      const submit = () => valid && run(action, item, {
        confirm: name, ...(action === 'cleanup' ? {} : { sources }),
      });
      return h('div', { className: 'sr-confirm', role: 'group', 'aria-label': labels[action] },
        h('strong', null, n.name, ' · ', labels[action]),
        ssh ? h('p', null,
          t('SSH на порту ', 'SSH on port '), d.ssh_port,
          t(' станет доступен по указанным IP. Включите все текущие SSH-подключения и IP Core. Проверьте резервный вход, чтобы не потерять доступ.',
            ' will be limited to the specified IPs. Include all connected SSH clients and Core. Check backup access to avoid lockout.'))
          : action === 'api' ? h('p', null, t('Общее разрешение API заменят правила для этих адресов', 'The public API rule will be replaced with rules for these addresses'), ' · ', sources.join(', '))
          : h('p', null, t('Общие разрешения на порту 1234 будут сняты. Проверьте, что они не нужны профилю.',
            'Public rules for port 1234 will be removed. Check that the profile does not need them.')),
        ssh && h('label', null, t('IP через запятую, до 16 адресов без повторов', 'Up to 16 unique IPs, separated by commas'),
          h('input', { value: ips, spellCheck: false, autoComplete: 'off', disabled: !!busy, autoFocus: true,
            'aria-invalid': !!ips && !addressesValid, onChange: e => ask({ ...confirm, ips: e.target.value }) }),
          !!ips && !addressesValid && h('span', { role: 'alert' },
            t('Проверьте адреса и повторы. Укажите отдельные IP без масок и портов.',
              'Check the addresses and duplicates. Enter individual IPs without masks or ports.'))),
        h('label', null, t('Для подтверждения введите название ноды', 'Enter the node name to confirm'),
          h('input', { value: name, spellCheck: false, autoComplete: 'off', disabled: !!busy, autoFocus: !ssh,
            onChange: e => ask({ ...confirm, name: e.target.value }) })),
        actions(btn(t('Отмена', 'Cancel'), () => ask(null), !!busy),
          btn(t('Подтвердить изменение', 'Confirm change'), submit, !!busy || !valid, 'danger')),
      );
    }
    return h('section', { className: 'sr-inspection' },
      line(h('h4', null, t('Доступ к управлению', 'Management access')),
        info.active ? chip(t('UFW активен', 'UFW active'), 'ok') : chip(t('UFW не подтверждён', 'UFW unconfirmed'), 'warn')),
      muted('Remnanode · TCP/', d.api_port, ' · SSH · TCP/', d.ssh_port),
      h('dl', { className: 'sr-checks' },
        cell('sources', t('Подключения к API', 'Connected API sources'), targets.peers.join(', ') || t('Нет подтверждённых', 'None verified')),
        cell('allowed', (info.active ? 'UFW' : 'nftables') + ' · API', allowed.join(', ') || t('Нет данных', 'No data')),
        info.active && cell('rules', t('Общие разрешения UFW', 'Public UFW rules'),
          targets.rules.join(', ') || t('Не найдены', 'None found'))),
      info.active && muted(t('Проверены локальные правила для API, SSH и порта 1234. Внешняя доступность не проверялась.',
        'Local rules for the API, SSH and port 1234 were checked. Internet reachability was not tested.')),
      editable && targets.rules.includes(d.api_port + '/tcp') && !targets.api && muted(
        t('Для ограничения API нужны от 1 до 16 подтверждённых подключений.', 'Limiting API access requires 1 to 16 verified connections.')),
      editable && (editing ? confirmation() : (targets.api || targets.ssh || targets.cleanup) &&
        actions(propose('api'), propose('ssh'), propose('cleanup'))),
    );
  }
  function host(item) {
    const { node: n, settings: d, region, iw, history, bad, total } = item;
    const paths = n.state?.sources || {};
    const peers = Object.entries(paths).filter(([id]) => id !== n.id && id !== 'core' && id !== 'xray' && names.has(id));
    const recent = peers.filter(([, reading]) => measured(reading));
    const good = recent.filter(([, reading]) => passed(reading)).length;
    const relay = n.relay;
    const bound = !relay || (relay.generation > 0 && port(relay.port) && !!relay.sni &&
      (relay.port === 443 || relay.port >= 1024) && !n.ip?.includes(':'));
    const target = !n.paused && bound && item.front_available === true;
    const extra = !relay && !!d.ipv6;
    const validPorts = port(d.api_port) && port(d.ssh_port) && d.api_port !== d.ssh_port;
    const result = results[n.id] || {};
    const draft = drafts[n.id];
    const conflict = draft?.value && draft.base !== d.role;
    const role = !conflict && draft?.value || d.role;
    const changeRole = value => setDrafts(old => ({ ...old, [n.id]: value && value !== d.role
      ? { base: d.role, value } : null }));
    const check = (action, disabled = false) => btn(label(action, n), () => run(action, item), !!busy || disabled);
    const iwStatus = {
      ok: t('Завершено', 'Complete'), partial: t('Частичный доступ', 'Partial reachability'),
      unreachable: t('Недоступно', 'Unreachable'), closed: t('Порт закрыт', 'Port closed'),
      cached: t('Из кеша', 'Cached'), rate_limit: t('Лимит запросов', 'Rate limit'),
    };
    return h('article', { className: 'sr-node', key: n.id, 'data-node-id': n.id, 'data-signal': n.state?.signal?.status || 'unknown', 'aria-label': n.name },
      h('header', { className: 'sr-line' }, line(h('h3', null, n.name), chip(roles[d.role] || t('Роль не задана', 'Role missing'))),
        line(n.state?.signal?.status === 'incident' && chip(t('Инцидент доступности', 'Availability incident'), 'warn'),
          n.state?.signal?.status === 'pending' && chip(t('Ожидает подтверждения', 'Unconfirmed'), 'warn'),
          n.paused && chip(t('Наблюдение приостановлено', 'Monitoring paused')),
          n.live == null ? chip(t('Связь неизвестна', 'Connection unknown')) : n.live ? chip(t('Агент на связи', 'Agent online'), 'ok') : chip(t('Агент недоступен', 'Agent offline'), 'warn'))),
      muted([n.host, n.ip, d.ipv6].filter(Boolean).join(' · ') || t('Нет адреса', 'No address')),
      h('dl', { className: 'sr-checks' },
        cell('core', relay ? (bound ? 'Relay · TCP/' + relay.port : 'Relay') : 'HTTPS · 443',
          !bound ? chip(t('Мост не подтверждён', 'Relay unverified'), 'warn')
            : n.paused ? chip(t('На паузе', 'Paused')) : sample(paths.core),
          bound && !n.paused && metrics(paths.core), bound && !n.paused && stamp(paths.core?.at)),
        cell('xray', 'Xray', !d.used && chip(t('Нет активного Flow', 'No active Flow')),
          !d.used && paths.xray && muted(t('Последний замер', 'Last sample')),
          (d.used || paths.xray) && sample(paths.xray),
          measured(paths.xray) && muted(t('Успешно · ', 'Passed · '), paths.xray.ok, '/', paths.xray.total),
          stamp(paths.xray?.at)),
        cell('peers', t('Доступ с нод', 'Peer paths'),
          relay || n.paused ? chip(t('Нет опроса', 'Not polled'))
            : recent.length ? chip(good + '/' + recent.length + t(' доступны', ' available'), good < recent.length ? 'warn' : 'ok')
            : chip(t('Нет свежих замеров', 'No recent samples')),
          !relay && peers.length > recent.length && muted(t('Без свежих данных · ', 'No recent data · '), peers.length - recent.length),
          history === false ? muted(t('Ошибка загрузки истории', 'History unavailable'))
            : history && total > 0 && Number.isInteger(bad) && bad >= 0 && bad <= total
              ? muted(t('Сбои за 24 ч · ', 'Failures in 24 h · '), bad, '/', total, ' (', (100 * bad / total).toFixed(1), '%)')
              : muted(t('Нет истории за 24 ч', 'No 24 h history'))),
        regionInfo(region, d.country),
      ),
      h('div', { className: 'sr-iw' }, h('strong', null, 'IWTSY · 443'),
        iw ? line(chip(iwStatus[iw.status] || t('Нет результата', 'No result'), iw.alert ? 'warn' : 'neutral'),
          ratio(iw) && muted(iw.ok, '/', iw.total), stamp(iw.at),
          iw.alert && muted(t('Есть предупреждение', 'Alert active')))
          : muted(t('Нет проверки для этого адреса', 'No check for this address'))),
      manage && h('div', { className: 'sr-actions sr-probes' },
        check('front', !target),
        extra && check('ipv6', n.paused || item.ipv6_available !== true),
        check('region', !n.live || region?.state === 'pending' || region?.state === 'no_agent'),
        check('inspect', !n.live || !validPorts)),
      manage && !n.paused && (!target || (extra && !item.ipv6_available)) && muted(
        t('Для проверки HTTPS нужен публичный адрес и корректная привязка. Проверьте карточку ноды.',
          'HTTPS requires a public address and a valid binding. Check the node details.')),
      manage && !validPorts && muted(t('Для проверки доступов нужны разные порты API и SSH.', 'Inspection requires distinct API and SSH ports.')),
      manage && !canEdit && muted(t('Изменение роли и правил недоступно.', 'Role and rule changes unavailable.')),
      message(n.id),
      ...['front', 'ipv6'].filter(key => result[key]).map(key =>
        h('div', { key, className: 'sr-line' }, h('strong', null, label(key, n)), sample(result[key], true), metrics(result[key]), stamp(new Date(result[key].receivedAt.wall).toISOString()))),
      manage && result.inspect && accessPanel(item, result.inspect),
      h('details', null,
        h('summary', null, t('Направления и роль в Flow', 'Paths and Flow role')),
        h('div', { className: 'sr-paths' },
          ...peers.map(([id, r]) => h('div', { key: id, className: 'sr-line' },
            h('strong', null, names.get(id)), line(sample(r), stamp(r?.at)))),
          muted(t('История направлений учитывает последние 400 записей. Роль помогает проверить совместимость при сборке Flow. Действующие маршруты сохраняются.',
            'Path history uses the last 400 records. Roles help check compatibility during Flow compilation. Live routes stay unchanged.')),
          canEdit && draft?.value && h('div', { className: conflict ? 'sr-role-conflict' : 'sr-role-draft' },
            conflict ? h('p', { role: 'alert' },
              t('Роль изменилась. Сохранено · ', 'Role changed. Saved · '), roles[d.role] || d.role,
              t(' · ваш выбор · ', ' · your choice · '), roles[draft.value])
              : muted(t('Не сохранено · ', 'Unsaved · '), roles[draft.value]),
            actions(conflict && btn(t('Вернуть черновик', 'Restore draft'), () => changeRole(draft.value), !!busy),
              btn(t('Сбросить выбор', 'Discard changes'), () => changeRole(null), !!busy))),
          canEdit && actions(
            h('select', { 'aria-label': n.name + ' · Flow', disabled: !!busy, value: role,
              onChange: e => changeRole(e.target.value) },
              Object.entries(roles).map(([id, name]) => h('option', { key: id, value: id }, name))),
            btn(labels.role, () => run('role', item, { role, previous: d.role }), !!busy || role === d.role || !!draft?.blocked)),
        )),
    );
  }
  const needle = query.trim().toLowerCase();
  const matches = needle ? rows.filter(({node, settings}) =>
    [node.name, node.id, node.ip, node.host, settings.ipv6, settings.country, roles[settings.role]]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(needle))) : rows;
  const stat = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  return h('div', { className: 'sr-root', 'data-readiness': true },
    h('section', { className: 'sr-summary' }, title,
      muted(t('Сводка получена ', 'Snapshot received '), stamp(new Date(report.at.wall).toISOString()), ' · ',
        t('IWTSY проверяет только ранее выбранные цели.', 'IWTSY uses only previously selected targets.')),
      h('dl', { className: 'sr-stats' },
        stat(t('Управляемые ноды', 'Managed nodes'), rows.length),
        stat(t('Агенты на связи', 'Agents online'), rows.filter(({ node }) => node.live).length),
        stat(t('Инциденты доступности', 'Availability incidents'), rows.filter(({ node }) => node.state?.signal?.status === 'incident').length)),
      !manage && muted(t('Только просмотр. Запуск проверок и изменение настроек недоступны.',
        'Read-only. Checks and changes are unavailable.')),
      (rows.length >= 3 || query) && h('div', { className: 'sr-search' },
        h('input', { type: 'search', value: query, disabled: !!confirm,
          'aria-label': t('Поиск ноды', 'Find node'), placeholder: t('Нода, адрес, страна или роль', 'Node, address, country or role'),
          onChange: e => search(e.target.value) }),
        h('span', { role: 'status' }, matches.length + ' / ' + rows.length),
        query && btn(t('Сбросить', 'Clear'), () => search(''), !!confirm)),
      message()),
    !matches.length && muted(t('Ноды не найдены.', 'No matching nodes.')),
    ...matches.map(host),
  );
}
module.exports = { Readiness };
