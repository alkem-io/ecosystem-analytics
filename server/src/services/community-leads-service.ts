import type { AuthContext } from '../auth/middleware.js';
import { createAlkemioSdk, isAlkemioAuthError } from '../graphql/client.js';
import type { Sdk, SpaceLeadsResult } from '../graphql/sdk.js';
import type { CommunityLead, CommunityLeadsResponse } from '../types/api.js';
import { getLogger } from '../logging/logger.js';

const logger = getLogger();

type LeadsSdk = Pick<Sdk, 'spaceLeads'>;
type Space = NonNullable<SpaceLeadsResult['lookupByName']['space']>;
type Contributor = Space['about']['membership']['leadUsers'][number];

const NONE: CommunityLeadsResponse = { space: null, leads: [] };

/** A lead without a readable profile has no name to show, so it is left out. */
function toLead(kind: CommunityLead['kind'], c: Contributor): CommunityLead | null {
  const name = c.profile?.displayName?.trim();
  if (!name) return null;
  return {
    id: c.id,
    kind,
    displayName: name,
    url: c.profile?.url || null,
    avatarUrl: c.profile?.avatar?.uri || null,
  };
}

/** Pure: the query result as the dashboard shows it — people first, each group by name. */
export function leadsFromSpace(nameId: string, space: Space | undefined): CommunityLeadsResponse {
  if (!space) return NONE;
  const byName = (a: CommunityLead, b: CommunityLead) => a.displayName.localeCompare(b.displayName, 'nl');
  const group = (kind: CommunityLead['kind'], list: Contributor[]) =>
    list
      .map((c) => toLead(kind, c))
      .filter((l): l is CommunityLead => l !== null)
      .sort(byName);
  const { profile, membership } = space.about;
  return {
    space: { nameId, displayName: profile.displayName, url: profile.url },
    leads: [...group('user', membership.leadUsers), ...group('organization', membership.leadOrganizations)],
  };
}

/**
 * Who leads the dashboard's community Space, as the caller may see it (Constitution IV:
 * the caller's own token). No community Space configured, or one the caller cannot see,
 * is not an error: the answer is "no card" (Constitution V). An ended session still
 * surfaces as an auth error so the route can end it.
 */
export async function getCommunityLeads(
  auth: AuthContext,
  nameId: string,
  sdkFor: (auth: AuthContext) => Promise<LeadsSdk> = createAlkemioSdk,
): Promise<CommunityLeadsResponse> {
  if (!nameId) return NONE;
  try {
    const sdk = await sdkFor(auth);
    const { data } = await sdk.spaceLeads({ nameId });
    return leadsFromSpace(nameId, data.lookupByName.space ?? undefined);
  } catch (err) {
    if (isAlkemioAuthError(err)) throw err;
    logger.warn(`Community Space '${nameId}' could not be read: ${(err as Error).message}`, {
      context: 'CommunityLeads',
    });
    return NONE;
  }
}
