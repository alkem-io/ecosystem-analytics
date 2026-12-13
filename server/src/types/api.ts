import type { ActivityTier, ClassificationEntryInput, GraphDataset } from './graph.js';

/** A selectable L0 Space returned by the BFF */
export interface SpaceSelectionItem {
  id: string;
  nameId: string;
  displayName: string;
  role: 'MEMBER' | 'LEAD';
  /** Content visibility (public/private) derived from `about.isContentPublic`. */
  visibility: 'PUBLIC' | 'PRIVATE';
  /** Lifecycle status of the space (ACTIVE/ARCHIVED/DEMO/INACTIVE) — shown as a badge. */
  status: 'ACTIVE' | 'ARCHIVED' | 'DEMO' | 'INACTIVE';
}

/** Request body for graph generation */
export interface GraphGenerationRequest {
  spaceIds: string[];
  /**
   * Of `spaceIds`, the Spaces loaded only as CONTEXT — the VNG Ecosystem tab's
   * orchestrator candidates (e.g. `kenniscentruminnovatie`), which the monitor does not report
   * on. They are in the dataset (the Ecosystem map draws them) but the dashboard counts
   * bundle leaves them out: no phase / NDS / VNG-2030 bar, gemeente distribution or city
   * series counts them. Feature 027 fix.
   */
  contextSpaceIds?: string[];
  forceRefresh?: boolean;
  /**
   * Which dashboard is asking (feature 020). Selects that app's classification
   * designations for the node-level category enrichment, so the Initiatives/Cities
   * columns agree with the app's own Dashboard tab. Defaults to the VNG profile —
   * `/api/graph/generate` is shared by every SPA, including the Explorer, which has
   * no dashboard profile of its own.
   */
  app?: string;
  /** Fold in the GemeenteDelers initiative layer (feature 016, US10/FR-039). */
  includeInitiatives?: boolean;
  /**
   * Fold activity-derived fields in (edges' `activityTier`, node activity counts, the
   * activity timeline, activity-based metrics/insights). Feature 025: DEFAULT TRUE on
   * the JSON path so the Explorer's output is unchanged; the dashboards' stream sends
   * `false` and fetch activity on demand via `POST /api/graph/activity`.
   */
  includeActivity?: boolean;
  /**
   * Merge the extended organisation profile (description, tagline, website, contact
   * email, references, associate count) into ORGANIZATION nodes. Feature 025: DEFAULT
   * TRUE on the JSON path (Explorer unchanged); the dashboards send `false` and load
   * the extended profile on demand via `POST /api/graph/organizations`.
   */
  includeExtendedProfiles?: boolean;
}

// --- Feature 025 — unified data loading -------------------------------------

/** The items a dashboard load plan can contain (data-model §2). */
export type LoadItemKey =
  | 'spaces'
  | 'gd-initiatives'
  | 'activity'
  | 'organizations'
  | 'gemeente-locations'
  | 'community-leads';

/** Lifecycle of one load item. Items never move backwards. */
export type LoadStage = 'queued' | 'loading' | 'processing' | 'done' | 'failed';

/** User-safe failure description; `key` is an i18n key, never a raw error string. */
export interface LoadError {
  key: string;
  detail?: string;
}

/**
 * One progress event on the streamed `POST /api/graph/generate` response
 * (contracts/api-graph-generate-stream.md). `stage` reports work in progress,
 * `item` reports an item finishing, `result`/`error` are terminal.
 */
export type LoadEvent =
  | {
      type: 'stage';
      item: LoadItemKey;
      stage: 'loading' | 'processing';
      done?: number;
      total?: number;
      /** nameId of the Space currently being fetched (loading stage only). */
      current?: string;
    }
  | { type: 'item'; item: LoadItemKey; stage: 'done' | 'failed'; error?: LoadError }
  | { type: 'result'; dataset: GraphDataset; dashboard?: DashboardCountsBundle }
  | { type: 'error'; error: LoadError };

/**
 * The dashboard counts computed by the BFF from the SAME dataset it returns, in both
 * GD variants where the GD layer is loaded, so the Dashboard/Funnel toggles become a
 * browser-side choice rather than a request (FR-015, research R4).
 */
export interface DashboardCountsBundle {
  categories: { base: VngDashboardResponse; withGd?: VngDashboardResponse };
  distribution: {
    base: Pick<VngDashboardResponse, 'gemeenteDistribution' | 'cityPopulation'>;
    withGd?: Pick<VngDashboardResponse, 'gemeenteDistribution' | 'cityPopulation'>;
  };
}

