/**
 * The Alkemio "next" API (the Go server) behind the SDK the rest of this server already
 * uses.
 *
 * Every service, transform and test is written against the operations of the legacy
 * (NestJS) API: `sdk.spaceByHandle(...)`, `sdk.usersByIds(...)`, … and the shapes they
 * return. The Go server has a different API altogether — other roots, other names, other
 * shapes. Rather than rewrite thirty files against it in the same step as the switch-over,
 * this module answers each legacy operation from the new API:
 *
 *   legacy operation (name, variables)  →  typed next-API queries  →  legacy result shape
 *
 * The legacy server itself is no longer supported: nothing is sent to it, and nothing
 * generated from its schema remains. The operations and shapes below ARE the contract:
 * `../sdk.ts` infers the `Sdk` type from this module. The queries are codegen documents
 * (`./documents/*.graphql`, Constitution II); nothing here builds a query string.
 *
 * What does not translate one-to-one is said where it happens. The summary:
 *  - a Space the caller may only see the face of comes back as data, not as a FORBIDDEN
 *    error; the adapter raises the legacy refusal so callers keep degrading the same way;
 *  - roles are one `members` read per Space; the holders arrive WITH their profile, so
 *    `usersByIds` is answered from what was already read;
 *  - an account is not addressable by id: it is remembered from the read that found it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { GraphQLClient } from 'graphql-request';
import { getLogger } from '../../logging/logger.js';
import { getSdk, type Sdk as NextSdk } from './generated/graphql.js';
import type * as Next from './generated/schema.js';

type Json = Record<string, unknown>;

/**
 * The largest `first` each list accepts — a larger one is refused as VALIDATION, not
 * clamped. Measured against the dev deployment (2026-12-11).
 */
const PAGE = { members: 500, spaces: 500, library: 500, actors: 100, activity: 100, posts: 100 } as const;

type Result<T> = { data: T; headers: Headers; status: number };

const ok = <T>(data: T): Result<T> => ({ data, headers: new Headers(), status: 200 });

/**
 * An error shaped like graphql-request's `ClientError`, carrying a legacy error code, so
 * the existing `isForbidden` / `isRefusal` / partial-data handling reads it unchanged.
 */
export function legacyError(code: 'FORBIDDEN' | 'NOT_FOUND', message: string, data: unknown = null): Error {
  return Object.assign(new Error(message), {
    response: { status: 200, data, errors: [{ message, extensions: { code } }] },
  });
}

type GqlError = { message: string; path?: Array<string | number>; extensions?: Record<string, unknown> };

/**
 * Partial responses. A query that answers with data AND errors is thrown by
 * graphql-request, carrying the Go-shaped partial data. The services recover from such
 * errors by reading `err.response.data` in the CONTRACT's shape, so the raw error is no
 * use to them. Instead, while an operation runs, a failed query that still returned data
 * is noted here and its data is used; when the operation has mapped what it got, it
 * throws once, with the mapped data and the original errors (see `adapt`).
 */
interface PartialRun {
  errors: GqlError[];
  /** The first raw error: rethrown when the partial data could not be mapped after all. */
  first?: unknown;
}
const partialRun = new AsyncLocalStorage<PartialRun>();

/** Never continue past a failed mutation: its outcome must reach the caller as it is. */
const isMutation = (operation: string) =>
  /^Next(Create|Add|Set|Update|Delete|Remove)/.test(operation);

/** How many pages any one list may take before the read is declared incomplete. */
const MAX_PAGES = 400;

type Connection<T> = { pageInfo: { hasNextPage: boolean; endCursor?: string | null }; edges: T[] };

/**
 * Read a cursor-paged list to its END. A list that is cut short is never returned as if
 * it were complete: a cursor that does not advance, or more than {@link MAX_PAGES} pages,
 * is an error the caller sees.
 */
async function pageAll<T>(what: string, read: (after: string | null | undefined) => Promise<Connection<T>>): Promise<T[]> {
  const all: T[] = [];
  let after: string | null | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { pageInfo, edges } = await read(after);
    all.push(...edges);
    if (!pageInfo.hasNextPage) return all;
    if (!pageInfo.endCursor || pageInfo.endCursor === after) {
      throw new Error(`${what}: incomplete — the server reports more pages but gave no new cursor`);
    }
    after = pageInfo.endCursor;
  }
  throw new Error(`${what}: incomplete — more than ${MAX_PAGES} pages`);
}

// --- shape helpers --------------------------------------------------------------------

const LEVEL = ['L0', 'L1', 'L2'] as const;
const levelOf = (depth: number | null | undefined) => LEVEL[Math.min(Math.max(depth ?? 0, 0), 2)];

/** `{ city, country, lat, lng, … }` → the legacy location. */
function location(raw: unknown) {
  const l = (raw ?? null) as { city?: unknown; country?: unknown; lat?: unknown; lng?: unknown } | null;
  if (!l || typeof l !== 'object') return undefined;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return {
    country: text(l.country),
    city: text(l.city),
    geoLocation: { latitude: num(l.lat), longitude: num(l.lng) },
  };
}

type Facet = { name: string; value?: unknown };

/**
 * Classification value ids. The Go server gives every Space its OWN ids for the values of
 * a classification (each Space's "Cloud" is a different Choice), while the BFF's contract
 * is that a value id is the same in every Space — the dashboards count on it. So the id
 * served inward is derived from the classification's label and the value's text, and the
 * Go server's own id is remembered per entry for the write (`updateClassification`).
 */
