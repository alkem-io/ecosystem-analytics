import type { AuthContext } from '../auth/middleware.js';
import { createAlkemioSdk, isAlkemioAuthError } from '../graphql/client.js';
import type { Sdk } from '../graphql/sdk.js';
import { getLogger } from '../logging/logger.js';
import { getIncludedNameIds, recordClassificationChange, type Actor } from '../settings/store.js';
import { resolveDesignated } from '../transform/classifications.js';
import type {
  AddClassificationsResult,
  ClassificationSource,
  ClassificationSourcesView,
  InitiativeClassificationsView,
} from '../types/admin.js';
import { forgetCached, resolveInitiative, viewOf } from './classifications-service.js';
import { vngDesignations } from './included-spaces-service.js';
import { resolveTemplates, soft, type RegistrationSdk } from './registration-service.js';
import { lookupSpaceByName, mapLimit, rememberName, type AdminEntry, type AdminSdk } from './space-lookup.js';
import { AdminRequestError } from './space-search-service.js';

/**
 * Give an initiative the monitor's classifications it does not have yet, following another
 * initiative that has them. Alkemio can only add a classification from a TEMPLATE, not from
 * another Space, so the example decides WHICH classifications are added and each comes from
 * the template of the same name (the pack registration uses, else the packs of the
 * example's host). They arrive empty: the chosen values say something about the example,
 * not about this initiative. All with the manager's own token.
 */

export type AddClassificationSdk = AdminSdk &
  Pick<RegistrationSdk, 'packIdByHandle' | 'packById' | 'accountPacks' | 'spaceHostAccount' | 'addClassification'>;

const sdkFor = (auth: AuthContext): Promise<Sdk> => createAlkemioSdk(auth);

const missingOf = (view: InitiativeClassificationsView): string[] =>
  view.classifications.filter((c) => !c.present).map((c) => c.label);

/** Best first: adds the most, then is itself filled in the most, then by name. */
export async function classificationSources(
  auth: AuthContext,
  nameId: string,
  sdk?: AddClassificationSdk,
): Promise<ClassificationSourcesView> {
  const client = sdk ?? (await sdkFor(auth));
  const missing = missingOf(viewOf(await resolveInitiative(auth, nameId, client)));
  if (missing.length === 0) return { missing, sources: [] };
  const found = await mapLimit(
    getIncludedNameIds().filter((n) => n !== nameId),
    5,
    async (candidate): Promise<(ClassificationSource & { filled: number }) | null> => {
      // One Space that cannot be read is no example; it must not cost the others.
      const { value } = await soft(() => lookupSpaceByName(client, candidate));
      if (value?.status !== 'ok') return null;
      const { classifications, displayName } = value.space;
      rememberName(auth.userId, candidate, displayName);
      const has = (label: string) => resolveDesignated(classifications, label) as AdminEntry | null;
      const filled = vngDesignations().filter((d) => has(d.label)?.selectedValueIDs.length).length;
      return { nameId: candidate, displayName, labels: missing.filter((l) => has(l)), filled };
    },
  );
  const sources = found
    .filter((s): s is ClassificationSource & { filled: number } => !!s && s.labels.length > 0)
    .sort(
      (a, b) =>
        b.labels.length - a.labels.length || b.filled - a.filled || a.displayName.localeCompare(b.displayName, 'nl'),
    )
    .map(({ filled: _filled, ...source }) => source);
  return { missing, sources };
}

export async function addClassificationsFrom(
  auth: AuthContext,
  actor: Actor,
  nameId: string,
  from: string,
  sdk?: AddClassificationSdk,
): Promise<AddClassificationsResult> {
  const client = sdk ?? (await sdkFor(auth));
  if (from === nameId || !getIncludedNameIds().includes(from)) throw new AdminRequestError(422, 'INVALID_SOURCE');

  const resolved = await resolveInitiative(auth, nameId, client);
  const before = viewOf(resolved);
  if (!before.canEdit || resolved.lookup?.status !== 'ok') throw new AdminRequestError(403, 'NOT_PERMITTED');
  // Without READ Alkemio hides a Space's classifications: "missing" would only mean unseen.
  if (!resolved.lookup.space.privileges.includes('READ')) throw new AdminRequestError(403, 'NOT_PERMITTED');
  const spaceId = resolved.lookup.space.id;

  const example = await lookupSpaceByName(client, from);
  if (example.status !== 'ok') throw new AdminRequestError(422, 'INVALID_SOURCE');
  const labels = missingOf(before).filter((l) => resolveDesignated(example.space.classifications, l));
  if (labels.length === 0) return { results: [], classifications: before };

  const host = await soft(async () => (await client.spaceHostAccount({ nameId: from })).data.lookupByName.space);
  const { templateOf } = await resolveTemplates(client, host.value?.account?.id ?? null, labels);

  const results: AddClassificationsResult['results'] = [];
  try {
    for (const label of labels) {
      const templateId = templateOf.get(label);
      if (!templateId) {
        results.push({ label, outcome: 'NO_TEMPLATE' });
        continue;
      }
      const added = await soft(() => client.addClassification({ spaceId, templateId, displayLabel: label }));
      if (added.failed) {
        results.push({ label, outcome: added.refused ? 'NOT_PERMITTED' : 'FAILED' });
        continue;
      }
      results.push({ label, outcome: 'ADDED' });
      recordClassificationChange({
        actor,
        spaceNameId: nameId,
        entryId: added.value!.data.addClassificationEntryFromTemplate.id,
        entryLabel: label,
        from: [],
        to: [],
      });
    }
    // Before the cache is dropped below: a GD subspace is FOUND through the row it removes.
    let after = before;
    try {
      after = viewOf(await resolveInitiative(auth, nameId, client));
    } catch (err) {
      if (isAlkemioAuthError(err)) throw err;
      getLogger().warn(`${nameId} could not be re-read after adding classifications`, { context: 'Admin' });
    }
    return { results, classifications: after };
  } finally {
    if (results.some((r) => r.outcome === 'ADDED')) forgetCached(auth.userId, nameId, resolved.ref.kind);
  }
}
