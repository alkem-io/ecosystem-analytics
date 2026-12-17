import type { AuthContext } from '../auth/middleware.js';
import { loadConfig } from '../config.js';
import { isAlkemioAuthError } from '../graphql/client.js';
import { getLogger } from '../logging/logger.js';
import { resolveDesignated } from '../transform/classifications.js';
import type { DesignatedValues, IncludedSpaceView, IncludedSpacesView } from '../types/admin.js';
import {
  getIncludedSpaces,
  getState,
  lastChange,
  recordRename,
  saveIncludedSpaces,
  setSpaceId,
  type Actor,
  type IncludedSpaceRow,
} from '../settings/store.js';
import { AdminRequestError } from './space-search-service.js';
import {
  adminSdkFor,
  lookupSpaceById,
  lookupSpaceByName,
  mapLimit,
  rememberName,
  type AdminEntry,
  type AdminSdk,
  type AdminSpace,
} from './space-lookup.js';

/** The VNG designations that count towards a Space's classification status. */
export function vngDesignations(): Array<{ key: 'nds' | 'vng2030' | 'phase' | 'trl'; label: string }> {
  const c = loadConfig().dashboards.vng.classifications;
  return (['nds', 'vng2030', 'phase', 'trl'] as const)
    .map((key) => ({ key, label: c[key] }))
    .filter((d) => !!d.label);
}

/** How many of the designated classifications a Space has set (≥ 1 value selected). */
export function classificationStatus(entries: readonly AdminEntry[]): { set: number; designated: number } {
  const designations = vngDesignations();
  const set = designations.filter((d) => {
    const entry = resolveDesignated(entries, d.label) as AdminEntry | null;
    return !!entry && entry.selectedValueIDs.length > 0;
  }).length;
  return { set, designated: designations.length };
}

/** The lowest position of a selected value in the classification's own order. */
function selectedRank(entry: AdminEntry): number | null {
  const at = entry.values.findIndex((v) => entry.selectedValueIDs.includes(v.id));
  return at === -1 ? null : at;
}

/** The selected value labels of each designated classification, in designation order. */
export function designatedValues(entries: readonly AdminEntry[]): DesignatedValues[] {
  return vngDesignations().map(({ key, label }) => {
    const entry = resolveDesignated(entries, label) as AdminEntry | null;
    if (!entry) return { key, present: false, values: [], rank: null };
    const byId = new Map(entry.values.map((v) => [v.id, v.label]));
    return {
      key,
      present: true,
      values: entry.selectedValueIDs.map((id) => byId.get(id) ?? id),
      rank: selectedRank(entry),
    };
  });
}

const view = (
  row: IncludedSpaceRow,
  space: AdminSpace | null,
  found: boolean,
  lookupFailed = false,
): IncludedSpaceView => ({
  nameId: space?.nameId ?? row.nameId,
  spaceId: space?.id ?? row.spaceId,
  position: row.position,
  displayName: space?.displayName ?? null,
  url: space?.url ?? null,
  readable: !!space,
  found,
  lookupFailed,
  visibility: space ? { contentPublic: space.isContentPublic, status: space.visibility } : null,
  classificationStatus: space ? classificationStatus(space.classifications) : null,
  classifications: space ? designatedValues(space.classifications) : null,
  hidden: row.hidden,
});

/**
 * Resolve each Included Space with the MANAGER's token, at most 5 at a time (research R8):
 * by nameID; if not found and its UUID is known, by UUID — a hit under a new nameID is a
 * rename on Alkemio and is recorded, so the dashboard keeps loading it. A first sight of
 * a Space's UUID is remembered, and from then on decides: a nameID that now belongs to
 * another Space is looked up by UUID instead. A Space the manager cannot read reveals nothing but its
 * nameID; one Alkemio no longer has is `found: false`; one whose lookup fails is
 * `lookupFailed` and does not take the rest of the list with it — it must stay removable.
 */
