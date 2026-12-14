process.env.DB_PATH = ':memory:';
import { describe, it, expect, beforeEach } from 'vitest';
import { initDatabase, getDatabase } from './db.js';
import {
  setCacheEntry,
  getCacheEntry,
  invalidateGdCacheForAllUsers,
  runDeploymentCacheMaintenance,
  GD_CACHE_SPACE_ID,
} from './cache-service.js';

beforeEach(() => initDatabase());

describe('invalidateGdCacheForAllUsers', () => {
  it('clears every user’s GD row but leaves normal space rows intact', () => {
    setCacheEntry('user-a', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);
    setCacheEntry('user-b', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);
    setCacheEntry('user-a', 'some-space', '{"nodes":[]}');

    const cleared = invalidateGdCacheForAllUsers();

    expect(cleared).toBe(2);
    expect(getCacheEntry('user-a', GD_CACHE_SPACE_ID)).toBeNull();
    expect(getCacheEntry('user-b', GD_CACHE_SPACE_ID)).toBeNull();
    expect(getCacheEntry('user-a', 'some-space')).not.toBeNull();
  });
});

describe('runDeploymentCacheMaintenance', () => {
  it('clears GD rows once, then is a no-op on subsequent runs (run-once)', () => {
    setCacheEntry('user-a', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);

    const first = runDeploymentCacheMaintenance();
    expect(first.gdRowsCleared).toBe(1);
    expect(getDatabase().pragma('user_version', { simple: true })).toBe(7);

    // A GD row written after maintenance must survive a second run — the marker
    // guarantees the one-time purge does not fire again on the next restart.
    setCacheEntry('user-a', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);
    const second = runDeploymentCacheMaintenance();
    expect(second.gdRowsCleared).toBe(0);
    expect(getCacheEntry('user-a', GD_CACHE_SPACE_ID)).not.toBeNull();
  });

  // Feature 020: pre-change datasets carry tag-derived category fields and no
  // classifications, so every dataset is dropped exactly once (FR-019).
  it('clears every cached dataset once on the v2 step, then never again', () => {
    setCacheEntry('user-a', 'space-1', '{"nodes":[]}', 24);
    setCacheEntry('user-b', 'space-2', '{"nodes":[]}', 24);

    const first = runDeploymentCacheMaintenance();
    expect(first.classificationRowsCleared).toBe(2);
    expect(getCacheEntry('user-a', 'space-1')).toBeNull();
    expect(getCacheEntry('user-b', 'space-2')).toBeNull();

    setCacheEntry('user-a', 'space-1', '{"nodes":[]}', 24);
    const second = runDeploymentCacheMaintenance();
    expect(second.classificationRowsCleared).toBe(0);
    expect(getCacheEntry('user-a', 'space-1')).not.toBeNull();
  });

  // v7: value ids became text-derived keys (the Go server's ids differ per Space), so a
  // DB at any earlier version loses every dataset row once — GD row included.
  it.each([4, 5, 6])('clears every dataset row of a v%i DB on the v7 step, then never again', (from) => {
    getDatabase().pragma(`user_version = ${from}`);
    setCacheEntry('user-a', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);
    setCacheEntry('user-b', GD_CACHE_SPACE_ID, '{"nodes":[]}', 168);
    setCacheEntry('user-a', 'space-1', '{"nodes":[]}', 24);

    const first = runDeploymentCacheMaintenance();
    expect(first).toEqual({ gdRowsCleared: 0, classificationRowsCleared: 3 });
    expect(getCacheEntry('user-a', GD_CACHE_SPACE_ID)).toBeNull();
    expect(getCacheEntry('user-a', 'space-1')).toBeNull();
    expect(getDatabase().pragma('user_version', { simple: true })).toBe(7);

    setCacheEntry('user-a', 'space-1', '{"nodes":[]}', 24);
    expect(runDeploymentCacheMaintenance().classificationRowsCleared).toBe(0);
    expect(getCacheEntry('user-a', 'space-1')).not.toBeNull();
  });
});
