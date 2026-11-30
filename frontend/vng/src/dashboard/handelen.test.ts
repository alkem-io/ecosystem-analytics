import { describe, expect, it } from 'vitest';
import type { ActivityItem, PhaseDistribution } from '@server/types/api.js';
import type { InitiativeRow } from '@ea/shared/dashboard/utils/initiatives.js';
import {
  handelenOf,
  handelenStatus,
  phaseHandelen,
  type HandelenStatus,
} from '@ea/shared/dashboard/utils/handelen.js';

const NOW = '2026-11-24T09:00:00.000Z';
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();

describe('handelen status', () => {
  it('goes by the last handeling, with inclusive limits', () => {
    expect([0, 30, 31, 90, 91, 400].map((d) => handelenStatus(daysAgo(d), NOW))).toEqual([
      'active', 'active', 'quiet', 'quiet', 'dormant', 'dormant',
    ]);
  });

  it('never claims "none" for a Space whose feed could not be read', () => {
    const activity: ActivityItem = { bySpace: {}, lastAt: { read: null, busy: daysAgo(5) }, fetchedAt: NOW, unavailable: ['x'] };
    expect(handelenOf('read', activity)).toEqual({ status: 'none', lastAt: null });
    expect(handelenOf('busy', activity)).toEqual({ status: 'active', lastAt: daysAgo(5) });
    expect(handelenOf('missing', activity)).toEqual({ status: 'unknown', lastAt: null });
  });
});

describe('phase chart split', () => {
  const phase = (key: string, label: string | null, ids: string[]) => ({
    key,
    label,
    nr: label ? 0 : null,
    count: ids.length,
    items: ids,
    ids,
  });
  const phases: PhaseDistribution['phases'] = [
    phase('p1', 'Idee', ['b', 'a']),
    phase('p2', 'Pilot', []),
    phase('unknown', null, ['c']),
  ];
  const row = (id: string, status: HandelenStatus | null, over: Record<string, unknown> = {}) =>
    ({
      id,
      name: id.toUpperCase(),
      kind: 'groei',
      phase: null,
      handelen: status ? { status, lastAt: null } : null,
      ...over,
    }) as unknown as InitiativeRow;

  it('splits each phase by status, in phase order, without GemeenteDelers', () => {
    const split = phaseHandelen(phases, [
      row('b', 'active'),
      row('a', 'active'),
      row('c', 'none'),
      row('gd', null, { kind: 'gd' }),
    ])!;
    expect(split[0].active).toEqual(['A', 'B']);
    expect(Object.values(split[1]).flat()).toEqual([]);
    expect(split[2].none).toEqual(['C']);
  });

  it('follows the bars, not the row’s own phase, so the split always adds up to the bar', () => {
    const elsewhere = { phase: { key: 'p2', label: 'Pilot', nr: 1 } };
    const split = phaseHandelen(phases, [row('a', 'active', elsewhere), row('b', 'quiet'), row('c', 'none', elsewhere)])!;
    expect(split[0]).toMatchObject({ active: ['A'], quiet: ['B'] });
    expect(split.map((s) => Object.values(s).flat().length)).toEqual(phases.map((p) => p.count));
  });

  it('is absent rather than short: unloaded handelen, or an initiative that is not in the data', () => {
    expect(phaseHandelen(phases, [row('a', 'active'), row('b', null), row('c', 'none')])).toBeNull();
    expect(phaseHandelen(phases, [row('a', 'active'), row('c', 'none')])).toBeNull();
    expect(phaseHandelen(phases, [])).toBeNull();
  });
});
