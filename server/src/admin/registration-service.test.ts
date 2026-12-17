/**
 * "Register an initiative": the pre-checks and the step-by-step outcome, against a faked
 * Alkemio SDK and the real settings tables.
 */
process.env.DB_PATH = ':memory:';
// The packs of the host account, not the named default pack.
process.env.VNG_REGISTRATION_CLASSIFICATION_PACK = '';
process.env.EXPLORER_ACCESS_GATE = 'none';
process.env.VNG_ACCESS_GATE = 'kenniscentruminnovatie';
process.env.VNG_ADMIN_GATE = 'beheer';
process.env.GOVTECH_ACCESS_GATE = 'none';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
vi.mock('dotenv', () => ({ default: { config: () => ({}) } }));

import { initDatabase } from '../cache/db.js';
import { loadConfig } from '../config.js';
import { initSettingsStore } from '../settings/db.js';
import { seedIfEmpty } from '../settings/seed.js';
import { getIncludedSpaces, getScope } from '../settings/store.js';
import type { AuthContext } from '../auth/middleware.js';
import {
  entitlementOf,
  parseRegistration,
  registerInitiative,
  registrationPreflight,
  type RegistrationSdk,
} from './registration-service.js';

const auth = { userId: 'u1' } as AuthContext;
const actor = { userId: 'u1', displayName: 'Manager' };
const forbidden = () => Object.assign(new Error('forbidden'), { response: { errors: [{ extensions: { code: 'FORBIDDEN' } }] } });
const ent = (over: Partial<{ isAvailable: boolean; limit: number; usage: number; enabled: boolean }> = {}) => ({
  type: 'ACCOUNT_SPACE_FREE',
  dataType: 'LIMIT',
  enabled: true,
  isAvailable: true,
  limit: 30,
  usage: 22,
  ...over,
});

function fake(over: Partial<Record<keyof RegistrationSdk, unknown>> = {}, privileges: string[] | null = ['READ', 'CREATE_SPACE']) {
  const account = {
    id: 'acc-1',
    authorization: privileges ? { myPrivileges: privileges } : null,
    host: { id: 'org-1', profile: { displayName: 'VNG KCI', url: 'https://alkem.io/organization/kci' } },
  };
  const pack = {
    id: 'pack-1',
    profile: { displayName: 'VNG classificaties', url: null },
    templatesSet: {
      classificationTemplates: [
        { id: 't-nds', profile: { displayName: 'nds-prioriteit ' } },
        { id: 't-fase', profile: { displayName: 'Fase' } },
        { id: 't-x', profile: { displayName: 'Iets anders' } },
      ],
    },
  };
  const sdk = {
    viewerAccount: vi.fn(),
    spaceHostAccount: vi.fn(async () => ({ data: { lookupByName: { space: { id: 's', account } } } })),
    organizationIdByHandle: vi.fn(),
    organizationAccount: vi.fn(),
    accountEntitlements: vi.fn(async () => ({ data: { lookup: { account: { id: 'acc-1', license: { entitlements: [ent()] } } } } })),
    packIdByHandle: vi.fn(),
    packById: vi.fn(),
    accountPacks: vi.fn(async () => ({ data: { lookup: { account: { id: 'acc-1', innovationPacks: [pack] } } } })),
    createSpace: vi.fn(async () => ({
      data: { createSpace: { id: 'new-id', nameID: 'nieuw-initiatief', visibility: 'ACTIVE', about: { profile: { displayName: 'Nieuw initiatief', url: 'https://alkem.io/nieuw-initiatief' } } } },
    })),
    addClassification: vi.fn(async () => ({ data: { addClassificationEntryFromTemplate: { id: 'e', displayLabel: '' } } })),
    deactivateSpace: vi.fn(async () => ({ data: { adminUpdateSpaceVisibility: { id: 'new-id', visibility: 'INACTIVE' } } })),
    ...over,
  };
  return sdk as unknown as RegistrationSdk & typeof sdk;
}

beforeEach(() => {
  initDatabase();
  seedIfEmpty(initSettingsStore(), { version: 1, ecosystemKey: 'vih-test', includedSpaces: ['signalen', 'gdc'] });
});

