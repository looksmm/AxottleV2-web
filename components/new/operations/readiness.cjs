'use strict';

const { reportClock } = require('./repair.cjs');
const base = '/api/v1/security/readiness';
const reportLifetime = 180000;
const pageSize = 8;
const validText = s => typeof s === 'string' && s.trim();
const identity = ({ node, settings }) => JSON.stringify([node.ip, node.host, node.relay, node.name,
  node.state?.agent, settings.api_port, settings.ssh_port, settings.ipv6, settings.used]);
const received = () => ({ wall: Date.now(), mono: performance.now() });
const age = at => Math.max(Date.now() - at.wall, performance.now() - at.mono);
const expiredReport = data => (data.clock ? data.clock() - data.now * 1000 : age(data.started)) >= reportLifetime;
const port = value => Number.isInteger(value) && value > 0 && value <= 65535;
const list = value => Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()) : [];
const ratio = r => Number.isInteger(r?.total) && r.total > 0 && Number.isInteger(r.ok) && r.ok >= 0 && r.ok <= r.total;
const seconds = at => Number.isSafeInteger(at) && at > 0 && at <= 8640000000000;
const measured = r => !r?.stale && ratio(r) && seconds(r.at) && validText(r.code) &&
  r.code !== 'unknown' && r.code !== 'unsupported';
const passed = r => measured(r) && r.code === 'ok' && r.ok === r.total && !r.alarm && !r.failed;
const managed = mode => mode == null || mode === 'axottle_managed';
const invalidReply = data => !data || data.ok === false || data.success === false || data.error;

