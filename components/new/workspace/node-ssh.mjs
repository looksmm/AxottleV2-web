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
export const lockDurations = [300, 900, 3600];
export function sshEligibility(n, project, lock = false) {
  if (!sshManaged(n, project)) return 'excluded';
  if (!port(n.ssh_port) || !port(n.node_port) || n.ssh_port === n.node_port) return 'ports';
  if (n.agent_status !== 'online' || n.directory?.has_agent === false) return 'offline';
  if (lock) return n.capabilities?.can_pause_new_ssh === true ? 'eligible' : 'noTimer';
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
  const timed = step.startsWith('lock_');
  if (sshEligibility(node, project, timed) !== 'eligible') throw Error();
  const body = {
    project,
    node_id: node.id,
    ssh_port: node.ssh_port,
    confirm: node.name,
    action: 'ssh_' + step,
  };
  if (step === 'lock_plan' && !previous && lockDurations.includes(form.seconds))
    return { ...body, seconds: form.seconds };
  if (step === 'plan' && !previous) return body;
  if (!validID(previous?.id) || previous.ssh_port !== node.ssh_port) throw Error();
  body.guard_id = previous.id;
  if (timed) {
    if (!previous.timed) throw Error();
    if (step === 'lock_apply' && previous.phase === 'ready' && form.name === node.name &&
        form.backup === true && lockDurations.includes(previous.seconds) && previous.seconds === form.seconds)
      return { ...body, seconds: previous.seconds, backup_confirmed: true };
    if (step === 'lock_cancel' && previous.phase === 'locked' && form.name === node.name) return body;
    if (step === 'lock_status') return body;
    throw Error();
  }
  if (previous.timed) throw Error();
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
    ssh_lock_plan: ['ready', 'locked'],
    ssh_lock_apply: ['locked'],
    ssh_lock_status: ['locked', 'restored'],
    ssh_lock_cancel: ['restored'],
  };
  if (
    !phases[body.action]?.includes(g.phase) ||
    (g.phase === 'locked' && (!Number.isSafeInteger(g.rollback_at) || g.rollback_at <= reply.now ||
      g.rollback_at > reply.now + (body.action === 'ssh_lock_apply' ? body.seconds : 3600) + 30)) ||
    (g.phase === 'pending' &&
      (!Number.isSafeInteger(g.rollback_at) || g.rollback_at <= 0 || g.rollback_at > reply.now + 300))
  )
    throw Error();
  return {
    ...(body.action.startsWith('ssh_lock_') && { timed: true, seconds: body.seconds }),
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
    if (queue.halted || !['confirmed', 'locked'].includes(queue.current?.phase) || queue.index + 1 >= queue.nodes.length)
      throw Error();
    return { ...queue, index: queue.index + 1, current: null };
  }
  if (queue.halted && !['status','lock_status','lock_cancel'].includes(step)) throw Error();
  const halted =
    queue.halted || !result || result.phase === 'restored' || (step === 'plan' && result.phase === 'pending') ||
    (step === 'lock_plan' && result.phase === 'locked');
  const current = result || queue.current;
  const states = [...queue.states];
  states[queue.index] = result ? result.phase : 'unknown';
  return { ...queue, current, halted, states };
}
