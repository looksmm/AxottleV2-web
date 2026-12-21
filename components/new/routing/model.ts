export type Action = 'direct' | 'proxy' | 'block';
export const directions = ['direct', 'proxy', 'block'] as const;
export const names = { direct: 'Direct', proxy: 'Proxy', block: 'Block' };
export const keys = ['domains', 'ips', 'proxy_domains', 'proxy_ips', 'block_domains', 'block_ips'] as const;
export type Field = (typeof keys)[number];
export const dnsKeys = ['direct_dns', 'proxy_dns', 'fallback_dns'] as const;
type Dns = Record<(typeof dnsKeys)[number], string>;
export type Policy = Partial<Record<Field, string[] | null>> &
  Dns & { strategy: string; torrent: boolean; tag: string };
type Asset = { name: string; url: string; size: number; codes: string[]; sha256: string };
export type Release = { tag: string; site: Asset; ip: Asset; verified: string };
type Group = { selector: string; action: Action };
type Profile = { name: string; domain_strategy: string };
type Settings = {
  routes_enabled: boolean;
  geo_enabled: boolean;
  tag: string;
  routes: Policy;
  groups: Group[];
};
export type Delivery = {
  page?: string;
  all: boolean;
  clients: string[];
  connection: string;
  auto: boolean;
  detect: boolean;
  inline: boolean;
  updates: boolean;
  sources: Record<string, string>;
};
export type Snapshot = {
  project_id: string;
  version: number;
  settings: Settings;
  profile: Profile;
  catalog?: Release;
  policy: Policy;
  recommended: Policy;
  russian_zones: string;
  manage: boolean;
  assign: boolean;
  all_flows: boolean;
  templates?: { current: boolean; total: number; changed: number };
  available: { id: string; name: string }[];
  delivery?: Delivery;
  clients?: {
    link: string;
    current: boolean;
    pending: boolean;
    options: Delivery;
    tag: string;
    note?: string;
    skipped?: string[];
  };
  routing?: {
    allowed: boolean;
    link?: string;
    connection?: string;
    pending?: boolean;
    failed?: boolean;
    message?: string;
    connections: { id: string; name: string }[];
  };
};
export const apps = {
  happ: 'Happ',
  incy: 'INCY',
  xray: 'Xray JSON',
  mihomo: 'Mihomo',
  stash: 'Stash',
  clash: 'Clash',
  singbox: 'sing-box',
};
export function fields(p: Partial<Policy> = {}) {
  return Object.fromEntries(keys.map((k) => [k, (p[k] || []).join('\n')])) as Record<Field, string>;
}
export function draftFrom(data: Snapshot) {
  const s = data.settings,
    p = s.routes,
    prefs = data.delivery,
    conn = data.routing?.connections || [];
  const delivery: Delivery = {
    clients: prefs?.clients || Object.keys(apps),
    all: prefs?.all ?? true,
    auto: prefs?.auto ?? true,
    updates: prefs?.updates ?? false,
    detect: prefs?.detect ?? true,
    page: prefs?.page,
    inline: true,
    connection: prefs?.connection || (conn.length === 1 ? conn[0].id : ''),
    sources: prefs?.sources || {},
  };
  return {
    manual: s.routes_enabled,
    geo: s.geo_enabled,
    groups: s.groups || [],
    release: data.catalog,
    fields: fields(p),
    torrent: p.torrent,
    profile: data.profile,
    dns: { direct_dns: p.direct_dns, proxy_dns: p.proxy_dns, fallback_dns: p.fallback_dns },
    delivery,
  };
}
export type Draft = ReturnType<typeof draftFrom>;
export type Edit = (value: Partial<Draft>) => void;
export type Props = { data: Snapshot; draft: Draft; edit: Edit; disabled: boolean };
export function list(v: string) {
  return [
    ...new Set(
      v
        .toLowerCase()
        .split(/[\s,;]+/)
        .filter(Boolean),
    ),
  ];
}
export function payload(data: Snapshot, d: Draft, publish = false) {
  const routes = {
    ...Object.fromEntries(keys.map((k) => [k, list(d.fields[k])])),
    torrent: d.torrent,
    ...d.dns,
  };
  return {
    version: data.version,
    profile: d.profile,
    all_flows: true,
    save_only: publish,
    settings: {
      routes_enabled: d.manual,
      geo_enabled: d.geo,
      tag: d.release?.tag || '',
      routes,
      groups: d.groups,
    },
    site_hash: d.release?.site.sha256 || '',
    ip_hash: d.release?.ip.sha256 || '',
    delivery: !data.clients && (publish || !sameDelivery(d.delivery, draftFrom(data).delivery)) ? d.delivery : undefined,
  };
}
export function label(v: string, zones: string) {
  return v === zones ? '.ru · .su · .рф' : v.replace(/^domain:/, '');
}
export function missing(groups: Group[], rel?: Release) {
  if (!groups.length) return [];
  const sites = new Set(rel?.site.codes),
    ips = new Set(rel?.ip.codes);
  return groups.filter((g) => {
    const [key, value] = g.selector.split(':');
    return !(key === 'geoip' ? ips : sites).has(value);
  });
}

