import type { NextFunction, Request, Response } from 'express';
import { loadConfig } from './config.js';

/** What stays reachable in maintenance mode: the flag itself, and the health probe. */
const OPEN_PATHS = new Set(['/api/features', '/api/health']);

/**
 * Maintenance mode (`MAINTENANCE_MODE=true`). The SPAs read `maintenance` from the public
 * `/api/features` and show a notice instead of their sign-in screen. This gate makes the
 * server agree with that: sign-in is not started (a bookmarked `/api/auth/login` returns
 * to the front page instead of sending the person to Alkemio), and every other API call
 * answers 503 `MAINTENANCE`. Static files are untouched, so the SPA still loads.
 */
export function maintenanceGate(req: Request, res: Response, next: NextFunction): void {
  if (!loadConfig().maintenance.enabled) return next();
  // Express matches routes case-insensitively, so judge the path in lower case.
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (!path.startsWith('/api/') || OPEN_PATHS.has(path)) return next();
  if (req.method === 'GET' && path === '/api/auth/login') {
    res.redirect(302, '/');
    return;
  }
  res.status(503).json({
    error: 'MAINTENANCE',
    message: 'Ecosystem Analytics is temporarily unavailable due to maintenance.',
  });
}