const keyText = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const valueKey = (label: string, value: string) => `cv:${keyText(label)}/${keyText(value)}`;
/** entry id → (value key → the Go server's Choice id). Filled on every read of an entry. */
const choiceIds = new Map<string, Map<string, string>>();
const CHOICE_ENTRIES_MAX = 5000;

/** Map a classification the Go server serves onto the legacy entry. */
function classification(c: Next.NextClassificationFragment) {
  const settings = (c.settings ?? {}) as { selection?: unknown; visible?: unknown; order?: unknown };
  const sorted = [...c.values].sort((a, b) => a.sortOrder - b.sortOrder);
  const real = new Map<string, string>();
  for (const v of sorted) if (!real.has(valueKey(c.label, v.value))) real.set(valueKey(c.label, v.value), v.id);
  choiceIds.delete(c.id);
  choiceIds.set(c.id, real);
  if (choiceIds.size > CHOICE_ENTRIES_MAX) choiceIds.delete(choiceIds.keys().next().value as string);
  const values = [...real.keys()].map((key) => ({
    id: key,
    label: sorted.find((v) => valueKey(c.label, v.value) === key)!.value,
  }));
  const selected = c.selected.map((v) => ({ id: valueKey(c.label, v.value), label: v.value }));
  return {
    id: c.id,
    displayLabel: c.label,
    cardinality: settings.selection === 'many' ? 'MULTI_SELECT' : 'SINGLE_SELECT',
    display: settings.visible !== false,
    sortOrder: typeof settings.order === 'number' ? settings.order : 0,
    values,
    selectedValues: selected,
    selectedValueIDs: selected.map((v) => v.id),
  };
}

const tagset = (name: string, tags: readonly string[] | null | undefined) =>
  tags && tags.length ? [{ name, tags: [...tags], type: 'FREEFORM', allowedValues: [] as string[] }] : [];

export interface AdapterOptions {
  /** `https://alkem.io` — the new API serves paths (`/space`, `/api/files/<id>`), not URLs. */
  serverUrl: string;
}

/** The SDK the services use, over a GraphQL client of the Go server. */
export function createLegacySdkOverNext(client: GraphQLClient, options: AdapterOptions) {
  return adapt(getSdk(client), options);
}