/** `POST /api/graph/generate` response when the caller asks for the bundle. */
export interface GraphGenerationBundle {
  dataset: GraphDataset;
  dashboard?: DashboardCountsBundle;
}

/** `POST /api/graph/activity` request (contracts/api-graph-activity.md). */
export interface ActivityRequest {
  spaceIds: string[];
  forceRefresh?: boolean;
}

/** Per-period contribution counts for one Space, plus the tier those counts place it in. */
export interface ActivityPeriodCountsItem {
  day: number;
  week: number;
  month: number;
  total: number;
  tier: ActivityTier;
}

/** The on-demand activity item — the counts the Initiatives table shows. */
export interface ActivityItem {
  /** Keyed by Space id (L0/L1/L2). */
  bySpace: Record<string, ActivityPeriodCountsItem>;
  /**
   * Per L0 Space id: when the last recorded event in the Space OR any of its subspaces
   * happened; `null` when its feed was read and holds none. A Space whose feed (or
   * content) the viewer could not read has NO entry — nothing may be claimed about it.
   */
  lastAt: Record<string, string | null>;
  fetchedAt: string;
  /** Spaces whose activity feed could not be read (rendered as "unavailable"). */
  unavailable: string[];
}

/** `POST /api/graph/organizations` request (contracts/api-graph-organizations.md). */
export interface OrganizationsRequest {
  ids: string[];
}

/** Extended organisation profile — fetched on demand, cached per organisation. */
export interface ExtendedOrganizationProfile {
  id: string;
  description: string | null;
  tagline: string | null;
  website: string | null;
  contactEmail: string | null;
  references?: { name: string; uri: string }[];
  associateCount?: number;
  /** Display name of the first owner, when readable. */
  owner?: string | null;
}

/** `POST /api/graph/organizations` response. */
export interface OrganizationsResponse {
  organizations: Record<string, ExtendedOrganizationProfile>;
  /** Ids the viewer cannot read (or that do not exist). */
  missing: string[];
}

/**
 * A GemeenteDelers initiative, from either place the corpus lives.
 *
 * `subspace` is the canonical form: one L1 subspace of the GD space per initiative,
 * categorised by real Alkemio Classifications. `post` is the original Knowledge-Base
 * callout on the GD space itself — still read, but dropped wherever a subspace
 * supersedes it (`transform/gd-initiative-sources.ts`).
 */
export interface GdInitiativeInput {
  /** Subspace / callout UUID (becomes the INITIATIVE node id). */
  id: string;
  /** Subspace / callout nameID (alkemio_nameid). */
  nameId: string;
  source: 'subspace' | 'post';
  displayName: string;
  /** Free-text description — the associated gemeentes are mentioned in here. */
  description: string;
  /** Flat free-text tags (themes, submission year, sdg-NN, award classifications). */
  tags: string[];
  /** Original vng.nl source link, if present. */
  sourceUrl?: string | null;
  /** The subspace's page on Alkemio (subspaces only). */
  url?: string | null;
  /**
   * The subspace's raw Alkemio Classifications (subspaces only). When present they —
   * not the tags — place the initiative in the NDS / VNG-2030 categories, exactly as
   * for a selected Space. Internal: stripped before a dataset reaches the browser.
   */
  classificationEntries?: ClassificationEntryInput[];
}

/**
 * A mismatch between a dimension's live Alkemio vocabulary and the set this build
 * expects (`server/src/transform/expected-vocabularies.ts`).
 *
 * Advisory only: the chart still renders every live value and every count is unaffected.
 * This exists so an unreviewed vocabulary change is visible under the chart instead of
 * showing up as unexplained extra bars.
 */
export interface VocabularyDrift {
  /** Which chart this belongs under: `nds`, `vng2030` or `phase`. */
  dimension: 'nds' | 'vng2030' | 'phase';
  /** Labels Alkemio has that this build does not expect. Rendered and counted regardless. */
  unexpected: string[];
  /** Labels this build expects that Alkemio's vocabulary no longer has — usually a rename. */
  missing: string[];
}