export type Tab = 'manual' | 'geo' | 'subscriptions';
type Text = (ru: string, en: string) => string;

function sameDelivery(a: Delivery, b: Delivery) {
  const options = (d: Delivery) => ({ ...d, clients: d.all ? [] : [...d.clients].sort() });
  return JSON.stringify(options(a)) === JSON.stringify(options(b));
}

export function changed(data: Snapshot, d: Draft) {
  const base = draftFrom(data);
  return (
    base.manual !== d.manual || base.geo !== d.geo || base.torrent !== d.torrent ||
    base.profile.name !== d.profile.name || base.profile.domain_strategy !== d.profile.domain_strategy ||
    base.release?.tag !== d.release?.tag || base.release?.site.sha256 !== d.release?.site.sha256 ||
    base.release?.ip.sha256 !== d.release?.ip.sha256 ||
    keys.some((k) => d.fields[k] !== base.fields[k]) || dnsKeys.some((k) => d.dns[k] !== base.dns[k]) ||
    d.groups.length !== base.groups.length || d.groups.some((g, i) =>
      base.groups[i].selector !== g.selector || base.groups[i].action !== g.action) ||
    !sameDelivery(base.delivery, d.delivery)
  );
}

function strings(items: unknown) {
  return Array.isArray(items) && items.every((v) => typeof v === 'string');
}
function count(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}
function validPolicy(p: Policy) {
  return typeof p?.torrent === 'boolean' && keys.every((k) => p[k] == null || strings(p[k]));
}
function validOptions(o: Delivery) {
  return typeof o?.auto === 'boolean' && typeof o.all === 'boolean' && strings(o.clients) &&
    typeof o.connection === 'string' && (o.sources == null || (typeof o.sources === 'object' &&
    !Array.isArray(o.sources) && Object.values(o.sources).every((v) => typeof v === 'string')));
}
export function validRelease(r: Release, tag?: string) {
  return typeof r?.tag === 'string' && /^\d{12}$/.test(r.tag) && (!tag || tag === r.tag) &&
    [r.site, r.ip].every((f) => typeof f?.name === 'string' && strings(f.codes) && count(f.size) &&
      f.size > 0 && typeof f.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(f.sha256));
}
export function validSnapshot(data: Snapshot, project: string) {
  const s = data?.settings, q = data?.templates, c = data?.clients;
  return data?.project_id === project && count(data.version) && typeof data.profile?.name === 'string' &&
    ['AsIs', 'IPIfNonMatch', 'IPOnDemand'].includes(data.profile.domain_strategy) &&
    typeof s?.geo_enabled === 'boolean' && typeof s.routes_enabled === 'boolean' &&
    validPolicy(s.routes) && dnsKeys.every((k) => ['yandex', 'cloudflare', 'google'].includes(s.routes[k])) &&
    (s.groups === null || (Array.isArray(s.groups) && s.groups.every((g) =>
      typeof g?.selector === 'string' && directions.includes(g.action)))) &&
    (s.tag === '' ? !data.catalog && !s.geo_enabled && !s.groups?.length : !!s.tag && !!data.catalog && validRelease(data.catalog, s.tag)) &&
    (!q || (count(q.changed) && count(q.total) && q.changed <= q.total && typeof q.current === 'boolean')) &&
    (!data.routing || (Array.isArray(data.routing.connections) && data.routing.connections.every((v) =>
      typeof v?.name === 'string' && typeof v.id === 'string'))) &&
    (!data.delivery || validOptions(data.delivery)) &&
    (!c || (typeof c.link === 'string' && c.link && typeof c.current === 'boolean' && typeof c.pending === 'boolean' &&
      typeof c.tag === 'string' && validOptions(c.options) && (c.skipped == null || strings(c.skipped)))) &&
    (data.recommended == null || validPolicy(data.recommended));
}
export function canEdit(data: Snapshot) {
  return data.manage === true && data.assign === true && data.routing?.allowed === true;
}
export function hasConnection(data: Snapshot, d: Draft) {
  return !!d.delivery.connection && !!data.routing?.connections.some((c) => c.id === d.delivery.connection);
}
export function problem(data: Snapshot, d: Draft, t: Text): { tab: Tab; text: string } | undefined {
  const sub = (text: string) => ({ tab: 'subscriptions' as const, text });
  const manual = (text: string) => ({ tab: 'manual' as const, text });
  const geo = (text: string) => ({ tab: 'geo' as const, text });
  if (!d.profile.name.trim() || Array.from(d.profile.name.trim()).length > 64 || /\p{Cc}/u.test(d.profile.name))
    return sub(t('Укажите имя профиля от 1 до 64 символов.', 'Enter a profile name with 1 to 64 characters.'));
  if (!data.clients && !d.delivery.all && !d.delivery.clients.length)
    return sub(t('Выберите хотя бы одно приложение.', 'Select at least one app.'));
  if (d.dns.proxy_dns === d.dns.fallback_dns)
    return manual(t('Выберите разные DNS для прокси и резерва.', 'Select different proxy and fallback DNS servers.'));
  const entries = keys.flatMap((k) => list(d.fields[k]));
  if (entries.length > 192 || (d.manual && d.geo && entries.length + d.groups.length > 192))
    return manual(t('Допустимо до 192 условий вместе с активными группами.', 'Use up to 192 rules including active groups.'));
  if (entries.some((v) => /^(?:geoip|geosite|ext(?:-\w+)?):/.test(v)))
    return manual(t('Уберите группы из ручных условий и выберите их в GeoAssets.', 'Remove groups from manual rules and select them in GeoAssets.'));
  if (entries.some((v) => v.length > 270))
    return manual(t('Условие длиннее 270 символов.', 'A condition exceeds 270 characters.'));
  if (d.geo && !d.release) return geo(t('Проверьте оба файла GeoAssets.', 'Check both GeoAssets files.'));
  if (d.geo && !d.groups.length) return geo(t('Добавьте хотя бы одну группу GeoAssets.', 'Add at least one GeoAssets group.'));
  if (d.groups.length > 192 || missing(d.groups, d.release).length ||
      new Set(d.groups.map((g) => g.selector)).size !== d.groups.length)
    return geo(t('Выберите до 192 разных групп из проверенной версии.', 'Choose up to 192 distinct groups from the verified release.'));
  if (new TextEncoder().encode(JSON.stringify(payload(data, d))).length > 65536)
    return manual(t('Настройки превышают 64 КиБ. Сократите списки условий.', 'Settings exceed 64 KiB. Shorten the rule lists.'));
}
