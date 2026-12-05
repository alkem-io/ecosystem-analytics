import { Router, Request, Response } from 'express';
import { authMiddleware, invalidateAndReject } from '../auth/middleware.js';
import { resolveUser } from '../auth/resolve-user.js';
import { fetchGemeentedelersInitiatives } from '../services/gd-initiatives-service.js';
import { getGemeenteLocations } from '../services/gemeente-geo-service.js';
import { getCommunityLeads } from '../services/community-leads-service.js';
import type { GemeenteLocationsResponse, VngDashboardResponse } from '../types/api.js';
import { generateGraphBundle } from '../services/graph-service.js';
import { loadVngRegistry } from '../services/vng-registry.js';
import { createAlkemioSdk, isAlkemioAuthError } from '../graphql/client.js';
import { loadConfig, type DashboardAppConfig, type DashboardAppId } from '../config.js';
import { getLogger } from '../logging/logger.js';

const logger = getLogger();

/**
 * App-aware dashboard router (feature 017). Mounted at BOTH `/api/vng` and
 * `/api/govtech`; the app id is derived from the mount path (`req.baseUrl`) and
 * used to resolve that app's dashboard profile (taxonomy etc.). `/api/vng/*` is
 * preserved verbatim for the existing VNG frontend (FR-051). GD data/cache are a
 * SHARED corpus, so the GemeenteDelers fetch is identical across apps.
 */
export const dashboardRouter = Router();
dashboardRouter.use(authMiddleware);
dashboardRouter.use(resolveUser);

/** Resolve the dashboard profile for the request from its mount path; 400 on unknown app. */
function resolveProfile(req: Request, res: Response): DashboardAppConfig | null {
  const config = loadConfig();
  // baseUrl is the mount path, e.g. "/api/vng" or "/api/govtech".
  const appId = req.baseUrl.split('/').filter(Boolean).pop() as DashboardAppId;
  const profile = config.dashboards[appId];
  if (!profile) {
    res.status(400).json({ error: 'UNKNOWN_APP', message: `Unknown dashboard app '${appId}'` });
    return null;
  }
  return profile;
}

interface DashboardRequest {
  spaceIds: string[];
  includeGemeentes?: boolean;
  /** GD checkbox — stack GD initiatives into the NDS / VNG-2030 category charts. */
  includeInitiatives?: boolean;
  /** GD checkbox — fold GD initiatives into the gemeente-distribution chart. */
  includeGemeenteDelers?: boolean;
}

// POST /api/:app/dashboard — category counts for the dashboard charts (FR-023/025).
dashboardRouter.post('/dashboard', async (req: Request, res: Response) => {
  try {
    const config = loadConfig();
    const profile = resolveProfile(req, res);
    if (!profile) return;
    const body = req.body as DashboardRequest;

    if (!body.spaceIds || body.spaceIds.length === 0) {
      res.status(400).json({ error: 'INVALID_REQUEST', message: 'spaceIds is required' });
      return;
    }
    if (body.spaceIds.length > config.maxSpacesPerRequest) {
      res.status(400).json({
        error: 'TOO_MANY_SPACES',
        message: `Maximum ${config.maxSpacesPerRequest} spaces per request`,
      });
      return;
    }

    // Feature 025: ONE generate (memoised, cache-backed) yields the dataset AND both GD
    // variants of every panel; the two checkboxes just pick a variant (FR-015).
    const includeGd = body.includeGemeenteDelers ?? false;
    const includeGdInCategories = body.includeInitiatives ?? false;
    const bundle = await generateGraphBundle(req.auth!.userId!, req.auth!, {
      spaceIds: body.spaceIds,
      includeInitiatives: includeGd || includeGdInCategories,
      app: req.baseUrl.split('/').filter(Boolean).pop(),
      includeActivity: false,
      includeExtendedProfiles: false,
    });
    const counts = bundle.dashboard;
    if (!counts) {
      res.status(404).json({ error: 'UNKNOWN_APP', message: 'No dashboard profile for this app' });
      return;
    }
    const categories =
      includeGdInCategories && counts.categories.withGd ? counts.categories.withGd : counts.categories.base;
    const distribution =
      includeGd && counts.distribution.withGd ? counts.distribution.withGd : counts.distribution.base;
    const result: VngDashboardResponse = {
      ...categories,
      gemeenteDistribution: distribution.gemeenteDistribution,
      cityPopulation: distribution.cityPopulation,
    };
    res.json(result);
  } catch (err) {
    if (isAlkemioAuthError(err)) return invalidateAndReject(req, res);
    // The stack names WHICH stage failed (classification read, graph generation, the
    // distribution/population panels) — the message alone has proven not to.
    logger.error(`Dashboard failed: ${(err as Error).message}`, {
      context: 'Dashboard',
      stack: (err as Error).stack,
    });
    res.status(502).json({ error: 'DASHBOARD_FAILED', message: 'Failed to compute dashboard' });
  }
});

