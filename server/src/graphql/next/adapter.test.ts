import { describe, expect, it, vi } from 'vitest';
import { adapt } from './adapter.js';
import type { Sdk as NextSdk } from './generated/graphql.js';

const res = <T>(data: T) => Promise.resolve({ data, headers: new Headers(), status: 200 });
const page = <T>(nodes: T[], hasNextPage = false) => ({
  edges: nodes.map((node) => ({ node })),
  pageInfo: { hasNextPage, endCursor: hasNextPage ? 'c' : null },
});

const space = (over: Record<string, unknown> = {}) => ({
  entityType: 'space',
  id: 's1',
  handle: 'atlas',
  url: '/atlas',
  depth: 0,
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00Z',
  isContentPublic: true,
  tags: ['ai'],
  about: {
    displayName: 'Atlas',
    tagline: 'tag',
    location: { city: 'Utrecht', country: 'NL', lat: 52.1, lng: 5.1 },
    visuals: [
      { name: 'avatar', value: null },
      { name: 'card', value: { file_id: 'f-card' } },
    ],
  },
  can: { privileges: ['READ', 'READ_META'], read: true, update: false },
  classifications: [
    {
      id: 'c1',
      label: 'NDS',
      settings: { selection: 'many', visible: true, order: 2 },
      values: [
        { id: 'v2', value: 'B', sortOrder: 2 },
        { id: 'v1', value: 'A', sortOrder: 1 },
      ],
      selected: [{ id: 'v1', value: 'A', sortOrder: 1 }],
    },
  ],
  host: { id: 'org1' },
  ...over,
});

const user = { id: 'u1', actorType: 'user', url: '/user/jan', handle: 'jan', skills: ['x'], keywords: [], about: { displayName: 'Jan', location: null, visuals: [{ name: 'avatar', value: { file_id: 'f1' } }] } };
const org = { id: 'o1', actorType: 'organization', url: '/organization/gem', handle: 'gem', tags: ['t'], about: { displayName: 'Gem', location: null, visuals: [] } };

function sdkWith(over: Partial<Record<keyof NextSdk, unknown>>) {
  const next = {
    NextMembers: vi.fn(() =>
      res({ members: page([{ roles: ['member', 'admin'], actor: user }, { roles: ['lead'], actor: org }]) }),
    ),
    NextSubspaces: vi.fn(() => res({ spaces: page([]) })),
    ...over,
  } as unknown as NextSdk;
  return { next, sdk: adapt(next, { serverUrl: 'https://alkem.io/' }) as any };
}

