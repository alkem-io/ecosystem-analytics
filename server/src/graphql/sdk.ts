/**
 * The Alkemio SDK the services are written against, and the result types they name.
 *
 * The operations and their shapes are DEFINED by `./next/adapter.ts` (which answers them
 * from the Go server's API); the types here are inferred from it, so there is one source.
 */
import type { adapt } from './next/adapter.js';

export type Sdk = ReturnType<typeof adapt>;

type Data<K extends keyof Sdk> = Awaited<ReturnType<Sdk[K]>>['data'];

export type SpaceByHandleResult = Data<'spaceByHandle'>;
export type SpaceFaceByHandleResult = Data<'spaceFaceByHandle'>;
export type SpaceByIdResult = Data<'spaceById'>;
export type SpaceLeadsResult = Data<'spaceLeads'>;
export type UsersByIdsResult = Data<'usersByIds'>;
export type HubsResult = Data<'hubs'>;
export type HubByIdResult = Data<'hubById'>;
export type MySpacesWithMembersResult = Data<'mySpacesWithMembers'>;
export type MySpacesResult = Data<'mySpaces'>;

/** An organisation as it rides on a Space's roles. */
export type OrganizationCoreProfileFragment = NonNullable<
  NonNullable<SpaceByHandleResult['lookupByName']['space']>['community']
>['roleSet']['leadOrganizations'][number];

/** `Space.status` on the Go server, under the name the services use for it. */
export const SpaceVisibility = {
  Active: 'ACTIVE',
  Archived: 'ARCHIVED',
  Demo: 'DEMO',
  Inactive: 'INACTIVE',
} as const;
export type SpaceVisibility = (typeof SpaceVisibility)[keyof typeof SpaceVisibility];