// GET /api/:app/initiatives — the GemeenteDelers initiatives (id + name + the
// gemeentes each is associated with), so the selection panel can list them all
// under "Include GD initiatives" and show gemeente info on hover (US10). GD is a
// SHARED corpus across apps, so this is app-independent.
dashboardRouter.get('/initiatives', async (req: Request, res: Response) => {
  try {
    if (!resolveProfile(req, res)) return;
    const sdk = await createAlkemioSdk(req.auth!);
    const callouts = await fetchGemeentedelersInitiatives(req.auth!, sdk);
    const registry = loadVngRegistry();
    res.json(
      callouts
        .map((c) => {
          // Gemeentes are named in the description; themes are free-text tags.
          const gemeentes = registry.findGemeentesInText(c.description).map((g) => g.title);
          const themes = [
            ...new Set(
              c.tags.map((tag) => registry.resolveThemeByTag(tag)?.title).filter((x): x is string => !!x),
            ),
          ].sort((a, b) => a.localeCompare(b));
          return { id: c.id, nameId: c.nameId, displayName: c.displayName, gemeentes, themes };
        })
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    );
  } catch (err) {
    if (isAlkemioAuthError(err)) return invalidateAndReject(req, res);
    logger.error(`GD initiatives list failed: ${(err as Error).message}`, { context: 'Dashboard' });
    res.status(502).json({ error: 'GD_LIST_FAILED', message: 'Failed to list GD initiatives' });
  }
});

// GET /api/:app/community-leads — the app's community Space and who leads it, read with
// the caller's own token. Not cached: one small query, and leads change without notice.
dashboardRouter.get('/community-leads', async (req: Request, res: Response) => {
  try {
    const profile = resolveProfile(req, res);
    if (!profile) return;
    res.json(await getCommunityLeads(req.auth!, profile.communitySpaceNameId));
  } catch (err) {
    if (isAlkemioAuthError(err)) return invalidateAndReject(req, res);
    logger.error(`Community leads failed: ${(err as Error).message}`, { context: 'Dashboard' });
    res.status(502).json({ error: 'COMMUNITY_LEADS_FAILED', message: 'Failed to load the community leads' });
  }
});

// GET /api/:app/gemeente-locations — the position of EVERY Dutch gemeente (feature 019).
// No body, no query params: the response varies with neither selection nor toggles, which
// is what lets the Usage Explorer recompute its ranking locally on every zoom (FR-005b).
// See specs/019-usage-explorer/contracts/api-gemeente-locations.md.
dashboardRouter.get('/gemeente-locations', async (req: Request, res: Response) => {
  try {
    if (!resolveProfile(req, res)) return;
    const appId = req.baseUrl.split('/').filter(Boolean).pop() as DashboardAppId;
    const { set, cached, stale } = await getGemeenteLocations(req.auth!, req.auth!.userId, appId);
    const response: GemeenteLocationsResponse = { ...set, cached, stale };
    res.json(response);
  } catch (err) {
    if (isAlkemioAuthError(err)) return invalidateAndReject(req, res);
    // Reached only when there is NO cached set to fall back on — the service already
    // prefers a stale set over failing (FR-030a). The client shows "the map cannot be
    // drawn" rather than an empty country.
    logger.error(`Gemeente locations failed: ${(err as Error).message}`, { context: 'Dashboard' });
    res
      .status(503)
      .json({ error: 'GEMEENTE_LOCATIONS_UNAVAILABLE', message: 'Failed to load gemeente locations' });
  }
});