/** Dimension key → category counts for the VNG dashboard. */
export interface DashboardDimension {
  key: string;
  /**
   * Each category carries its total count plus the names of the entities in it (for
   * tooltips), split into the selected-spaces and GD-initiative sources so the chart
   * can render them as stacked segments. The synthetic `uncategorised` category
   * (entities matching no category in THIS dimension) is always present and is the
   * FIRST entry, so its bar sits in the same leading position across both charts.
   */
  categories: {
    /**
     * A `ClassificationValue.id` (feature 020) — the stable aggregation key, copied
     * verbatim into every Space's snapshot so it is comparable across Spaces — or the
     * literal `uncategorised`. OPAQUE to the client: never parse it, never display it.
     */
    key: string;
    /**
     * The value's label as authored in Alkemio, rendered verbatim (FR-024). `null` for
     * the synthetic `uncategorised` bucket, which the client localises itself.
     */
    label: string | null;
    count: number;
    items: string[];
    /** Names contributed by selected spaces (the base stack segment). */
    spacesItems: string[];
    /** Names contributed by GD initiatives (the GD segment; empty unless gdIncluded). */
    gdItems: string[];
    /** Count of the selected-spaces segment (= spacesItems.length). */
    spacesCount: number;
    /** Count of the GD-initiatives segment (= gdItems.length). */
    gdCount: number;
  }[];
}

/**
 * Distribution of initiatives by the number of associated gemeentes, bucketed into
 * fixed ranges. Each bucket is split into Groei (selected spaces) and GD
 * (GemeenteDelers initiatives) so the frontend can render a stacked bar.
 */
export interface GemeenteDistribution {
  /** True when GD initiatives were folded into the counts (the GD checkbox). */
  gdIncluded: boolean;
  buckets: {
    /** Range label, e.g. "1-3", "50+". */
    key: string;
    /** Count of Groei initiatives (selected spaces) whose gemeente-count is in range. */
    groei: number;
    /** Count of GD initiatives whose gemeente-count is in range (0 unless gdIncluded). */
    gd: number;
    /** Names of the Groei initiatives in this bucket (for the hover tooltip). */
    groeiItems: string[];
    /** Names of the GD initiatives in this bucket (for the hover tooltip). */
    gdItems: string[];
  }[];
}

/**
 * NDS × VNG-2030 cross-tab for the bubble-matrix chart (the 4th dashboard chart).
 *
 * Each initiative is placed at a single (nds, vng2030) intersection using its PRIMARY
 * category on each axis — the first category it maps into (in tag order), or the
 * synthetic `uncategorised` slot when it maps into none. Initiatives carrying more than
 * one category on either axis are additionally listed in `multiCategoryItems` so the
 * detail below the chart can surface everything the primary-only placement omits.
 */
export interface CategoryMatrix {
  /**
   * Ordered NDS axis categories (Y axis) — `uncategorised` leads, mirroring the bar
   * charts. Carries the label so the axis renders without a client-side lookup.
   */
  ndsCategories: { key: string; label: string | null }[];
  /** Ordered VNG-2030 axis categories (X axis) — `uncategorised` leads. */
  vng2030Categories: { key: string; label: string | null }[];
  /** One entry per occupied intersection (count > 0). */
  cells: {
    /** Primary NDS category key (row). */
    nds: string;
    /** Primary VNG-2030 category key (column). */
    vng2030: string;
    /** Number of initiatives at this intersection (= spacesItems + gdItems lengths). */
    count: number;
    /** Names contributed by selected spaces (Groei). */
    spacesItems: string[];
    /** Names contributed by GD initiatives (empty unless gdIncluded). */
    gdItems: string[];
  }[];
  /** Initiatives with more than one category on either axis (for the detail list). */
  multiCategoryItems: {
    label: string;
    source: 'spaces' | 'gd';
    /** All NDS category keys this initiative maps into (never `uncategorised`). */
    nds: string[];
    /** All VNG-2030 category keys this initiative maps into (never `uncategorised`). */
    vng2030: string[];
  }[];
}

/**
 * Number of Groei initiatives in each growth phase ("groeifase"). The phase list is a
 * fixed in-app constant (`server/src/services/groei-phases.ts`), so `phases` is always
 * in pipeline order (pre-intake → beheer) and includes phases with count 0.
 */
