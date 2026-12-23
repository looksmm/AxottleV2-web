"use client";
import { SectionIntro } from "@/components/new/section-intro";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  UsersRound,
  ArrowUpRight,
  Palette,
  ChartColumn,
  Bot,
  KeyRound,
  CreditCard,
  Globe,
  History,
  Plus,
  Check,
  Info,
  CircleCheck,
  CircleDashed,
  RefreshCw,
  Send,
  Server,
  TicketPercent,
  Wallet,
} from "lucide-react";
import { PanelEditor } from "@/components/new/editor-host";
import { Button } from "@/components/new/button";
import { SectionNav, StatusLabel } from "@/components/new/section-nav";
import { Input } from "@/components/new/input";
import { Select } from "@/components/new/select";
import { readResource } from "@/lib/api";
import { useSession, useText } from "@/lib/state";
import {
  api,
  type Catalog,
  type Config,
  type Item,
  type List,
  type Preview,
  type Report,
  type Summary,
  type Payload,
  date,
  fresh,
  money,
  normalize,
  plan,
  screenNames,
  actions,
} from "./model";
import { Payouts } from "./payouts";
import { Audience } from "./audience";
import {
  CalculatorCard,
  ConnectionResult,
  Finance,
  Registers,
  Rules,
  Stat,
  Tariff,
} from "./business";
import s from "./panel.module.css";
import d from "./delivery.module.css";
import { DeliveryPreview } from "./delivery-preview";
import { Artwork, artDraft, materializeArt } from "./artwork";
import { CabinetSettings, CatalogPreset, ArtTools } from "./cabinet";

import { Directory, State } from "./directory";
import {
  mergeStatus,
  type ServiceStatus,
  checkReply,
  checkMerchant,
  verifiedAt,
  validBotToken,
  type Verification,
  deletionPlan,
  deliveryOffer,
  message,
  readCatalog,
  readList,
  canUploadArtwork,
  partnerDNS,
  previewURL,
  replaceDNS,
  sameDomain,
  readReport,
  readSummary,
  readySteps,
  sectionNames,
  sections,
  selection,
  useClock,
  useReading,
  workspaceURL,
} from "./workspace";
import { FranchiseError, lostAccess } from "./model";

export default function Page() {
  const { project, can, scope } = useSession(),
    t = useText();
  if (
    !project ||
    ![
      "settings.manage",
      "nodes.operate",
      "subscribers.manage",
      "remnawave.manage",
    ].every(can)
  )
    return (
      <SectionIntro
        art="shop"
        title={t("Франшизы", "Franchises")}
        context={project?.name}
        description={
          project
            ? t(
                "Для доступа нужны права управления настройками, подписчиками, Remnawave и нодами.",
                "Access requires permission to manage settings, subscribers, Remnawave and nodes.",
              )
            : t(
                "Выберите проект для работы с франшизами.",
                "Choose a project to view franchises.",
              )
        }
        actions={
          !project && (
            <a className={s.highlight} href="/new/projects">
              {t("Выбрать проект", "Choose project")}
            </a>
          )
        }
      />
    );
  return (
    <Workspace
      key={scope}
      pid={project.id}
      project={project.name}
      canNodes={can("nodes.view")}
      canViewDelivery={can("subscription_page.view")}
      canAddDomain={can("subscription_page.deploy")}
    />
  );
}
const tabArt = [
  "shop",
  "wallet",
  "key",
  "wallet",
  "globe",
  "mail",
  "server",
  "book",
  "paint",
] as const;
const glyphs = [
  ChartColumn,
  TicketPercent,
  CreditCard,
  Wallet,
  Globe,
  Send,
  Server,
  History,
  Palette,
  UsersRound,
];
const empty: Catalog = { Internal: [], External: [] };

type DomainPool = {
  project_id: string;
  connection_id: string;
  nodes?: { id: string; name: string; ip?: string }[];
  domains: {
    domain: string;
    node_id?: string;
    ip?: string;
    txt?: string;
    state: string;
    kind: string;
    can_partner?: boolean;
    can_move?: boolean;
  }[];
};
type DeliveryAddress = {
  domain: string;
  node: string;
  gateway: boolean;
  state: string;
  available: boolean;
  movable: boolean;
  ip?: string;
  txt?: string;
};

function useDeliveryDomains(
  pid: string,
  connection: string,
  current: string,
  revision: string,
  syncDNS: (signal: AbortSignal) => Promise<boolean>,
) {
  const scope = JSON.stringify([pid, connection, current, revision]);
  const [attempt, retry] = useState({ scope: "", number: 0 });
  const refresh = useCallback(
    () => retry((last) => ({ scope, number: last.number + 1 })),
    [scope],
  );
  const moved = useRef(false);
  useEffect(() => {
    if (!connection || !current) return;
    const resume = () => {
      if (!moved.current || document.hidden) return;
      moved.current = false;
      refresh();
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      moved.current = false;
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  }, [connection, current, refresh]);
  const [result, receive] = useState<{
    key: string;
    domains: DeliveryAddress[];
    status: "ready" | "failed" | "denied";
  }>();
  const [manual, setManual] = useState(false);
  const [synced, setSynced] = useState<{ key: string; ok: boolean }>();
  const key = JSON.stringify([scope, attempt.number]);
  const refreshDNS = !!connection && !!current && attempt.scope === scope;
  useEffect(() => setManual(false), [scope]);
  useEffect(() => {
    if (!connection) {
      receive(undefined);
      return;
    }
    const request = new AbortController();
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(20000),
    ]);
    if (refreshDNS)
      void syncDNS(signal).then((ok) => {
        if (!request.signal.aborted) setSynced({ key, ok });
      });
    readResource<DomainPool>(
      "subscription-page/server?view=pool&connection_id=" +
        encodeURIComponent(connection),
      { project: pid, signal },
    )
      .then((pool) => {
        signal.throwIfAborted();
        if (
          pool?.project_id !== pid ||
          pool.connection_id !== connection ||
          !Array.isArray(pool.domains)
        )
          throw Error();
        const nodes = new Map((pool.nodes || []).map((n) => [n.id, n.name]));
        const domains = new Map<string, DeliveryAddress>();
        for (const row of pool.domains) {
          if (typeof row?.domain !== "string" || !row.domain) continue;
          const own =
            row.domain === current && ["partner", "draft"].includes(row.kind);
          const available =
            row.kind === "free" &&
            row.can_partner === true &&
            row.state === "ready";
          if (!own && !available) continue;
          const matches =
            row.node_id === "gateway" && row.ip
              ? pool.nodes?.filter((node) => node.ip === row.ip)
              : undefined;
          const node =
            matches?.length === 1
              ? matches[0].name
              : nodes.get(row.node_id || "");
          domains.set(row.domain, {
            domain: row.domain,
            state: row.state,
            node: typeof node === "string" ? node : "",
            gateway: row.node_id === "gateway",
            available,
            movable: own && row.kind === "draft" && row.can_move === true,
            ip: row.ip,
            txt: row.txt,
          });
        }
        receive({ key, domains: [...domains.values()], status: "ready" });
      })
      .catch((error) => {
        if (!request.signal.aborted)
          receive({
            key,
            domains: [],
            status: [401, 403].includes(error?.status) ? "denied" : "failed",
          });
      });
    return () => request.abort();
  }, [pid, connection, current, key, refreshDNS]);
  const pool = result?.key === key ? result : undefined;
  return {
    domains: pool?.domains || [],
    status: pool?.status,
    manual,
    setManual,
    syncing: refreshDNS && (synced?.key !== key || !pool),
    syncFailed: refreshDNS && synced?.key === key && !synced.ok,
    watchMove: () => {
      moved.current = true;
    },
    refresh,
  };
}

