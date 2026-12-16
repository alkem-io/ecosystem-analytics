/**
 * Feature 025 — the loading orchestration behind `DashboardDataProvider`, kept free of
 * React so it can be unit-tested with a fake transport.
 *
 * Responsibilities (contracts/dashboard-data-provider.md):
 *  - one core load per `loadKey`; a new key aborts the old load and keeps the previous
 *    data on screen until the new dataset lands (research R5);
 *  - extra items declared by tabs are loaded once per key and re-requested on refresh;
 *  - `refresh()` forces a cache-bypassing reload of the SAME key, exactly once;
 *  - every mutation goes through the {@link DashboardStore}, which drops stale keys.
 */
import type {
  ActivityItem,
  CommunityLeadsResponse,
  GemeenteLocationsResponse,
  LoadItemKey,
  OrganizationsResponse,
} from '@server/types/api.js';
import type { LoadGraphFn } from '../../services/graph-loader.js';
import { logGdSources } from './gd-source-log.js';
import { DashboardStore, type LoadRequester, type LoadedExtras, type Selection } from './store.js';

/** The BFF calls the loader makes for extra items — injectable for tests. */
export interface ExtraTransport {
  activity(spaceIds: string[], forceRefresh: boolean): Promise<ActivityItem>;
  organizations(ids: string[]): Promise<OrganizationsResponse>;
  gemeenteLocations(): Promise<GemeenteLocationsResponse>;
  communityLeads(): Promise<CommunityLeadsResponse>;
}

interface Declared {
  requester: LoadRequester;
  ids: Set<string>;
  /** loadKey the item was last requested for. */
  requestedFor: string | null;
  /** loadKey the item last FAILED for: it is not re-requested on its own (Retry / refresh do). */
  failedFor: string | null;
  inFlight: boolean;
}

const failureOf = (err: unknown, key: string) => ({
  key,
  detail: err instanceof Error ? err.message : String(err),
});

export class DashboardLoader {
  private selection: Selection | null = null;
  private loadKey = '';
  private abort: AbortController | null = null;
  private declared = new Map<LoadItemKey, Declared>();
  private orgLoaded = new Set<string>();
  /** The data held predates a change made in the admin area; cleared by the next completed load. */
  private stale = false;

  constructor(
    readonly store: DashboardStore,
    private readonly loadGraph: LoadGraphFn,
    private readonly extras: ExtraTransport,
  ) {}

  private get allSpaceIds(): string[] {
    const sel = this.selection;
    return sel ? [...new Set([...sel.spaceIds, ...sel.widenedSpaceIds])] : [];
  }

  /**
   * The selection changed (or was first seen). A changed key starts a new load; the
   * same key is a no-op while its load is live or its data is here — but NOT after a
   * `dispose()` (React StrictMode's rehearsal unmount), which must be able to resume.
   */
  setSelection(selection: Selection, loadKey: string): void {
    this.selection = selection;
    this.store.setSelection(selection);
    const live = this.abort !== null && !this.abort.signal.aborted;
    const have = !this.stale && this.store.getSnapshot().data?.loadKey === loadKey;
    if (loadKey === this.loadKey && (live || have || !loadKey)) return;
    this.loadKey = loadKey;
    // Back at the key whose data is still on screen — the key was dropped for a moment
    // (the scope or hub was re-read) and came back unchanged. Nothing is missing, so
    // nothing is loaded: the plan is restored and only extras not yet held are fetched.
    if (have && this.store.resume(loadKey, this.coreItems())) {
      this.abort?.abort();
      this.abort = null;
      for (const decl of this.declared.values()) decl.inFlight = false;
      for (const key of this.declared.keys()) this.runExtra(key, false);
      return;
    }
    this.runCore(false);
  }

  private coreItems(): Array<{ key: LoadItemKey; requester: LoadRequester }> {
    const items: Array<{ key: LoadItemKey; requester: LoadRequester }> = [{ key: 'spaces', requester: 'core' }];
    if (this.selection?.includeInitiatives) items.push({ key: 'gd-initiatives', requester: 'option:gd' });
    return items;
  }

  /** Force-refresh the current key (FR-014). */
  refresh(): void {
    this.orgLoaded.clear();
    this.runCore(true);
  }

  /** The data held is out of date. Nothing is loaded yet: see {@link reloadIfStale}. */
  markStale(): void {
    this.stale = true;
  }

  /**
   * Reload the current key once if it was marked stale. NOT a force refresh: the server
   * already dropped the cached rows the change touched, so only those are read again.
   * Without a current key (the scope is being re-read) the next selection loads it.
   */
  reloadIfStale(): void {
    if (this.stale && this.loadKey) this.runCore(false);
  }

  /** Re-run one failed item (FR-011). */
  retry(item: LoadItemKey): void {
    if (item === 'spaces' || item === 'gd-initiatives') {
      this.runCore(false);
      return;
    }
    const decl = this.declared.get(item);
    if (decl) {
      decl.requestedFor = null;
      decl.failedFor = null;
    }
    this.runExtra(item, false, true);
  }