export interface PhaseDistribution {
  phases: {
    /** `ClassificationValue.id` of the phase, or `unknown` for the trailing bucket. */
    key: string;
    /** The phase's label as authored in Alkemio; `null` for the `unknown` bucket. */
    label: string | null;
    /**
     * Position in the phase vocabulary's AUTHORED order (feature 020) — an ordering
     * hint only, never a fixed phase identity. `null` for the `unknown` bucket.
     */
    nr: number | null;
    count: number;
    /** Names of the initiatives in this phase (for the hover tooltip). */
    items: string[];
    /**
     * Their ids (the Space node ids), in no particular order — for a view that breaks the
     * counts down further and must place every initiative exactly where it was counted.
     */
    ids: string[];
  }[];
  /** Total Groei initiatives placed (including the `unknown` bucket). */
  total: number;
}

/** One plotted municipality on the population × initiative-count chart (feature 018). */
export interface CityPopulationPoint {
  /** Gemeente organisation nameID — the stable key across both series. */
  nameId: string;
  name: string;
  provinceName: string | null;
  /** Always > 0 — municipalities with an unknown population are excluded, not zeroed. */
  population: number;
  /** Distinct initiatives in the current selection; always 0 in `nonParticipating`. */
  initiativeCount: number;
  /** Groei (selected top-level space) share of `initiativeCount` — for the per-dot pie. */
  groeiCount: number;
  /** GemeenteDelers share of `initiativeCount` (0 unless the GD layer is included). */
  gdCount: number;
}

/**
 * Population × initiative-count scatter series (feature 018, US3). Plots BOTH the
 * cities taking part in the current selection and the Dutch municipalities taking part
 * in none, so "large city, no participation" outreach gaps are visible (FR-021).
 */
export interface CityPopulationSeries {
  /** True when GD initiatives were folded into the counts (the GD checkbox). */
  gdIncluded: boolean;
  /** Cities with >= 1 initiative in the current selection. */
  participating: CityPopulationPoint[];
  /** Municipalities with 0 initiatives in the current selection. */
  nonParticipating: CityPopulationPoint[];
  /** Municipalities omitted for unknown population — the UI MUST surface this (FR-023). */
  excludedUnknownPopulation: number;
}

/** Response for POST /api/vng/dashboard (feature 016, US3). */
export interface VngDashboardResponse {
  /** True when GD initiatives were folded into the category counts (stacked segment). */
  gdIncluded: boolean;
  /** Total entities counted (selected spaces, plus GD initiatives when included). */
  totalCounted: number;
  /** Entities matching no category in ANY dimension (shown as a summary line). */
  uncategorisedCount: number;
  /**
   * Selected spaces carrying NO classification data at all — the rollout gap (feature
   * 020, FR-016). Distinct from `uncategorisedCount`: a space that IS classified but
   * has selected nothing is uncategorised yet NOT unclassified. GD initiatives never
   * count here — they are tag-derived by design and the programme will never classify them.
   */
  unclassifiedCount: number;
  dimensions: DashboardDimension[];
  /** Initiatives-by-gemeente-count distribution for the stacked bar chart. */
  gemeenteDistribution?: GemeenteDistribution;
  /** NDS × VNG-2030 bubble-matrix cross-tab (the 4th chart). */
  categoryMatrix?: CategoryMatrix;
  /**
   * Groei initiatives per growth phase. Omitted when no selected space carries a
   * phase tag, so dashboards that don't use groeifases simply have no phase chart.
   */
  phaseDistribution?: PhaseDistribution;
  /** Population × initiative-count scatter series (feature 018, US3). */
  cityPopulation?: CityPopulationSeries;
  /**
   * Vocabularies that differ from this build's hard-coded expectation, one entry per
   * affected dimension. Absent or empty when every vocabulary matched. Purely advisory —
   * it changes nothing about `dimensions`, `phaseDistribution` or any count.
   */
  vocabularyDrift?: VocabularyDrift[];
}

/**
 * One Dutch gemeente's position as held in Alkemio (feature 019, FR-005/005a).
 *
 * Selection-independent: unlike every other dashboard payload, this varies with
 * neither the space selection nor the GD toggle. That independence is what lets the
 * Usage Explorer recompute rankings locally on every zoom without a round trip.
 */
export interface GemeenteLocation {
  /** Alkemio organisation nameID, e.g. "gemeente-groningen" — the join key. */
  nameId: string;
  /** Canonical registry name (NOT the Alkemio display name) so labels stay stable. */
  title: string;
  /** Official CBS municipality code, e.g. "GM0014". Non-null by construction (FR-005c). */
  cbsCode: string;
  /** Null when Alkemio holds no geo-location — the gemeente is then "unplaced" (FR-030). */
  latitude: number | null;
  longitude: number | null;
  provinceCode: string;
  provinceName: string;
}