describe('the services SDK over the Go server API', () => {
  it('maps a readable Space, its roles, images and classifications', async () => {
    const { sdk } = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'OK', node: space() } })) });
    const s = (await sdk.spaceByHandle({ nameId: 'atlas' })).data.lookupByName.space;
    expect(s).toMatchObject({ id: 's1', nameID: 'atlas', level: 'L0', visibility: 'ACTIVE' });
    expect(s.about.profile).toMatchObject({
      displayName: 'Atlas',
      url: 'https://alkem.io/atlas',
      avatar: { uri: 'https://alkem.io/api/files/f-card?size=card' },
      location: { city: 'Utrecht', country: 'NL', geoLocation: { latitude: 52.1, longitude: 5.1 } },
      tagsets: [{ name: 'default', tags: ['ai'] }],
    });
    expect(s.about.membership.myPrivileges).toEqual(expect.arrayContaining(['READ', 'READ_ABOUT']));
    expect(s.about.classifications[0]).toMatchObject({
      displayLabel: 'NDS',
      cardinality: 'MULTI_SELECT',
      // Value ids are keys from the label + value text: the same in every Space.
      values: [{ id: 'cv:nds/a', label: 'A' }, { id: 'cv:nds/b', label: 'B' }],
      selectedValueIDs: ['cv:nds/a'],
    });
    expect(s.community.roleSet.memberUsers).toEqual([{ id: 'u1' }]);
    expect(s.community.roleSet.adminUsers).toEqual([{ id: 'u1' }]);
    expect(s.community.roleSet.leadOrganizations[0]).toMatchObject({ id: 'o1', nameID: 'gem' });
    expect(s.account.host.id).toBe('org1');
  });

  it('reads subspaces through the parent filter, page by page', async () => {
    // `Space.subspaces` is always empty on the Go server; `spaces(filter: { parent })` is not.
    const child = (id: string) => space({ id, handle: id, url: `/atlas/challenges/${id}`, depth: 1 });
    const NextSubspaces = vi.fn((v: { parent: string; after?: string | null }) =>
      res({
        spaces: v.after
          ? { pageInfo: { hasNextPage: false, endCursor: null }, edges: [{ node: child('c2') }] }
          : { pageInfo: { hasNextPage: true, endCursor: 'x' }, edges: [{ node: child('c1') }] },
      }),
    );
    const { sdk } = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'OK', node: space() } })), NextSubspaces });
    const s = (await sdk.spaceByHandle({ nameId: 'atlas' })).data.lookupByName.space;
    expect(s.subspaces.map((c: { nameID: string }) => c.nameID)).toEqual(['c1', 'c2']);
    expect(NextSubspaces.mock.calls[0][0]).toMatchObject({ parent: 's1' });
  });

  it('answers usersByIds from the role holders already read', async () => {
    const NextActorsByIds = vi.fn(() => Promise.reject(new Error('forbidden')));
    const { sdk } = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'OK', node: space() } })), NextActorsByIds });
    await sdk.spaceByHandle({ nameId: 'atlas' });
    const { users } = (await sdk.usersByIds({ ids: ['u1'] })).data;
    expect(users[0]).toMatchObject({ id: 'u1', nameID: 'jan', profile: { avatar: { uri: 'https://alkem.io/api/files/f1?size=small' } } });
    expect(users[0].profile.tagsets).toEqual([expect.objectContaining({ name: 'skills', tags: ['x'] })]);
    expect(NextActorsByIds).not.toHaveBeenCalled();
    // An id nobody read, and a directory the caller may not use: absent, not an error.
    expect((await sdk.usersByIds({ ids: ['u1', 'u9'] })).data.users).toHaveLength(1);
  });

  it('raises the legacy FORBIDDEN for a Space served face-only, and for a refused one', async () => {
    const faceOnly = space({ can: { privileges: ['READ_META'], read: false, update: false } });
    const a = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'OK', node: faceOnly } })) });
    await expect(a.sdk.spaceByHandle({ nameId: 'atlas' })).rejects.toMatchObject({
      response: { errors: [{ extensions: { code: 'FORBIDDEN' } }] },
    });
    // …while the about-only read the caller falls back to is served.
    const about = (await a.sdk.spaceFaceByHandle({ nameId: 'atlas' })).data.lookupByName.space;
    expect(about.about.membership.myPrivileges).toContain('READ_ABOUT');
    expect(about.about.membership.myPrivileges).not.toContain('READ');

    const b = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'FORBIDDEN', node: null } })) });
    await expect(b.sdk.spaceByHandle({ nameId: 'x' })).rejects.toMatchObject({
      response: { errors: [{ extensions: { code: 'FORBIDDEN' } }] },
    });
    const c = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'NOT_FOUND', node: null } })) });
    expect((await c.sdk.spaceByHandle({ nameId: 'x' })).data.lookupByName.space).toBeNull();
  });

  it('addresses a subspace by its route and reports the roles the caller holds in it', async () => {
    const NextSpaceGate = vi.fn(() =>
      res({ resolve: { state: 'OK', node: { entityType: 'space', id: 'g', url: '/a/challenges/b', about: { displayName: 'G' }, membership: { roles: ['member', 'admin'] } } } }),
    );
    const { sdk } = sdkWith({ NextSpaceGate });
    const out = (await sdk.spaceMembership({ path: ['a', 'b'] })).data;
    expect(NextSpaceGate).toHaveBeenCalledWith({ url: '/a/challenges/b' });
    expect(out.space.community.roleSet.myRoles).toEqual(['MEMBER', 'ADMIN']);
    await sdk.spaceMembership({ path: ['a', 'b', 'c'] });
    expect(NextSpaceGate).toHaveBeenLastCalledWith({ url: '/a/challenges/b/opportunities/c' });
  });

  it('pages activity at the accepted size, through empty pages, and maps the types', async () => {
    const entry = (id: string, type: string, actor: unknown) => ({ id, type, createdAt: 't', actor, space: { id: 's1' }, payload: { refs: { actors: ['hidden'] } } });
    const NextSpaceActivity = vi
      .fn()
      .mockReturnValueOnce(res({ spaceActivity: page([], true) }))
      .mockReturnValueOnce(res({ spaceActivity: page([entry('a1', 'post-created', { id: 'u1', actorType: 'user' }), entry('a2', 'member-joined', null)]) }));
    const { sdk } = sdkWith({ NextSpaceActivity });
    const out = (await sdk.spaceActivity({ args: { spaceIds: ['s1'], limit: 5000, types: ['CALLOUT_POST_CREATED', 'MEMBER_JOINED'] } })).data.activityFeedGrouped;
    expect(NextSpaceActivity).toHaveBeenCalledTimes(2);
    expect(NextSpaceActivity.mock.calls[0][0]).toMatchObject({ space: 's1', first: 100, types: ['post-created', 'member-joined'] });
    expect(out[0]).toMatchObject({ id: 'a1', type: 'CALLOUT_POST_CREATED', triggeredBy: { id: 'u1' }, space: { id: 's1' } });
    expect(out[1]).toMatchObject({ type: 'MEMBER_JOINED', triggeredBy: { id: 'hidden' }, actor: { id: 'hidden' }, actorType: 'USER' });
  });

  it('reads a hub with its handle from the route and its curated Spaces in order', async () => {
    const hub = {
      entityType: 'innovation_hub', id: 'h1', url: '/hub/vih', subdomain: 'vng', about: { displayName: 'VIH' },
      curated: [
        { sortOrder: 2, node: { entityType: 'space', id: 'b', handle: 'b', status: 'ACTIVE', about: { displayName: 'B' } } },
        { sortOrder: 1, node: { entityType: 'space', id: 'a', handle: 'a', status: 'DEMO', about: { displayName: 'A' } } },
      ],
    };
    const { sdk } = sdkWith({ NextHubs: vi.fn(() => res({ library: page([hub]) })) });
    const hubs = (await sdk.hubs()).data.platform.library.innovationHubs;
    expect(hubs[0]).toMatchObject({ id: 'h1', nameID: 'vih' });
    expect(hubs[0].spaceListFilter.map((s: { nameID: string }) => s.nameID)).toEqual(['a', 'b']);
  });

  it('never returns a list that was cut short as complete', async () => {
    // The server says there is more, but hands back the same cursor: the role set would
    // silently miss people, so the read fails instead.
    const stuck = { pageInfo: { hasNextPage: true, endCursor: 'same' }, edges: [{ node: { roles: ['member'], actor: user } }] };
    const NextMembers = vi.fn(() => res({ members: stuck }));
    const { sdk } = sdkWith({ NextSpaceByUrl: vi.fn(() => res({ resolve: { state: 'OK', node: space() } })), NextMembers });
    await expect(sdk.spaceByHandle({ nameId: 'atlas' })).rejects.toThrow(/incomplete/);
    expect(NextMembers).toHaveBeenCalledTimes(2);
  });

  it('hands a partial answer on in the contract shape, with the server errors', async () => {
    // graphql-request throws when a response carries errors, with the Go-shaped data on it.
    const partial = Object.assign(new Error('nested field refused'), {
      response: { status: 200, data: { resolve: { state: 'OK', node: space() } }, errors: [{ message: 'nested field refused', path: ['resolve', 'node', 'host'], extensions: { code: 'FORBIDDEN' } }] },
    });
    const { sdk } = sdkWith({ NextSpaceByUrl: vi.fn(() => Promise.reject(partial)) });
    const err = await sdk.spaceByHandle({ nameId: 'atlas' }).catch((e: unknown) => e);
    expect(err.response.errors).toEqual([expect.objectContaining({ extensions: { code: 'FORBIDDEN' } })]);
    // What the services' recovery reads: lookupByName, not resolve.
    expect(err.response.data.lookupByName.space).toMatchObject({ nameID: 'atlas', community: { roleSet: { memberUsers: [{ id: 'u1' }] } } });

    // Partial data that cannot be mapped: the original error, untouched.
    const unusable = Object.assign(new Error('boom'), { response: { status: 200, data: { resolve: null }, errors: [{ message: 'boom' }] } });
    const b = sdkWith({ NextSpaceByUrl: vi.fn(() => Promise.reject(unusable)) });
    await expect(b.sdk.spaceByHandle({ nameId: 'atlas' })).rejects.toBe(unusable);

    // A failed mutation is never continued past.
    const refused = Object.assign(new Error('refused'), { response: { status: 200, data: { setSpaceStatus: null }, errors: [{ message: 'refused' }] } });
    const c = sdkWith({ NextSetSpaceStatus: vi.fn(() => Promise.reject(refused)) });
    await expect(c.sdk.deactivateSpace({ spaceId: 's1' })).rejects.toBe(refused);
  });

  it('keeps the readable hubs when one curated Space is refused', async () => {
    const hub = (id: string, curated: unknown) => ({ entityType: 'innovation_hub', id, url: `/hub/${id}`, subdomain: `${id}-alias`, about: { displayName: id }, curated });
    const partial = Object.assign(new Error('curated refused'), {
      response: {
        status: 200,
        data: { library: page([hub('h1', null), hub('h2', [{ sortOrder: 1, node: null }, { sortOrder: 2, node: { entityType: 'space', id: 'a', handle: 'a', status: 'ACTIVE', about: { displayName: 'A' } } }])]) },
        errors: [{ message: 'curated refused', extensions: { code: 'FORBIDDEN' } }],
      },
    });
    const { sdk } = sdkWith({ NextHubs: vi.fn(() => Promise.reject(partial)) });
    const err = await sdk.hubs().catch((e: unknown) => e);
    const hubs = err.response.data.platform.library.innovationHubs;
    expect(hubs.map((h: { nameID: string }) => h.nameID)).toEqual(['h1', 'h2']);
    expect(hubs[1].spaceListFilter.map((x: { nameID: string }) => x.nameID)).toEqual(['a']);
  });

  it('finds a hub by its legacy subdomain when the handle differs', async () => {
    const hub = { entityType: 'innovation_hub', id: 'h1', url: '/hub/actual-handle', subdomain: 'legacy-alias', about: { displayName: 'H' }, curated: [] };
    const { sdk } = sdkWith({
      NextResolveId: vi.fn(() => res({ resolve: { state: 'NOT_FOUND', node: null } })),
      NextHubs: vi.fn(() => res({ library: page([hub]) })),
    });
    expect((await sdk.hubIdByHandle({ nameId: 'legacy-alias' })).data.lookupByName.innovationHub).toBe('h1');
    expect((await sdk.hubIdByHandle({ nameId: 'actual-handle' })).data.lookupByName.innovationHub).toBe('h1');
    expect((await sdk.hubIdByHandle({ nameId: 'nope' })).data.lookupByName.innovationHub).toBeNull();
  });

  it('names the Spaces whose activity failed instead of failing or shortening the rest', async () => {
    const entry = (id: string) => ({ id, type: 'post-created', createdAt: 't', actor: { id: 'u1', actorType: 'user' }, space: { id: 's1' }, payload: null });
    const NextSpaceActivity = vi.fn((v: { space: string }) =>
      v.space === 'bad' ? Promise.reject(new Error('page failed')) : res({ spaceActivity: page([entry('a1')]) }),
    );
    const { sdk } = sdkWith({ NextSpaceActivity });
    const out = (await sdk.spaceActivity({ args: { spaceIds: ['s1', 'bad'], limit: 5000 } })).data;
    expect(out.activityFeedGrouped.map((e: { id: string }) => e.id)).toEqual(['a1']);
    expect(out.failedSpaceIds).toEqual(['bad']);
    // Nothing readable at all is still an error.
    await expect(sdk.spaceActivity({ args: { spaceIds: ['bad'], limit: 5000 } })).rejects.toThrow('page failed');
  });

  it('bounds activity on the entries seen, so an empty page does not cost a full one', async () => {
    const entry = (id: string) => ({ id, type: 'post-created', createdAt: 't', actor: { id: 'u1', actorType: 'user' }, space: { id: 's1' }, payload: null });
    const full = (n: number, more: boolean) => ({ pageInfo: { hasNextPage: more, endCursor: `c${n}` }, edges: Array.from({ length: 100 }, (_, i) => ({ node: entry(`e${n}-${i}`) })) });
    const NextSpaceActivity = vi
      .fn()
      .mockReturnValueOnce(res({ spaceActivity: { pageInfo: { hasNextPage: true, endCursor: 'c0' }, edges: [] } }))
      .mockReturnValueOnce(res({ spaceActivity: full(1, true) }))
      .mockReturnValueOnce(res({ spaceActivity: full(2, true) }));
    const { sdk } = sdkWith({ NextSpaceActivity });
    // A limit of 200 is two pages of entries: the empty first page must not use one up.
    const out = (await sdk.spaceActivity({ args: { spaceIds: ['s1'], limit: 200 } })).data.activityFeedGrouped;
    expect(out).toHaveLength(200);
    expect(NextSpaceActivity).toHaveBeenCalledTimes(3);
  });

  it('serves no GemeenteDelers layer for a Space the caller sees only the face of', async () => {
    const gd = (read: boolean) => ({ resolve: { state: 'OK', node: { entityType: 'space', id: 'gd', handle: 'gemeentedelers', can: { read } } } });
    const NextSpacePosts = vi.fn(() => res({ spacePosts: page([]) }));
    const child = space({ id: 'c1', handle: 'c1', url: '/gemeentedelers/challenges/c1', depth: 1 });
    const NextSubspaces = vi.fn(() => res({ spaces: page([child]) }));
    const face = sdkWith({ NextGdSpace: vi.fn(() => res(gd(false))), NextSpacePosts, NextSubspaces });
    // "No posts" would read as "migration complete": an unreadable Space is no Space.
    expect((await face.sdk.spacePostsAndSubspaces({ nameId: 'gemeentedelers' })).data.lookupByName.space).toBeNull();
    expect(NextSpacePosts).not.toHaveBeenCalled();
    const readable = sdkWith({ NextGdSpace: vi.fn(() => res(gd(true))), NextSpacePosts, NextSubspaces });
    expect((await readable.sdk.spacePostsAndSubspaces({ nameId: 'gemeentedelers' })).data.lookupByName.space.subspaces).toHaveLength(1);
  });

  it('reports a creation refused for lack of entitlement even when no entitlement is served', async () => {
    const account = { id: 'acc', entitlements: [], canCreate: [{ kind: 'space', allowed: false, reason: 'ENTITLEMENT' }], hosted: { packs: [] } };
    const { sdk } = sdkWith({ NextSpaceHost: vi.fn(() => res({ resolve: { state: 'OK', node: { entityType: 'space', id: 's1', host: { id: 'o1', account } } } })) });
    await sdk.spaceHostAccount({ nameId: 'atlas' });
    const ent = (await sdk.accountEntitlements({ accountId: 'acc' })).data.lookup.account.license.entitlements;
    expect(ent).toEqual([expect.objectContaining({ type: 'ACCOUNT_SPACE_FREE', isAvailable: false })]);
  });

  it('answers the registration checks from the host account', async () => {
    const account = (allowed: boolean, reason: string | null, usage: number) => ({
      id: 'acc',
      entitlements: [{ name: 'account-space-free', limit: 4, usage }],
      canCreate: [{ kind: 'space', allowed, reason }],
      hosted: { packs: [] },
    });
    const host = (a: unknown) => ({ resolve: { state: 'OK', node: { entityType: 'space', id: 's1', host: { id: 'o1', url: '/organization/gem', about: { displayName: 'Gem' }, account: a } } } });

    const room = sdkWith({ NextSpaceHost: vi.fn(() => res(host(account(true, null, 1)))) });
    const acc = (await room.sdk.spaceHostAccount({ nameId: 'atlas' })).data.lookupByName.space.account;
    expect(acc).toMatchObject({ id: 'acc', authorization: { myPrivileges: ['CREATE_SPACE'] }, host: { id: 'o1' } });
    const ent = (await room.sdk.accountEntitlements({ accountId: 'acc' })).data.lookup.account.license.entitlements;
    expect(ent).toEqual([{ type: 'ACCOUNT_SPACE_FREE', dataType: 'LIMIT', enabled: true, isAvailable: true, limit: 4, usage: 1 }]);

    // Full, and refused for capacity: the right is there, the room is not.
    const full = sdkWith({ NextSpaceHost: vi.fn(() => res(host(account(false, 'ENTITLEMENT', 4)))) });
    const fullAcc = (await full.sdk.spaceHostAccount({ nameId: 'atlas' })).data.lookupByName.space.account;
    expect(fullAcc.authorization.myPrivileges).toEqual(['CREATE_SPACE']);
    expect((await full.sdk.accountEntitlements({ accountId: 'acc' })).data.lookup.account.license.entitlements[0].isAvailable).toBe(false);

    // Full but allowed: the caller may exceed capacity.
    const over = sdkWith({ NextSpaceHost: vi.fn(() => res(host(account(true, null, 25)))) });
    expect((await over.sdk.spaceHostAccount({ nameId: 'atlas' })).data.lookupByName.space.account.authorization.myPrivileges).toContain('PLATFORM_ADMIN');

    // No rights at all, and an account the caller cannot see.
    const none = sdkWith({ NextSpaceHost: vi.fn(() => res(host(account(false, 'PRIVILEGE', 1)))) });
    expect((await none.sdk.spaceHostAccount({ nameId: 'atlas' })).data.lookupByName.space.account.authorization.myPrivileges).toEqual([]);
    const hidden = sdkWith({ NextSpaceHost: vi.fn(() => res(host(null))) });
    expect((await hidden.sdk.spaceHostAccount({ nameId: 'atlas' })).data.lookupByName.space.account).toBeNull();
  });

  it('creates a Space from a blueprint and writes a classification selection', async () => {
    const NextCreateSpace = vi.fn((_v: { input: unknown }) => res({ createSpace: { node: { id: 'n', handle: 'nieuw', url: '/nieuw', status: 'ACTIVE', about: { displayName: 'Nieuw' } } } }));
    const NextUpdateClassification = vi.fn(() => res({ updateClassification: { classifications: [{ id: 'c1', label: 'NDS', selected: [{ id: 'v2', value: 'B' }] }] } }));
    const NextSpaceByUrl = vi.fn(() => res({ resolve: { state: 'OK', node: space() } }));
    const { sdk } = sdkWith({ NextCreateSpace, NextUpdateClassification, NextSpaceByUrl });
    const created = (await sdk.createSpace({ spaceData: { accountID: 'acc', about: { profileData: { displayName: 'Nieuw', tags: ['2026'] } } } })).data.createSpace;
    expect(created).toMatchObject({ id: 'n', nameID: 'nieuw', about: { profile: { url: 'https://alkem.io/nieuw' } } });
    expect(NextCreateSpace.mock.calls[0][0].input).toMatchObject({
      account: 'acc',
      blueprint: { v: 1, root: 's', nodes: [{ key: 's', type: 'space', profile: { display_name: 'Nieuw' } }], labels: [{ owner: 's', value_text: '2026' }] },
    });
    // The write takes value keys and sends this entry's own Choice ids, known from a read.
    await expect(sdk.updateClassification({ entryId: 'never-read', selectedValueIDs: ['cv:nds/b'] })).rejects.toThrow(/not known/);
    await sdk.spaceByHandle({ nameId: 'atlas' });
    const sel = (await sdk.updateClassification({ entryId: 'c1', selectedValueIDs: ['cv:nds/b'] })).data.updateClassificationEntrySelection;
    expect(NextUpdateClassification).toHaveBeenCalledWith({ id: 'c1', selected: ['v2'] });
    expect(sel).toEqual({ id: 'c1', selectedValueIDs: ['cv:nds/b'] });
  });
});