describe('entitlementOf', () => {
  it('reads the free-Space entitlement only, as Alkemio does on createSpace', () => {
    expect(entitlementOf(null).status).toBe('unknown');
    expect(entitlementOf([{ ...ent(), type: 'ACCOUNT_VIRTUAL_CONTRIBUTOR' }]).status).toBe('unknown');
    expect(entitlementOf([ent()])).toEqual({ status: 'ok', limit: 30, usage: 22, override: false });
    expect(entitlementOf([ent({ isAvailable: false, usage: 30 })]).status).toBe('no');
  });

  it('does not add the PLUS and PREMIUM entitlements to it', () => {
    const got = entitlementOf([
      ent({ isAvailable: false, limit: 3, usage: 3 }),
      { ...ent({ limit: 1, usage: 22 }), type: 'ACCOUNT_SPACE_PLUS' },
      { ...ent({ limit: 0, usage: 0, isAvailable: false }), type: 'ACCOUNT_SPACE_PREMIUM' },
    ]);
    expect(got).toEqual({ status: 'no', limit: 3, usage: 3, override: false });
  });

  it('lets a platform admin past a full account — the limit is soft', () => {
    const full = [ent({ isAvailable: false, limit: 3, usage: 25 })];
    expect(entitlementOf(full, true)).toEqual({ status: 'ok', limit: 3, usage: 25, override: true });
    expect(entitlementOf([ent()], true).override).toBe(false);
  });
});

describe('parseRegistration', () => {
  it('needs a name and trims the rest', () => {
    expect(() => parseRegistration({ displayName: ' a ' })).toThrow('NAME_REQUIRED');
    expect(() => parseRegistration({ displayName: 'Goed', tags: 'x' })).toThrow('INVALID_REQUEST');
    expect(parseRegistration({ displayName: ' Goed ', tagline: '', tags: [' a ', 'a'] })).toEqual({
      displayName: 'Goed',
      tagline: undefined,
      description: undefined,
      tags: ['a'],
    });
  });
});

describe('registrationPreflight', () => {
  it('reports host, rights, entitlement and which classifications have a template', async () => {
    const p = await registrationPreflight(auth, fake());
    expect(p.host).toEqual({ displayName: 'VNG KCI', url: 'https://alkem.io/organization/kci', source: 'included-space' });
    expect(p.rights).toBe('ok');
    expect(p.entitlement).toEqual({ status: 'ok', limit: 30, usage: 22, override: false });
    expect(p.classifications).toEqual([
      { label: 'NDS-prioriteit', available: true },
      { label: 'VNG 2030 thema', available: false },
      { label: 'Fase', available: true },
      { label: 'TRL (Technology Readiness Level)', available: false },
    ]);
    expect(p.pack?.displayName).toBe('VNG classificaties');
    expect(p.canRegister).toBe(true);
  });

  it('says no without CREATE_SPACE, and unknown when the licence is refused', async () => {
    const p = await registrationPreflight(
      auth,
      fake({ accountEntitlements: vi.fn(async () => { throw forbidden(); }) }, ['READ']),
    );
    expect(p.rights).toBe('no');
    expect(p.entitlement.status).toBe('unknown');
    expect(p.canRegister).toBe(false);
  });

  it('has no host when no Included Space shows its account', async () => {
    const p = await registrationPreflight(auth, fake({ spaceHostAccount: vi.fn(async () => { throw forbidden(); }) }));
    expect(p.host).toBeNull();
    expect(p.hostProblem).toBe('NOT_READABLE');
    expect(p.canRegister).toBe(false);
  });
});