export async function resolveIncludedSpaceViews(
  auth: AuthContext,
  rows: IncludedSpaceRow[] = getIncludedSpaces(),
  sdk?: AdminSdk,
): Promise<IncludedSpaceView[]> {
  const client = sdk ?? (await adminSdkFor(auth));
  let firstError: unknown = null;
  const resolve = async (row: IncludedSpaceRow): Promise<IncludedSpaceView> => {
    let result = await lookupSpaceByName(client, row.nameId);
    // A hit with another UUID is a DIFFERENT Space that took over a freed nameID.
    const taken = result.status === 'ok' && !!row.spaceId && result.space.id !== row.spaceId;
    if ((result.status === 'not-found' || taken) && row.spaceId) {
      const byId = await lookupSpaceById(client, row.spaceId);
      if (byId.status === 'ok' && byId.space.nameId !== row.nameId) {
        recordRename(row.nameId, byId.space.nameId, row.spaceId);
      }
      result = byId;
    }
    if (result.status === 'ok') {
      if (!row.spaceId) setSpaceId(row.nameId, result.space.id);
      rememberName(auth.userId, result.space.nameId, result.space.displayName);
      return view(row, result.space, true);
    }
    return view(row, null, result.status === 'not-readable');
  };
  const views = await mapLimit(rows, 5, async (row) => {
    try {
      return await resolve(row);
    } catch (err) {
      if (isAlkemioAuthError(err)) throw err;
      firstError ??= err;
      getLogger().warn(`Included Space ${row.nameId} could not be looked up: ${(err as Error).message}`, {
        context: 'Admin',
      });
      return view(row, null, true, true);
    }
  });
  // Not one answer: Alkemio is unreachable, which is the section's error and not a list.
  if (views.length > 0 && views.every((v) => v.lookupFailed)) throw firstError;
  return views;
}

/**
 * `DELETE /api/vng/admin/included-spaces/:nameId` — take ONE Space out of the monitor.
 * Asks Alkemio nothing, so it also works for a Space that was deleted there, and needs no
 * base revision: "this one out" means the same whatever others changed meanwhile. A Space
 * that is already out is fine. The UUID decides when given; the nameID may have moved on.
 */
export function removeIncludedSpace(nameId: string, spaceId: string | null, actor: Actor): { revision: number } {
  for (let attempt = 1; ; attempt++) {
    const { revision } = getState();
    const rows = getIncludedSpaces();
    const row = (spaceId && rows.find((r) => r.spaceId === spaceId)) || rows.find((r) => r.nameId === nameId);
    if (!row) return { revision };
    const rest = rows.filter((r) => r !== row);
    if (rest.length === 0) throw new AdminRequestError(422, 'LAST_SPACE');
    // Viewers would be left with an empty monitor that reads as "nothing chosen yet".
    if (rest.every((r) => r.hidden)) throw new AdminRequestError(422, 'ALL_HIDDEN');
    const saved = saveIncludedSpaces({ baseRevision: revision, nameIds: rest.map((r) => r.nameId), actor });
    if (saved.ok) return { revision: saved.revision };
    if (attempt === 3) throw new AdminRequestError(409, 'REVISION_CONFLICT');
  }
}

const MAX_RESOLVE_ATTEMPTS = 3;

/** `GET /api/vng/admin/included-spaces` (contracts/api-admin.md §3). */
export async function includedSpacesView(auth: AuthContext, sdk?: AdminSdk): Promise<IncludedSpacesView> {
  // The rows and the revision must belong together: with another manager's newer revision
  // on these rows, the next save would overwrite their change without a conflict. So
  // resolve again when the settings moved meanwhile (a rename found just now counts too).
  for (let attempt = 1; ; attempt++) {
    const revision = getState().revision;
    const change = lastChange();
    const spaces = await resolveIncludedSpaceViews(auth, getIncludedSpaces(), sdk);
    if (getState().revision === revision || attempt === MAX_RESOLVE_ATTEMPTS) {
      // Still moving: the OLDER revision, which at worst costs a conflict dialog.
      return { revision, designations: vngDesignations(), spaces, lastChange: change };
    }
  }
}
