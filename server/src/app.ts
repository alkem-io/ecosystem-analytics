import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { authRouter } from './routes/auth.js';
import { spacesRouter } from './routes/spaces.js';
import { graphRouter } from './routes/graph.js';
import { imageProxyRouter } from './routes/image-proxy.js';
import { queryRouter } from './routes/query.js';
import { hubsRouter } from './routes/hubs.js';
import { dashboardRouter } from './routes/dashboard.js';
import { metaRouter } from './routes/meta.js';
import { ecosystemRouter } from './routes/ecosystem.js';
import { scopeRouter } from './routes/scope.js';
import { adminRouter } from './admin/router.js';
import { loadConfig } from './config.js';
import { getLogger } from './logging/logger.js';
import type { ApiError } from './types/api.js';
import type { AppId } from './access/policy.js';
import { accessGate } from './access/middleware.js';
import { maintenanceGate } from './maintenance.js';
import { signInStatus } from './auth/oidc/readiness.js';

/**
 * Build an Express app exposing the BFF `/api` + (in production) a static SPA.
 * Called once per application — Explorer, VNG, GovTech — each on its own port,
 * all sharing the same session store. `appId` names the application this listener
 * serves: it is how the access gate (feature 026) knows which application a request
 * is for. `staticDirRelative` is relative to the compiled `dist/` directory.
 */
export function createApp(appId: AppId, staticDirRelative = '../frontend/dist') {
  const app = express();
  const config = loadConfig();

  // Feature 026: every request carries the application of the listener that served it.
  app.use((_req, res, next) => {
    res.locals.appId = appId;
    next();
  });

  // Middleware — CORS is restricted to the configured deployment origin(s)
  // (no longer `origin: true`). Same-origin requests (no Origin header) and
  // requests from an allow-listed origin are permitted with credentials so the
  // browser sends the httpOnly `ea_session` cookie.
  const allowedOrigins = config.session.allowedOrigins;
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin / non-browser requests carry no Origin header → allow.
        // A cross-origin request is allowed ONLY if explicitly allow-listed.
        // An empty allow-list therefore denies all cross-origin requests — it is
        // never treated as a wildcard (which, with credentials:true, would leak
        // the session cookie to any site).
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    }),
  );
  app.use(cookieParser());
  app.use(express.json());
  // Maintenance mode: before the access gate and every router, so nothing reaches Alkemio.
  app.use(maintenanceGate);
  // Feature 026: the access gate — before EVERY router, so no route can forget it and
  // a refusal happens before any handler, cache read or SSE stream (research R8).
  app.use(accessGate);

  // Routes
  app.use('/api/auth', authRouter);
  app.use('/api/spaces', spacesRouter);
  app.use('/api/graph', graphRouter);
  app.use('/api/image-proxy', imageProxyRouter);
  app.use('/api/query', queryRouter);
  app.use('/api/hubs', hubsRouter);
  // Feature 027 — the VNG monitor's own scope and its administration API. Mounted before
  // the app-aware dashboard router so its auth middleware never handles these paths.
  app.use('/api/vng/scope', scopeRouter);
  app.use('/api/vng/admin', adminRouter);
  // App-aware dashboard routes — same router mounted per dashboard app so the app
  // id is derived from the path. `/api/vng/*` preserved; `/api/govtech/*` added (feature 017).
  app.use('/api/vng', dashboardRouter);
  app.use('/api/govtech', dashboardRouter);
  app.use('/api/meta', metaRouter);
  // Feature 024 — orchestrator choice. App-agnostic: hub nameIDs are platform-global.
  app.use('/api/ecosystem', ecosystemRouter);

  // Feature flags + environment info (public, no auth required).
  // `alkemioServerUrl` lets the login screens display which environment they
  // connect to (user feedback) — shown before sign-in, so it must be public.
  // `maintenance` and `signIn` tell the sign-in screens whether to offer sign-in at all.
  app.get('/api/features', async (_req, res) => {
    const config = loadConfig();
    // Never probe the issuer in maintenance mode: nothing is offered then anyway.
    const signIn = config.maintenance.enabled
      ? { available: false }
      : await signInStatus().catch(() => ({ available: true }));
    res.json({
      aiQueryEnabled: config.features.aiQueryEnabled,
      alkemioServerUrl: config.alkemioServerUrl,
      maintenance: config.maintenance.enabled,
      signIn: { available: signIn.available },
    });
  });

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Serve the SPA static files in production (the chosen build — Explorer or VNG).
  if (process.env.NODE_ENV === 'production') {
    const frontendDist = path.resolve(import.meta.dirname, staticDirRelative);
    app.use(express.static(frontendDist));
    app.get('{*path}', (_req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  // Error handler
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      getLogger().error(`Unhandled error: ${err.message}`, { context: 'App' });
      const body: ApiError = {
        error: 'INTERNAL_ERROR',
        message: process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
      };
      res.status(500).json(body);
    },
  );

  return app;
}
