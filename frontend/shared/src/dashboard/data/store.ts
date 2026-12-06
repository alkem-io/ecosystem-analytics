/**
 * Feature 025 — the dashboard's single loaded-data store.
 *
 * One store per page holds the current selection, the load plan the header strip
 * renders, and the loaded data every tab derives from. It is a plain external store
 * (read through `useSyncExternalStore`) so the provider, the loader and the tests can
 * drive it without React, and so a tab switch — which unmounts and remounts tab
 * components — never touches it.
 *
 * Every mutation is keyed by `loadKey`. Anything arriving for a key that is no longer
 * current is dropped on the floor: a superseded plan is discarded whole, and a late
 * response for an abandoned selection can never leak into the new one (spec edge case
 * "selection changes mid-load", data-model §2).
 */
import type { GraphDataset } from '@server/types/graph.js';
import type {
  ActivityItem,
  DashboardCountsBundle,
  ExtendedOrganizationProfile,
  CommunityLeadsResponse,
  GemeenteLocationsResponse,
  LoadError,
  LoadEvent,
  LoadItemKey,
  LoadStage,
} from '@server/types/api.js';

/** Who asked for an item (FR-008 "which view or option requested it"). */
export type LoadRequester =
  | 'core'
  | 'option:gd'
  | 'tab:initiatives'
  | 'tab:usage'
  | 'tab:funnel'
  | 'tab:dashboard'
  | 'tab:details'
  | 'tab:explorer';

export interface LoadItem {
  key: LoadItemKey;
  requester: LoadRequester;
  stage: LoadStage;
  done?: number;
  total?: number;
  /** nameId of the Space currently being fetched (loading stage only). */
  current?: string;
  error?: LoadError;
  startedAt: number;
  finishedAt?: number;
}

export interface LoadPlan {
  loadKey: string;
  items: LoadItem[];
  /** Any item not yet done/failed. */
  active: boolean;
  /** The core `spaces` item is done — tabs needing only core data may render. */
  coreReady: boolean;
}

/** The selection a load is for (data-model §1). */
export interface Selection {
  app: string;
  spaceIds: string[];
  widenedSpaceIds: string[];
  includeInitiatives: boolean;
}

export interface LoadedExtras {
  activity?: ActivityItem;
  organizations?: Record<string, ExtendedOrganizationProfile>;
  'gemeente-locations'?: GemeenteLocationsResponse;
  'community-leads'?: CommunityLeadsResponse;
}

export interface LoadedData {
  loadKey: string;
  dataset: GraphDataset;
  dashboard?: DashboardCountsBundle;
  extras: LoadedExtras;
}

export interface StoreState {
  selection: Selection | null;
  plan: LoadPlan;
  data: LoadedData | null;
}

const EMPTY_PLAN: LoadPlan = { loadKey: '', items: [], active: false, coreReady: false };

/** Stable identity of a selection (data-model §1). `refreshNonce` is deliberately absent. */
export function selectionLoadKey(sel: Selection): string {
  // Selected and context-only Spaces apart: one that moves between them changes the counts.
  const list = (ids: readonly string[]) => [...new Set(ids)].sort().join(',');
  const gd = sel.includeInitiatives ? 1 : 0;
  return `${sel.app}|${list(sel.spaceIds)}|${list(sel.widenedSpaceIds)}|${gd}`;
}

/** The Spaces part of a load key: everything but the trailing GemeenteDelers flag. */
function spacesPart(loadKey: string): string {
  return loadKey.slice(0, loadKey.lastIndexOf('|'));
}

/**
 * Which already-loaded extras stay valid for the data landing under `nextKey`, so a view
 * that shows them (the Initiatives activity column, the Usage map) does not drop back to
 * its loading state and jump. The gemeente locations never depend on the selection.
 * Activity and organisation profiles depend on the Spaces only, so they survive a
 * GemeenteDelers on/off switch; the loader still fetches any profile still missing.
 */
export function carriedExtras(prev: LoadedData | null, nextKey: string): LoadedExtras {
  if (!prev) return {};
  if (spacesPart(prev.loadKey) === spacesPart(nextKey)) return { ...prev.extras };
  // Neither the gemeente locations nor the community Space's leads depend on the selection.
  const kept: LoadedExtras = {};
  if (prev.extras['gemeente-locations']) kept['gemeente-locations'] = prev.extras['gemeente-locations'];
  if (prev.extras['community-leads']) kept['community-leads'] = prev.extras['community-leads'];
  return kept;
}

function finalise(plan: LoadPlan): LoadPlan {
  const active = plan.items.some((i) => i.stage !== 'done' && i.stage !== 'failed');
  const core = plan.items.find((i) => i.key === 'spaces');
  return { ...plan, active, coreReady: core?.stage === 'done' };
}