describe('registerInitiative', () => {
  it('creates, classifies, sets inactive and adds the Space hidden', async () => {
    const sdk = fake();
    const result = await registerInitiative(auth, actor, { displayName: 'Nieuw initiatief', tagline: 'Kort' }, sdk);
    expect(sdk.createSpace).toHaveBeenCalledWith({
      spaceData: expect.objectContaining({ accountID: 'acc-1', about: { profileData: expect.objectContaining({ displayName: 'Nieuw initiatief', tagline: 'Kort' }) } }),
    });
    expect(sdk.addClassification).toHaveBeenCalledTimes(2);
    expect(sdk.addClassification).toHaveBeenCalledWith({ spaceId: 'new-id', templateId: 't-nds', displayLabel: 'NDS-prioriteit' });
    expect(result).toEqual({
      space: { nameId: 'nieuw-initiatief', displayName: 'Nieuw initiatief', url: 'https://alkem.io/nieuw-initiatief' },
      classifications: [
        { label: 'NDS-prioriteit', added: true },
        { label: 'VNG 2030 thema', added: false },
        { label: 'Fase', added: true },
        { label: 'TRL (Technology Readiness Level)', added: false },
      ],
      inactive: true,
      included: true,
    });
    const row = getIncludedSpaces().find((r) => r.nameId === 'nieuw-initiatief');
    expect(row).toMatchObject({ spaceId: 'new-id', hidden: true });
    expect(getScope().spaceNameIds).toEqual(['signalen', 'gdc']);
  });

  it('flags a Space that could not be set inactive, and still finishes', async () => {
    const result = await registerInitiative(
      auth,
      actor,
      { displayName: 'Nieuw initiatief' },
      fake({ deactivateSpace: vi.fn(async () => { throw forbidden(); }) }),
    );
    expect(result.inactive).toBe(false);
    expect(result.included).toBe(true);
  });

  it('creates nothing without rights or entitlement, or when Alkemio refuses', async () => {
    const noRights = fake({}, ['READ']);
    await expect(registerInitiative(auth, actor, { displayName: 'Nieuw' }, noRights)).rejects.toMatchObject({ status: 403, code: 'NOT_PERMITTED' });
    expect(noRights.createSpace).not.toHaveBeenCalled();

    const full = fake({ accountEntitlements: vi.fn(async () => ({ data: { lookup: { account: { id: 'acc-1', license: { entitlements: [ent({ isAvailable: false })] } } } } })) });
    await expect(registerInitiative(auth, actor, { displayName: 'Nieuw' }, full)).rejects.toMatchObject({ status: 409, code: 'NO_ENTITLEMENT' });
    expect(full.createSpace).not.toHaveBeenCalled();

    const refused = fake({ createSpace: vi.fn(async () => { throw forbidden(); }) });
    await expect(registerInitiative(auth, actor, { displayName: 'Nieuw' }, refused)).rejects.toMatchObject({ status: 403 });
    expect(getIncludedSpaces()).toHaveLength(2);
  });
});

describe('host on the manager\'s own account (VNG_REGISTRATION_HOST_OWN_ACCOUNT)', () => {
  const registration = loadConfig().dashboards.vng.registration;
  beforeEach(() => {
    registration.hostOwnAccount = true;
  });
  afterEach(() => {
    registration.hostOwnAccount = false;
  });
  const own = {
    id: 'acc-me',
    authorization: { myPrivileges: ['CREATE_SPACE'] },
    host: { id: 'u1', profile: { displayName: 'Manager', url: null } },
  };

  it('creates the Space there and never reads the Included Spaces\' host', async () => {
    const sdk = fake({ viewerAccount: vi.fn(async () => ({ data: { me: { user: { id: 'u1', account: own } } } })) });
    expect((await registrationPreflight(auth, sdk)).host?.displayName).toBe('Manager');
    await registerInitiative(auth, actor, { displayName: 'Nieuw initiatief' }, sdk);
    expect(sdk.createSpace).toHaveBeenCalledWith({ spaceData: expect.objectContaining({ accountID: 'acc-me' }) });
    expect(sdk.spaceHostAccount).not.toHaveBeenCalled();
  });

  it('refuses rather than falling back when the own account is not readable', async () => {
    const sdk = fake({ viewerAccount: vi.fn(async () => ({ data: { me: { user: { id: 'u1', account: null } } } })) });
    await expect(registerInitiative(auth, actor, { displayName: 'Nieuw initiatief' }, sdk)).rejects.toThrow('NO_HOST');
    expect(sdk.createSpace).not.toHaveBeenCalled();
  });
});
