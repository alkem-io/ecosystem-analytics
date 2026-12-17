import type { AuthContext } from '../auth/middleware.js';
import { createAlkemioSdk, isAlkemioAuthError } from '../graphql/client.js';
import type { Sdk } from '../graphql/sdk.js';
import { loadConfig } from '../config.js';
import { getLogger } from '../logging/logger.js';
import {
  getIncludedSpaces,
  getState,
  saveIncludedSpaces,
  setSpaceId,
  type Actor,
} from '../settings/store.js';
import type {
  RegistrationCheck,
  RegistrationInput,
  RegistrationPreflight,
  RegistrationResult,
} from '../types/admin.js';
import { vngDesignations } from './included-spaces-service.js';
import { isForbidden, rememberName } from './space-lookup.js';
import { AdminRequestError } from './space-search-service.js';

/**
 * "Register an initiative": a Monitor Manager creates a new Space on Alkemio from the
 * admin area. Everything runs with the MANAGER's own token (Constitution IV) — Alkemio
 * decides whether they may, this module only asks first so the manager is told before
 * filling in a form, and reports afterwards exactly which step did or did not happen.
 *
 * The steps, in order: create the Space on the host account → add each expected
 * classification from its template → set the Space INACTIVE → add it to the monitor's
 * Spaces (hidden from viewers). Only the first can fail the registration; the Space
 * exists from then on, so every later refusal is REPORTED, never thrown.
 */

export type RegistrationSdk = Pick<
  Sdk,
  | 'spaceHostAccount'
  | 'viewerAccount'
  | 'organizationIdByHandle'
  | 'organizationAccount'
  | 'accountEntitlements'
  | 'packIdByHandle'
  | 'packById'
  | 'accountPacks'
  | 'createSpace'
  | 'addClassification'
  | 'deactivateSpace'
>;

const sdkFor = (auth: AuthContext): Promise<RegistrationSdk> => createAlkemioSdk(auth);

interface RawAccount {
  id: string;
  authorization?: { myPrivileges?: string[] | null } | null;
  host?: { id: string; profile?: { displayName?: string | null; url?: string | null } | null } | null;
}
interface RawPack {
  id: string;
  profile?: { displayName?: string | null; url?: string | null } | null;
  templatesSet?: {
    classificationTemplates?: Array<{ id: string; profile?: { displayName?: string | null } | null }> | null;
  } | null;
}

/** An Alkemio refusal is an answer here; a dead session is not. */
export async function soft<T>(run: () => Promise<T>): Promise<{ value?: T; refused: boolean; failed: boolean }> {
  try {
    return { value: await run(), refused: false, failed: false };
  } catch (err) {
    if (isAlkemioAuthError(err) && !isForbidden(err)) throw err;
    return { refused: isForbidden(err), failed: true };
  }
}

const norm = (label: string) => label.trim().toLowerCase().replace(/\s+/g, ' ');

/** The displayLabels a new initiative must carry: the configured list, else the designated ones. */
export function expectedClassifications(): string[] {
  const configured = loadConfig().dashboards.vng.registration.classifications;
  const labels = configured.length ? configured : vngDesignations().map((d) => d.label);
  const seen = new Set<string>();
  return labels.filter((l) => l.trim() !== '' && !seen.has(norm(l)) && seen.add(norm(l)));
}

interface Host {
  account: RawAccount;
  source: 'configured' | 'included-space';
}

/** The host account: the manager's own when so configured, the configured organisation's, else that of a Space already in the monitor. */
async function resolveHost(
  sdk: RegistrationSdk,
): Promise<{ host: Host | null; problem: RegistrationPreflight['hostProblem'] }> {
  const { hostOwnAccount, hostOrganizationNameId: orgNameId } = loadConfig().dashboards.vng.registration;
  if (hostOwnAccount) {
    const me = await soft(async () => (await sdk.viewerAccount()).data.me.user);
    const account = me.value?.account as RawAccount | null | undefined;
    // Never fall back to another account: the manager asked for their own.
    if (!account) return { host: null, problem: me.failed && !me.refused ? 'NOT_FOUND' : 'NOT_READABLE' };
    return { host: { account, source: 'configured' }, problem: null };
  }
  if (orgNameId) {
    const id = await soft(async () => (await sdk.organizationIdByHandle({ nameId: orgNameId })).data.lookupByName.organization);
    if (!id.value) return { host: null, problem: id.refused ? 'NOT_READABLE' : 'NOT_FOUND' };
    const org = await soft(async () => (await sdk.organizationAccount({ id: id.value as string })).data.lookup.organization);
    const account = org.value?.account as RawAccount | null | undefined;
    if (!account) return { host: null, problem: org.failed && !org.refused ? 'NOT_FOUND' : 'NOT_READABLE' };
    return { host: { account, source: 'configured' }, problem: null };
  }
  let refused = false;
  for (const row of getIncludedSpaces()) {
    const space = await soft(async () => (await sdk.spaceHostAccount({ nameId: row.nameId })).data.lookupByName.space);
    const account = space.value?.account as RawAccount | null | undefined;
    if (account) return { host: { account, source: 'included-space' }, problem: null };
    // A Space the manager can read but whose account they cannot: say so, do not guess on.
    if (space.refused || space.value) refused = true;
  }
  return { host: null, problem: refused ? 'NOT_READABLE' : 'NOT_FOUND' };
}

