# Alkemio API (the Go server)

The BFF talks to the Go server (`alkem-io/server-go`) only. The legacy NestJS server is
not supported: the switch was a hard cut-over, and nothing is sent to its API.

The services call a small SDK whose operations are named after the Go API
(`spaceByHandle`, `spaceMembership`, `viewer`, `spaceActivity`, …). Their **result shapes**
still date from the legacy API (`lookupByName.space`, `nameID`, `profile.tagsets`, …): the
transforms and tests are written against those, so they were kept as the BFF's internal
contract. The adapter here defines them and answers them from the Go API:

```
services / transforms / routes        call sdk.spaceByHandle(…), sdk.usersByIds(…), …
        ▼
graphql/client.ts  →  next/adapter.ts            (one function per operation)
                         └─ next/generated/graphql.ts   (the Go API's typed SDK)
```

- `schema.graphql` — the Go server's SDL, checked in. The Go server answers introspection
  only in dev mode, so codegen cannot read it from an endpoint.
- `documents/*.graphql` — every query and mutation the BFF sends (Constitution II: typed
  documents only).
- `generated/` — `pnpm run codegen`. Do not edit.
- `adapter.ts` — one function per operation: call the Go API, return the contract's shape.
- `../sdk.ts` — the `Sdk` type and the result types the services name, **inferred from
  the adapter**. Nothing generated from the legacy schema remains.

## Refreshing the schema

Take `internal/adapter/graphql/schema/*.graphql` from a checkout of `alkem-io/server-go` at
the deployed version. The files use `extend type Query`, so they must be combined into one
printable schema (graphql-js: `buildASTSchema` on the definitions with empty root types,
then `extendSchema` with the extensions, then `printSchema`). Write the result to
`schema.graphql`, then run `pnpm run codegen` and `pnpm exec tsc --noEmit`. A document
that no longer validates fails codegen.

## What differs, and how the adapter covers it

| Legacy | Go server | In the adapter |
| --- | --- | --- |
| `lookupByName.space(NAMEID)` | `resolve(url)` → `state` + `node` | routes are built from handles: `/<space>`, `…/challenges/<l1>`, `…/opportunities/<l2>` |
| FORBIDDEN error on a private Space | data, with `can.read = false` (only the "face" is served) | raises the legacy FORBIDDEN so callers fall back to the about-only read as before |
| `myPrivileges` `READ` / `READ_ABOUT` | `can { read }`, privilege `READ_META` | `READ` when `can.read`, `READ_ABOUT` whenever the node is served |
| `roleSet.memberUsers`, `leadOrganizations`, … | `members(resource)` → `{ roles, actor }` | one paged read per Space; user profiles are remembered so `usersByIds` needs no directory access |
| `roleSet.myRoles` (`MEMBER`, `ADMIN`) | `membership.roles` (`member`, `admin`) | upper-cased |
| `profile.url` absolute | `url` is a path | prefixed with `alkemio.server_url` |
| `profile.avatar.uri` | facet `profile/avatar` = `{ file_id }` | `<server>/api/files/<file_id>` — as client-web does |
| tagsets | `tags` / `skills` / `keywords` | rebuilt as `default` / `skills` / `keywords` tagsets |
| classification `cardinality`, `displayLabel` | `settings.selection`, `label` | mapped; values sorted by `sortOrder` |
| `space.subspaces` | `spaces(filter: { parent })` — the `subspaces` field on Space is always an empty list (verified on acc and dev, 2026-12-13) | one paged read per Space |
| `ClassificationValue.id` (same in every Space) | a key from the classification label + value text — the Go server gives each Space its own `Choice` ids (verified on production, 2026-12-14); the write maps the key back to the entry's own id | none |
| `about.classifications` readable with READ_ABOUT | `classifications` is `null` unless the caller may read the Space's content (`can.read`) — verified on production, 2026-12-14: 12 private GemeenteDelers subspaces | served as an empty list; the GD admin table takes its vocabulary from the Included Spaces as well |
| `activityFeedGrouped(spaceIds, limit)` | `spaceActivity(space)` per Space, 100 per page | paged per Space; kinds mapped to the legacy type names |
| `platform.library.innovationHubs` | `library(filter: INNOVATION_HUB)` | nameID = the handle in `/hub/<handle>` |
| account by id, `license.entitlements`, `CREATE_SPACE` | `Space.host.account { entitlements, canCreate }` | the account is remembered from the host read; `canCreate(space)` answers both checks |
| `createSpace(spaceData)` | `createSpace(input: { account, blueprint })` | blueprint envelope with one `space` node |
| `adminUpdateSpaceVisibility` | `setSpaceStatus(id, "deactivate")` | — |

Page sizes are **hard limits** on the Go server — a larger `first` is a `VALIDATION` error,
not a clamp. The measured values are `PAGE` in `adapter.ts`.

## Not yet verified against a signed-in session

Everything read-only was run anonymously against `dev-alkem.io` on 2026-12-11. These still
need a signed-in check on acc:

- `spaces(filter: { membership: true })` (the Explorer's "my Spaces") — anonymous is refused.
- `Space.host.account` and the registration checks — anonymous gets `null`.
- `createSpace` blueprint (tags as `core.tags` labels are taken from how posts carry them),
  `addClassification`, `setSpaceStatus`, `updateClassification`.
- `search` for Spaces returned no Space hits on dev; the admin's "add a Space" box also
  matches the manager's own Spaces and an exact handle, which do not depend on it.
- Handles: the importer re-mints them, so a configured nameID (access gate, included
  Spaces, `gemeentedelers`, innovation pack) may differ after the migration.
