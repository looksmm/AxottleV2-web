import type { Snapshot } from './model';

export const clients = ['happ', 'incy', 'xray'] as const;
export const platforms = { android: 'Android', ios: 'iOS', windows: 'Windows', macos: 'macOS' };
export type Query = { username: string; app: string; os: string };
export type Mux = {
  source: 'engine' | 'settings' | 'extra';
  defaults: boolean;
  shadowed?: boolean;
  values: Partial<
    Record<
      | 'maxConnections'
      | 'maxConcurrency'
      | 'cMaxReuseTimes'
      | 'hMaxRequestTimes'
      | 'hMaxReusableSecs'
      | 'hKeepAlivePeriod',
      string | number
    >
  >;
};
export type Path = {
  index: number;
  network: string;
  security: string;
  vision?: boolean;
  legacy?: boolean;
  mode?: string;
  effective?: string;
  differences?: string[];
  xmux?: Mux;
};
type Profile = {
  index: number;
  expected: number;
  shared_entry?: boolean;
  shared_target?: boolean;
  shared_with?: number[];
  issues?: string[];
  routes: Path[];
};
export type Probe = {
  http: number;
  matched: boolean;
  delivery?: {
    issue?: string;
    flat_copy?: boolean;
    checked: number;
    matched: number;
    legacy: number;
    profiles: Profile[] | null;
  };
};

export function verifyApps(s: Snapshot) {
  const pub = s.clients;
  if (!pub?.current || pub.pending || !pub.options.detect || !s.routing?.allowed) return [];
  return clients.filter((k) => pub.options.clients.includes(k) && (k === 'xray' || pub.tag === 'inline'));
}
export function validQuery(s: Snapshot, q: Query) {
  return (
    /^[A-Za-z0-9._-]{1,64}$/.test(q.username) &&
    q.username !== '.' &&
    q.username !== '..' &&
    verifyApps(s).some((v) => v === q.app) &&
    Object.hasOwn(platforms, q.os) &&
    (q.app !== 'xray' || q.os === 'android')
  );
}

function count(n: number, max = 512) {
  return Number.isSafeInteger(n) && n >= 0 && n <= max;
}
function issues(v?: string[]) {
  return v === undefined || (Array.isArray(v) && v.length <= 24 && v.every((s) => typeof s === 'string'));
}
const modes = ['packet-up', 'stream-up', 'stream-one'];
function pathValid(r: Path): boolean {
  if (!r || !count(r.index, 128) || !r.index || !issues(r.differences)) return false;
  if (typeof r.network !== 'string' || typeof r.security !== 'string') return false;
  if (!r.network && !r.security) return r.differences?.includes('transport') === true && !r.xmux;
  if (
    !['raw', 'xhttp', 'grpc', 'ws', 'hysteria'].includes(r.network) ||
    !['tls', 'reality'].includes(r.security)
  )
    return false;
  if (r.network !== 'xhttp') return !r.xmux && !r.effective && !r.mode;
  const m = r.xmux;
  return (
    !!m &&
    ['engine', 'settings', 'extra'].includes(m.source) &&
    typeof m.defaults === 'boolean' &&
    !!m.values &&
    typeof m.values === 'object' &&
    !Array.isArray(m.values) &&
    Object.values(m.values).every((v) =>
      typeof v === 'number'
        ? Number.isSafeInteger(v) && v >= -1 && v <= 3600
        : typeof v === 'string' && /^\d{1,9}(-\d{1,9})?$/.test(v),
    ) &&
    !!r.mode &&
    (r.mode === 'auto' || modes.includes(r.mode)) &&
    !!r.effective &&
    modes.includes(r.effective)
  );
}

// A response without a complete, internally consistent projection cannot
// claim that every route matched (including responses from older Core).
export function validProbe(p: Probe) {
  if (!p || !count(p.http, 599) || typeof p.matched !== 'boolean') return false;
  if (
    p.delivery?.flat_copy !== undefined &&
    (typeof p.delivery.flat_copy !== 'boolean' || !p.matched || !p.delivery.legacy)
  )
    return false;
  if (p.http < 100) {
    return (
      p.http === 0 &&
      !p.matched &&
      p.delivery?.issue === 'account' &&
      !p.delivery.profiles &&
      p.delivery.checked === 0 &&
      p.delivery.matched === 0 &&
      p.delivery.legacy === 0
    );
  }
  const d = p.delivery;
  if (!d) return !p.matched;
  if (
    !count(d.checked) ||
    !count(d.matched) ||
    !count(d.legacy) ||
    d.matched > d.checked ||
    d.legacy > d.checked
  )
    return false;
  if (d.issue) return typeof d.issue === 'string' && !p.matched;
  if (p.http !== 200 || !Array.isArray(d.profiles) || !d.profiles.length || d.profiles.length > 64)
    return false;
  let checked = 0,
    matched = 0,
    legacy = 0,
    complete = true;
  const size = d.profiles.length;
  for (const [i, row] of d.profiles.entries()) {
    if (
      !row ||
      row.index !== i + 1 ||
      (row.shared_entry !== undefined && typeof row.shared_entry !== 'boolean') ||
      (row.shared_target !== undefined && typeof row.shared_target !== 'boolean') ||
      (row.shared_with !== undefined &&
        (!Array.isArray(row.shared_with) ||
          (!row.shared_entry && !row.shared_target) ||
          row.shared_with.length >= size ||
          row.shared_with.some(
            (n, k, list) => !count(n, size) || !n || n === row.index || (k > 0 && n <= list[k - 1]),
          ))) ||
      !count(row.expected, 128) ||
      !issues(row.issues) ||
      !Array.isArray(row.routes) ||
      row.routes.length > 128
    )
      return false;
    if (row.issues?.length || row.routes.length !== row.expected || !row.expected) complete = false;
    const seen = new Set<number>();
    for (const route of row.routes) {
      if (!pathValid(route) || seen.has(route.index)) return false;
      seen.add(route.index);
      checked++;
      if (!route.differences?.length) matched++;
      if (route.legacy) legacy++;
    }
  }
  return (
    d.checked === checked &&
    d.matched === matched &&
    d.legacy === legacy &&
    p.matched === (complete && checked > 0 && checked === matched)
  );
}

export function pathGroups(routes: Path[]) {
  const groups = new Map<string, { route: Path; positions: number[] }>();
  for (const route of routes) {
    const { index, ...fields } = route;
    const key = JSON.stringify(fields);
    const group = groups.get(key) ?? { route, positions: [] as number[] };
    group.positions.push(index);
    groups.set(key, group);
  }
  return [...groups.values()];
}

// Keep non-contiguous paths distinct when entries were interleaved by the renderer.
export function positionRanges(positions: number[]) {
  const ranges: string[] = [];
  for (let i = 0; i < positions.length; i++) {
    const start = positions[i];
    while (i + 1 < positions.length && positions[i + 1] === positions[i] + 1) i++;
    ranges.push(start === positions[i] ? String(start) : start + '–' + positions[i]);
  }
  return ranges.join(', ');
}
