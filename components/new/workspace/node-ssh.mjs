import { isAddress } from './node-workspace.mjs';

export const sshAccess = (can) =>
  ['nodes.view', 'nodes.operate', 'nodes.edit', 'security.manage'].every((p) => can(p));
export const sshManaged = (n, project) =>
  !!project &&
  !!n?.id &&
  !!n.name &&
  n.project_id === project &&
  n.management_mode === 'axottle_managed' &&
  n.node_type !== 'bot_runner' &&
  n.status === 'active';
const port = (p) => Number.isSafeInteger(p) && p > 0 && p <= 65535;
export function sshEligibility(n, project) {
  if (!sshManaged(n, project)) return 'excluded';
  if (!port(n.ssh_port) || !port(n.node_port) || n.ssh_port === n.node_port) return 'ports';
  if (n.agent_status !== 'online' || n.directory?.has_agent === false) return 'offline';
  if (n.capabilities?.can_guard_ssh !== true) return 'unsupported';
  return 'eligible';
}
export function addresses(input) {
  const values = input
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (!values.length || values.length > 16 || !values.every(isAddress)) return null;
  const normalized = values.map((value) =>
    value.includes(':') ? new URL('http://[' + value + ']').hostname.slice(1, -1) : value,
  );
  if (
    normalized.some((ip) =>
      ip.includes(':')
        ? /^(?:::$|::1$|::ffff:|fe[89ab][0-9a-f]:|ff[0-9a-f]{2}:)/.test(ip)
        : /^(?:0\.0\.0\.0$|255\.255\.255\.255$|127\.|169\.254\.|22[4-9]\.|23\d\.)/.test(ip),
    )
  )
    return null;
  return new Set(normalized).size === normalized.length ? normalized : null;
}

const validID = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
export function sshBody(node, project, previous, step, form) {
  if (sshEligibility(node, project) !== 'eligible') throw Error();
  const body = {
    project,
    node_id: node.id,
    ssh_port: node.ssh_port,
    confirm: node.name,
    action: 'ssh_' + step,
  };
  if (step === 'plan' && !previous) return body;
  if (!validID(previous?.id) || previous.ssh_port !== node.ssh_port) throw Error();
  body.guard_id = previous.id;
  if (step === 'apply' && previous.phase === 'ready' && form.name === node.name && form.backup === true) {
    const sources = addresses(form.ips);
    if (sources) return { ...body, sources, backup_confirmed: true };
  }
  if (step === 'confirm' && previous.phase === 'pending' && form.second === true) return body;
  if (step === 'status') return body;
  throw Error();
}

export function sshResult(body, reply) {
  const g = reply?.guard;
  if (
    reply?.error ||
    reply?.ok === false ||
    reply?.success === false ||
    reply?.project !== body.project ||
    reply.node_id !== body.node_id ||
    reply.action !== body.action ||
    typeof reply.task_id !== 'string' ||
    !/^tk_[a-f0-9]{24}$/.test(reply.task_id) ||
    !Number.isSafeInteger(reply.now) ||
    reply.now <= 0 ||
    !validID(g?.id) ||
    g.ssh_port !== body.ssh_port ||
    (body.guard_id && g.id !== body.guard_id)
  )
    throw Error();
  const phases = {
    ssh_plan: ['ready', 'pending'],
    ssh_apply: ['pending'],
    ssh_status: ['pending', 'confirmed', 'restored'],
    ssh_confirm: ['confirmed', 'restored'],
  };
  if (
    !phases[body.action]?.includes(g.phase) ||
    (g.phase === 'pending' &&
      (!Number.isSafeInteger(g.rollback_at) || g.rollback_at <= 0 || g.rollback_at > reply.now + 300))
  )
    throw Error();
  return {
    id: g.id,
    ssh_port: g.ssh_port,
    phase: g.phase,
    task: reply.task_id,
    until: g.rollback_at,
    now: reply.now,
  };
}

// Advancing is a separate operator action. A previous attempt discovered on
// another visit, a failed call or a rollback can only be inspected.
export function sshAdvance(queue, step, result) {
  if (step === 'next') {
    if (queue.halted || queue.current?.phase !== 'confirmed' || queue.index + 1 >= queue.nodes.length)
      throw Error();
    return { ...queue, index: queue.index + 1, current: null };
  }
  if (queue.halted && step !== 'status') throw Error();
  const halted =
    queue.halted || !result || result.phase === 'restored' || (step === 'plan' && result.phase === 'pending');
  const current = result || queue.current;
  const states = [...queue.states];
  states[queue.index] = result ? result.phase : 'unknown';
  return { ...queue, current, halted, states };
}