  /** A tab declares an extra item (idempotent). */
  declare(item: LoadItemKey, requester: LoadRequester, ids?: string[]): void {
    let decl = this.declared.get(item);
    if (!decl) {
      decl = { requester, ids: new Set(), requestedFor: null, failedFor: null, inFlight: false };
      this.declared.set(item, decl);
    }
    let newIds = false;
    for (const id of ids ?? []) {
      if (!decl.ids.has(id)) {
        decl.ids.add(id);
        newIds = true;
      }
    }
    if (newIds) {
      decl.requestedFor = null;
      decl.failedFor = null;
    }
    // No-op unless the core data for the current key is here; otherwise runCore's
    // completion runs every declared extra.
    this.runExtra(item, false);
  }

  /** Stop everything (unmount). */
  dispose(): void {
    this.abort?.abort();
    this.abort = null;
  }

  private runCore(force: boolean): void {
    this.abort?.abort();
    const loadKey = this.loadKey;
    const sel = this.selection;
    if (!loadKey || !sel) {
      this.store.supersede(this.store.getSnapshot().plan.loadKey);
      return;
    }
    const controller = new AbortController();
    this.abort = controller;
    this.store.beginLoad(loadKey, this.coreItems());
    for (const decl of this.declared.values()) {
      decl.inFlight = false;
      decl.failedFor = null; // a new core load is a fresh start for every extra
    }

    this.loadGraph(
      {
        app: sel.app,
        spaceIds: this.allSpaceIds,
        // Widened Spaces are context for the Ecosystem map — never counted (feature 027).
        contextSpaceIds: sel.widenedSpaceIds,
        includeInitiatives: sel.includeInitiatives,
        forceRefresh: force,
      },
      (event) => this.store.applyEvent(loadKey, event),
      controller.signal,
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        this.stale = false;
        this.store.setData(loadKey, result);
        // Once per completed load: which GD initiatives came via subspaces / via posts.
        logGdSources(result.dataset);
        for (const key of this.declared.keys()) this.runExtra(key, force);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        this.store.failItem(loadKey, 'spaces', failureOf(err, 'load.failed.spaces'));
      });
  }

  /** @param retry an explicit retry: it runs even when an earlier value is still held. */
  private runExtra(key: LoadItemKey, force: boolean, retry = false): void {
    const snap = this.store.getSnapshot();
    const loadKey = snap.plan.loadKey;
    if (!loadKey || snap.data?.loadKey !== loadKey) return; // core not here yet
    const decl = this.declared.get(key);
    if (!decl || decl.inFlight) return;
    // It failed for this very data: opening the view again does not ask again by itself
    // (that turned every visit into a request). The strip's Retry and Refresh do.
    if (!force && !retry && decl.failedFor === loadKey) return;
    const loaded = snap.data.extras[key as keyof LoadedExtras] !== undefined;
    if (!force && decl.requestedFor === loadKey && loaded) return;
    // Carried over from the previous data (`carriedExtras`: same Spaces, only the
    // GemeenteDelers switch changed) — still valid, so no request and no strip entry.
    // Organisations still run: their fetcher asks only for profiles not yet loaded.
    if (!force && !retry && loaded && key !== 'organizations') {
      decl.requestedFor = loadKey;
      return;
    }

    const fetch = this.extraFetchers[key];
    if (!fetch) return;
    decl.inFlight = true;
    decl.requestedFor = loadKey;
    this.store.addItem(loadKey, key, decl.requester);
    this.store.markItem(loadKey, key, 'loading');
    fetch(decl, force)
      .then((value) => {
        decl.failedFor = null;
        this.store.setExtra(loadKey, key as keyof LoadedExtras, value);
      })
      .catch((err) => {
        decl.failedFor = loadKey;
        this.store.failItem(loadKey, key, failureOf(err, `load.failed.${key}`));
      })
      .finally(() => {
        decl.inFlight = false;
      });
  }

  /** How each extra item is fetched; the result is stored under the same key. */
  private readonly extraFetchers: Partial<
    Record<LoadItemKey, (decl: Declared, force: boolean) => Promise<LoadedExtras[keyof LoadedExtras]>>
  > = {
    activity: (_decl, force) => this.extras.activity(this.allSpaceIds, force),
    'gemeente-locations': () => this.extras.gemeenteLocations(),
    'community-leads': () => this.extras.communityLeads(),
    // Only the profiles not fetched before on this page; merged into what is known.
    organizations: async (decl, force) => {
      const known = this.store.getSnapshot().data?.extras.organizations ?? {};
      const wanted = [...decl.ids].filter((id) => force || !this.orgLoaded.has(id)).slice(0, 50);
      if (wanted.length === 0) return known;
      const res = await this.extras.organizations(wanted);
      for (const id of wanted) this.orgLoaded.add(id);
      return { ...known, ...res.organizations };
    },
  };
}
