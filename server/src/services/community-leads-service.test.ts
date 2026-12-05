import { describe, expect, it, vi } from 'vitest';
import { getCommunityLeads, leadsFromSpace } from './community-leads-service.js';
import type { AuthContext } from '../auth/middleware.js';

const auth = { userId: 'u1' } as unknown as AuthContext;
const who = (id: string, displayName: string | null, avatar?: string) => ({
  id,
  profile: displayName === null ? undefined : { displayName, url: `https://alkem.io/${id}`, avatar: avatar ? { uri: avatar } : undefined },
});
const space = {
  id: 's1',
  about: {
    profile: { displayName: 'Innovatiemonitor', url: 'https://alkem.io/innovatiemonitor' },
    membership: {
      leadUsers: [who('u-b', 'Bram'), who('u-a', 'Anna', 'https://img/a.png'), who('u-x', null)],
      leadOrganizations: [who('o-1', 'VNG')],
    },
  },
};

describe('leadsFromSpace', () => {
  it('lists people first, each group by name, and leaves out leads without a readable profile', () => {
    const res = leadsFromSpace('innovatiemonitor', space);
    expect(res.space).toEqual({ nameId: 'innovatiemonitor', displayName: 'Innovatiemonitor', url: 'https://alkem.io/innovatiemonitor' });
    expect(res.leads.map((l) => [l.kind, l.displayName])).toEqual([
      ['user', 'Anna'],
      ['user', 'Bram'],
      ['organization', 'VNG'],
    ]);
    expect(res.leads[0].avatarUrl).toBe('https://img/a.png');
    expect(res.leads[1].avatarUrl).toBeNull();
  });

  it('is "no card" for a Space the caller cannot see', () => {
    expect(leadsFromSpace('innovatiemonitor', undefined)).toEqual({ space: null, leads: [] });
  });
});

describe('getCommunityLeads', () => {
  it('asks nothing when no community Space is configured', async () => {
    const sdkFor = vi.fn();
    expect(await getCommunityLeads(auth, '', sdkFor)).toEqual({ space: null, leads: [] });
    expect(sdkFor).not.toHaveBeenCalled();
  });

  it('reads the Space with the caller’s own SDK', async () => {
    const SpaceLeads = vi.fn().mockResolvedValue({ data: { lookupByName: { space } } });
    const sdkFor = vi.fn().mockResolvedValue({ SpaceLeads });
    const res = await getCommunityLeads(auth, 'innovatiemonitor', sdkFor);
    expect(sdkFor).toHaveBeenCalledWith(auth);
    expect(SpaceLeads).toHaveBeenCalledWith({ nameId: 'innovatiemonitor' });
    expect(res.leads).toHaveLength(3);
  });

  it('degrades to "no card" when Alkemio refuses or fails, without throwing', async () => {
    const sdkFor = vi.fn().mockResolvedValue({ SpaceLeads: vi.fn().mockRejectedValue(new Error('FORBIDDEN')) });
    expect(await getCommunityLeads(auth, 'innovatiemonitor', sdkFor)).toEqual({ space: null, leads: [] });
  });
});