function providerState(report, iw) {
  if (!report.iwAvailable) return 'unavailable';
  if (!iw) return 'none';
  if (!seconds(iw.at) || report.now && iw.at > report.now + 60) return 'invalid_reply';
  if (iw.stale || report.now && seconds(iw.next) && report.now > iw.next + 120) return 'stale';
  if (['ok', 'partial', 'closed', 'unreachable'].includes(iw.status)) {
    if (!ratio(iw) || iw.total > 100000) return 'invalid_reply';
    // IWTSY treats 80% reachability as success unless the port is closed.
    const expected = iw.ok === 0 ? 'unreachable' : iw.ok * 100 < iw.total * 80 ? 'partial' : 'ok';
    if (iw.status !== 'closed' && iw.status !== expected) return 'invalid_reply';
  }
  return iw.status;
}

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
  if (invalidReply(data) || !Array.isArray(data.nodes) || data.project !== project ||
      data.now !== undefined && !seconds(data.now)) throw Error('Invalid inventory');
  const ids = new Set();
  const nodes = data.nodes.filter(row => {
    const n = row?.node;
    if (!managed(n?.management_mode) || !managed(row?.management_mode)) return false;
    if (n?.state?.project && n.state.project !== project)
      throw Object.assign(Error('Project changed'), { foreign: true });
    if (!validText(n?.id) || !validText(n.name) || ids.has(n.id) || !row.settings ||
        typeof row.settings !== 'object' || Array.isArray(row.settings) ||
        (n.ip && typeof n.ip !== 'string') || (n.live != null && typeof n.live !== 'boolean') ||
        (n.paused != null && typeof n.paused !== 'boolean'))
      throw Error('Invalid node');
    ids.add(n.id);
    return true;
  });
  return { nodes, project, edit: data.edit === true, now: data.now, at: received(),
    canCheck: data.can_check === undefined || data.can_check === true, iwAvailable: data.iw_available !== false };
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
    ssh: active && !info.ssh_guarded && rules.includes(d.ssh_port + '/tcp'),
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
  const [filter, setFilter] = React.useState('all');
  const [page, setPage] = React.useState(0);
  const request = React.useRef(null);
  const poll = React.useRef(null);
  const last = React.useRef(null);
  const snapshot = React.useRef(null);
  const controls = React.useRef(null);
  const rows = report?.project === project && report.manage === manage ? report.nodes : null;
  const canCheck = !!rows && manage && report.canCheck;
  const canEdit = canCheck && report.edit;
  const locked = !!busy || !!confirm;
  const roles = {
    universal: t('Универсальная', 'Universal'), entry: t('Вход', 'Entry'),
    transit: t('Транзит', 'Transit'), exit: t('Выход', 'Exit'), standby: t('Резерв', 'Standby'),
  };
  const roleLabel = role => role === 'subscription' ? t('Сервер подписок', 'Subscription server') : roles[role];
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
      setPage(0);
      setFilter('all');
      snapshot.current = null;
    }
    ask(null);
    setReport(null);
  }
  async function run(action, item, fields = {}) {
    const n = item?.node;
    const changing = ['api', 'ssh', 'cleanup'].includes(action);
    const background = action === 'poll';
    const loading = background || action === 'refresh';
    if (request.current || (confirm && !changing && !background) ||
        (item && (!canCheck || !rows?.includes(item)))) return;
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
        const reply = await api.get(base, { timeout: 20000 });
        if (!current()) return;
        if (reply?.can_check === false || reply?.edit === false) {
          setDrafts({});
          setFilter(old => old === 'drafts' ? 'all' : old);
        }
        const data = inventory(reply, project);
        last.current = data.at;
        // Poll from arrival, but age from request start and the highest
        // already observed Core time, including time spent in a hidden tab.
        const previous = snapshot.current;
        data.started = task.started;
        const regressed = previous && (!data.now || data.now < previous.now);
        if (data.now && !regressed) {
          data.clock = previous?.now === data.now ? previous.clock :
            reportClock(new Date(data.now * 1000).toISOString(), task.started.wall, task.started.mono, previous?.clock);
          snapshot.current = { now: data.now, clock: data.clock };
        }
        if (regressed || expiredReport(data)) {
          reset(false);
          notify({ error: true, text: t('Ответ устарел. Обновите данные.', 'Response expired. Refresh the data.') });
          return;
        }
        if (!data.canCheck || !data.edit) setFilter(old => old === 'drafts' ? 'all' : old);
        // A refresh may acknowledge a saved role or reveal an edit made elsewhere.
        // Never silently rebase a local change on a different server value.
        setDrafts(old => {
          const keep = {};
          if (manage && data.canCheck && data.edit) for (const { node, settings } of data.nodes) {
            const draft = old[node.id];
            if (settings.role !== 'subscription' && draft?.value && draft.value !== settings.role)
              keep[node.id] = { ...draft, blocked: false };
          }
          return keep;
        });
        setResults(old => background && manage && data.canCheck && data.edit === report?.edit
          ? retainResults(old, data.nodes) : {});
        ask(null);
        if (background) notify(old => data.canCheck && old?.id && data.nodes.some(r => r.node.id === old.id) ? old : null);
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
      if (invalidReply(data)) throw Error('Unconfirmed action');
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
        if (invalidReply(data) || typeof data?.active !== 'boolean') throw Error('Missing inspection');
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
    const expired = report && expiredReport(report);
    if (expired) reset(false);
    else if (rows && Object.keys(results).length) {
      const recent = retainResults(results, rows);
      if (recent !== results) {
        setResults(recent);
        if (confirm && !recent[confirm.id]?.inspect) ask(null);
      }
    }
    if (request.current || (confirm && !expired)) return;
    if (visible || expired || elapsed >= (pending ? 10000 : 60000)) void run('poll');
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
    btn(labels.refresh, () => run('refresh'), locked),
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
    const stage = Object.hasOwn(stages, r.code) ? stages[r.code] : null;
    if (!manual && !measured(r)) return chip(stage || missing);
    if (!manual && r.alarm && r.code === 'ok' && r.ok === r.total) return chip(t('Восстановление', 'Recovering'), 'warn');
    if (r.http >= 500) return chip(t('Ошибка сервера', 'Server error'), 'warn');
    if (manual ? r.code === 'ok' : passed(r)) return r.http >= 400
      ? chip(t('Есть ответ', 'Response received')) : chip(t('Доступно', 'Available'), 'ok');
    if (!manual && !r.alarm && r.failed > 0) return chip(t('Ожидает подтверждения', 'Unconfirmed'), 'warn');
    if (manual && !stage) return chip(missing);
    return chip(stage || t('Есть сбои', 'Failures'), 'warn');
  }
  function metrics(r) {
    if (!r) return null;
    const parts = [r.tcp_ms && 'TCP ' + r.tcp_ms + ' ms', r.tls_ms && 'TLS ' + r.tls_ms + ' ms', r.http && 'HTTP ' + r.http];
    return muted(parts.filter(Boolean).join(' · '));
  }
  const cell = (source, name, ...children) =>
    h('div', { className: 'sr-check', 'data-source': source }, h('dt', null, name), h('dd', null, ...children));
  function regionInfo(region, country, codes, mismatch) {
    const g = region || {};
    const labels = {
      pending: t('Идёт проверка', 'Checking'), no_agent: t('Нет агента', 'No agent'),
      timeout: t('Нет ответа', 'Timed out'), canceled: t('Проверка отменена', 'Check canceled'),
      failed: t('Ошибка проверки', 'Check failed'),
      unavailable: t('Данные региона недоступны', 'Region data unavailable'),
    };
    return cell('region', t('Регион выхода', 'Exit region'),
      g.state === 'done' && codes.length
        ? mismatch ? chip(t('Страны расходятся', 'Country mismatch'), 'warn')
          : chip(country ? t('Совпадает', 'Matches') : t('Регион определён', 'Region detected'))
        : chip(Object.hasOwn(labels, g.state) ? labels[g.state] : t('Нет данных', 'No data')),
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
      return targets[action] && btn(labels[action], () => ask({ action, id: n.id, ips: '', name: '' }), locked);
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
      line(muted('Remnanode · TCP/', d.api_port, ' · SSH · TCP/', d.ssh_port), stamp(new Date(info.receivedAt.wall).toISOString())),
      h('dl', { className: 'sr-checks' },
        cell('sources', t('Подключения к API', 'Connected API sources'), targets.peers.join(', ') || t('Нет подтверждённых', 'None verified')),
        cell('allowed', (info.active ? 'UFW' : 'nftables') + ' · API', allowed.join(', ') || t('Нет данных', 'No data')),
        info.active && cell('rules', t('Общие разрешения UFW', 'Public UFW rules'),
          targets.rules.join(', ') || t('Не найдены', 'None found'))),
      info.active && muted(t('Проверены локальные правила для API, SSH и порта 1234. Внешняя доступность не проверялась.',
        'Local rules for the API, SSH and port 1234 were checked. Internet reachability was not tested.')),
      editable && targets.rules.includes(d.api_port + '/tcp') && !targets.api && muted(
        t('Для ограничения API нужны от 1 до 16 подтверждённых подключений.', 'Limiting API access requires 1 to 16 verified connections.')),
      editable && info.ssh_guarded && targets.rules.includes(d.ssh_port + '/tcp') &&
        h('div', { className: 'sr-next' },
          muted(t('В карточке ноды проверьте резервный вход и настройте разрешённые IP с таймером отката.',
            'Verify backup access and restrict IPs with timed rollback in the node details.')),
          h('a', { href: '/new/nodes/' + encodeURIComponent(n.id), target: '_blank', rel: 'noopener noreferrer' }, labels.ssh)),
      editable && (editing ? confirmation() : (targets.api || targets.ssh || targets.cleanup) &&
        actions(propose('api'), propose('ssh'), propose('cleanup'))),
    );
  }
  const iwStatus = {
    ok: t('Завершено', 'Complete'), partial: t('Частичный доступ', 'Partial reachability'),
    unreachable: t('Недоступно', 'Unreachable'), closed: t('Порт закрыт', 'Port closed'),
    cached: t('Из кеша', 'Cached'), rate_limit: t('Лимит запросов', 'Rate limit'),
    paused: t('На паузе', 'Paused'), invalid_reply: t('Некорректный ответ', 'Invalid response'),
    provider_denied: t('Провайдер отклонил запрос', 'Request denied by provider'),
    stale: t('Замер устарел', 'Stale sample'),
    provider_error: t('Ошибка провайдера', 'Provider error'),
  };

  // Only Core can declare an availability incident. A single failed sample,
  // incomplete evidence or an offline agent is a separate observation.
  function assessment({ item, signal, paths, peers, good, bound, mismatch, iwState }) {
    const { node: n, settings, iw, region, history } = item;
    const endpoint = n.relay ? 'Relay' : 'HTTPS';
    if (n.paused) return ['paused', t('Наблюдение приостановлено', 'Monitoring paused'),
      t('До возобновления наблюдения текущая доступность неизвестна.', 'Availability is unknown until monitoring resumes.')];
    if (signal === 'incident') {
      const sources = [measured(paths.core) && paths.core.alarm && endpoint, measured(paths.xray) && paths.xray.alarm && 'Xray',
        peers.some(([, r]) => measured(r) && r.alarm) && t('связь между нодами', 'peer paths')].filter(Boolean);
      return ['attention', t('Инцидент доступности', 'Availability incident'),
        sources.length ? t('Проверьте замеры · ', 'Review readings · ') + sources.join(', ')
          : t('Откройте карточку ноды и сверьте историю проверок.', 'Open the node and review its check history.')];
    }
    if (!bound) return ['attention', t('Мост не подтверждён', 'Relay unverified'),
      t('Проверьте привязку и порт в карточке ноды.', 'Check the binding and port in the node details.')];
    if (n.live === false) return ['attention', t('Нет связи с агентом', 'No agent connection'),
      t('Сверьте время последнего отклика в карточке ноды. Внешние замеры показаны отдельно.',
        'Check the last heartbeat in the node details. External measurements are shown separately.')];
    if (mismatch) return ['attention', t('Регион выхода расходится с настройками', 'Exit region differs from settings'),
      t('Сравните страны у провайдеров и страну в карточке ноды.', 'Compare provider results with the configured country.')];
    if (['partial', 'closed', 'unreachable'].includes(iwState) && iw.alert)
      return ['attention', t('Предупреждение IWTSY', 'IWTSY alert'),
        t('Сверьте время и результат внешнего замера с HTTPS.', 'Compare the external result and its time with HTTPS.')];
    if (signal === 'pending') return ['waiting', t('Ожидает подтверждения', 'Unconfirmed'),
      t('Дождитесь следующего замера. Один сбой ещё не подтверждает инцидент.', 'Wait for another reading. One failure does not confirm an incident.')];
    if (region?.state === 'pending') return ['waiting', t('Идёт проверка региона', 'Region check in progress'),
      t('Результат появится автоматически.', 'Results will update automatically.')];
    const missing = [!measured(paths.core) && endpoint, settings.used !== false && !measured(paths.xray) && 'Xray',
      n.live !== true && t('связь с агентом', 'agent connection'),
      !['none', 'ok', 'paused'].includes(iwState) && 'IWTSY', region?.state === 'unavailable' && t('регион', 'region'),
      history === false && t('история', 'history')].filter(Boolean);
    if (missing.length) return ['waiting', t('Данных недостаточно', 'Insufficient data'),
      t('Обновите данные и сверьте замеры · ', 'Refresh and review · ') + missing.join(', ')];
    if (paths.core.http >= 400) return ['attention', 'HTTP ' + paths.core.http,
      t('Сервер ответил. Сверьте код с ожидаемым ответом сайта.', 'The server responded. Check the expected status for this site.')];
    if (signal !== 'ok' || !passed(paths.core) || typeof settings.used !== 'boolean' ||
        (settings.used && !passed(paths.xray)) || peers.length > good ||
        ['failed', 'timeout', 'no_agent'].includes(region?.state))
      return ['waiting', t('Часть проверок без подтверждения', 'Some checks are unconfirmed'),
        t('Сверьте результаты по источникам и время последнего замера.', 'Review each source and the time of its latest sample.')];
    return ['observed', t('Доступность подтверждена', 'Availability confirmed'),
      settings.used ? t('Успешные замеры от Core и Xray.', 'Core and Xray checks passed.')
        : t('Есть ответ от ноды. Активного Flow нет.', 'The node responded. There is no active Flow.')];
  }

  function summarize(item) {
    const { node: n, settings: d, region, iw } = item;
    const relay = n.relay;
    const bound = !relay || (relay.generation > 0 && port(relay.port) && !!relay.sni &&
      (relay.port === 443 || relay.port >= 1024) && !n.ip?.includes(':'));
    const current = r => report.now && r?.at > report.now + 60 ? { ...r, stale: true } : r;
    const sources = n.state?.sources || {};
    const paths = { core: current(sources.core), xray: current(sources.xray) };
    const optional = new Set(list(n.state?.signal?.statistics?.sources));
    const peers = relay || n.paused ? [] : Object.entries(sources)
      .filter(([id]) => id !== n.id && id !== 'core' && id !== 'xray' && names.has(id) && !optional.has(id))
      .map(([id, r]) => [id, current(r)]);
    const recent = peers.filter(([, r]) => measured(r));
    const good = recent.filter(([, r]) => passed(r) && !(r.http >= 500)).length;
    const codes = region?.state === 'done' ? Object.entries(region.codes || {}).filter(([, code]) => validText(code)) : [];
    const mismatch = codes.length > 0 && (region.mismatch === true || d.country && codes.some(([, c]) => c !== d.country));
    const iwState = providerState(report, iw);
    const signal = n.paused ? 'paused' : n.state?.signal?.status || 'unknown';
    const info = { item, paths, peers, recent, good, bound, codes, mismatch, iwState, signal };
    const [state, reason, hint] = assessment(info);
    return { ...info, state, reason, hint };
  }

  function provider(iw, code) {
    if (code === 'unavailable') return muted(t('Данные IWTSY недоступны', 'IWTSY data unavailable'));
    if (code === 'none') return muted(t('Нет замера для этого адреса', 'No reading for this address'));
    const status = Object.hasOwn(iwStatus, code) ? iwStatus[code] : t('Нет результата', 'No result');
    const valid = !['invalid_reply', 'stale', 'paused'].includes(code);
    return line(chip(status, iw.alert && valid ? 'warn' : 'neutral'),
      valid && ratio(iw) && muted(iw.ok, '/', iw.total), seconds(iw.at) && stamp(iw.at),
      valid && iw.alert && muted(t('Есть предупреждение', 'Alert active')));
  }

  function host({ item, paths, peers, recent, good, bound, codes, mismatch, iwState, signal, state, reason, hint }) {
    const { node: n, settings: d, region, iw, history, bad, total } = item;
    const subscription = d.role === 'subscription';
    const relay = n.relay;
    const target = !n.paused && bound && item.front_available === true;
    const extra = !relay && !!d.ipv6;
    const validPorts = port(d.api_port) && port(d.ssh_port) && d.api_port !== d.ssh_port;
    const result = results[n.id] || {};
    const draft = drafts[n.id];
    const conflict = draft?.value && draft.base !== d.role;
    const role = !conflict && draft?.value || d.role;
    const changeRole = value => setDrafts(old => ({ ...old, [n.id]: value && value !== d.role
      ? { base: d.role, value } : null }));
    const check = (action, disabled = false) => btn(label(action, n), () => run(action, item), locked || disabled);
    return h('article', { className: 'sr-node', key: n.id, 'data-node-id': n.id, 'data-signal': signal, 'data-state': state, 'aria-label': n.name },
      h('header', { className: 'sr-line sr-identity' },
        h('div', null, line(h('h3', null, n.name), chip(roleLabel(d.role) || t('Роль не задана', 'Role missing')),
          draft?.value && chip(t('Черновик', 'Draft'), conflict ? 'warn' : 'neutral')),
          muted([n.host, n.ip, d.ipv6].filter(Boolean).join(' · ') || t('Нет адреса', 'No address'))),
        n.live == null ? chip(t('Связь неизвестна', 'Connection unknown'))
          : n.live ? chip(t('Агент на связи', 'Agent online'), 'ok') : chip(t('Агент недоступен', 'Agent offline'), 'warn')),
      h('div', { className: 'sr-next' },
        h('div', null, h('strong', null, reason), muted(hint)),
        h('a', { href: '/new/nodes/' + encodeURIComponent(n.id), target: '_blank', rel: 'noopener noreferrer' },
          t('Карточка ноды', 'Node details'), h('span', { 'aria-hidden': true }, ' ↗'))),
      h('dl', { className: 'sr-checks' },
        cell('core', relay ? (bound ? 'Relay · TCP/' + relay.port : 'Relay') : 'HTTPS · 443',
          n.paused ? chip(t('На паузе', 'Paused'))
            : !bound ? chip(t('Мост не подтверждён', 'Relay unverified'), 'warn') : sample(paths.core),
          bound && !n.paused && !paths.core?.stale && metrics(paths.core), bound && !n.paused && stamp(paths.core?.at)),
        !subscription && cell('xray', 'Xray', d.used === false && chip(t('Нет активного Flow', 'No active Flow')),
          n.paused && d.used && chip(t('На паузе', 'Paused')),
          !n.paused && d.used === false && paths.xray && muted(t('Последний замер', 'Last sample')),
          !n.paused && (d.used !== false || paths.xray) && sample(paths.xray),
          !n.paused && measured(paths.xray) && muted(t('Успешно · ', 'Passed · '), paths.xray.ok, '/', paths.xray.total),
          !n.paused && stamp(paths.xray?.at)),
        cell('peers', t('Доступ с нод', 'Peer paths'),
          relay || n.paused ? chip(t('Нет опроса', 'Not polled'))
            : recent.length ? chip(good + '/' + recent.length + t(' доступны', ' available'),
              good < recent.length ? 'warn' : recent.length === peers.length ? 'ok' : 'neutral')
            : chip(t('Нет свежих замеров', 'No recent samples')),
          peers.length > recent.length && muted(t('Без свежих данных · ', 'No recent data · '), peers.length - recent.length),
          history === false ? muted(t('Ошибка загрузки истории', 'History unavailable'))
            : history === true && Number.isSafeInteger(total) && total > 0 && Number.isInteger(bad) && bad >= 0 && bad <= total
              ? muted(t('Сбои за 24 ч · ', 'Failures in 24 h · '), bad, '/', total, ' (', (100 * bad / total).toFixed(1), '%)')
              : muted(t('Нет истории за 24 ч', 'No 24 h history'))),
        regionInfo(region, d.country, codes, mismatch)),
      h('div', { className: 'sr-iw' }, h('strong', null, 'IWTSY · 443'), provider(iw, iwState)),
      canCheck && h('section', { className: 'sr-manual' },
        h('h4', null, t('Разовые проверки', 'Manual checks')),
        h('div', { className: 'sr-actions sr-probes' },
          check('front', !target),
          extra && check('ipv6', n.paused || item.ipv6_available !== true),
          check('region', !n.live || ['pending', 'no_agent', 'unavailable'].includes(region?.state)),
          !subscription && check('inspect', !n.live || !validPorts)),
        !n.paused && (!target || (extra && !item.ipv6_available)) && muted(
          t('Для проверки HTTPS нужен публичный адрес и корректная привязка. Проверьте карточку ноды.',
            'HTTPS requires a public address and a valid binding. Check the node details.')),
        !subscription && !validPorts && muted(t('Для проверки доступов нужны разные порты API и SSH.', 'Inspection requires distinct API and SSH ports.')),
        ...['front', 'ipv6'].filter(key => result[key]).map(key =>
          h('div', { key, className: 'sr-line' }, h('strong', null, label(key, n)), sample(result[key], true), metrics(result[key]), stamp(new Date(result[key].receivedAt.wall).toISOString())))),
      message(n.id),
      canCheck && !subscription && result.inspect && accessPanel(item, result.inspect),
      h('details', { open: draft?.value ? true : undefined },
        h('summary', null, subscription ? t('Направления', 'Paths') : t('Направления и роль в Flow', 'Paths and Flow role')),
        h('div', { className: 'sr-paths' },
          ...peers.map(([id, r]) => h('div', { key: id, className: 'sr-line' },
            h('strong', null, names.get(id)), line(sample(r), stamp(r?.at)))),
          subscription ? muted(t('Сервер выдачи не участвует в маршрутах Flow.', 'Delivery servers are excluded from Flow routes.'))
            : muted(t('Роль помогает проверить совместимость при сборке Flow. Действующие маршруты сохраняются.',
            'Roles help check compatibility during Flow compilation. Live routes stay unchanged.')),
          !subscription && canEdit && draft?.value && h('div', { className: conflict ? 'sr-role-conflict' : 'sr-role-draft' },
            conflict ? h('p', { role: 'alert' },
              t('Роль изменилась. Сохранено · ', 'Role changed. Saved · '), roles[d.role] || d.role,
              t(' · ваш выбор · ', ' · your choice · '), roles[draft.value])
              : muted(t('Не сохранено · ', 'Unsaved · '), roles[draft.value]),
            actions(conflict && btn(t('Вернуть черновик', 'Restore draft'), () => changeRole(draft.value), locked),
              btn(t('Сбросить выбор', 'Discard changes'), () => changeRole(null), locked))),
          !subscription && canEdit && actions(
            h('select', { 'aria-label': n.name + ' · Flow', disabled: locked, value: role,
              onChange: e => changeRole(e.target.value) },
              Object.entries(roles).map(([id, name]) => h('option', { key: id, value: id }, name))),
            btn(labels.role, () => run('role', item, { role, previous: d.role }), locked || role === d.role || !!draft?.blocked)),
        )),
    );
  }
  const needle = query.trim().toLowerCase();
  const summaries = rows.map(summarize);
  const filters = {
    all: t('Все', 'All'), attention: t('Требуют внимания', 'Needs attention'),
    waiting: t('Ждут данных', 'Awaiting data'), paused: t('На паузе', 'Paused'),
    ...(canEdit && { drafts: t('Черновики', 'Drafts') }),
  };
  const eligible = (info, key) => key === 'all' || info.state === key ||
    (key === 'drafts' && !!drafts[info.item.node.id]?.value);
  const matches = summaries.filter(info => {
    if (!eligible(info, filter)) return false;
    const { node, settings } = info.item;
    return !needle || [node.name, node.id, node.ip, node.host, settings.ipv6, settings.country,
      roleLabel(settings.role), roles[drafts[node.id]?.value], info.reason]
      .some(value => typeof value === 'string' && value.toLowerCase().includes(needle));
  });
  const pages = Math.ceil(matches.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const visible = matches.slice(current * pageSize, (current + 1) * pageSize);
  const hiddenNotice = notice?.id && !visible.some(info => info.item.node.id === notice.id);
  const resetFilters = () => { setFilter('all'); setPage(0); search(''); };
  const stat = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  const fixed = !!confirm || !!busy && busy.action !== 'poll';
  return h('div', { className: 'sr-root', 'data-readiness': true },
    h('section', { className: 'sr-summary', ref: controls, tabIndex: -1 }, title,
      muted(t('Сводка получена ', 'Snapshot received '), stamp(report.now || new Date(report.at.wall).toISOString())),
      h('dl', { className: 'sr-stats' },
        stat(t('Управляемые ноды', 'Managed nodes'), rows.length),
        stat(t('Агенты на связи', 'Agents online'), rows.filter(({ node }) => node.live === true).length),
        stat(t('Инциденты доступности', 'Availability incidents'), summaries.filter(s => s.signal === 'incident').length)),
      !canCheck ? muted(t('Только просмотр. Запуск проверок и изменение настроек недоступны.',
        'Read-only. Checks and changes are unavailable.'))
        : !canEdit && muted(t('Изменение роли и правил недоступно.', 'Role and rule changes unavailable.')),
      (rows.length >= 3 || query) && h('div', { className: 'sr-search' },
        h('input', { type: 'search', value: query, disabled: fixed,
          'aria-label': t('Поиск ноды', 'Find node'), placeholder: t('Нода, адрес, страна или роль', 'Node, address, country or role'),
          onChange: e => { search(e.target.value); setPage(0); } }),
        h('span', { role: 'status' }, matches.length + ' / ' + rows.length),
        query && btn(t('Сбросить', 'Clear'), () => { search(''); setPage(0); }, fixed)),
      (rows.length > 1 || filter !== 'all') && h('div', { className: 'sr-filters', role: 'group',
        'aria-label': t('Фильтр по состоянию', 'Filter by state') },
        ...Object.entries(filters).map(([key, name]) =>
          h('button', { type: 'button', key, className: 'sr-filter', 'data-filter': key,
            'aria-pressed': key === filter, disabled: fixed, onClick: () => { setFilter(key); setPage(0); } },
            name, h('span', null, summaries.filter(info => eligible(info, key)).length)))),
      pages > 1 && h('nav', { className: 'sr-page', 'aria-label': t('Страницы нод', 'Node pages') },
        h('button', { type: 'button', 'data-page': 'previous', disabled: fixed || current === 0,
          onClick: () => setPage(current - 1) }, t('Назад', 'Previous')),
        h('span', { role: 'status' }, t('Страница ', 'Page '), current + 1, ' / ', pages),
        h('button', { type: 'button', 'data-page': 'next', disabled: fixed || current + 1 === pages,
          onClick: () => setPage(current + 1) }, t('Далее', 'Next'))),
      message(),
      hiddenNotice && names.has(notice.id) && line(h('strong', null, names.get(notice.id)), message(notice.id)),
      !matches.length && line(muted(filter === 'drafts' && !query ? t('Нет несохранённых ролей.', 'No unsaved roles.')
        : t('Ноды не найдены.', 'No matching nodes.')), btn(t('Показать все', 'Show all'), resetFilters, fixed))),
    ...visible.map(host),
    visible.length > 2 && h('div', { className: 'sr-back' },
      btn(t('К фильтрам ↑', 'Back to filters ↑'), () => {
        controls.current?.focus();
        controls.current?.scrollIntoView({ block: 'start' });
      }, fixed)),
  );
}
module.exports = { Readiness };