/** As {@link createLegacySdkOverNext}, over an already built next SDK (tests). */
export function adapt(rawNext: NextSdk, options: AdapterOptions) {
  // Queries that fail WITH data hand that data on and note their errors (see PartialRun).
  const next = new Proxy(rawNext, {
    get(target, prop, receiver) {
      const fn = Reflect.get(target, prop, receiver) as unknown;
      if (typeof fn !== 'function' || typeof prop !== 'string' || isMutation(prop)) return fn;
      return async (...args: unknown[]) => {
        try {
          return await (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        } catch (err) {
          const run = partialRun.getStore();
          const response = (err as { response?: { data?: unknown; errors?: GqlError[]; status?: number; headers?: Headers } }).response;
          if (!run || !response || response.data == null) throw err;
          run.errors.push(...(response.errors ?? []));
          run.first ??= err;
          return { data: response.data, headers: response.headers ?? new Headers(), status: response.status ?? 200 };
        }
      };
    },
  }) as NextSdk;

  const base = options.serverUrl.replace(/\/+$/, '');
  const abs = (path: string | null | undefined): string => (path ? (/^https?:/i.test(path) ? path : `${base}${path}`) : '');

  /** A profile image slot → `{ uri }`, the way client-web reads it: `/api/files/<file_id>`. */
  const image = (facets: readonly Facet[] | null | undefined, slot: string, size?: 'small' | 'card' | 'screen') => {
    const value = facets?.find((f) => f.name === slot)?.value as { file_id?: unknown } | null | undefined;
    const id = value && typeof value === 'object' && typeof value.file_id === 'string' ? value.file_id : '';
    return id ? { uri: `${base}/api/files/${encodeURIComponent(id)}${size ? `?size=${size}` : ''}` } : undefined;
  };

  // What this SDK instance has already read (one instance serves one request/load).
  const users = new Map<string, ReturnType<typeof legacyUser>>();
  const accounts = new Map<string, Next.NextAccountFragment>();

  type ActorCore = Next.NextActorCoreFragment;

  function legacyUser(a: ActorCore) {
    const u = a as ActorCore & { handle?: string; skills?: string[]; keywords?: string[] };
    return {
      id: a.id,
      nameID: u.handle ?? '',
      createdDate: undefined as unknown as Date,
      profile: {
        displayName: a.about?.displayName ?? '',
        url: abs(a.url),
        avatar: image(a.about?.visuals, 'avatar', 'small'),
        location: location(a.about?.location),
        tagsets: [...tagset('skills', u.skills), ...tagset('keywords', u.keywords)],
      },
    };
  }

  function legacyOrganization(a: ActorCore) {
    const o = a as ActorCore & { handle?: string; tags?: string[] };
    return {
      id: a.id,
      nameID: o.handle ?? '',
      profile: {
        displayName: a.about?.displayName ?? '',
        url: abs(a.url),
        avatar: image(a.about?.visuals, 'avatar', 'small'),
        location: location(a.about?.location),
        tagsets: tagset('default', o.tags),
      },
    };
  }

  /**
   * The legacy privilege names the callers test for. `READ` = the full node, `READ_ABOUT`
   * = its face (the Go server's READ_META); anything the server returns is kept as well.
   */
  function privileges(can: { privileges: string[]; read: boolean; update?: boolean } | null | undefined): string[] {
    const set = new Set<string>(can?.privileges ?? []);
    if (can?.read) set.add('READ');
    if (can?.update) set.add('UPDATE');
    set.add('READ_ABOUT'); // the node was served at all
    return [...set];
  }

  function legacyAbout(s: Next.NextSpaceCoreFragment) {
    return {
      id: s.id,
      isContentPublic: s.isContentPublic,
      membership: { myPrivileges: privileges(s.can) },
      authorization: { myPrivileges: privileges(s.can) },
      classifications: (s.classifications ?? []).map(classification),
      profile: {
        id: s.id,
        displayName: s.about.displayName ?? '',
        tagline: s.about.tagline ?? '',
        location: location(s.about.location),
        url: abs(s.url),
        avatar: image(s.about.visuals, 'avatar') ?? image(s.about.visuals, 'card', 'card'),
        banner: image(s.about.visuals, 'banner'),
        bannerWide: image(s.about.visuals, 'banner_wide'),
        tagsets: tagset('default', s.tags),
      },
    };
  }

  function legacySpaceCore(s: Next.NextSpaceCoreFragment) {
    return {
      id: s.id,
      nameID: s.handle,
      level: levelOf(s.depth),
      createdDate: s.createdAt as unknown as Date,
      visibility: s.status,
      about: legacyAbout(s),
    };
  }

  /** Every role holder of a Space as the legacy role set, remembering the user profiles. */
  async function community(spaceId: string) {
    const roleSet = {
      memberUsers: [] as Array<{ id: string }>,
      memberOrganizations: [] as Array<ReturnType<typeof legacyOrganization>>,
      leadOrganizations: [] as Array<ReturnType<typeof legacyOrganization>>,
      leadUsers: [] as Array<{ id: string }>,
      adminUsers: [] as Array<{ id: string }>,
    };
    const holders = await pageAll(`Role holders of Space ${spaceId}`, async (after) =>
      (await next.NextMembers({ resource: spaceId, first: PAGE.members, after })).data.members,
    );
    for (const { node } of holders) {
      const actor = node.actor;
      const has = (role: string) => node.roles.includes(role);
      if (actor.actorType === 'user') {
        users.set(actor.id, legacyUser(actor));
        if (has('member')) roleSet.memberUsers.push({ id: actor.id });
        if (has('lead')) roleSet.leadUsers.push({ id: actor.id });
        if (has('admin')) roleSet.adminUsers.push({ id: actor.id });
      } else if (actor.actorType === 'organization') {
        const org = legacyOrganization(actor);
        if (has('member')) roleSet.memberOrganizations.push(org);
        if (has('lead')) roleSet.leadOrganizations.push(org);
      }
    }
    return { id: spaceId, roleSet };
  }

  type Resolved<T> = { state: string; node?: T | null };

  /** The Space a resolve found, or the legacy refusal for what it did not. */
  function spaceOf<T extends { entityType: string }>(r: Resolved<T>, what: string, empty: unknown): T | null {
    if (r.state === 'FORBIDDEN') throw legacyError('FORBIDDEN', `${what}: not readable`, empty);
    if (r.state !== 'OK' || !r.node || r.node.entityType !== 'space') return null;
    return r.node;
  }

  /**
   * A Space's direct subspaces, read through `spaces(filter: { parent })`. The `subspaces`
   * FIELD on Space is always an empty list on the Go server (verified 2026-12-13).
   */
  async function subspacesOf(parentId: string): Promise<Next.NextSpaceCoreFragment[]> {
    const edges = await pageAll(`Subspaces of Space ${parentId}`, async (after) =>
      (await next.NextSubspaces({ parent: parentId, first: PAGE.spaces, after })).data.spaces,
    );
    return edges.map((e) => e.node);
  }

  async function fullSpace(s: Next.NextSpaceTreeFragment) {
    const [members, subspaces] = await Promise.all([community(s.id), subspacesOf(s.id)]);
    return {
      ...legacySpaceCore(s),
      community: members,
      subspaces: subspaces.map(legacySpaceCore),
      account: { host: s.host ? { id: s.host.id } : undefined },
    };
  }

  const spaceUrl = (...handles: string[]) =>
    '/' + handles.map((h, i) => (i === 0 ? h : `${i === 1 ? 'challenges' : 'opportunities'}/${h}`)).join('/');

  async function resolveId(url: string, entityType: string): Promise<string | null> {
    const { data } = await next.NextResolveId({ url });
    if (data.resolve.state === 'FORBIDDEN') throw legacyError('FORBIDDEN', `${url}: not readable`);
    const node = data.resolve.node;
    return data.resolve.state === 'OK' && node?.entityType === entityType ? node.id : null;
  }

  // --- access gate ------------------------------------------------------------------

  async function gate(path: string[]) {
    const { data } = await next.NextSpaceGate({ url: spaceUrl(...path) });
    const node = spaceOf(data.resolve, `Space ${path.join('/')}`, null) as
      | (Json & { id: string; url?: string | null; about?: { displayName?: string | null }; membership?: { roles: string[] } | null })
      | null;
    if (!node) return null;
    return {
      id: node.id,
      community: { roleSet: { myRoles: (node.membership?.roles ?? []).map((r) => r.toUpperCase()) } },
      about: { profile: { displayName: node.about?.displayName ?? '', url: abs(node.url) } },
    };
  }
  // --- activity ---------------------------------------------------------------------

  const ACTIVITY_TYPE: Record<string, string> = {
    'calendar-event-created': 'CALENDAR_EVENT_CREATED',
    'callout-link-added': 'CALLOUT_LINK_CREATED',
    'callout-published': 'CALLOUT_PUBLISHED',
    'discussion-comment': 'DISCUSSION_COMMENT',
    'member-joined': 'MEMBER_JOINED',
    'memo-created': 'CALLOUT_MEMO_CREATED',
    'post-comment': 'CALLOUT_POST_COMMENT',
    'post-created': 'CALLOUT_POST_CREATED',
    'subspace-created': 'SUBSPACE_CREATED',
    'update-sent': 'UPDATE_SENT',
    'whiteboard-content-modified': 'CALLOUT_WHITEBOARD_CONTENT_MODIFIED',
    'whiteboard-created': 'CALLOUT_WHITEBOARD_CREATED',
  };
  const NEXT_TYPE = Object.fromEntries(Object.entries(ACTIVITY_TYPE).map(([k, v]) => [v, k]));

  interface ActivityEntry {
    id: string;
    type: string;
    createdDate: Date;
    triggeredBy: { id: string };
    space?: { id: string };
    actor?: { id: string };
    actorType?: string;
  }

  async function pageSpaceActivity(space: string, types: string[] | undefined, limit: number) {
    const out: ActivityEntry[] = [];
    let after: string | null | undefined;
    // A page can be empty and still have a successor (entries the viewer may not see are
    // left out after paging), so the bound is on the entries SEEN, not on pages. The
    // request budget only stops a feed that is almost entirely hidden; it is reported.
    const budget = Math.ceil(limit / PAGE.activity) * 3 + 10;
    let more = false;
    for (let page = 0; page < budget && out.length < limit; page++) {
      const { data } = await next.NextSpaceActivity({ space, types, first: PAGE.activity, after });
      for (const { node } of data.spaceActivity.edges) {
        const type = ACTIVITY_TYPE[node.type] ?? node.type.toUpperCase().replace(/-/g, '_');
        // An actor the viewer may not see is served as null; the payload still names it.
        const refs = (node.payload as { refs?: { actors?: unknown[] } } | null)?.refs?.actors;
        const actorId = node.actor?.id ?? (typeof refs?.[0] === 'string' ? (refs[0] as string) : '');
        out.push({
          id: node.id,
          type,
          createdDate: node.createdAt as unknown as Date,
          triggeredBy: { id: actorId },
          space: node.space ? { id: node.space.id } : undefined,
          ...(type === 'MEMBER_JOINED'
            ? { actor: { id: actorId }, actorType: (node.actor?.actorType ?? 'user').toUpperCase() }
            : {}),
        });
      }
      const { hasNextPage, endCursor } = data.spaceActivity.pageInfo;
      more = hasNextPage && !!endCursor && endCursor !== after;
      if (!more) break;
      after = endCursor;
    }
    if (more && out.length < limit) {
      getLogger().warn(
        `Activity of Space ${space}: stopped after ${budget} pages with ${out.length} of at most ${limit} entries — older activity is not counted`,
        { context: 'Activity' },
      );
    }
    return out.slice(0, limit);
  }

  // --- hubs -------------------------------------------------------------------------

  interface Hub {
    id: string;
    nameID: string;
    /** The legacy address of a hub; older configuration may still name it. */
    subdomain?: string;
    profile: { displayName: string };
    spaceListFilter?: Array<{ id: string; nameID: string; visibility: string; about: { profile: { displayName: string } } }> | null;
  }

  function legacyHub(h: Next.NextHubFragment): Hub {
    const handle = (h.url ?? '').split('/').filter(Boolean).pop() ?? '';
    return {
      id: h.id,
      nameID: handle || h.subdomain || '',
      subdomain: h.subdomain || undefined,
      profile: { displayName: h.about.displayName ?? '' },
      spaceListFilter: [...(h.curated ?? [])]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        // A curated Space the caller may not see can come back as null in a partial answer.
        .map((c) => c?.node as (Json & { id: string; entityType: string; handle?: string; status?: string; about?: { displayName?: string | null } }) | null | undefined)
        .filter((n): n is NonNullable<typeof n> => n?.entityType === 'space')
        .map((n) => ({
          id: n.id,
          nameID: n.handle ?? '',
          visibility: n.status ?? 'ACTIVE',
          about: { profile: { displayName: n.about?.displayName ?? '' } },
        })),
    };
  }

  async function allHubs() {
    const edges = await pageAll('Innovation hubs', async (after) =>
      (await next.NextHubs({ first: PAGE.library, after })).data.library,
    );
    return edges
      .map((e) => e.node)
      .filter((node) => node.entityType === 'innovation_hub')
      .map((node) => legacyHub(node as unknown as Next.NextHubFragment));
  }

  // --- registration -----------------------------------------------------------------

  type Host = { id: string; url?: string | null; about?: { displayName?: string | null } | null; account?: Next.NextAccountFragment | null };

  /**
   * The legacy account: the caller's rights on it as privilege names. `canCreate` for a
   * Space says both whether it is allowed and, if not, whether rights or capacity is
   * what is missing — so the two legacy checks are answered from the one field.
   */
  function legacyAccount(host: Host | null | undefined) {
    const account = host?.account;
    if (!host || !account) return null;
    accounts.set(account.id, account);
    const can = spaceCreation(account);
    const myPrivileges: string[] = [];
    if (can.allowed || can.reason === 'ENTITLEMENT') myPrivileges.push('CREATE_SPACE');
    // Allowed although the account is full: the caller may exceed capacity (the Go
    // server's ACCOUNT_LICENSE_MANAGE) — the legacy "platform admin" override.
    if (can.allowed && can.full) myPrivileges.push('PLATFORM_ADMIN');
    return {
      id: account.id,
      authorization: { myPrivileges },
      host: { id: host.id, profile: { displayName: host.about?.displayName ?? '', url: abs(host.url) } },
    };
  }

  function spaceCreation(account: Next.NextAccountFragment) {
    const can = account.canCreate.find((c) => c.kind === 'space');
    const free = (account.entitlements ?? []).find((e) => e.name === 'account-space-free');
    const full = free?.limit != null && free.usage != null && free.usage >= free.limit;
    return { allowed: can?.allowed ?? false, reason: can?.reason ?? null, free, full };
  }

  async function legacyPack(pack: { id: string; url?: string | null; about: { displayName?: string | null } }) {
    const { data } = await next.NextClassificationTemplates({ scope: pack.id });
    return {
      id: pack.id,
      profile: { displayName: pack.about.displayName ?? '', url: abs(pack.url) },
      templatesSet: {
        classificationTemplates: data.templates.map((t) => ({ id: t.id, profile: { displayName: t.about.displayName ?? '' } })),
      },
    };
  }

  /** A lead as served; the profile is absent when the viewer may not read it. */
  interface Lead {
    id: string;
    profile?: { displayName: string; url: string; avatar?: { uri: string } } | null;
  }
  interface LeadsSpace {
    id: string;
    about: {
      profile: { displayName: string; url: string };
      membership: { leadUsers: Lead[]; leadOrganizations: Lead[] };
    };
  }

  // --- the operations --------------------------------------------------------

  const sdk = {
    // Spaces
    async spaceByHandle({ nameId }: { nameId: string }) {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextSpaceByUrl({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as Next.NextSpaceTreeFragment | null;
      if (!node) return ok(empty);
      // Face only: the legacy API refused the whole Space here. Keep that, so the caller
      // falls back to the about-only read and marks the Space restricted.
      if (!node.can.read) throw legacyError('FORBIDDEN', `Space ${nameId}: read-about only`, empty);
      return ok({ lookupByName: { space: await fullSpace(node) } });
    },
    async spaceFaceByHandle({ nameId }: { nameId: string }) {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextSpaceByUrl({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as Next.NextSpaceTreeFragment | null;
      return ok({ lookupByName: { space: node ? legacySpaceCore(node) : null } });
    },
    async spaceById({ spaceId }: { spaceId: string }) {
      const { data } = await next.NextSpaceById({ id: spaceId });
      const node = data.node?.entityType === 'space' ? (data.node as unknown as Next.NextSpaceTreeFragment) : null;
      return ok({ lookup: { space: node ? await fullSpace(node) : null } });
    },
    async spaceLeads({ nameId }: { nameId: string }): Promise<Result<{ lookupByName: { space: LeadsSpace | null } }>> {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextSpaceLeads({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as
        | (Json & { id: string; url?: string | null; about?: { displayName?: string | null }; leads?: Array<{ id: string; actorType: string; url?: string | null; about?: { displayName?: string | null; visuals?: Facet[] } | null }> | null })
        | null;
      if (!node) return ok(empty);
      const lead = (l: NonNullable<typeof node.leads>[number]): Lead => ({
        id: l.id,
        profile: { displayName: l.about?.displayName ?? '', url: abs(l.url), avatar: image(l.about?.visuals, 'avatar', 'small') },
      });
      const leads = node.leads ?? [];
      return ok({
        lookupByName: {
          space: {
            id: node.id,
            about: {
              profile: { displayName: node.about?.displayName ?? '', url: abs(node.url) },
              membership: {
                leadUsers: leads.filter((l) => l.actorType === 'user').map(lead),
                leadOrganizations: leads.filter((l) => l.actorType === 'organization').map(lead),
              },
            },
          },
        },
      });
    },

    // The admin area's Space reads
    async adminSpaceByHandle({ nameId }: { nameId: string }) {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextSpaceByUrl({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as Next.NextSpaceTreeFragment | null;
      return ok({ lookupByName: { space: node ? legacySpaceCore(node) : null } });
    },
    async adminSpaceById({ id }: { id: string }) {
      const { data } = await next.NextSpaceById({ id });
      const node = data.node?.entityType === 'space' ? (data.node as unknown as Next.NextSpaceTreeFragment) : null;
      return ok({ lookup: { space: node ? legacySpaceCore(node) : null } });
    },
    async searchSpaces({ terms }: { terms: string | string[] }) {
      const { data } = await next.NextSearchSpaces({ terms: Array.isArray(terms) ? terms : [terms] });
      const results = data.search
        .flatMap((bucket) => bucket.hits)
        .map((hit) => hit.node as (Json & { id: string; entityType: string; handle?: string; url?: string | null; depth?: number; about?: { displayName?: string | null } }) | null)
        .filter((n): n is NonNullable<typeof n> => !!n && n.entityType === 'space')
        .map((n) => ({
          type: 'SPACE',
          space: {
            id: n.id,
            nameID: n.handle ?? '',
            level: levelOf(n.depth),
            about: { profile: { displayName: n.about?.displayName ?? '', url: abs(n.url) } },
          },
        }));
      return ok({ search: { spaceResults: { results } } });
    },
    async updateClassification({ entryId, selectedValueIDs }: { entryId: string; selectedValueIDs: string | string[] }) {
      const keys = Array.isArray(selectedValueIDs) ? selectedValueIDs : [selectedValueIDs];
      // The services hold value KEYS (see `valueKey`); the Go server wants this entry's own
      // Choice ids, known from the last read of the entry.
      const real = choiceIds.get(entryId);
      const selected = keys.map((key) => {
        const id = real?.get(key);
        if (!id) throw new Error(`updateClassification: value "${key}" is not known for entry ${entryId}; read the Space first`);
        return id;
      });
      const { data } = await next.NextUpdateClassification({ id: entryId, selected });
      const entry = (data.updateClassification.classifications ?? []).find((c) => c.id === entryId);
      return ok({
        updateClassificationEntrySelection: {
          id: entryId,
          selectedValueIDs: entry ? entry.selected.map((v) => valueKey(entry.label, v.value)) : keys,
        },
      });
    },

    // The caller's roles in a Space, addressed by its path of handles (access gate).
    spaceMembership: async ({ path }: { path: string[] }) => ok({ space: await gate(path) }),

    // The viewer
    async viewer() {
      const { data } = await next.NextViewer();
      const actor = data.viewer.actor as
        | (Json & { id: string; url?: string | null; handle?: string; email?: string | null; about?: { displayName?: string | null; location?: unknown; visuals?: Facet[] } | null })
        | null;
      return ok({
        me: {
          user: actor
            ? {
                id: actor.id,
                nameID: actor.handle ?? '',
                email: actor.email ?? '',
                profile: {
                  displayName: actor.about?.displayName ?? '',
                  url: abs(actor.url),
                  avatar: image(actor.about?.visuals, 'avatar', 'small'),
                  location: location(actor.about?.location),
                },
              }
            : undefined,
        },
      });
    },
    async mySpaces(variables?: { limit?: number | null }) {
      const me = (await sdk.viewer()).data.me.user;
      const spaces = await listMySpaces(variables?.limit ?? 200);
      return ok({
        me: {
          user: me ? { id: me.id } : undefined,
          spaceMembershipsHierarchical: spaces.map((s) => ({
            space: {
              id: s.id,
              nameID: s.handle,
              visibility: s.status,
              about: { isContentPublic: s.isContentPublic, profile: { displayName: s.about.displayName ?? '' } },
              community: {
                roleSet: { leadUsers: (s.leads ?? []).filter((l) => l.actorType === 'user').map((l) => ({ id: l.id })) },
              },
            },
          })),
        },
      });
    },
    async mySpacesWithMembers(variables?: { limit?: number | null }) {
      const me = (await sdk.viewer()).data.me.user;
      const spaces = await listMySpaces(variables?.limit ?? 200);
      const full = [];
      for (const s of spaces) if (s.can.read) full.push({ space: await fullSpace(s) });
      return ok({ me: { user: me, spaceMembershipsHierarchical: full } });
    },

    // Actors
    async usersByIds({ ids }: { ids: string | string[] }) {
      const wanted = Array.isArray(ids) ? ids : [ids];
      const missing = wanted.filter((id) => !users.has(id));
      // Role holders were read with their profile. Anything else is looked up in the
      // directory, which an ordinary member may not be allowed to read: then it is absent.
      for (let i = 0; i < missing.length; i += PAGE.actors) {
        try {
          const { data } = await next.NextActorsByIds({ ids: missing.slice(i, i + PAGE.actors), first: PAGE.actors });
          for (const { node } of data.actors.edges) if (node.actorType === 'user') users.set(node.id, legacyUser(node));
        } catch {
          break;
        }
      }
      return ok({ users: wanted.map((id) => users.get(id)).filter((u): u is NonNullable<typeof u> => !!u) });
    },
    async organizationById({ id }: { id: string }) {
      const { data } = await next.NextOrganization({ id });
      const o = (data.node?.entityType === 'organization' ? data.node : null) as
        | (Json & {
            id: string; handle?: string; url?: string | null; website?: string | null; contactEmail?: string | null; tags?: string[];
            about?: { displayName?: string | null; tagline?: string | null; description?: string | null; location?: unknown; visuals?: Facet[] };
            links?: Array<{ role: string; uri: string; title?: string | null; description?: string | null }>;
            owners?: Array<{ id: string; about?: { displayName?: string | null } | null }> | null;
            associates?: Array<{ id: string }> | null;
          })
        | null;
      if (!o) return ok({ lookup: { organization: null } });
      return ok({
        lookup: {
          organization: {
            id: o.id,
            nameID: o.handle ?? '',
            website: o.website ?? undefined,
            contactEmail: o.contactEmail ?? undefined,
            profile: {
              displayName: o.about?.displayName ?? '',
              description: o.about?.description ?? undefined,
              tagline: o.about?.tagline ?? undefined,
              avatar: image(o.about?.visuals, 'avatar', 'small'),
              location: location(o.about?.location),
              url: abs(o.url),
              references: (o.links ?? []).map((l) => ({ name: l.title || l.role, uri: l.uri, description: l.description ?? undefined })),
              tagsets: tagset('default', o.tags),
            },
            roleSet: {
              owners: (o.owners ?? []).map((u) => ({ id: u.id, profile: { displayName: u.about?.displayName ?? '' } })),
              associates: (o.associates ?? []).map((u) => ({ id: u.id })),
            },
          },
        },
      });
    },
    organizationIdByHandle: async ({ nameId }: { nameId: string }) =>
      ok({ lookupByName: { organization: await resolveId(`/organization/${nameId}`, 'organization') } }),
    async organizations({ first, after, filter }: { first: number; after?: string | null; filter?: { nameID?: string | null } | null }) {
      const { data } = await next.NextOrganizations({ first: Math.min(first, PAGE.actors), after, terms: filter?.nameID ?? undefined });
      return ok({
        organizationsPaginated: {
          total: data.actors.totalCount ?? data.actors.edges.length,
          pageInfo: { endCursor: data.actors.pageInfo.endCursor ?? undefined, hasNextPage: data.actors.pageInfo.hasNextPage },
          organization: data.actors.edges.map(({ node }) => ({
            id: node.id,
            nameID: (node as { handle?: string }).handle ?? '',
            profile: { displayName: node.about?.displayName ?? '', location: location(node.about?.location) },
          })),
        },
      });
    },

    // Activity
    async spaceActivity({ args }: { args?: { spaceIds?: string[] | null; limit?: number | null; types?: string[] | null } | null }) {
      const types = args?.types?.map((t) => NEXT_TYPE[t]).filter((t): t is string => !!t);
      const limit = args?.limit ?? 5000;
      const spaceIds = args?.spaceIds ?? [];
      const settled = await Promise.allSettled(spaceIds.map((id) => pageSpaceActivity(id, types?.length ? types : undefined, limit)));
      const activityFeedGrouped: ActivityEntry[] = [];
      // A Space whose feed could not be read in full is NAMED, never served as a shorter
      // feed: the caller caches a Space's entries as complete.
      const failedSpaceIds: string[] = [];
      let firstError: unknown;
      settled.forEach((result, i) => {
        if (result.status === 'fulfilled') activityFeedGrouped.push(...result.value);
        else {
          failedSpaceIds.push(spaceIds[i]);
          firstError ??= result.reason;
        }
      });
      if (failedSpaceIds.length > 0 && failedSpaceIds.length === spaceIds.length) throw firstError;
      return ok({ activityFeedGrouped, failedSpaceIds });
    },

    // Innovation hubs
    hubs: async () => ok({ platform: { library: { innovationHubs: await allHubs() } } }),
    async hubById({ id }: { id: string }) {
      const { data } = await next.NextHubById({ id });
      const hub = data.node?.entityType === 'innovation_hub' ? legacyHub(data.node as unknown as Next.NextHubFragment) : null;
      return ok({ lookup: { innovationHub: hub } });
    },
    async hubIdByHandle({ nameId }: { nameId: string }) {
      const direct = await resolveId(`/hub/${nameId}`, 'innovation_hub').catch(() => null);
      // A hub is addressed by its handle; older configuration may name its subdomain.
      const id = direct ?? (await allHubs()).find((h) => h.nameID === nameId || h.subdomain === nameId)?.id ?? null;
      return ok({ lookupByName: { innovationHub: id } });
    },

    // GemeenteDelers
    async spacePostsAndSubspaces({ nameId }: { nameId: string }) {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextGdSpace({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as
        | (Json & { id: string; handle: string; can: { read: boolean } })
        | null;
      if (!node) return ok(empty);
      // Face only: the posts cannot be listed, and "no posts" would read as "the migration
      // is complete". The contract is that an unreadable Space yields no layer at all.
      if (!node.can.read) return ok(empty);
      const subspaces = await subspacesOf(node.id);
      // LEGACY-GD-POSTS: the legacy callouts are the Space's own posts here.
      const posts = await pageAll(`Posts of Space ${nameId}`, async (after) =>
        (await next.NextSpacePosts({ space: node.id, first: PAGE.posts, after })).data.spacePosts,
      );
      const callouts = posts.map(({ node: post }) => ({
        id: post.id,
        nameID: post.handle,
        framing: {
          profile: {
            displayName: post.about.displayName ?? '',
            description: post.about.description ?? undefined,
            tagsets: [{ name: 'default', tags: post.tags }],
          },
        },
      }));
      return ok({
        lookupByName: {
          space: {
            id: node.id,
            nameID: node.handle,
            collaboration: { calloutsSet: { callouts } },
            subspaces: subspaces.map((s) => ({
              id: s.id,
              nameID: s.handle,
              about: {
                profile: {
                  displayName: s.about.displayName ?? '',
                  description: s.about.description ?? undefined,
                  url: abs(s.url),
                  tagsets: [{ name: 'default', tags: s.tags }],
                },
                classifications: (s.classifications ?? []).map(classification),
              },
            })),
          },
        },
      });
    },

    // Registration
    async spaceHostAccount({ nameId }: { nameId: string }) {
      const empty = { lookupByName: { space: null } };
      const { data } = await next.NextSpaceHost({ url: spaceUrl(nameId) });
      const node = spaceOf(data.resolve, `Space ${nameId}`, empty) as (Json & { id: string; host?: Host | null }) | null;
      return ok({ lookupByName: { space: node ? { id: node.id, account: legacyAccount(node.host) } : null } });
    },
    async viewerAccount() {
      const { data } = await next.NextViewerAccount();
      const me = data.viewer.actor as unknown as Host | null;
      return ok({ me: { user: me ? { id: me.id, account: legacyAccount(me) } : null } });
    },
    async organizationAccount({ id }: { id: string }) {
      const { data } = await next.NextActorAccount({ id });
      const org = data.node?.entityType === 'organization' ? (data.node as unknown as Host) : null;
      return ok({ lookup: { organization: org ? { id: org.id, account: legacyAccount(org) } : null } });
    },
    async accountEntitlements({ accountId }: { accountId: string }) {
      const account = accounts.get(accountId);
      if (!account) return ok({ lookup: { account: null } });
      const can = spaceCreation(account);
      // The one entitlement the legacy check reads. Available = there is room; a caller
      // who may exceed a full account is reported through the privilege instead.
      const entitlements = can.free
        ? [
            {
              type: 'ACCOUNT_SPACE_FREE',
              dataType: can.free.limit == null ? 'FLAG' : 'LIMIT',
              enabled: true,
              isAvailable: can.free.limit == null ? can.allowed : !can.full,
              limit: can.free.limit ?? 0,
              usage: can.free.usage ?? 0,
            },
          ]
        : !can.allowed && can.reason === 'ENTITLEMENT'
          ? // No free-space entry is served, yet the Go server refuses creation for lack of
            // entitlement: say so, or the preflight reads "unknown" and lets it through.
            [{ type: 'ACCOUNT_SPACE_FREE', dataType: 'FLAG', enabled: true, isAvailable: false, limit: 0, usage: 0 }]
          : [];
      return ok({ lookup: { account: { id: account.id, license: { entitlements } } } });
    },
    packIdByHandle: async ({ nameId }: { nameId: string }) =>
      ok({ lookupByName: { innovationPack: await resolveId(`/innovation-packs/${nameId}`, 'innovation_pack') } }),
    async packById({ id }: { id: string }) {
      const { data } = await next.NextPackById({ id });
      const pack = data.node?.entityType === 'innovation_pack' ? (data.node as unknown as { id: string; url?: string | null; about: { displayName?: string | null } }) : null;
      return ok({ lookup: { innovationPack: pack ? await legacyPack(pack) : null } });
    },
    async accountPacks({ accountId }: { accountId: string }) {
      const account = accounts.get(accountId);
      if (!account) return ok({ lookup: { account: null } });
      const innovationPacks = [];
      for (const pack of account.hosted.packs) innovationPacks.push(await legacyPack(pack));
      return ok({ lookup: { account: { id: account.id, innovationPacks } } });
    },
    async createSpace({ spaceData }: { spaceData: { accountID: string; about: { profileData: { displayName: string; tagline?: string | null; description?: string | null; tags?: string[] | null } }; collaborationData?: { addTutorialCallouts?: boolean; calloutsSetData?: unknown } } }) {
      const p = spaceData.about.profileData;
      // The blueprint envelope: one root node of type `space` carrying the profile; tags
      // are labels on it. The Space itself is copied from the platform's default template.
      const blueprint = {
        v: 1,
        root: 's',
        nodes: [
          {
            key: 's',
            parent: null,
            type: 'space',
            profile: {
              display_name: p.displayName,
              ...(p.tagline ? { tagline: p.tagline } : {}),
              ...(p.description ? { description: p.description } : {}),
            },
          },
        ],
        ...(p.tags?.length
          ? { labels: p.tags.map((tag) => ({ owner: 's', type: 'core.tags', name: 'default', value_text: tag })) }
          : {}),
      };
      const { data } = await next.NextCreateSpace({
        input: { account: spaceData.accountID, blueprint, tutorials: spaceData.collaborationData?.addTutorialCallouts ?? false },
      });
      const node = data.createSpace.node as Json & { id: string; handle?: string; url?: string | null; status?: string; about?: { displayName?: string | null } };
      return ok({
        createSpace: {
          id: node.id,
          nameID: node.handle ?? '',
          visibility: node.status ?? 'ACTIVE',
          about: { profile: { displayName: node.about?.displayName ?? p.displayName, url: abs(node.url) } },
        },
      });
    },
    async addClassification({ spaceId, templateId, displayLabel }: { spaceId: string; templateId: string; displayLabel?: string | null }) {
      const { data } = await next.NextAddClassification({ space: spaceId, template: templateId, label: displayLabel });
      const node = data.addClassification.node as { id: string; label?: string };
      return ok({ addClassificationEntryFromTemplate: { id: node.id, displayLabel: node.label ?? displayLabel ?? '' } });
    },
    async deactivateSpace({ spaceId }: { spaceId: string }) {
      const { data } = await next.NextSetSpaceStatus({ id: spaceId, event: 'deactivate' });
      return ok({ adminUpdateSpaceVisibility: { id: data.setSpaceStatus.id, visibility: data.setSpaceStatus.status } });
    },
  };

  async function listMySpaces(limit: number) {
    const spaces: Array<Next.NextMySpacesQuery['spaces']['edges'][number]['node']> = [];
    let after: string | null | undefined;
    while (spaces.length < limit) {
      const { data } = await next.NextMySpaces({ first: Math.min(PAGE.spaces, limit - spaces.length), after });
      spaces.push(...data.spaces.edges.map((e) => e.node));
      const { hasNextPage, endCursor } = data.spaces.pageInfo;
      if (!hasNextPage || data.spaces.edges.length === 0 || !endCursor || endCursor === after) break;
      after = endCursor;
    }
    return spaces;
  }

  // Every operation runs with its own note of partial answers. When there were any, the
  // operation throws ONCE: the mapped data it produced, plus the server's own errors —
  // the shape the services' partial-error recovery reads. Had the partial data not been
  // mappable (an operation needs something that came back null), the first raw error is
  // thrown instead, exactly as before.
  const guarded = Object.fromEntries(
    Object.entries(sdk).map(([name, operation]) => [
      name,
      (...args: unknown[]) => {
        const run: PartialRun = { errors: [] };
        return partialRun.run(run, async () => {
          let result: Result<unknown>;
          try {
            result = await (operation as (...a: unknown[]) => Promise<Result<unknown>>)(...args);
          } catch (err) {
            if (run.first && !(err as { response?: unknown }).response) throw run.first;
            throw err;
          }
          if (run.errors.length === 0) return result;
          throw Object.assign(new Error(run.errors[0]?.message ?? `${name}: partial response`), {
            response: { status: 200, data: result.data, errors: run.errors },
          });
        });
      },
    ]),
  ) as typeof sdk;

  return guarded;
}