/** One person or organisation holding the LEAD role on the community Space. */
export interface CommunityLead {
  id: string;
  kind: 'user' | 'organization';
  displayName: string;
  /** Their profile on Alkemio. */
  url: string | null;
  avatarUrl: string | null;
}

/**
 * Response for GET /api/<app>/community-leads: the dashboard's community Space and who
 * leads it, as the CALLER may see it. `space` is null when the app has no community Space
 * or the caller cannot see it — the dashboard then shows no card.
 */
export interface CommunityLeadsResponse {
  space: { nameId: string; displayName: string; url: string } | null;
  leads: CommunityLead[];
}

/** Response for GET /api/<app>/gemeente-locations (contracts/api-gemeente-locations.md). */
export interface GemeenteLocationsResponse {
  /** Every eligible gemeente, sorted by title. Unplaced ones are INCLUDED, with null coords. */
  locations: GemeenteLocation[];
  /** The registry's gemeente count (342) — lets the client detect shortfall without hard-coding. */
  expected: number;
  /** How many carry usable coordinates; `expected - withLocation` is the unplaced total. */
  withLocation: number;
  /** The Alkemio sweep completed but did not reach every gemeente — usable but incomplete. */
  partial: boolean;
  /** When the Alkemio sweep ran (NOT when this response was served). */
  fetchedAt: string;
  /** Served from cache rather than a fresh sweep. Diagnostic only. */
  cached: boolean;
  /** Served from an EXPIRED cache entry because the refresh failed (FR-030a). */
  stale: boolean;
}

/** An entity (space or GD initiative) counted by the dashboard. */
export interface DashboardCountable {
  id: string;
  /** Display name (for the per-category tooltip list). */
  label: string;
  /**
   * Free-text profile/callout tags. Read ONLY for `source: 'gd'` entities, which are
   * Callouts and carry no classifications (FR-020). For a space this is never consulted
   * when placing it in a classification-driven chart (invariant I-1).
   */
  tags: string[];
  /**
   * Dimension key (`nds` / `vng2030` / `phase`) → selected `ClassificationValue.id`s.
   * An absent dimension means nothing selected there. THE placement input for spaces.
   */
  selections: Record<string, string[]>;
  /**
   * True when the space carried a non-empty `classifications` array. Distinct from
   * "selected nothing": it is what separates the rollout gap from a deliberate
   * non-selection (invariant I-8).
   */
  hasClassifications: boolean;
  /** Which stacked segment this entity belongs to; defaults to 'spaces'. */
  source?: 'spaces' | 'gd';
}

/** Progressive loading status */
export interface GraphProgress {
  step: 'acquiring' | 'transforming' | 'ready';
  spacesTotal: number;
  spacesCompleted: number;
  /**
   * nameId of the space currently being fetched from Alkemio (only set during the
   * 'acquiring' step, and only for spaces that miss the cache). Lets the loading UI
   * name what it is waiting on (e.g. "Loading data… Signalen"). Undefined when the
   * data is served from cache or once acquisition finishes.
   */
  currentSpace?: string;
}

/** Authenticated user profile */
export interface UserProfile {
  id: string;
  displayName: string;
  avatarUrl: string | null;
}

/** SSO session detection response */
export interface SsoDetectResponse {
  detected: boolean;
  displayName?: string;
  avatarUrl?: string | null;
  token?: string;
}

/** API error response */
export interface ApiError {
  error: string;
  message: string;
}

/**
 * Build provenance + behaviour-tuning settings for the About dialog.
 * Public (no auth); contains no connection/OIDC/secret values.
 */
export interface MetaResponse {
  build: {
    /** ISO-8601 image build timestamp, or null if unknown (local dev). */
    time: string | null;
    /** Short git commit the image was built from, or null if unknown. */
    commit: string | null;
  };
  /** Behaviour-tuning config values (the knobs, not connection details). */
  settings: {
    maxSpacesPerRequest: number;
    activitySpacesPerQuery: number;
    cacheTtlHours: number;
    gdCacheTtlHours: number;
    aiQueryEnabled: boolean;
    querySessionTtlMinutes: number;
    maxQueryLength: number;
    maxFeedbackLength: number;
  };
}