/**
 * Whether the account may hold one more Space — Alkemio's own rule for `createSpace`
 * (`validateSoftLicenseLimitOrFail` in its account resolver), not a guess at it:
 *
 *  • only `ACCOUNT_SPACE_FREE` is looked at. The PLUS and PREMIUM entitlements count the
 *    Spaces that carry those plans and do not gate creation — adding the three up is what
 *    produced "25 of 4";
 *  • the limit is SOFT: a platform admin may create a Space on an account that is over it.
 *
 * Pure.
 */
export function entitlementOf(
  entitlements:
    | Array<{ type: string; dataType: string; enabled: boolean; isAvailable: boolean; limit: number; usage: number }>
    | null
    | undefined,
  platformAdmin = false,
): RegistrationPreflight['entitlement'] {
  const free = entitlements?.find((e) => e.type === 'ACCOUNT_SPACE_FREE');
  if (!free) return { status: 'unknown', limit: null, usage: null, override: false };
  const counted = free.dataType === 'LIMIT';
  return {
    status: free.isAvailable || platformAdmin ? 'ok' : 'no',
    limit: counted ? free.limit : null,
    usage: counted ? free.usage : null,
    override: !free.isAvailable && platformAdmin,
  };
}

/**
 * Template id per expected classification, and the pack they came from: the configured
 * pack, else the packs of `accountId`.
 */
export async function resolveTemplates(
  sdk: Pick<RegistrationSdk, 'packIdByHandle' | 'packById' | 'accountPacks'>,
  accountId: string | null,
  expected: string[] = expectedClassifications(),
): Promise<{ pack: RegistrationPreflight['pack']; templateOf: Map<string, string> }> {
  const packNameId = loadConfig().dashboards.vng.registration.classificationPackNameId;
  let packs: RawPack[] = [];
  if (packNameId) {
    const id = await soft(async () => (await sdk.packIdByHandle({ nameId: packNameId })).data.lookupByName.innovationPack);
    if (id.value) {
      const pack = await soft(async () => (await sdk.packById({ id: id.value as string })).data.lookup.innovationPack);
      if (pack.value) packs = [pack.value as RawPack];
    }
  } else if (accountId) {
    const own = await soft(async () => (await sdk.accountPacks({ accountId })).data.lookup.account?.innovationPacks);
    packs = (own.value ?? []) as RawPack[];
  }
  const templateOf = new Map<string, string>();
  let best: RawPack | null = null;
  let bestHits = 0;
  for (const pack of packs) {
    let hits = 0;
    for (const t of pack.templatesSet?.classificationTemplates ?? []) {
      const label = expected.find((l) => norm(l) === norm(t.profile?.displayName ?? ''));
      if (!label) continue;
      hits++;
      if (!templateOf.has(label)) templateOf.set(label, t.id);
    }
    if (hits > bestHits) [best, bestHits] = [pack, hits];
  }
  const shown = best ?? packs[0] ?? null;
  return {
    pack: shown ? { displayName: shown.profile?.displayName || packNameId || '', url: shown.profile?.url ?? null } : null,
    templateOf,
  };
}

interface Readiness {
  preflight: RegistrationPreflight;
  accountId: string | null;
  templateOf: Map<string, string>;
}

async function readiness(sdk: RegistrationSdk): Promise<Readiness> {
  const { host, problem } = await resolveHost(sdk);
  const expected = expectedClassifications();
  if (!host) {
    return {
      accountId: null,
      templateOf: new Map(),
      preflight: {
        host: null,
        hostProblem: problem,
        rights: 'unknown',
        entitlement: { status: 'unknown', limit: null, usage: null, override: false },
        classifications: expected.map((label) => ({ label, available: false })),
        pack: null,
        canRegister: false,
      },
    };
  }
  const { account, source } = host;
  const privileges = account.authorization?.myPrivileges;
  const rights: RegistrationCheck = !privileges ? 'unknown' : privileges.includes('CREATE_SPACE') ? 'ok' : 'no';
  const [license, templates] = await Promise.all([
    soft(async () => (await sdk.accountEntitlements({ accountId: account.id })).data.lookup.account?.license.entitlements),
    resolveTemplates(sdk, account.id),
  ]);
  const entitlement = entitlementOf(license.value, privileges?.includes('PLATFORM_ADMIN') ?? false);
  return {
    accountId: account.id,
    templateOf: templates.templateOf,
    preflight: {
      host: {
        displayName: account.host?.profile?.displayName || '',
        url: account.host?.profile?.url ?? null,
        source,
      },
      hostProblem: null,
      rights,
      entitlement,
      classifications: expected.map((label) => ({ label, available: templates.templateOf.has(label) })),
      pack: templates.pack,
      canRegister: rights !== 'no' && entitlement.status !== 'no',
    },
  };
}