export class DashboardStore {
  private state: StoreState = { selection: null, plan: EMPTY_PLAN, data: null };
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): StoreState => this.state;

  private set(next: Partial<StoreState>): void {
    this.state = { ...this.state, ...next };
    for (const l of this.listeners) l();
  }

  private isCurrent(loadKey: string): boolean {
    return this.state.plan.loadKey === loadKey;
  }

  setSelection(selection: Selection): void {
    this.set({ selection });
  }

  /**
   * Start a plan for `loadKey`. Previous data is KEPT (it stays on screen until the new
   * dataset lands — research R5); the previous plan is discarded whole.
   */
  beginLoad(loadKey: string, items: Array<{ key: LoadItemKey; requester: LoadRequester }>): void {
    const now = Date.now();
    this.set({
      plan: finalise({
        loadKey,
        items: items.map((i) => ({ ...i, stage: 'queued' as LoadStage, startedAt: now })),
        active: true,
        coreReady: false,
      }),
    });
  }

  /**
   * The selection came back to the key whose data is still held (the scope was re-read
   * and is unchanged, a hub re-resolved to the same Spaces): make that key current again
   * WITHOUT loading anything. The plan is the finished one that data belongs to.
   */
  resume(loadKey: string, items: Array<{ key: LoadItemKey; requester: LoadRequester }>): boolean {
    if (this.state.data?.loadKey !== loadKey) return false;
    const now = Date.now();
    this.set({
      plan: finalise({
        loadKey,
        items: items.map((i) => ({ ...i, stage: 'done' as LoadStage, startedAt: now, finishedAt: now })),
        active: false,
        coreReady: true,
      }),
    });
    return true;
  }

  /** Add an item to the current plan (an extra a tab declared). No-op if present. */
  addItem(loadKey: string, key: LoadItemKey, requester: LoadRequester): void {
    if (!this.isCurrent(loadKey)) return;
    if (this.state.plan.items.some((i) => i.key === key)) return;
    this.set({
      plan: finalise({
        ...this.state.plan,
        items: [...this.state.plan.items, { key, requester, stage: 'queued', startedAt: Date.now() }],
      }),
    });
  }

  private updateItem(loadKey: string, key: LoadItemKey, patch: Partial<LoadItem>): void {
    if (!this.isCurrent(loadKey)) return;
    const items = this.state.plan.items.map((i) => (i.key === key ? { ...i, ...patch } : i));
    this.set({ plan: finalise({ ...this.state.plan, items }) });
  }

  /** Apply one streamed event (contracts/api-graph-generate-stream.md). Stale keys ignored. */
  applyEvent(loadKey: string, event: LoadEvent): void {
    if (!this.isCurrent(loadKey)) return;
    switch (event.type) {
      case 'stage': {
        const exists = this.state.plan.items.some((i) => i.key === event.item);
        if (!exists) this.addItem(loadKey, event.item, event.item === 'gd-initiatives' ? 'option:gd' : 'core');
        this.updateItem(loadKey, event.item, {
          stage: event.stage,
          done: event.done,
          total: event.total,
          current: event.stage === 'loading' ? event.current : undefined,
        });
        return;
      }
      case 'item':
        this.updateItem(loadKey, event.item, {
          stage: event.stage,
          current: undefined,
          error: event.error,
          finishedAt: Date.now(),
        });
        return;
      case 'result':
        this.setData(loadKey, { dataset: event.dataset, dashboard: event.dashboard });
        return;
      case 'error':
        this.failItem(loadKey, 'spaces', event.error);
        return;
    }
  }

  /** The core result landed: replace the loaded data, mark core items done. */
  setData(loadKey: string, result: { dataset: GraphDataset; dashboard?: DashboardCountsBundle }): void {
    if (!this.isCurrent(loadKey)) return;
    const now = Date.now();
    const items = this.state.plan.items.map((i) =>
      (i.key === 'spaces' || i.key === 'gd-initiatives') && i.stage !== 'failed' && i.stage !== 'done'
        ? { ...i, stage: 'done' as LoadStage, current: undefined, finishedAt: now }
        : i,
    );
    this.set({
      data: {
        loadKey,
        dataset: result.dataset,
        dashboard: result.dashboard,
        extras: carriedExtras(this.state.data, loadKey),
      },
      plan: finalise({ ...this.state.plan, items }),
    });
  }

  /** An extra item landed. */
  setExtra<K extends keyof LoadedExtras>(loadKey: string, key: K, value: LoadedExtras[K]): void {
    if (!this.isCurrent(loadKey) || !this.state.data || this.state.data.loadKey !== loadKey) return;
    this.set({ data: { ...this.state.data, extras: { ...this.state.data.extras, [key]: value } } });
    this.updateItem(loadKey, key, { stage: 'done', finishedAt: Date.now(), error: undefined });
  }

  markItem(loadKey: string, key: LoadItemKey, stage: 'queued' | 'loading' | 'processing'): void {
    this.updateItem(loadKey, key, { stage, error: undefined });
  }

  failItem(loadKey: string, key: LoadItemKey, error: LoadError): void {
    if (!this.isCurrent(loadKey)) return;
    if (!this.state.plan.items.some((i) => i.key === key)) this.addItem(loadKey, key, 'core');
    this.updateItem(loadKey, key, { stage: 'failed', error, current: undefined, finishedAt: Date.now() });
  }

  /** Drop everything for a key that is no longer wanted (selection change / unmount). */
  supersede(loadKey: string): void {
    if (!this.isCurrent(loadKey)) return;
    this.set({ plan: EMPTY_PLAN });
  }

  /** Test seam. */
  reset(): void {
    this.set({ selection: null, plan: EMPTY_PLAN, data: null });
  }
}
