import { Request, Response } from 'express';
import { loadConfig } from '../config.js';
import { createAlkemioSdk, isAlkemioAuthError } from '../graphql/client.js';
import { invalidateAndReject } from './middleware.js';
import { getLogger } from '../logging/logger.js';
import { report } from '../access/access-service.js';
import { updateSessionDisplayName } from '../cache/session-store.js';
import type { AccessReport } from '../types/access.js';
import type { AppId } from '../access/policy.js';

/**
 * GET /api/auth/me — returns the current signed-in identity plus the Alkemio
 * server the BFF is connected to (FR-011). Never echoes tokens.
 *
 * The display name and avatar are resolved from Alkemio's own profile via the
 * GraphQL `me` query (authorized with the session access token) rather than the
 * OIDC ID-token claims, which Hydra does not populate with `name`/`picture`.
 * On any non-auth failure we degrade gracefully to whatever the session holds.
 * Session-protected: runs behind {@link authMiddleware}, so `req.auth` is present.
 */
export async function meHandler(req: Request, res: Response): Promise<void> {
  if (!req.auth) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Not authenticated' });
    return;
  }

  const alkemioServerUrl = loadConfig().alkemioServerUrl;
  let displayName = req.auth.displayName ?? null;
  let avatarUrl = req.auth.session.avatarUrl;

  try {
    const sdk = await createAlkemioSdk(req.auth);
    const { data } = await sdk.viewer();
    const profile = data.me.user?.profile;
    if (profile?.displayName) {
      displayName = profile.displayName;
      // Keep it on the session, so other requests (e.g. the admin change log) can use it.
      if (req.auth.session.displayName !== displayName) {
        updateSessionDisplayName(req.auth.session.sessionId, displayName);
      }
    }
    if (profile?.avatar?.uri) avatarUrl = profile.avatar.uri;
  } catch (err) {
    if (isAlkemioAuthError(err)) {
      invalidateAndReject(req, res);
      return;
    }
    getLogger().warn(`Failed to resolve identity from Alkemio me query: ${(err as Error).message}`, {
      context: 'Auth',
    });
  }

  // Feature 026: where this person stands with the application that served the
  // request. Never an HTTP error — "could not verify" is reported in `access`.
  let access: AccessReport;
  try {
    access = await report(req.auth, res.locals.appId as AppId);
  } catch (err) {
    if (isAlkemioAuthError(err)) {
      invalidateAndReject(req, res);
      return;
    }
    throw err;
  }

  res.json({
    userId: req.auth.userId,
    displayName: displayName ?? 'Unknown',
    avatarUrl,
    alkemioServerUrl,
    access,
  });
}