/** `GET /api/vng/admin/registration`. */
export async function registrationPreflight(auth: AuthContext, sdk?: RegistrationSdk): Promise<RegistrationPreflight> {
  return (await readiness(sdk ?? (await sdkFor(auth)))).preflight;
}

const text = (value: unknown, max: number): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > max) throw new AdminRequestError(422, 'INVALID_REQUEST');
  return value.trim() || undefined;
};

/** The form, validated. Throws `INVALID_REQUEST` / `NAME_REQUIRED`. */
export function parseRegistration(body: unknown): RegistrationInput {
  const raw = (body ?? {}) as Record<string, unknown>;
  const displayName = text(raw.displayName, 80);
  if (!displayName || displayName.length < 3) throw new AdminRequestError(422, 'NAME_REQUIRED');
  const tags = raw.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 10 || !tags.every((t) => typeof t === 'string' && t.length <= 40)) {
    throw new AdminRequestError(422, 'INVALID_REQUEST');
  }
  return {
    displayName,
    tagline: text(raw.tagline, 200),
    description: text(raw.description, 4000),
    tags: [...new Set((tags as string[]).map((t) => t.trim()).filter(Boolean))],
  };
}

/** Add the new Space to the monitor's Spaces, hidden. One retry if somebody saved meanwhile. */
function include(nameId: string, spaceId: string, actor: Actor): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = getIncludedSpaces();
    if (current.some((r) => r.nameId === nameId)) return true;
    const result = saveIncludedSpaces({
      baseRevision: getState().revision,
      nameIds: [...current.map((r) => r.nameId), nameId],
      hiddenNameIds: [...current.filter((r) => r.hidden).map((r) => r.nameId), nameId],
      actor,
    });
    if (result.ok) {
      setSpaceId(nameId, spaceId);
      return true;
    }
  }
  return false;
}

/** `POST /api/vng/admin/registration`. */
export async function registerInitiative(
  auth: AuthContext,
  actor: Actor,
  body: unknown,
  sdk?: RegistrationSdk,
): Promise<RegistrationResult> {
  const input = parseRegistration(body);
  const client = sdk ?? (await sdkFor(auth));
  const { preflight, accountId, templateOf } = await readiness(client);
  if (!accountId) throw new AdminRequestError(409, 'NO_HOST', { hostProblem: preflight.hostProblem });
  if (preflight.rights === 'no') throw new AdminRequestError(403, 'NOT_PERMITTED');
  if (preflight.entitlement.status === 'no') throw new AdminRequestError(409, 'NO_ENTITLEMENT');

  const log = getLogger();
  let created;
  try {
    created = (
      await client.createSpace({
        spaceData: {
          accountID: accountId,
          about: {
            profileData: {
              displayName: input.displayName,
              tagline: input.tagline,
              description: input.description,
              tags: input.tags?.length ? input.tags : undefined,
            },
          },
          collaborationData: { calloutsSetData: {}, addTutorialCallouts: false },
        },
      })
    ).data.createSpace;
  } catch (err) {
    if (isAlkemioAuthError(err) && !isForbidden(err)) throw err;
    if (isForbidden(err)) throw new AdminRequestError(403, 'NOT_PERMITTED');
    const message = (err as { response?: { errors?: Array<{ message?: string }> } })?.response?.errors?.[0]?.message;
    log.error(`registration: createSpace failed: ${(err as Error).message}`, { context: 'Admin' });
    throw new AdminRequestError(502, 'CREATE_FAILED', { message: message ?? null });
  }
  log.info(`registration: user ${auth.userId} created Space ${created.nameID} (${created.id})`, { context: 'Admin' });

  const classifications: RegistrationResult['classifications'] = [];
  for (const { label } of preflight.classifications) {
    const templateId = templateOf.get(label);
    const added = templateId
      ? await soft(() => client.addClassification({ spaceId: created.id, templateId, displayLabel: label }))
      : { failed: true };
    classifications.push({ label, added: !added.failed });
  }

  const inactive = await soft(async () => (await client.deactivateSpace({ spaceId: created.id })).data.adminUpdateSpaceVisibility.visibility);
  const isInactive = inactive.value === 'INACTIVE';
  if (!isInactive) {
    log.warn(`registration: Space ${created.nameID} could NOT be set INACTIVE (${inactive.refused ? 'refused' : 'failed'}) — it is ACTIVE`, { context: 'Admin' });
  }

  const displayName = created.about.profile.displayName || input.displayName;
  rememberName(auth.userId, created.nameID, displayName);
  let included = false;
  try {
    included = include(created.nameID, created.id, actor);
  } catch (err) {
    log.error(`registration: could not add ${created.nameID} to the monitor: ${(err as Error).message}`, { context: 'Admin' });
  }
  return {
    space: { nameId: created.nameID, displayName, url: created.about.profile.url ?? null },
    classifications,
    inactive: isInactive,
    included,
  };
}
