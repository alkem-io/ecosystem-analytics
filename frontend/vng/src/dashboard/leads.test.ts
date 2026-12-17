import { describe, it, expect } from 'vitest';
import type { GraphDataset } from '@server/types/graph.js';
import { leadsOf } from '../../../shared/src/dashboard/utils/leads.js';

const node = (id: string, type: string, displayName = id) => ({ id, type, displayName, url: `https://x/${id}`, avatarUrl: null });
const edge = (sourceId: string, targetId: string, type: string) => ({ sourceId, targetId, type });
const dataset = {
  nodes: [node('s', 'SPACE_L0'), node('sub', 'SPACE_L1'), node('org', 'ORGANIZATION', 'Amsterdam'), node('zoe', 'USER', 'Zoë'), node('bo', 'USER', 'Bo'), node('m', 'USER', 'Lid')],
  edges: [edge('org', 's', 'LEAD'), edge('zoe', 's', 'LEAD'), edge('bo', 's', 'LEAD'), edge('bo', 's', 'MEMBER'), edge('m', 's', 'MEMBER'), edge('m', 'sub', 'LEAD')],
} as unknown as GraphDataset;

describe('leadsOf', () => {
  it('lists people, then organisations, by name — members and subspace leads left out', () => {
    expect(leadsOf(dataset, 's').map((l) => [l.kind, l.displayName])).toEqual([
      ['user', 'Bo'],
      ['user', 'Zoë'],
      ['organization', 'Amsterdam'],
    ]);
  });
  it('is empty without a dataset or a Space', () => {
    expect(leadsOf(null, 's')).toEqual([]);
    expect(leadsOf(dataset, null)).toEqual([]);
  });
});
