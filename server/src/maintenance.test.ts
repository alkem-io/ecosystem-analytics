import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Request, Response } from 'express';

const state = { enabled: true };
vi.mock('./config.js', () => ({ loadConfig: () => ({ maintenance: state }) }));

const { maintenanceGate } = await import('./maintenance.js');

function run(method: string, path: string) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), redirect: vi.fn() };
  const next = vi.fn();
  maintenanceGate({ method, path } as Request, res as unknown as Response, next);
  return { res, next };
}

describe('maintenance mode', () => {
  beforeEach(() => {
    state.enabled = true;
  });

  it('lets everything through when it is off', () => {
    state.enabled = false;
    expect(run('GET', '/api/auth/me').next).toHaveBeenCalled();
  });

  it('answers 503 MAINTENANCE for API calls', () => {
    const { res, next } = run('POST', '/api/graph/generate');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error: 'MAINTENANCE' }));
  });

  it('does not start sign-in: the login route returns to the front page', () => {
    const { res, next } = run('GET', '/API/auth/login');
    expect(next).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(302, '/');
  });

  it('keeps the flag, the health probe and the SPA reachable', () => {
    expect(run('GET', '/api/features').next).toHaveBeenCalled();
    expect(run('GET', '/api/health').next).toHaveBeenCalled();
    expect(run('GET', '/').next).toHaveBeenCalled();
    expect(run('GET', '/assets/index.js').next).toHaveBeenCalled();
  });
});