function Workspace({
  pid,
  project,
  canNodes,
  canViewDelivery,
  canAddDomain,
}: {
  pid: string;
  project: string;
  canNodes: boolean;
  canViewDelivery: boolean;
  canAddDomain: boolean;
}) {
  const t = useText(),
    tabs = sectionNames(t),
    locale = t("ru-RU", "en-GB");
  const [source, setList] = useState<List>(),
    [status, updateStatus] = useState<ReturnType<typeof mergeStatus>>(),
    [stamp, bump] = useState(0),
    [selected, select] = useState(""),
    [offer, suggest] = useState<ReturnType<typeof deliveryOffer>>(),
    [config, set] = useState<Config>(() => fresh()),
    [base, remember] = useState(""),
    [tab, setTab] = useState(0),
    [busy, lock] = useState(false),
    [error, fail] = useState(""),
    [notice, tell] = useState(""),
    [screen, pick] = useState("new"),
    [preview, remove] = useState<Preview>(),
    [name, confirmName] = useState(""),
    [disconnect, ack] = useState(false),
    [hasInput, hasTokenInput] = useState(false),
    [role, roleView] = useState(false),
    [metric, setMetric] = useState("New"),
    [art, setArt] = useState(() => artDraft(config)),
    [pendingAction, setAction] = useState(""),
    [generating, generate] = useState(false),
    [cashDraft, setCashDraft] = useState(false),
    [checks, setChecks] = useState<Record<string, Verification>>({}),
    [savingProvider, saving] = useState(""),
    [tokenInvalid, invalidToken] = useState(false),
    [denied, revoke] = useState(false),
    [blocked, block] = useState(false);
  const active = useRef(false),
    life = useRef(new AbortController()),
    bannerScope = useRef(0);
  const botSecret = useRef(""),
    botField = useRef<HTMLInputElement | null>(null);
  function secret(value: string) {
    botSecret.current = value;
    hasTokenInput(!!value.trim());
    invalidToken(!!value.trim() && !validBotToken(value));
    if (!value && botField.current) botField.current.value = "";
  }
  const formRef = useRef<HTMLFieldSetElement>(null);
  const latest = status?.source === source ? status : undefined;
  const list = latest?.list || source;
  const item = list?.items.find((i) => i.ID === selected),
    id = item?.ID,
    b = config.Business;
  const draftDirty = !!selected && (hasInput || JSON.stringify(config) !== base);
  const dirty = draftDirty || (!!selected && art.changed);
  const waiting = busy || generating;
  const editable = !!list?.canBill && !item?.Deleting && !blocked;
  const now = useClock(list?.now);
  const resetPreview = () => {
    remove(undefined);
    confirmName("");
    ack(false);
  };
  const onDenied = useCallback(() => {
    life.current.abort();
    bannerScope.current++;
    revoke(true);
    setChecks({});
    updateStatus(undefined);
    setList(undefined);
    select("");
    secret("");
    remember("");
    set(fresh());
    setArt(artDraft(fresh()));
    setCashDraft(false);
    remove(undefined);
    fail("");
    tell("");
    block(false);
  }, []);
  const version = stamp + "-" + (item?.Revision || 0);
  const deliveryConnection =
    canViewDelivery &&
    editable &&
    tab === 4 &&
    !!selected &&
    list?.connections?.some(({ id }) => id === config.Connection)
      ? config.Connection
      : "";
  const pool = useDeliveryDomains(
    pid,
    deliveryConnection,
    item?.Draft.PartnerDomain && item.Draft.Connection === deliveryConnection
      ? item.Draft.Domain
      : "",
    selected + "-" + version,
    syncDeliveryDNS,
  );
  const proposal = offer?.connection === deliveryConnection ? offer : undefined;
  const suggested =
    proposal &&
    pool.domains.find((x) => x.available && x.domain === proposal.domain);
  const savedAddress =
    config.PartnerDomain &&
    pool.domains.find((x) => x.domain === config.Domain);
  const candidate = pool.manual
    ? undefined
    : suggested ||
      savedAddress ||
      (!proposal && !config.Domain && !dirty && id
        ? pool.domains.find((x) => x.available)
        : undefined);
  const changedAddress =
    !!candidate?.available && candidate.domain !== item?.Draft.Domain;
  const dns = partnerDNS(list?.edge, id);
  const sameAddress = sameDomain(item?.Draft, config);
  const currentServer =
    sameAddress && savedAddress && !savedAddress.available
      ? savedAddress
      : undefined;
  const server = candidate || currentServer;
  const canMove =
    canAddDomain &&
    !waiting &&
    item?.Published === 0 &&
    !item.Bound &&
    server === currentServer &&
    currentServer?.movable;
  const dnsConflict =
    pool.syncFailed ||
    !!(
      currentServer &&
      !dns.pending &&
      ((currentServer.ip && dns.ip && currentServer.ip !== dns.ip) ||
        (currentServer.txt && dns.proof && currentServer.txt !== dns.proof))
    );
  const updatingDNS =
    !changedAddress && sameAddress && (pool.syncing || dnsConflict);
  const needsGateway =
    !!config.Domain &&
    !!config.PartnerDomain &&
    !changedAddress &&
    sameAddress &&
    dns.pending;
  const readyDomain =
    !updatingDNS && !needsGateway && candidate?.state === "ready";
  const bound =
    !updatingDNS &&
    !needsGateway &&
    !!item?.Bound &&
    sameAddress &&
    item.Draft.Domain === (candidate?.domain || config.Domain);
  const assignmentLocked =
    !editable || waiting || cashDraft || !config.Name.trim();
  const business = useReading(
    pid,
    "business?id=" + encodeURIComponent(id || ""),
    !waiting && !!id && !!list?.canBill && [0, 2, 3].includes(tab),
    version,
    (v: { summary: Summary }) => readSummary(v, id!),
    onDenied,
  );
  const reportRead = useReading(
    pid,
    "report?id=" + encodeURIComponent(id || ""),
    !waiting && !!id && [0, 3, 7].includes(tab),
    version,
    readReport,
    onDenied,
  );
  const catalogs = useReading(
    pid,
    "catalog?connection=" + encodeURIComponent(config.Connection),
    !waiting && !!selected && !!config.Connection && [0, 1].includes(tab),
    stamp,
    readCatalog,
    onDenied,
  );
  const summary = business.data,
    report = reportRead.data,
    catalog = catalogs.data || empty;
  const abandon = () =>
    confirm(
      t(
        "Выйти без сохранения изменений?",
        "Discard unsaved changes and leave?",
      ),
    );
  function validateFields() {
    const bad = Array.from(
      formRef.current?.querySelectorAll<HTMLElement>(
        "[aria-invalid=true],input:invalid,textarea:invalid",
      ) || [],
    ).find((el) => !el.closest("[data-promo-example],form"));
    if (!bad) return true;
    const details = bad.closest("details");
    if (details) details.open = true;
    bad.focus();
    fail(
      t(
        "Исправьте отмеченное поле перед продолжением.",
        "Correct the highlighted field before continuing.",
      ),
    );
    return false;
  }
  function show(k: number) {
    if (
      waiting ||
      k === tab ||
      (cashDraft && !abandon()) ||
      (tab === 1 && !blocked && !validateFields())
    )
      return;
    setCashDraft(false);
    resetPreview();
    setTab(k);
    if (!blocked) {
      fail("");
      tell("");
    }
  }
  function update(patch: Partial<Config>) {
    if (!editable) return;
    set((old) => ({ ...old, ...patch }));
    tell("");
    fail("");
    resetPreview();
  }
  function loadDraft(x?: Item, defaults = list?.defaults) {
    setChecks({});
    saving("");
    const c = x ? normalize(x.Draft) : fresh(defaults);
    set(c);
    remember(JSON.stringify(c));
    setArt(artDraft(c));
    secret("");
    setCashDraft(false);
    resetPreview();
    block(false);
  }
  function open(x?: Item, k = 0) {
    if (active.current || (dirty && !abandon())) return;
    if (k !== 4 || x?.Draft.Connection !== offer?.connection)
      suggest(undefined);
    bannerScope.current++;
    select(x?.ID ?? "new");
    loadDraft(x);
    pick("new");
    setTab(k);
    roleView(false);
    fail("");
    tell("");
    window.scrollTo(0, 0);
  }
  function back() {
    if (waiting || ((dirty || cashDraft) && !abandon())) return;
    suggest(undefined);
    bannerScope.current++;
    select("");
    loadDraft();
    setTab(0);
    fail("");
    tell("");
    window.scrollTo(0, 0);
  }
  async function fetchList(signal = life.current.signal) {
    const data = readList(await api<List>(pid, "", undefined, signal), pid);
    signal.throwIfAborted();
    if (list?.canBill && !data.canBill) throw new FranchiseError(403);
    return data;
  }
  async function refresh(initial = false) {
    const data = await fetchList();
    const restored = selection(data, location.search);
    const request =
      initial && canViewDelivery
        ? deliveryOffer(data, location.search)
        : undefined;
    if (initial) suggest(request);
    const current = data.items.find((x) => x.ID === id);
    if (
      initial &&
      request &&
      (restored.x?.Draft.Connection !== request.connection ||
        restored.x.Deleting)
    ) {
      select("");
      setTab(0);
    } else if (initial && restored.x) {
      select(restored.x.ID);
      setTab(
        request && !new URLSearchParams(location.search).has("section")
          ? 4
          : restored.tab,
      );
      loadDraft(restored.x);
    } else if (!initial && selected) {
      if (
        dirty &&
        (!current || current.Revision !== item?.Revision || current.Deleting)
      ) {
        if (
          !confirm(
            t(
              "На сервере другая версия. Отбросить местные правки и загрузить список заново?",
              "The server version changed. Discard local edits and reload?",
            ),
          )
        )
          return false;
        loadDraft(current);
      } else if (!dirty) loadDraft(current);
      if (!current) select("");
      block(false);
    }
    setList(data);
    bump((n) => n + 1);
    return true;
  }
  async function refreshDirectory() {
    if (active.current) return;
    active.current = true;
    lock(true);
    fail("");
    tell("");
    try {
      await refresh();
    } catch (e) {
      if (lostAccess(e)) onDenied();
      else if (!life.current.signal.aborted) fail(message(e, t));
      throw e;
    } finally {
      active.current = false;
      lock(false);
    }
  }
  useEffect(() => {
    const c = new AbortController();
    life.current = c;
    void refresh(true).catch((e) => {
      if (!c.signal.aborted) {
        if (lostAccess(e)) onDenied();
        else fail(message(e, t));
      }
    });
    return () => {
      c.abort();
      bannerScope.current++;
    };
  }, [pid]);
  useEffect(() => {
    if (!list) return;
    const url = workspaceURL(location.href, id, tab, !!offer);
    if (url !== location.href) history.replaceState(history.state, "", url);
  }, [id, tab, !!list, !!offer]);
  useEffect(() => {
    if (!source || blocked || waiting || !source.items.some((x) => x.Running))
      return;
    const baseline = source;
    const c = new AbortController();
    const awaiting = !!item?.Running && !item.Last;
    let timer: ReturnType<typeof setTimeout>,
      polling = false,
      attempts = 0,
      lastAt = Date.parse(list?.now || "");
    async function poll() {
      if (document.hidden || polling || c.signal.aborted || active.current)
        return;
      clearTimeout(timer);
      polling = true;
      try {
        const reply = await api<ServiceStatus>(
          pid,
          "status",
          undefined,
          c.signal,
        );
        if (c.signal.aborted || active.current) return;
        const next = mergeStatus(baseline, reply);
        if (Date.parse(reply.now!) < lastAt) return;
        lastAt = Date.parse(reply.now!);
        updateStatus(next);
        if (id && next.stale.has(id)) {
          block(true);
          setChecks({});
          secret("");
          fail(
            t(
              "Франшиза изменилась на сервере. Обновите данные.",
              "Server settings changed. Refresh this franchise.",
            ),
          );
        }
      } catch (e) {
        if (!c.signal.aborted && lostAccess(e)) onDenied();
      } finally {
        polling = false;
        if (!c.signal.aborted)
          timer = setTimeout(poll, awaiting && ++attempts < 6 ? 5000 : 30000);
      }
    }
    const resume = () => {
      if (!document.hidden) void poll();
    };
    timer = setTimeout(poll, awaiting ? 3000 : 30000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      c.abort();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [pid, source, id, !!item?.Last, blocked, waiting, onDenied]);

  function accept(x: Item, keepArtwork = false) {
    setList(
      (old) =>
        old && {
          ...old,
          edge: sameDomain(old.items.find((v) => v.ID === x.ID)?.Draft, x.Draft)
            ? old.edge
            : replaceDNS(old.edge, x.ID),
          items: old.items.some((v) => v.ID === x.ID)
            ? old.items.map((v) => (v.ID === x.ID ? x : v))
            : [x, ...old.items],
        },
    );
    select(x.ID);
    loadDraft(x);
    if (keepArtwork) setArt(art);
  }
  async function syncDeliveryDNS(signal: AbortSignal) {
    if (!item) return false;
    try {
      await readDNS(item, signal);
      return true;
    } catch (e) {
      if (!signal.aborted && lostAccess(e)) onDenied();
      return false;
    }
  }
  // A move changes the reservation without changing the franchise revision.
  // Merge only this domain's DNS pair. Never replace local edits on return.
  async function readDNS(current: Item, signal = life.current.signal) {
    const data = await fetchList(signal);
    const fresh = data.items.find((v) => v.ID === current.ID);
    if (
      !fresh ||
      fresh.Deleting ||
      fresh.Revision !== current.Revision ||
      !sameDomain(fresh.Draft, current.Draft)
    )
      throw new FranchiseError(0);
    setList((old) =>
      old?.items.some(
        (v) =>
          v.ID === current.ID &&
          v.Revision === current.Revision &&
          sameDomain(v.Draft, current.Draft),
      )
        ? { ...old, edge: replaceDNS(old.edge, current.ID, data.edge) }
        : old,
    );
  }
  async function refreshDNS(current: Item) {
    if (!current.Draft.PartnerDomain || sameDomain(item?.Draft, current.Draft))
      return;
    try {
      await readDNS(current);
    } catch (e) {
      if (lostAccess(e)) throw e;
      fail(
        t(
          "Черновик сохранён. Обновите записи DNS.",
          "Draft saved. Refresh the DNS records.",
        ),
      );
    }
  }
  async function run(
    action: string,
    payload: Payload = {},
    domain?: string,
  ): Promise<boolean> {
    if (
      domain &&
      (action !== "save" ||
        assignmentLocked ||
        !changedAddress ||
        domain !== candidate?.domain)
    )
      return false;
    const write = action !== "refresh";
    const checking = action === "merchant-check" || action === "bot-check";
    const provider =
      action === "bot-check" ? "telegram" : String(payload.Provider || "");
    if (
      active.current ||
      generating ||
      (write &&
        (blocked ||
          !list?.canBill ||
          (item?.Deleting && !action.startsWith("delete"))))
    )
      return false;
    if (
      checking &&
      (!item ||
        cashDraft ||
        (action === "bot-check"
          ? !item.HasToken
          : !summary?.Merchants?.some((x) => x.Provider === provider)))
    )
      return false;
    const setup = action === "bind" || action === "provision";
    if (write && (setup ? draftDirty : dirty) && !["save", "publish"].includes(action)) {
      fail(t("Сначала сохраните черновик.", "Save the draft first."));
      return false;
    }
    if (!write && cashDraft && !abandon()) return false;
    if (action === "delete-preview") resetPreview();
    if (["save", "publish"].includes(action)) {
      if (cashDraft) return false;
      if (
        tokenInvalid ||
        (action === "publish" && !item?.HasToken && !hasInput)
      ) {
        setTab(5);
        fail(
          t(
            "Проверьте токен BotFather перед продолжением.",
            "Check the BotFather token before continuing.",
          ),
        );
        return false;
      }
      if (!validateFields()) return false;
    }
    if (
      action === "publish" &&
      !confirm(
        dirty
          ? t(
              "Сохранить правки и опубликовать бота для клиентов?",
              "Save edits and publish the bot for clients?",
            )
          : t(
              "Опубликовать сохранённый черновик для клиентов?",
              "Publish the saved draft to clients?",
            ),
      )
    )
      return false;
    if (
      action === "pause" &&
      !confirm(
        t(
          "Приостановить бота и новые продажи?",
          "Pause the bot and new sales?",
        ),
      )
    )
      return false;
    if (
      action === "restore" &&
      !confirm(
        t(
          "Заменить черновик выбранной версией?",
          "Replace the draft with this version?",
        ),
      )
    )
      return false;
    const signal = life.current.signal;
    let persisted = false,
      sent = false;
    const post = async (path: string, data: Payload) => {
      signal.throwIfAborted();
      sent = true;
      const reply = await api<{
        item: Item;
        preview: Preview;
        accepted: boolean;
      }>(pid, path, data, signal);
      signal.throwIfAborted();
      return reply;
    };
    active.current = true;
    setAction(action);
    saving("");
    lock(true);
    fail("");
    tell("");
    try {
      if (!write) return await refresh(!list);
      if (action === "save" || action === "publish") {
        let current = item;
        const target = domain
          ? { ...config, Domain: domain, PartnerDomain: true }
          : config;
        const defer = art.changed && !canUploadArtwork(current, target);
        if (defer && action === "publish") {
          fail(pendingArtwork);
          return false;
        }
        if (dirty || !current || domain) {
          let Draft = target;
          if (art.changed && !defer) {
            try {
              Draft = await materializeArt(target, art, uploadBanner);
            } catch (e) {
              if (e instanceof FranchiseError || signal.aborted) throw e;
              fail(e instanceof Error && !(e instanceof TypeError) && !(e instanceof DOMException)
                ? e.message
                : t("Не удалось загрузить оформление. Проверьте подключение и повторите сохранение.",
                    "Artwork upload failed. Check your connection and save again."));
              return false;
            }
          }
          const Token = botSecret.current.trim();
          secret("");
          const reply = await post("save", {
            ID: id || "",
            Revision: current?.Revision || 0,
            Token,
            Draft,
          });
          const saved = checkReply("save", reply.item, pid, current, !!Token);
          if (!current && list?.items.some((x) => x.ID === saved.ID))
            throw new FranchiseError(0);
          current = saved;
          suggest(undefined);
          accept(saved, defer);
          if (Token) setChecks({ telegram: { at: "" } });
          persisted = true;
        }
        if (action === "publish" && current) {
          const reply = await post(action, {
            ID: current.ID,
            Revision: current.Revision,
          });
          const live = checkReply(action, reply.item, pid, current);
          accept(live);
          tell(
            t("Бот опубликован. Версия ", "Bot published. Version ") +
              live.Published,
          );
        } else if (defer) {
          tell(t("Черновик сохранён. ", "Draft saved. ") + pendingArtwork);
        } else
          tell(
            t(
              "Черновик сохранён. Опубликуйте бота, чтобы применить изменения.",
              "Draft saved. Publish the bot to apply changes.",
            ),
          );
        if (current) await refreshDNS(current);
        return true;
      }
      if (!item) return false;
      const res = await post(action, {
        ...(checking
          ? action === "merchant-check"
            ? { Provider: provider }
            : {}
          : payload),
        ID: item.ID,
        Revision: item.Revision,
      });
      if (action === "delete-preview") {
        resetPreview();
        remove(deletionPlan(res.preview, item));
        return true;
      }
      if (["pause", "provision", "bind", "restore"].includes(action)) {
        const saved = checkReply(action, res.item, pid, item);
        accept(saved, setup && art.changed);
        if (action === "restore") {
          suggest(undefined);
          await refreshDNS(saved);
        }
        if (action === "provision") bump((n) => n + 1);
        tell(
          (
            {
              pause: t("Бот приостановлен.", "Bot paused."),
              provision: t(
                "Созданы сквад и страница.",
                "Squad and page created.",
              ),
              bind: art.changed
                ? t("Домен привязан. Сохраните или опубликуйте черновик, чтобы загрузить изображения.",
                    "Domain bound. Save or publish the draft to upload images.")
                : t("Домен привязан.", "Domain bound."),
              restore: t("Версия восстановлена в черновик.", "Draft restored."),
            } as Record<string, string>
          )[action],
        );
        return true;
      }
      if (res.accepted !== true) throw new FranchiseError(0);
      if (checking) {
        const at = verifiedAt(res, pid, item, provider);
        setChecks((previous) => ({ ...previous, [provider]: { at } }));
        return true;
      }
      if (
        action === "delete" ||
        action === "merchant" ||
        action === "device-webhook"
      ) {
        const data = await fetchList();
        const latest = data.items.find((x) => x.ID === item.ID);
        if (
          action === "device-webhook" &&
          (!latest ||
            latest.Revision !== item.Revision + 1 ||
            latest.DeviceHook !== payload.Enabled)
        )
          throw new FranchiseError(409);
        if (action === "merchant") {
          const saved = readSummary(
            await api<{ summary: Summary }>(
              pid,
              "business?id=" + encodeURIComponent(item.ID),
              undefined,
              signal,
            ),
            item.ID,
          );
          signal.throwIfAborted();
          const confirmed = checkMerchant(item, latest, saved, payload);
          // Keep the confirmed snapshot for this version rather than fetching it twice.
          business.seed(stamp + 1 + "-" + confirmed.Revision, saved);
        }
        setList(data);
        loadDraft(latest);
        if (action === "merchant") saving(provider);
        if (action === "delete") {
          select("");
          setTab(0);
        }
      }
      bump((n) => n + 1);
      tell(
        (
          {
            merchant: t(
              "Настройки кассы сохранены.",
              "Provider settings saved.",
            ),
            reserve: t(
              "Сумма зарезервирована. Подтвердите выплату после перевода.",
              "Amount reserved. Confirm the payout after transferring funds.",
            ),
            dismiss: t("Заказ закрыт. Клиент может оформить новую покупку.", "Order closed. The customer can order again."),
            settle: t("Выплата учтена.", "Payout recorded."),
            delete: t(
              "Запущено удаление. Обновите список для проверки.",
              "Deletion started. Refresh to check progress.",
            ),
          } as Record<string, string>
        )[action] || t("Изменения сохранены.", "Changes saved."),
      );
      return true;
    } catch (e) {
      if (signal.aborted) return false;
      if (lostAccess(e)) {
        onDenied();
        return false;
      }
      const status = e instanceof FranchiseError ? e.status : 0;
      const unknown =
        sent &&
        action !== "delete-preview" &&
        !checking &&
        (!status || status === 408 || status >= 500);
      if (unknown || status === 409) {
        block(true);
        setChecks({});
        resetPreview();
        secret("");
      }
      if (checking || (action === "merchant" && !unknown && status !== 409)) {
        const error: [string, string] = [
          message(e, (ru) => ru),
          message(e, (_, en) => en),
        ];
        setChecks((previous) => ({ ...previous, [provider]: { error } }));
        if (checking && status !== 409) return false;
      }
      fail(
        (persisted
          ? t(
              "Черновик сохранён. Публикация не подтверждена. ",
              "Draft saved. Publication unconfirmed. ",
            )
          : "") +
          (unknown
            ? t(
                "Результат не подтверждён. Сверьте данные с сервером перед повтором.",
                "Result unconfirmed. Refresh the server state before retrying.",
              )
            : message(e, t)),
      );
      return false;
    } finally {
      if (!signal.aborted) {
        active.current = false;
        lock(false);
        setAction("");
      }
    }
  }

  const msg = error ? (
    <div className={s.warn} role="alert">
      {error}
    </div>
  ) : notice ? (
    <div className={s.note} role="status">
      {notice}
    </div>
  ) : null;
  const reload = (
    <Button
      variant="outline"
      loading={pendingAction === "refresh"}
      disabled={waiting}
      leftIcon={<RefreshCw size={16} />}
      onClick={() => run("refresh")}
    >
      {t("Обновить", "Refresh")}
    </Button>
  );
  if (!source || !list || denied)
    return (
      <div
        data-franchises
        data-franchise-section={denied ? "denied" : error ? "error" : "loading"}
      >
        <SectionIntro
          art="shop"
          title={t("Франшизы", "Franchises")}
          context={project}
          description={
            denied ? (
              <span role="alert">
                {t(
                  "Нет доступа к франшизам проекта.",
                  "Franchise access denied.",
                )}
              </span>
            ) : (
              msg || t("Загружаем франшизы…", "Loading franchises…")
            )
          }
          actions={
            denied ? (
              <Button variant="outline" onClick={() => location.reload()}>
                {t("Повторить", "Retry")}
              </Button>
            ) : (
              error && reload
            )
          }
        />
      </div>
    );
  const targets = list.items.filter(
    (x) => !x.Deleting && (!offer || x.Draft.Connection === offer.connection),
  );
  const chooseFranchise = (id: string) => {
    if (waiting || cashDraft || dirty || !list.canBill) return;
    const target = targets.find((x) => x.ID === id);
    if (target && target.ID !== selected) open(target, 4);
  };
  const options = targets.map((x) => ({
    value: x.ID,
    label: (x.ID === selected ? config.Name : x.Draft.Name) || x.ID,
    hint: x.Draft.Domain || undefined,
  }));
  if (!selected)
    return (
      <Directory
        {...{ pid, project, list, source, stamp, now, onDenied, open, busy }}
        stale={latest?.stale}
        refresh={refreshDirectory}
      >
        {msg}
        {offer && list.canBill && canViewDelivery && (
          <div className={s.card} data-delivery-offer="">
            <div className={s.spread}>
              <h2>{t("Выдача франшизы", "Franchise delivery")}</h2>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => suggest(undefined)}
              >
                {t("Отмена", "Cancel")}
              </Button>
            </div>
            <p>
              {t("Запрошенный домен", "Requested domain")} · {offer.domain}
            </p>
            {targets.length ? (
              <label>
                {t("Франшиза", "Franchise")}
                <Select
                  ariaLabel={t("Франшиза", "Franchise")}
                  placeholder={t("Выберите франшизу", "Choose a franchise")}
                  options={options}
                  searchable={options.length > 6}
                  disabled={waiting}
                  onChange={chooseFranchise}
                />
              </label>
            ) : (
              <p>
                {t(
                  "Для этого подключения ещё нет франшиз.",
                  "There are no franchises for this connection yet.",
                )}
              </p>
            )}
          </div>
        )}
        {latest?.changed && (
          <div role="status" className={s.note}>
            {t(
              "Состав или версии франшиз изменились. Обновите список для работы с актуальными данными.",
              "Franchises changed. Refresh the list to use the current versions.",
            )}
          </div>
        )}
      </Directory>
    );
  const view = config.Screens[screen] || {
    Text: "",
    Image: "",
    ImageVersion: "",
    Buttons: [],
  };
  const candidateHost = candidate?.domain || config.Domain;
  const domainSettings =
    "/new/subscription-page/?pane=agent&connection_id=" +
    encodeURIComponent(deliveryConnection);
  const canOpenRegistry = deliveryConnection && pool.status !== "denied";
  const statusText =
    server &&
    (updatingDNS
      ? pool.syncing
        ? t("Обновляем DNS…", "Refreshing DNS…")
        : t("Обновите данные", "Refresh required")
      : needsGateway
        ? t("Шлюз не установлен", "Gateway not installed")
        : server.state === "ready"
          ? bound
            ? t("DNS и HTTPS подтверждены", "DNS and HTTPS verified")
            : t(
                "DNS подтверждён · HTTPS при привязке",
                "DNS verified · HTTPS on binding",
              )
          : server.state === "offline"
            ? t("Нода недоступна", "Node unavailable")
            : server.state === "dns"
              ? t("Проверьте DNS", "Check DNS")
              : server.state === "https"
                ? t("Проверьте HTTPS", "Check HTTPS")
                : server.state === "gateway"
                  ? t("Проверьте сервер выдачи", "Check the delivery server")
                  : t("Нет свежей проверки", "No recent check"));
  const replacing = changedAddress && item?.Draft.Domain;
  function saveAddress() {
    if (!candidate || !changedAddress || assignmentLocked) return;
    if (
      replacing &&
      !confirm(
        t(
          "Заменить домен в черновике франшизы",
          "Replace the domain in the franchise draft",
        ) +
          " «" +
          config.Name +
          "»?\n" +
          replacing +
          " → " +
          candidate.domain,
      )
    )
      return;
    void run("save", {}, candidate.domain);
  }
  const setScreen = (patch: Partial<typeof view>) =>
    update({ Screens: { ...config.Screens, [screen]: { ...view, ...patch } } });
  const days = report?.Days?.slice(-30) || [],
    values = days.map((d) => (metric === "RUB" ? d.RUB : d.New) || 0),
    max = Math.max(1, ...values);
  const canUpload = !!id && editable && canUploadArtwork(item, config);
  const pendingArtwork = t(
    "Изображения пока только в этой вкладке. Привяжите домен и снова сохраните черновик для загрузки.",
    "Images are only in this tab. Bind the domain and save the draft again to upload them.",
  );
  const previewSrc = previewURL(config);
  async function uploadBanner(file: Blob) {
    if (!id || !item || !canUpload)
      throw Error(
        t(
          "Сначала подтвердите домен для загрузки баннеров.",
          "Verify the domain before uploading banners.",
        ),
      );
    if (file.size > 2 * 1024 * 1024)
      throw Error(t("Баннер больше 2 МБ.", "Banner exceeds 2 MB."));
    const res = await fetch(
      "/api/v1/franchises/banner?id=" +
        encodeURIComponent(id) +
        "&revision=" +
        item.Revision,
      {
        method: "POST",
        headers: {
          "X-Axottle-Project": pid,
          "Content-Type":
            file.type === "image/x-icon" ? file.type : "image/jpeg",
        },
        body: file,
        signal: AbortSignal.any([
          life.current.signal,
          AbortSignal.timeout(32000),
        ]),
      },
    );
    if (res.status === 401 || res.status === 403) {
      onDenied();
      throw new FranchiseError(res.status);
    }
    const result = await res.json().catch(() => null);
    life.current.signal.throwIfAborted();
    if (
      !res.ok ||
      result?.project !== pid ||
      !result.url ||
      !result.url.startsWith("https://") ||
      new URL(result.url).hostname !== config.Domain
    )
      throw Error(
        t(
          "Проверьте домен и версию франшизы.",
          "Check the domain and franchise revision.",
        ),
      );
    return result.url as string;
  }
  async function manualBanner(file: File) {
    if (active.current) throw new FranchiseError(0);
    const scope = ++bannerScope.current;
    active.current = true;
    lock(true);
    try {
      const Image = await uploadBanner(file);
      if (scope !== bannerScope.current)
        throw Error(t("Сменился черновик", "The draft changed"));
      setScreen({
        Image,
        ImageVersion: String(Date.now()),
        ArtScene: undefined,
      });
      setArt((old) => ({
        ...old,
        selected: { ...old.selected, [screen]: "" },
      }));
    } finally {
      active.current = false;
      lock(false);
    }
  }
  const published = !!item?.Running && item.Published === item.Revision;
  const placeCalculator = config.Plans.length === 1 && !config.Trial;
  const labels: Record<string, string> = {
    new: "New client",
    account: "My subscription",
    active: "Subscriber",
    expired: "Expired",
    about: "About",
    help: "Help",
    privacy: "Privacy",
    agreement: "Agreement",
    contact: "Contact support",
    renew: "Renew",
    trial: "Trial",
    buy: "Buy subscription",
    invite: "Invite friends",
    support: "Support",
    home: "Main menu",
  };
  const promoLimit = b.Partner
    ? Math.min(b.MaxDiscount, Math.floor(b.Rate / 100))
    : 0;
  const steps = readySteps(list, item, config, summary, t);
  const resources = [
    {
      view: business,
      needed: list.canBill && !!id && [0, 2, 3].includes(tab),
      name: t("Финансы", "Financial summary"),
    },
    {
      view: reportRead,
      needed: !!id && [0, 3, 7].includes(tab),
      name: t("Отчёт", "Report"),
    },
    {
      view: catalogs,
      needed: !!config.Connection && [0, 1].includes(tab),
      name: t("Сквады Remnawave", "Remnawave squads"),
    },
  ];
  const publishLabel =
    item?.Published && !item.Running
      ? t("Запустить бота", "Start bot")
      : t("Опубликовать бота", "Publish bot");
  return (
    <PanelEditor
      project={pid}
      tag="div"
      hasChanges={dirty || cashDraft}
      saving={waiting && pendingAction !== "refresh"}
    >
      <div
        className={s.root}
        data-franchises
        data-franchise-section={sections[tab]}
        data-franchise-dirty={dirty || cashDraft}
      >
        <link rel="stylesheet" href="/assets/franchise/typography.css?v=117" />
        <div className={s.editorBar}>
          <Button
            variant="ghost"
            leftIcon={<ArrowLeft size={17} />}
            disabled={waiting}
            onClick={back}
          >
            {t("Все франшизы", "All franchises")}
          </Button>
          {(blocked || (!!item && !dirty && !cashDraft && tab !== 8)) && reload}
        </div>
        <SectionIntro
          compact
          art={tabArt[tab]}
          title={config.Name || t("Новая франшиза", "New franchise")}
          context={
            <>
              <span>{project}</span>
              {item && <State item={item} now={now} />}{" "}
              {item?.Username && <span>@{item.Username}</span>}
            </>
          }
          description={
            <div className={s.revision}>
              <span>
                {item
                  ? t("Редакция ", "Revision ") + item.Revision
                  : t("Новый черновик", "New draft")}
              </span>
              {item && (
                <span>
                  {item.Running
                    ? t("У клиентов версия ", "Live version ") + item.Published
                    : item.Published
                      ? t("Последняя публикация ", "Last publication ") +
                        item.Published
                      : t("Не опубликовано", "Not published")}
                </span>
              )}
              {(dirty || cashDraft || pendingAction) && (
                <b role="status">
                  {pendingAction === "save"
                    ? t("Сохраняем…", "Saving…")
                    : pendingAction === "publish"
                      ? t("Публикуем…", "Publishing…")
                      : dirty || cashDraft
                        ? art.changed && !canUpload
                          ? pendingArtwork
                          : t("Есть несохранённые правки", "Unsaved edits")
                        : ""}
                </b>
              )}
            </div>
          }
          actions={
            editable && (
              <>
                <Button
                  variant="outline"
                  aria-label={t("Сохранить черновик", "Save draft")}
                  loading={pendingAction === "save"}
                  disabled={
                    waiting ||
                    cashDraft ||
                    (!dirty && !!item) ||
                    !config.Name.trim()
                  }
                  onClick={() => run("save")}
                >
                  <span>
                    {t("Сохранить", "Save")}
                    <span className={s.detail}>{t(" черновик", " draft")}</span>
                  </span>
                </Button>
                {item && (
                  <Button
                    aria-label={publishLabel}
                    loading={pendingAction === "publish"}
                    disabled={
                      waiting ||
                      cashDraft ||
                      (art.changed && !canUpload) ||
                      (!dirty && published) ||
                      !config.Name.trim()
                    }
                    onClick={() => run("publish")}
                  >
                    <span>
                      {item.Published && !item.Running
                        ? t("Запустить", "Start")
                        : t("Опубликовать", "Publish")}
                      <span className={s.detail}>{t(" бота", " bot")}</span>
                    </span>
                  </Button>
                )}
              </>
            )
          }
        />
        <SectionNav
          className={s.tabs}
          aria-label={t("Разделы франшизы", "Franchise sections")}
        >
          {[0, 1, 2, 3, 4, 5, 9, 8, 6, 7]
            .filter((i) => i !== 9 || (list.canBill && list.noticeTemplates))
            .filter((i) => list.canBill || ![2, 3].includes(i))
            .map((i) => {
              const Icon = glyphs[i];
              return (
                <button
                  key={i}
                  type="button"
                  aria-pressed={tab === i}
                  disabled={waiting}
                  onClick={() => show(i)}
                >
                  <Icon size={16} aria-hidden />
                  {tabs[i]}
                </button>
              );
            })}
        </SectionNav>
        {msg}
        {blocked && !error && (
          <div role="alert" className={s.warn}>
            {t(
              "Обновите данные для продолжения.",
              "Refresh before continuing.",
            )}
          </div>
        )}
        {item?.Fault && (
          <div className={s.warn} role="alert">
            {t(
              "Бот сообщил об ошибке. Проверьте ноду и настройки Telegram.",
              "The bot reported an error. Check its node and Telegram settings.",
            )}
          </div>
        )}
        {!list.canBill && (
          <div className={s.note}>
            {t(
              "Только просмотр. Настройки и расчёты доступны владельцу панели.",
              "Read only. Only the panel owner can change settings and manage billing.",
            )}
          </div>
        )}
        {resources
          .filter((r) => r.needed && r.view.failed)
          .map(({ view, name }) => (
            <div className={s.warn + " " + s.spread} role="alert" key={name}>
              <span>
                {name} ·{" "}
                {t("Не удалось загрузить данные", "Could not load data")}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={waiting}
                onClick={view.retry}
              >
                {t("Повторить", "Retry")}
              </Button>
            </div>
          ))}
        <fieldset
          ref={formRef}
          disabled={!list.canBill || (!!item?.Deleting && tab !== 7) || blocked}
          inert={waiting}
          className={s.stack}
        >
          {tab === 0 && (
            <>
              {summary && (
                <div className={s.stats}>
                  <Stat
                    name={t("Клиентов", "Clients")}
                    value={summary.Clients}
                    detail={t("Активных · ", "Active · ") + summary.Active}
                  />
                  <Stat
                    name={t("Новых за 30 дней", "New in 30 days")}
                    value={summary.NewClients}
                    detail={
                      t("Первых оплат · ", "First payments · ") +
                      summary.FirstOrders
                    }
                  />
                  <Stat
                    name={t("Продажи сайта", "Site sales")}
                    value={money(summary.RUB, "RUB", locale)}
                  />
                  <Stat
                    name={t("Касс включено", "Active providers")}
                    value={
                      summary.Merchants?.filter((m) => m.Enabled).length || 0
                    }
                  />
                </div>
              )}
              <div className={s.grid}>
                <div className={s.card}>
                  <h2>{t("Параметры сервиса", "Service settings")}</h2>
                  <label>
                    {t("Название", "Name")}
                    <Input
                      name="franchiseName"
                      value={config.Name}
                      maxLength={48}
                      onChange={(e) => update({ Name: e.target.value })}
                    />
                  </label>
                  <label>
                    {t("Поддержка · HTTPS", "Support · HTTPS")}
                    <Input
                      type="url"
                      value={config.Support}
                      placeholder="https://t.me/…"
                      onChange={(e) =>
                        update({ Support: e.target.value.trim() })
                      }
                    />
                  </label>
                  <label>
                    {t("Подключение Remnawave", "Remnawave connection")}
                    <Select
                      ariaLabel={t(
                        "Подключение Remnawave",
                        "Remnawave connection",
                      )}
                      disabled={!!item?.Published || !!item?.Bound}
                      value={config.Connection}
                      options={(list.connections || []).map((x) => ({
                        value: x.id,
                        label: x.name,
                      }))}
                      onChange={(Connection) => {
                        if (Connection === config.Connection) return;
                        if (
                          !config.Connection ||
                          confirm(
                            t(
                              "При смене подключения сбросится выбор сквадов. Продолжить?",
                              "Changing connections clears squad selections. Continue?",
                            ),
                          )
                        )
                          update({
                            Connection,
                            External: "",
                            Plans: config.Plans.map((p) => ({
                              ...p,
                              Squads: [],
                              Extra: [],
                            })),
                            Trial: config.Trial
                              ? { ...config.Trial, Squads: [], Extra: [] }
                              : null,
                            Cabinet: config.Cabinet
                              ? { ...config.Cabinet, TrafficSquads: [] }
                              : undefined,
                          });
                      }}
                    />
                  </label>
                  <label>
                    {t("Внешний сквад", "External squad")}
                    <Select
                      ariaLabel={t("Внешний сквад", "External squad")}
                      disabled={
                        !!item?.Published || !!item?.Bound || !catalogs.data
                      }
                      value={config.External}
                      options={[
                        {
                          value: "",
                          label: t(
                            "Создать автоматически",
                            "Create automatically",
                          ),
                        },
                        ...(catalog.External || []).map((x) => ({
                          value: x.uuid,
                          label: x.name,
                        })),
                      ]}
                      onChange={(External) => update({ External })}
                    />
                  </label>
                  {!config.External && (
                    <Button
                      variant="outline"
                      disabled={!editable || !id || draftDirty || !config.Connection}
                      onClick={() => run("provision")}
                    >
                      {t("Создать сквад и страницу", "Create squad and page")}
                    </Button>
                  )}
                  {!config.External && (
                    <p>
                      {t(
                        "Сохраните подключение, чтобы создать сквад и страницу.",
                        "Save your connection to create a squad and page.",
                      )}
                    </p>
                  )}
                  {(item?.Bound || !!item?.Published) && (
                    <small>
                      {t(
                        "Для смены панели или сквада потребуется перенос подписок.",
                        "Changing the panel or squad requires migrating subscriptions.",
                      )}
                    </small>
                  )}
                </div>
                <div className={s.stack}>
                  <div className={s.card}>
                    <div className={s.spread}>
                      <h2>{t("За 30 дней", "Last 30 days")}</h2>
                      <Select
                        ariaLabel={t("Показатель графика", "Chart metric")}
                        value={metric}
                        onChange={setMetric}
                        options={[
                          {
                            value: "New",
                            label: t("Новые клиенты", "New clients"),
                          },
                          {
                            value: "RUB",
                            label: t("Продажи на сайте, ₽", "Site sales, ₽"),
                          },
                        ]}
                      />
                    </div>
                    {days.length ? (
                      <>
                        <b className={s.metric}>
                          {metric === "RUB"
                            ? money(
                                values.reduce((n, x) => n + x, 0),
                                "RUB",
                                locale,
                              )
                            : values.reduce((n, x) => n + x, 0)}
                        </b>
                        <div
                          className={s.chart}
                          role="img"
                          aria-label={t("Динамика за 30 дней", "Last 30 days")}
                        >
                          {days.map((d, i) => (
                            <span
                              key={d.Day}
                              title={
                                d.Day +
                                " · " +
                                d.New +
                                t(" клиентов · ", " clients · ") +
                                money(d.RUB || 0, "RUB", locale)
                              }
                              style={{
                                height:
                                  Math.max(1, (values[i] / max) * 100) + "%",
                                opacity: values[i] ? 1 : 0.2,
                              }}
                            />
                          ))}
                        </div>
                        <div className={s.spread}>
                          <small>{days[0].Day}</small>
                          <small>{days.at(-1)?.Day}</small>
                        </div>
                      </>
                    ) : (
                      <p>
                        {reportRead.failed
                          ? t("Нет данных для графика.", "Chart unavailable.")
                          : id && !report
                            ? t("Загрузка статистики…", "Loading statistics…")
                            : t(
                                "Данные появятся после регистрации клиентов.",
                                "Data will appear after the first clients sign up.",
                              )}
                      </p>
                    )}
                  </div>
                  <div className={s.card}>
                    <div className={s.spread}>
                      <h2>{t("Подготовка к запуску", "Launch checklist")}</h2>
                      <b className={s.highlight}>
                        {steps.filter((x) => x.ok).length} / {steps.length}
                      </b>
                    </div>
                    <div className={s.steps}>
                      {steps.map((step, i) => (
                        <button
                          key={i}
                          type="button"
                          data-step-state={step.ok ? "done" : "todo"}
                          onClick={() => {
                            if (step.tab !== 0) show(step.tab);
                            else
                              formRef.current
                                ?.querySelector<HTMLElement>(
                                  "[name=franchiseName]",
                                )
                                ?.focus();
                          }}
                        >
                          {step.ok ? (
                            <CircleCheck size={18} />
                          ) : (
                            <CircleDashed size={18} />
                          )}
                          <span>{step.label}</span>
                          <span>
                            {step.ok
                              ? t("Готово", "Ready")
                              : t("Проверить", "Check")}
                          </span>
                        </button>
                      ))}
                    </div>
                    <small>
                      {t(
                        "Список относится к черновику. Готовность бота подтверждается после публикации.",
                        "These checks cover the draft. The bot reports its status after publication.",
                      )}
                    </small>
                  </div>
                </div>
              </div>
            </>
          )}
          {tab === 1 && (
            <div className={s.split}>
              <div className={s.stack}>
                <CatalogPreset
                  defaults={list.defaults}
                  config={config}
                  update={update}
                />
                {config.Plans.map((p, i) => (
                  <Tariff
                    key={i}
                    p={p}
                    cat={catalog}
                    onChange={(v) =>
                      update({
                        Plans: config.Plans.map((x, j) =>
                          i === j ? { ...x, ...v } : x,
                        ),
                      })
                    }
                    onRemove={() =>
                      update({ Plans: config.Plans.filter((_, j) => i !== j) })
                    }
                  />
                ))}
                <Button
                  variant="outline"
                  leftIcon={<Plus size={17} />}
                  disabled={config.Plans.length >= 25}
                  onClick={() => update({ Plans: [...config.Plans, plan()] })}
                >
                  {t("Тариф", "Add plan")}
                </Button>
                {config.Trial ? (
                  <Tariff
                    p={config.Trial}
                    trial
                    cat={catalog}
                    onChange={(v) =>
                      update({ Trial: { ...config.Trial!, ...v } })
                    }
                    onRemove={() => update({ Trial: null })}
                  />
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => update({ Trial: plan(true) })}
                  >
                    {t("Добавить пробный период", "Add a free trial")}
                  </Button>
                )}
                {placeCalculator && (
                  <CalculatorCard b={b} plans={config.Plans} />
                )}
              </div>
              <div className={s.stack}>
                <CabinetSettings
                  defaults={list.defaults}
                  catalog={catalog}
                  config={config}
                  update={update}
                />
                <Rules
                  published={published && !dirty}
                  hideCalculator={placeCalculator}
                  b={b}
                  plans={config.Plans}
                  set={(v) => update({ Business: { ...b, ...v } })}
                />
              </div>
            </div>
          )}
          {[2, 3].includes(tab) &&
            (business.failed ||
            (tab === 3 && reportRead.failed) ? null : !summary ? (
              <p className={s.note}>
                {!id
                  ? t(
                      "Сначала сохраните франшизу.",
                      "Save the franchise first.",
                    )
                  : t(
                      "Загружаем финансовую сводку…",
                      "Loading financial summary…",
                    )}
              </p>
            ) : dirty ? (
              <p className={s.note}>
                {t(
                  "Сохраните черновик перед работой с кассами и выплатами.",
                  "Save the draft before managing payments and payouts.",
                )}
              </p>
            ) : tab === 2 ? (
              <Registers
                onDirty={setCashDraft}
                key={item?.Revision}
                checks={checks}
                savingProvider={savingProvider}
                clearResult={(provider) => {
                  saving("");
                  tell("");
                  fail("");
                  setChecks((current) => {
                    const next = { ...current };
                    delete next[provider];
                    return next;
                  });
                }}
                summary={summary}
                run={run}
                domain={config.Domain}
              />
            ) : report ? (
              <Finance summary={summary} report={report} run={run} />
            ) : (
              <p className={s.note}>
                {t("Загрузка заказов…", "Loading orders…")}
              </p>
            ))}
          {tab === 4 && (
            <div className={s.stack}>
              <section
                className={s.card + " " + d.assignment}
                data-franchise-delivery=""
              >
                <div className={d.form}>
                  <div>
                    <h2>{t("Выдача франшизы", "Franchise delivery")}</h2>
                    <small>
                      {item?.Draft.Domain && !item.Bound
                        ? t("В черновике", "In draft")
                        : t("Сейчас", "Current")}{" "}
                      ·{" "}
                      {item?.Draft.Domain ||
                        t("Домен не назначен", "No domain assigned")}
                    </small>
                  </div>
                  <label>
                    {t("Франшиза", "Franchise")}
                    <Select
                      ariaLabel={t("Франшиза", "Franchise")}
                      value={selected}
                      disabled={
                        !editable ||
                        waiting ||
                        dirty ||
                        cashDraft ||
                        !id ||
                        options.length < 2
                      }
                      options={
                        id
                          ? options
                          : [
                              {
                                value: selected,
                                label:
                                  config.Name ||
                                  t("Новая франшиза", "New franchise"),
                              },
                            ]
                      }
                      searchable={options.length > 6}
                      onChange={chooseFranchise}
                    />
                  </label>
                  {canOpenRegistry &&
                    (pool.domains.length ? (
                      <label>
                        {t("Готовый домен", "Verified domain")}
                        <Select
                          ariaLabel={t("Готовый домен", "Verified domain")}
                          value={candidate?.domain || ""}
                          searchable={pool.domains.length > 6}
                          options={[
                            ...pool.domains.map(({ domain }) => ({
                              value: domain,
                              label: domain,
                            })),
                            {
                              value: "",
                              label: t("Ввести вручную", "Enter manually"),
                            },
                          ]}
                          onChange={(Domain) => {
                            if (!Domain) {
                              suggest(undefined);
                              pool.setManual(true);
                              return;
                            }
                            if (!pool.domains.some((x) => x.domain === Domain))
                              return;
                            suggest(undefined);
                            pool.setManual(false);
                            update({ Domain, PartnerDomain: true });
                          }}
                        />
                      </label>
                    ) : (
                      <small role="status">
                        {!pool.status
                          ? t("Загрузка доменов…", "Loading domains…")
                          : pool.status === "failed"
                            ? t(
                                "Не удалось загрузить домены. Можно ввести адрес вручную.",
                                "Could not load domains. Enter an address manually.",
                              )
                            : t(
                                "Нет свободных проверенных доменов.",
                                "No verified domains are available.",
                              )}
                      </small>
                    ))}
                  {proposal && !suggested && pool.status === "ready" && (
                    <small role="status">
                      {t(
                        "Домен из ссылки недоступен для этой франшизы.",
                        "The requested domain is unavailable for this franchise.",
                      )}
                    </small>
                  )}
                  {server ? (
                    <div className={d.server}>
                      <div
                        className={d.status}
                        data-delivery-state={
                          updatingDNS
                            ? "unknown"
                            : needsGateway
                              ? "gateway"
                              : server.state
                        }
                      >
                        <Server size={16} aria-hidden />
                        <span>
                          {server.node ||
                            (server.gateway
                              ? t("Шлюз", "Gateway")
                              : t("Сервер выдачи", "Delivery server"))}{" "}
                          · {statusText}
                        </span>
                      </div>
                      {canMove && (
                        <a
                          className={d.move}
                          href={
                            domainSettings +
                            "&pool_domain=" +
                            encodeURIComponent(server.domain) +
                            "&pool_move=1"
                          }
                          target="_blank"
                          rel="noopener"
                          onClick={pool.watchMove}
                          onAuxClick={pool.watchMove}
                        >
                          {t("Сменить ноду", "Change node")}
                          <ArrowUpRight size={15} aria-hidden />
                        </a>
                      )}
                    </div>
                  ) : !canOpenRegistry || pool.manual ? (
                    <small>
                      {t(
                        "Адрес можно ввести в разделе «Домен и DNS» ниже.",
                        "Enter an address under Domain and DNS below.",
                      )}
                    </small>
                  ) : null}
                  {replacing && (
                    <small>
                      {t(
                        "После сохранения адрес изменится в черновике.",
                        "Saving changes the draft address.",
                      )}
                    </small>
                  )}
                  {canOpenRegistry && (
                    <div className={d.actions}>
                      <a
                        className={d.add}
                        href={
                          domainSettings + (canAddDomain ? "&pool_add=1" : "")
                        }
                        target="_blank"
                        rel="noopener"
                      >
                        {canAddDomain ? (
                          <Plus size={16} aria-hidden />
                        ) : (
                          <Server size={16} aria-hidden />
                        )}
                        {canAddDomain
                          ? t("Добавить домен", "Add domain")
                          : t("Агенты и домены", "Agents and domains")}
                      </a>
                      {readyDomain && !changedAddress && !bound ? (
                        <Button
                          type="button"
                          disabled={
                            !editable ||
                            !id ||
                            draftDirty ||
                            !config.External ||
                            waiting
                          }
                          onClick={() => run("bind")}
                        >
                          {t(
                            "Привязать и проверить HTTPS",
                            "Bind and verify HTTPS",
                          )}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          leftIcon={<Check size={16} />}
                          disabled={!changedAddress || assignmentLocked}
                          onClick={saveAddress}
                        >
                          {replacing
                            ? t("Подтвердить замену", "Confirm replacement")
                            : t("Сохранить домен", "Save domain")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                <DeliveryPreview
                  config={config}
                  domain={candidateHost}
                  verified={bound}
                />
              </section>
              <div className={d.info}>
                <Info size={16} aria-hidden />
                {t(
                  "Кабинет и вход через Telegram относятся к этой франшизе. Обновление подписки в приложении идёт по её ссылке.",
                  "The client portal and Telegram sign-in belong to this franchise. Apps refresh subscriptions using its own link.",
                )}
              </div>
              <div className={s.split}>
                <div className={s.stack}>
                  <div className={s.card}>
                    <div className={s.spread}>
                      <h2>{t("Домен и DNS", "Domain and DNS")}</h2>
                      {canOpenRegistry && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          leftIcon={<RefreshCw size={14} />}
                          disabled={!pool.status || pool.syncing}
                          onClick={pool.refresh}
                        >
                          {t("Обновить домены", "Refresh domains")}
                        </Button>
                      )}
                    </div>
                    {config.Domain && (
                      <div className={d.status}>
                        <span>{config.Domain}</span>
                        <StatusLabel tone={bound ? "ok" : "muted"}>
                          {bound
                            ? t("Привязан", "Bound")
                            : t("Нужна привязка", "Binding needed")}
                        </StatusLabel>
                      </div>
                    )}
                    {!readyDomain && (
                      <label>
                        {t("Свой домен", "Custom domain")}
                        <Input
                          value={config.Domain}
                          placeholder="sub.example.org"
                          onChange={(e) => {
                            suggest(undefined);
                            pool.setManual(true);
                            update({
                              Domain: e.target.value.toLowerCase().trim(),
                            });
                          }}
                        />
                      </label>
                    )}
                    {!readyDomain && (dns.ip || config.PartnerDomain) && (
                      <label className={s.check}>
                        <input
                          type="checkbox"
                          checked={!!config.PartnerDomain}
                          onChange={(e) => {
                            suggest(undefined);
                            pool.setManual(true);
                            update({ PartnerDomain: e.target.checked });
                          }}
                        />{" "}
                        {t("Домен партнёра", "Partner domain")}
                      </label>
                    )}
                    {updatingDNS ? (
                      <p role="status">
                        {pool.syncing
                          ? t(
                              "Обновляем сервер и записи DNS…",
                              "Refreshing the server and DNS records…",
                            )
                          : t(
                              "Не удалось подтвердить актуальные записи DNS. Обновите домены.",
                              "Could not verify the current DNS records. Refresh the domains.",
                            )}
                      </p>
                    ) : needsGateway ? (
                      <p role="status" data-partner-gateway="pending">
                        {t(
                          "Для выбранной ноды ещё не установлен шлюз. Подготовьте шлюз в разделе «Выдача подписок», затем обновите домены.",
                          "The selected node has no gateway yet. Set it up in Subscription delivery, then refresh domains.",
                        )}
                        {canOpenRegistry && (
                          <>
                            {" "}
                            <a
                              className={s.highlight}
                              href={domainSettings}
                              target="_blank"
                              rel="noopener"
                            >
                              {t("Агенты и домены", "Agents and domains")}
                            </a>
                          </>
                        )}
                      </p>
                    ) : readyDomain ? (
                      changedAddress ? (
                        <p>
                          {t(
                            "Сохраните выбранный домен, чтобы перейти к привязке.",
                            "Save the selected domain to continue to binding.",
                          )}
                        </p>
                      ) : (
                        !bound && (
                          <p>
                            {!config.External
                              ? t(
                                  "Сначала выберите внешний сквад в обзоре.",
                                  "First choose an external squad in Overview.",
                                )
                              : t(
                                  "Нажмите «Привязать и проверить HTTPS», затем опубликуйте настройки.",
                                  "Bind and verify HTTPS, then publish the settings.",
                                )}
                          </p>
                        )
                      )
                    ) : config.PartnerDomain ? (
                      sameAddress && !dns.ip ? (
                        <p>
                          {t(
                            "Подключите сервер выдачи для доменов партнёров.",
                            "Connect the delivery server to enable partner domains.",
                          )}
                        </p>
                      ) : !sameAddress || !id || !dns.proof || !dns.ip ? (
                        <p>
                          {t(
                            "Введите домен и сохраните черновик, чтобы получить две записи для DNS.",
                            "Enter a domain and save your draft to get two DNS records.",
                          )}
                        </p>
                      ) : (
                        <>
                          <p>
                            {t(
                              "Передайте владельцу домена обе записи. Укажите полные имена без проксирования. Удалите лишние A и AAAA. Сохраните TXT для повторных проверок.",
                              "Send both records to the domain owner. Use full names without proxying. Remove other A and AAAA records and keep the TXT record for future checks.",
                            )}
                          </p>
                          <label>
                            A · {config.Domain}
                            <Input
                              readOnly
                              value={dns.ip}
                              onFocus={(e) => e.target.select()}
                            />
                          </label>
                          <label>
                            TXT · _axottle.{config.Domain}
                            <Input
                              readOnly
                              value={dns.proof}
                              onFocus={(e) => e.target.select()}
                            />
                          </label>
                          <p>
                            {t(
                              "После обновления DNS запустите проверку HTTPS. Сертификат выпустится автоматически. Опубликуйте настройки, чтобы открыть кабинет.",
                              "Once DNS updates, verify HTTPS. The certificate will be issued automatically. Publish to open the client portal.",
                            )}
                          </p>
                        </>
                      )
                    ) : (
                      <p>
                        {t("Управляемые зоны ·", "Managed zones ·")}{" "}
                        {list.zones?.[config.Connection]?.join(", ") ||
                          t("нет", "none")}
                        {t(
                          ". Для поддомена запись создаётся при привязке.",
                          ". The subdomain record is created on binding.",
                        )}
                      </p>
                    )}
                    {(!readyDomain || bound) && (
                      <Button
                        variant="outline"
                        disabled={
                          !editable ||
                          !id ||
                          draftDirty ||
                          updatingDNS ||
                          needsGateway ||
                          !config.Domain ||
                          !config.External
                        }
                        onClick={() => run("bind")}
                      >
                        {t(
                          "Привязать и проверить HTTPS",
                          "Bind and verify HTTPS",
                        )}
                      </Button>
                    )}
                  </div>
                  <div className={s.card}>
                    <h2>{t("Оформление", "Design")}</h2>
                    <Button
                      variant="outline"
                      leftIcon={<Palette size={16} />}
                      onClick={() => show(8)}
                    >
                      {t("Генератор оформления", "Artwork generator")}
                    </Button>
                    <label>
                      {t("Страница", "Page")}
                      <Select
                        ariaLabel={t("Страница", "Page")}
                        value={b.Theme}
                        options={[
                          {
                            value: "",
                            label: t(
                              "Стандартная Remnawave",
                              "Remnawave default",
                            ),
                          },
                          { value: "horizon", label: t("Горизонт", "Horizon") },
                          {
                            value: "north",
                            label: t("Горизонт · Север", "Horizon · North"),
                          },
                          {
                            value: "orbit",
                            label: t("Горизонт · Орбита", "Horizon · Orbit"),
                          },
                          {
                            value: "forma",
                            label: t("Горизонт · Янтарь", "Horizon · Amber"),
                          },
                        ]}
                        onChange={(Theme) =>
                          update({ Business: { ...b, Theme } })
                        }
                      />
                    </label>
                    {b.Theme && (
                      <label>
                        {t("Заголовок страницы", "Page title")}
                        <Input
                          value={b.PageTitle || ""}
                          maxLength={60}
                          placeholder={t("Моя подписка", "My subscription")}
                          onChange={(e) =>
                            update({
                              Business: { ...b, PageTitle: e.target.value },
                            })
                          }
                        />
                      </label>
                    )}
                    <label>
                      {t("Адрес логотипа · HTTPS", "Logo URL · HTTPS")}
                      <Input
                        value={config.Logo}
                        onChange={(e) => {
                          update({
                            Logo: e.target.value.trim(),
                            BotAvatar: undefined,
                          });
                          setArt((old) => ({ ...old, avatar: false }));
                        }}
                      />
                    </label>
                    <label>
                      {t("Цвет оформления", "Accent colour")}
                      <Input
                        value={b.Accent}
                        maxLength={7}
                        placeholder="#116456"
                        onChange={(e) =>
                          update({ Business: { ...b, Accent: e.target.value } })
                        }
                      />
                    </label>
                    <p>
                      {t(
                        "Название берётся из настроек сервиса. В «Горизонте» видны только ваша подписка, инструкции и поддержка.",
                        "The service name comes from your settings. Horizon shows subscription details, instructions and support.",
                      )}
                    </p>
                  </div>
                </div>
                <div className={s.card}>
                  <h2>{t("Предпросмотр", "Preview")}</h2>
                  {b.Theme ? (
                    <iframe
                      key={previewSrc}
                      title={t(
                        "Предпросмотр страницы подписки",
                        "Subscription page preview",
                      )}
                      sandbox="allow-scripts"
                      className={s.horizon}
                      src={previewSrc}
                    />
                  ) : (
                    <p>
                      {t(
                        "Используется страница, назначенная внешнему скваду в Remnawave.",
                        "Uses the page assigned to the external squad in Remnawave.",
                      )}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 9 && list.canBill && (
            <Audience
              pid={pid}
              onDenied={onDenied}
              key={id || "new"}
              config={config}
              catalog={list.noticeTemplates}
              item={item}
              editable={editable && !waiting}
              dirty={dirty}
              update={update}
              run={run}
            />
          )}
          {tab === 8 && (
            <Artwork
              key={id || "new"}
              config={config}
              ready={canUpload}
              draft={art}
              onWork={generate}
              change={(patch, next) => {
                setArt(next);
                update(patch);
              }}
            />
          )}
          {tab === 5 && (
            <div className={s.telegram}>
              <div
                className={s.card + " " + s.botConnection}
                data-telegram-connection=""
              >
                <div className={s.spread}>
                  <h2 className={s.row}>
                    <Bot size={20} aria-hidden />
                    {t("Подключение Telegram", "Telegram connection")}
                  </h2>
                  {item && <State item={item} now={now} showNode />}
                </div>
                <div className={s.botIdentity}>
                  <div className={s.spread}>
                    <div>
                      <b>
                        {item?.Username
                          ? "@" + item.Username
                          : t("Бот не привязан", "No bot linked")}
                      </b>
                      <small>
                        {item?.Running
                          ? item.Last
                            ? t("Ответ ноды · ", "Node response · ") +
                              date(item.Last, locale)
                            : t("Ждём ответ ноды", "Waiting for the node")
                          : item?.Published
                            ? t(
                                "Новые продажи приостановлены",
                                "New sales are paused",
                              )
                            : t(
                                "Запуск после публикации",
                                "Starts on publication",
                              )}
                      </small>
                    </div>
                    {item?.Running && editable && (
                      <Button
                        variant="outline"
                        type="button"
                        size="sm"
                        disabled={dirty || waiting}
                        onClick={() => run("pause")}
                      >
                        {t("Приостановить", "Pause")}
                      </Button>
                    )}
                  </div>
                  {item?.Running && (
                    <small>
                      {t(
                        "Пауза закроет вход в кабинет и приостановит новые продажи. Менять токен можно только на паузе.",
                        "Pausing closes dashboard access and stops new sales. Pause the bot to replace its token.",
                      )}
                    </small>
                  )}
                </div>
                <div
                  className={s.botCredential}
                  data-token-state={
                    hasInput ? "draft" : item?.HasToken ? "saved" : "missing"
                  }
                >
                  <div className={s.spread}>
                    <h3 className={s.row}>
                      <KeyRound size={16} aria-hidden />
                      BotFather
                    </h3>
                    <StatusLabel tone={hasInput ? "warn" : "muted"}>
                      {hasInput
                        ? t("Токен не сохранён", "Unsaved token")
                        : item?.HasToken
                          ? t("Токен сохранён", "Token saved")
                          : t("Нужен токен", "Token needed")}
                    </StatusLabel>
                  </div>
                  {!item?.Running && editable && (
                    <>
                      <label>
                        {t("Токен BotFather", "BotFather token")}
                        <Input
                          aria-label={t("Токен BotFather", "BotFather token")}
                          aria-describedby="bot-token-hint"
                          invalid={tokenInvalid}
                          type="password"
                          autoComplete="new-password"
                          ref={(el) => {
                            botField.current = el;
                            if (el && el.value !== botSecret.current)
                              el.value = botSecret.current;
                          }}
                          placeholder={
                            item?.HasToken
                              ? t("Оставить прежний", "Keep current token")
                              : t("Введите токен", "Enter token")
                          }
                          onChange={(e) => {
                            secret(e.target.value);
                            setChecks({});
                            tell("");
                            fail("");
                          }}
                        />
                      </label>
                      <small
                        id="bot-token-hint"
                        className={tokenInvalid ? s.invalidToken : undefined}
                      >
                        {tokenInvalid
                          ? t(
                              "Нужен полный токен BotFather с числовым ID, двоеточием и ключом.",
                              "Enter the complete BotFather token with a numeric ID, colon and key.",
                            )
                          : item?.HasToken
                            ? t(
                                "Сохраните черновик для замены токена. Привязать другого бота к этой франшизе нельзя.",
                                "Save the draft to replace the token. This franchise must keep the same bot.",
                              )
                            : t(
                                "При сохранении черновика панель проверит токен и отсутствие webhook.",
                                "Saving the draft verifies the token and checks for an active webhook.",
                              )}
                      </small>
                      {hasInput && (
                        <div className={s.row}>
                          <Button
                            type="button"
                            disabled={
                              tokenInvalid || !config.Name.trim() || waiting
                            }
                            onClick={() => run("save")}
                          >
                            {t(
                              "Проверить и сохранить черновик",
                              "Verify and save draft",
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={waiting}
                            onClick={() => secret("")}
                          >
                            {t("Очистить токен", "Clear token")}
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                  {item?.HasToken && !hasInput && (
                    <>
                      <ConnectionResult
                        provider="telegram"
                        pending={pendingAction === "bot-check"}
                        result={checks.telegram}
                      />
                      {editable && (
                        <div className={s.botCheck}>
                          <Button
                            type="button"
                            variant="outline"
                            data-connection-check="telegram"
                            disabled={waiting || dirty}
                            loading={pendingAction === "bot-check"}
                            onClick={() => run("bot-check")}
                          >
                            {t("Проверить бота", "Test bot")}
                          </Button>
                          <small>
                            {dirty
                              ? t(
                                  "Сначала сохраните черновик.",
                                  "Save the draft first.",
                                )
                              : t(
                                  "Сверим ID бота и отсутствие webhook. Сообщения клиентам не отправляются.",
                                  "Verify the bot ID and check for a webhook. No messages will be sent.",
                                )}
                          </small>
                        </div>
                      )}
                    </>
                  )}
                </div>
                <details>
                  <summary>
                    {t("О сервисе и документы", "About and legal documents")}
                  </summary>
                  <p>
                    {t(
                      "Проверьте документы, условия и часы работы перед публикацией. Ссылки можно изменить для этой франшизы.",
                      "Review the documents, terms and opening hours before publication. Replace the links for this franchise if needed.",
                    )}
                  </p>
                  <label>
                    {t("Конфиденциальность", "Privacy policy")}
                    <Input
                      type="url"
                      value={config.Privacy || ""}
                      onChange={(e) =>
                        update({ Privacy: e.target.value.trim() })
                      }
                    />
                  </label>
                  <label>
                    {t("Соглашение", "Agreement")}
                    <Input
                      type="url"
                      value={config.Agreement || ""}
                      onChange={(e) =>
                        update({ Agreement: e.target.value.trim() })
                      }
                    />
                  </label>
                  <Button
                    variant="outline"
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            "Заменить тексты и кнопки «О сервисе», помощи и ссылки документов в черновике?",
                            "Replace the About and Help text, buttons and document links in this draft?",
                          ),
                        )
                      ) {
                        update({
                          Privacy: list.defaults.Privacy,
                          Agreement: list.defaults.Agreement,
                          Screens: {
                            ...config.Screens,
                            about: {
                              ...fresh().Screens.about,
                              ...config.Screens.about,
                              Text: list.defaults.About.Text,
                              Buttons: list.defaults.About.Buttons,
                            },
                            help: {
                              ...fresh().Screens.help,
                              ...config.Screens.help,
                              Text: list.defaults.Help.Text,
                              Buttons: list.defaults.Help.Buttons,
                            },
                          },
                        });
                        pick("about");
                      }
                    }}
                  >
                    {t(
                      "Вернуть исходные тексты и ссылки",
                      "Restore default text and links",
                    )}
                  </Button>
                </details>
              </div>
              <div className={s.card + " " + s.botEditor}>
                <h2>{t("Меню и сообщения", "Menu and messages")}</h2>
                <Button
                  variant="outline"
                  leftIcon={<Palette size={16} />}
                  onClick={() => show(8)}
                >
                  {t("Генератор оформления", "Artwork generator")}
                </Button>
                <ArtTools
                  key={screen + ":" + item?.Revision}
                  upload={canUpload ? manualBanner : undefined}
                />
                <Select
                  ariaLabel={t("Экран бота", "Bot screen")}
                  value={screen}
                  onChange={(v) => {
                    bannerScope.current++;
                    pick(v);
                  }}
                  options={[
                    ...new Set([
                      ...Object.keys(screenNames),
                      ...Object.keys(config.Screens),
                    ]),
                  ].map((k) => ({
                    value: k,
                    label: t(screenNames[k] || k, labels[k] || k),
                  }))}
                />
                <label>
                  {t("Текст ·", "Text ·")}{" "}
                  {"{name}, {date}, {service}, {max_devices}, {extra}"}
                  <textarea
                    value={view.Text}
                    maxLength={640}
                    onChange={(e) => setScreen({ Text: e.target.value })}
                  />
                </label>
                <label>
                  {t("Баннер · HTTPS", "Banner · HTTPS")}
                  <Input
                    value={view.Image}
                    onChange={(e) => {
                      setScreen({
                        Image: e.target.value.trim(),
                        ArtScene: undefined,
                      });
                      setArt((old) => ({
                        ...old,
                        selected: { ...old.selected, [screen]: "" },
                      }));
                    }}
                  />
                </label>
                <Button
                  variant="outline"
                  disabled={!view.Image}
                  onClick={() =>
                    setScreen({ ImageVersion: "refresh_" + Date.now() })
                  }
                >
                  {t(
                    "Обновить кэш фото при публикации",
                    "Refresh image cache on publication",
                  )}
                </Button>
                {view.Buttons.map((v, i) => {
                  const change = (val: Partial<typeof v>) =>
                    setScreen({
                      Buttons: view.Buttons.map((a, j) =>
                        j === i ? { ...a, ...val } : a,
                      ),
                    });
                  const swap = (j: number) => {
                    const buttons = view.Buttons.slice();
                    [buttons[i], buttons[j]] = [buttons[j], buttons[i]];
                    setScreen({ Buttons: buttons });
                  };
                  return (
                    <div key={i} className={s.card}>
                      <div className={s.grid}>
                        <label>
                          {t("Кнопка", "Button")}
                          <Input
                            maxLength={44}
                            value={v.Label}
                            onChange={(e) => change({ Label: e.target.value })}
                          />
                        </label>
                        <label>
                          {t("Действие", "Action")}
                          <Select
                            ariaLabel={t("Действие", "Action")}
                            value={v.Action}
                            options={[
                              ...new Set([
                                ...Object.keys(actions),
                                ...Object.keys(config.Screens),
                              ]),
                            ].map((k) => ({
                              value: k,
                              label: t(actions[k] || screenNames[k] || k, labels[k] || k),
                            }))}
                            onChange={(Action) => {
                              const target = fresh(list.defaults).Screens[Action];
                              if (!target || config.Screens[Action]) {
                                change({ Action });
                              } else
                                update({
                                  Screens: {
                                    ...config.Screens,
                                    [screen]: {
                                      ...view,
                                      Buttons: view.Buttons.map((a, j) =>
                                        j === i ? { ...a, Action } : a,
                                      ),
                                    },
                                    [Action]: target,
                                  },
                                });
                            }}
                          />
                        </label>
                      </div>
                      <label>
                        {t(
                          "Значок · эмодзи, ID или «-» для скрытия",
                          "Emoji, custom ID or “-” to hide",
                        )}
                        <Input
                          value={v.Icon || ""}
                          placeholder={
                            config.Icons[v.Action] ||
                            list.icons[v.Action]?.Glyph ||
                            t("По умолчанию", "Default")
                          }
                          onChange={(e) => change({ Icon: e.target.value })}
                        />
                      </label>
                      <label className={s.check}>
                        <input
                          type="checkbox"
                          checked={v.Pair}
                          onChange={(e) => change({ Pair: e.target.checked })}
                        />
                        {t("Рядом с предыдущей", "Pair with previous")}
                      </label>
                      <div className={s.row}>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!i}
                          onClick={() => swap(i - 1)}
                        >
                          {t("Выше", "Up")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={i === view.Buttons.length - 1}
                          onClick={() => swap(i + 1)}
                        >
                          {t("Ниже", "Down")}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setScreen({
                              Buttons: view.Buttons.filter((_, j) => i !== j),
                            })
                          }
                        >
                          {t("Убрать", "Remove")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
                <Button
                  variant="outline"
                  disabled={view.Buttons.length >= 18}
                  onClick={() =>
                    setScreen({
                      Buttons: [
                        ...view.Buttons,
                        {
                          Label: t("Главное меню", "Main menu"),
                          Action: "home",
                          Icon: "",
                          Pair: false,
                        },
                      ],
                    })
                  }
                >
                  {t("Добавить кнопку", "Add button")}
                </Button>
                {["messages", "buttons"].map((group) => {
                  const textIcons = group === "messages";
                  return (
                    <details key={group}>
                      <summary>
                        {textIcons
                          ? t("Эмодзи в сообщениях", "Message emoji")
                          : t("Значки на кнопках", "Button icons")}
                      </summary>
                      <p>
                        {t(
                          "Укажите ID кастомного эмодзи или обычный значок. Пустое поле возвращает исходный значок, минус отключает его.",
                          "Enter a custom emoji ID or an emoji. Leave blank for the default icon or use a minus sign to hide it.",
                        )}
                      </p>
                      {textIcons && (
                        <p>
                          {t(
                            "В «О сервисе» и «Помощи» строки со ⭐️ в начале используют значки из шаблона по порядку. В Telegram оформление зависит от прав бота.",
                            "Lines starting with ⭐️ in About and Help use the template icons in sequence. Telegram appearance depends on bot permissions.",
                          )}
                        </p>
                      )}
                      <div className={s.grid}>
                        {Object.entries(list.icons)
                          .filter(
                            ([k]) =>
                              k !== "servers" &&
                              k.startsWith("msg_") === textIcons,
                          )
                          .sort(([, a], [, b]) =>
                            a.Name.localeCompare(b.Name, "ru"),
                          )
                          .map(([k, v]) => (
                            <label key={k}>
                              {v.Name}
                              <Input
                                value={config.Icons[k] || ""}
                                placeholder={v.Glyph + " " + v.ID}
                                onChange={(e) =>
                                  update({
                                    Icons: {
                                      ...config.Icons,
                                      [k]: e.target.value,
                                    },
                                  })
                                }
                              />
                            </label>
                          ))}
                      </div>
                    </details>
                  );
                })}
              </div>
              <div className={s.card + " " + s.botPreview}>
                <div className={s.spread}>
                  <h2>{t("Предпросмотр", "Preview")}</h2>
                  <small>
                    {dirty || !published
                      ? t("Черновик", "Draft")
                      : t("Опубликованная версия", "Published version")}
                  </small>
                </div>
                <SectionNav
                  className={s.audience}
                  aria-label={t("Предпросмотр для", "Preview audience")}
                >
                  <button aria-pressed={!role} onClick={() => roleView(false)}>
                    {t("Клиент", "Client")}
                  </button>
                  <button aria-pressed={role} onClick={() => roleView(true)}>
                    {t("Партнёр", "Partner")}
                  </button>
                </SectionNav>
                <div className={s.preview + " " + s.chat}>
                  <article>
                    <b>{config.Name}</b>
                    {role
                      ? t(
                          "Кабинет партнёра\nКлиенты · Новые за 30 дней\nДоля · ",
                          "Partner dashboard\nClients · New in 30 days\nShare · ",
                        ) +
                        b.Rate / 100 +
                        t(
                          "%\nНачислено · Ожидает · В резерве\nВыплачено · Баланс",
                          "%\nEarned · Waiting · Reserved\nPaid · Balance",
                        )
                      : (
                          view.Text ||
                          t(
                            "На этом экране пока нет сообщения.",
                            "This screen has no message yet.",
                          )
                        )
                          .replaceAll("{name}", t("Алексей", "Alex"))
                          .replaceAll("{service}", config.Name)
                          .replaceAll("{date}", "18.01.2027")
                          .replaceAll(
                            "{max_devices}",
                            String(config.Cabinet?.MaxDevices || 15),
                          )
                          .replaceAll(
                            "{extra}",
                            config.Cabinet?.ExtraName ||
                              t("Белые списки", "Allowlists"),
                          )}
                    {!role && view.Image?.startsWith("https://") && (
                      <img
                        src={view.Image}
                        alt={t("Баннер", "Banner")}
                        referrerPolicy="no-referrer"
                      />
                    )}
                  </article>
                  {role ? (
                    <>
                      {promoLimit > 0 && (
                        <div className={s.row}>
                          <span>
                            {t("Создать промокод", "Create promo code")}
                          </span>
                        </div>
                      )}
                      <div className={s.row}>
                        <span>{t("Промокоды", "Promo codes")}</span>
                        <span>{t("Выплаты", "Payouts")}</span>
                      </div>
                      <div className={s.row}>
                        <span>{t("Обновить", "Refresh")}</span>
                        <span>{t("Главное меню", "Main menu")}</span>
                      </div>
                    </>
                  ) : (
                    view.Buttons.filter(
                      (b) => !config.Cabinet?.Enabled || b.Action !== "buy",
                    )
                      .reduce<(typeof view.Buttons)[]>((groups, x) => {
                        if (x.Pair && groups.at(-1)?.length === 1)
                          groups.at(-1)!.push(x);
                        else groups.push([x]);
                        return groups;
                      }, [])
                      .map((g, j) => (
                        <div key={j} className={s.row}>
                          {g.map((v, i) => {
                            const icon =
                              v.Icon ||
                              config.Icons[v.Action] ||
                              list.icons[v.Action]?.Glyph ||
                              "";
                            return (
                              <span key={i}>
                                {icon === "-"
                                  ? ""
                                  : /^\d+$/.test(icon)
                                    ? "◈"
                                    : icon}{" "}
                                {v.Label}
                              </span>
                            );
                          })}
                        </div>
                      ))
                  )}
                </div>
                {role && (
                  <div className={s.box}>
                    <b>
                      {promoLimit
                        ? t(
                            "Скидка за счёт партнёра · до ",
                            "Discount paid by the partner · up to ",
                          ) +
                          promoLimit +
                          "%"
                        : t(
                            "Промокоды партнёра отключены",
                            "Partner promo codes disabled",
                          )}
                    </b>
                    <span>
                      {t("Ожидание до вывода · ", "Payout hold · ") +
                        b.Hold +
                        t(" дн.", " days")}
                    </span>
                  </div>
                )}
                {role && (
                  <p>
                    {t(
                      "Укажите Telegram ID партнёра в тарифах. После публикации партнёр сможет открыть /partner в личном чате с ботом, создавать промокоды в ваших пределах и запрашивать вывод. Только вы отмечаете перевод оплаченным.",
                      "Set the partner’s Telegram ID in Plans. After publication the partner can open /partner in a private chat with the bot to create promo codes within your limits and request payouts. Only you can mark a transfer as paid.",
                    )}
                  </p>
                )}
              </div>
            </div>
          )}
          {tab === 6 && (
            <section className={s.card}>
              <div className={s.spread}>
                <h2>{t("Размещение бота", "Bot hosting")}</h2>
                {canNodes && (
                  <a href="/new/nodes" className={s.highlight}>
                    {t("Управление нодами →", "Manage nodes →")}
                  </a>
                )}
              </div>
              <p>
                {t(
                  "Для нового сервера выберите «Только боты». Нода может обслуживать несколько ботов с отдельными настройками, кассами и очередями. Поддерживаются и общие ноды.",
                  "Select “Bots only” when installing a new server. Several bots can share one node with separate settings, payments and queues. Existing shared nodes are supported.",
                )}
              </p>
              {list.nodes?.map((v) => (
                <div
                  key={v.ID}
                  className={s.nodeRow}
                  data-selected={config.Node === v.ID}
                >
                  <div>
                    <h3>
                      {v.Name} ·{" "}
                      {v.Bots
                        ? t("Только боты", "Bots only")
                        : t("Общая нода", "Shared node")}
                    </h3>
                    <StatusLabel tone={v.Ready ? "ok" : "muted"}>
                      {v.Ready
                        ? t("Агент на связи", "Agent online")
                        : t("Агент недоступен", "Agent unavailable")}
                    </StatusLabel>
                    {list.items
                      .filter((x) => (x.LiveNode || x.Draft.Node) === v.ID)
                      .map((x) => (
                        <div key={x.ID}>
                          <strong>{x.Draft.Name}</strong> ·{" "}
                          <State item={x} now={now} />
                          <small> {x.Last ? date(x.Last, locale) : ""}</small>
                        </div>
                      ))}
                  </div>
                  <Button
                    variant={config.Node === v.ID ? "primary" : "outline"}
                    disabled={!v.Ready || config.Node === v.ID}
                    onClick={() => update({ Node: v.ID })}
                  >
                    {config.Node === v.ID
                      ? t("Выбрана", "Selected")
                      : t("Выбрать", "Select")}
                  </Button>
                </div>
              ))}
              {!list.nodes?.length && (
                <p>
                  {t(
                    "В проекте ещё нет управляемых нод.",
                    "This project has no managed nodes yet.",
                  )}
                </p>
              )}
            </section>
          )}
          {tab === 7 && (
            <div className={s.stack}>
              <div className={s.card}>
                <h2>{t("Версии", "Versions")}</h2>
                {!report?.History.length && (
                  <div className={s.box}>
                    {reportRead.loading
                      ? t("Загружаем историю…", "Loading history…")
                      : reportRead.failed
                        ? t("История недоступна.", "History unavailable.")
                        : t(
                            "Записей пока нет. После сохранения здесь появятся версии черновика.",
                            "Draft versions will appear here after you save.",
                          )}
                  </div>
                )}
                {report?.History?.map((h) => (
                  <div key={h.Revision} className={s.timeline}>
                    <span>
                      <b>
                        № {h.Revision} ·{" "}
                        {(
                          {
                            save: t("Черновик", "Draft"),
                            publish: t("Публикация", "Published"),
                            pause: t("Приостановка", "Paused"),
                            restore: t("Восстановление", "Restored"),
                            provision: t("Создание сквада", "Squad created"),
                          } as Record<string, string>
                        )[h.Action] || h.Action}
                      </b>
                      <small>{date(h.At, locale)}</small>
                    </span>
                    <Button
                      disabled={
                        !editable || dirty || h.Revision === item?.Revision
                      }
                      variant="outline"
                      onClick={() => run("restore", { Restore: h.Revision })}
                    >
                      {t("В черновик", "Restore to draft")}
                    </Button>
                  </div>
                ))}
              </div>
              {id && list.canBill && (
                <div className={s.card}>
                  <h2>{t("Управление сервисом", "Service management")}</h2>
                  <small>
                    {t(
                      "Приостановка закрывает вход в кабинет и останавливает новые продажи. Перед удалением проверьте список связанных ресурсов.",
                      "Pausing ends portal sessions and stops new sales. Review linked resources before deleting the franchise.",
                    )}
                  </small>
                  <div className={s.row}>
                    {item?.Running && (
                      <Button
                        variant="outline"
                        disabled={dirty}
                        onClick={() => run("pause")}
                      >
                        {t("Приостановить", "Pause")}
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      disabled={dirty}
                      onClick={() => run("delete-preview")}
                    >
                      {t("Проверить удаление", "Review deletion")}
                    </Button>
                  </div>
                  {preview && (
                    <>
                      <dl className={s.reviewGrid}>
                        {[
                          [t("Клиенты", "Clients"), preview.Clients],
                          [t("Заказы", "Orders"), preview.Orders],
                          [t("Подписки", "Subscriptions"), preview.Access],
                          [t("Активные", "Active"), preview.Active],
                          [t("Файлы", "Files"), preview.Photos],
                          [t("Сквады", "Squads"), preview.Squads],
                          [t("Страницы", "Pages"), preview.Pages],
                        ].map(([label, value]) => (
                          <div key={label}>
                            <dt>{label}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                      <p>
                        {[
                          ...(preview.Resources || []),
                          ...(preview.Hosts || []),
                          ...(preview.DNS || []),
                        ].join(" · ")}
                      </p>
                      <p>
                        {t(
                          "Будут удалены настройки, ключи, история и указанные ресурсы. Операция необратима.",
                          "This permanently removes the settings, keys, history and listed resources.",
                        )}
                      </p>
                      <label>
                        {t("Введите «", "Enter “")}
                        {preview.Name}
                        {t("»", "”")}
                        <Input
                          value={name}
                          onChange={(e) => confirmName(e.target.value)}
                        />
                      </label>
                      <label className={s.check}>
                        <input
                          type="checkbox"
                          checked={disconnect}
                          onChange={(e) => ack(e.target.checked)}
                        />
                        {t(
                          "Подтверждаю отключение подписок",
                          "Confirm subscription disconnection",
                        )}
                      </label>
                      <Button
                        variant="danger"
                        disabled={name !== preview.Name || !disconnect}
                        onClick={() =>
                          run("delete", {
                            Digest: preview.Digest,
                            Name: name,
                            Disconnect: disconnect,
                          })
                        }
                      >
                        {t("Удалить франшизу", "Delete franchise")}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </fieldset>
      </div>
    </PanelEditor>
  );
}
