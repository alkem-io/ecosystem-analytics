import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as Select from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import {
  cn,
  proxyImageUrl,
  PROVINCE_REGION_OPTIONS,
  SafeImage,
  useAppConfig,
  type GraphMapRegion,
} from '@ea/shared';
import type { GraphNode } from '@server/types/graph.js';
import { useSelectionContext } from '../hooks/SelectionContext.js';
import { useCityRows, useCoreLoadState, useGraphDataset, useInitiativeRows } from '../data/derive/index.js';
import { InitiativeA } from '../components/layout-a/InitiativeA.js';
import { leadsOf } from '../utils/leads.js';
import { LeadsList } from '../components/LeadsList.js';
import { InitiativeMap } from '../components/InitiativeMap.js';
import { LoadingOverlay } from '../components/LoadingOverlay.js';

const SPACE_TYPES = new Set(['SPACE_L0', 'SPACE_L1', 'SPACE_L2']);

interface SpaceDetailsTabProps {
  /** A space requested from a graph node click (`vng:openSpace`, T042). */
  openSpaceId?: string | null;
  /** Bumped on each request so re-clicking the same space re-selects it. */
  openSpaceSeq?: number;
}

/** Two-letter fallback initials for a gemeente avatar. */
function initials(name: string): string {
  return name
    .replace(/^gemeente\s+/i, '')
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');
}

/** Initiative information tab (US4) — tagline → city map → gemeente avatar grid. */
export function SpaceDetailsTab({ openSpaceId, openSpaceSeq }: SpaceDetailsTabProps = {}) {
  const { t } = useTranslation();
  const cfg = useAppConfig();
  const { selectedSpaces, effectiveSpaceIds, state } = useSelectionContext();
  const [selected, setSelected] = useState<string | null>(null);

  // Choosing a gemeente opens its profile on the City information tab (FR-019).
  const openCity = (cityId: string) =>
    window.dispatchEvent(
      new CustomEvent(`${cfg.eventPrefix}:openCity`, { detail: { cityId } }),
    );

  // Feature 025: the dataset is loaded once by the shared provider; this tab derives.
  const dataset = useGraphDataset();
  const { loading: graphLoading, progress } = useCoreLoadState();

  // The gemeente map/count come from the (heavy) /api/graph/generate call, which
  // on a large, cold-cache selection can take a while. Poll server-side progress
  // while that first generation is in flight so the map shows a live "space X of
  // Y" bar + the space being fetched, instead of a static "Gemeenten laden…" that
  // looks stuck. Matches the Dashboard/Graph/Initiatives tabs.
  const graphFirstLoading = graphLoading && !dataset;
  const currentSpaceLabel = useMemo(() => {
    const nameId = progress?.currentSpace;
    if (!nameId) return null;
    return selectedSpaces.find((s) => s.nameId === nameId)?.displayName ?? nameId;
  }, [progress?.currentSpace, selectedSpaces]);

  useEffect(() => {
    if (!openSpaceId) return;
    // Callers send either the Space's nameID (Graph tab) or its node id (rows built from
    // the dataset — Usage Explorer, layout A); resolve the latter through the dataset.
    const nameId = selectedSpaces.some((s) => s.nameId === openSpaceId)
      ? openSpaceId
      : (dataset?.nodes.find((n) => n.id === openSpaceId)?.nameId ?? null);
    if (nameId && selectedSpaces.some((s) => s.nameId === nameId)) setSelected(nameId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSpaceSeq, openSpaceId, selectedSpaces, dataset]);

  // The update MUST be functional. This effect and the `openSpace` one above both run in
  // the same commit on the mount that a graph-node click triggers (the tab is only
  // mounted once it is active). A plain `setSelected(selectedSpaces[0].nameId)` here
  // reads the stale `selected` (still null) and clobbers the requested space with the
  // first one — i.e. clicking any node in the Graph tab opened the wrong initiative. The
  // updater form sees the value the effect above just queued and leaves it alone.
  useEffect(() => {
    if (selectedSpaces.length === 0) {
      setSelected(null);
      return;
    }
    setSelected((prev) =>
      prev && selectedSpaces.some((s) => s.nameId === prev) ? prev : selectedSpaces[0].nameId,
    );
  }, [selectedSpaces]);

  // The selected initiative's graph node + its tagline.
  const initiativeNode = useMemo<GraphNode | null>(() => {
    if (!dataset || !selected) return null;
    return dataset.nodes.find((n) => SPACE_TYPES.has(n.type) && n.nameId === selected) ?? null;
  }, [dataset, selected]);

  const leads = useMemo(() => leadsOf(dataset, initiativeNode?.id), [dataset, initiativeNode]);

  // Gemeente ORGANIZATION nodes connected (via ANY edge) to the initiative.
  const gemeentes = useMemo<GraphNode[]>(() => {
    if (!dataset || !initiativeNode) return [];
    const neighbours = new Set<string>();
    for (const e of dataset.edges) {
      if (e.sourceId === initiativeNode.id) neighbours.add(e.targetId);
      else if (e.targetId === initiativeNode.id) neighbours.add(e.sourceId);
    }
    return dataset.nodes
      .filter((n) => n.type === 'ORGANIZATION' && n.isGemeente === true && neighbours.has(n.id))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [dataset, initiativeNode]);

  // Province filter for the map/gemeente list. 'netherlands' = show all (whole-NL
  // basemap); a province region narrows the map to that province and its gemeentes.
  const [provinceRegion, setProvinceRegion] = useState<GraphMapRegion>('netherlands');
  // Reset when the selected initiative changes — its provinces differ.
  useEffect(() => {
    setProvinceRegion('netherlands');
  }, [selected]);

  // Provinces actually present among this initiative's gemeentes, as map regions.
  const provinceOptions = useMemo<{ region: GraphMapRegion; name: string }[]>(() => {
    const present = new Set(gemeentes.map((g) => g.provinceName).filter(Boolean) as string[]);
    return PROVINCE_REGION_OPTIONS.filter((p) => present.has(p.name));
  }, [gemeentes]);

  // The selected province's display name (null when showing the whole country).
  const provinceName =
    provinceRegion === 'netherlands'
      ? null
      : (provinceOptions.find((p) => p.region === provinceRegion)?.name ?? null);

  // Gemeentes shown on the map + avatar grid, narrowed to the selected province.
  const visibleGemeentes = useMemo<GraphNode[]>(
    () => (provinceName ? gemeentes.filter((g) => g.provinceName === provinceName) : gemeentes),
    [gemeentes, provinceName],
  );

  // Per-initiative count of connected gemeentes (for the "(N)" in the picker).
  const gemeenteCountByNameId = useMemo<Map<string, number>>(() => {
    const m = new Map<string, number>();
    if (!dataset) return m;
    const gemeenteIds = new Set(
      dataset.nodes.filter((n) => n.type === 'ORGANIZATION' && n.isGemeente === true).map((n) => n.id),
    );
    const bySpaceNode = new Map<string, Set<string>>();
    const add = (k: string, v: string) => {
      let s = bySpaceNode.get(k);
      if (!s) bySpaceNode.set(k, (s = new Set()));
      s.add(v);
    };
    for (const e of dataset.edges) {
      if (gemeenteIds.has(e.sourceId)) add(e.targetId, e.sourceId);
      if (gemeenteIds.has(e.targetId)) add(e.sourceId, e.targetId);
    }
    for (const n of dataset.nodes) {
      if (SPACE_TYPES.has(n.type) && n.nameId) m.set(n.nameId, bySpaceNode.get(n.id)?.size ?? 0);
    }
    return m;
  }, [dataset]);

  const initiativeRows = useInitiativeRows();
  const cityRows = useCityRows();

  // Collapsible "participating gemeentes" section.
  const [gemeentesCollapsed, setGemeentesCollapsed] = useState(false);

  if (selectedSpaces.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        {t('selection.empty')}
      </div>
    );
  }

  // Layout A: the switcher page (hero, 75/25 logo map + classifications, gemeente grid).
  if (cfg.layout === 'sidebar') {
    return (
      <div className="load-strip-clearance h-full overflow-auto px-4 pt-4 pb-[max(1rem,var(--safe-bottom))] lg:px-7 lg:pt-[22px]">
        <InitiativeA
          spaces={selectedSpaces}
          selected={selected}
          onSelect={setSelected}
          dataset={dataset}
          node={initiativeNode}
          gemeentes={gemeentes}
          rows={initiativeRows}
          cityRows={cityRows}
          loading={graphFirstLoading}
        />
      </div>
    );
  }

  const current = selectedSpaces.find((s) => s.nameId === selected) ?? null;
  const tagline = initiativeNode?.tagline ?? null;
  // Curated Classifications on the Space (feature 020, FR-022). Groups flagged
  // `display: false` are already filtered out server-side; the flag is render-only and
  // never affects how the space is counted (FR-023).
  const classifications = initiativeNode?.classifications ?? [];

  return (
    <div className="load-strip-clearance h-full overflow-auto">
      <div className="mx-auto max-w-5xl space-y-6 p-3 pb-[max(0.75rem,var(--safe-bottom))] sm:space-y-8 sm:p-6">
        {/* Picker */}
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-muted-foreground">{t('details.pickSpace')}</span>
          <Select.Root value={selected ?? ''} onValueChange={setSelected}>
            <Select.Trigger
              className={cn(
                'inline-flex w-full items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground sm:w-auto sm:min-w-72',
                'focus:outline-none focus:ring-2 focus:ring-ring',
              )}
              aria-label={t('details.pickSpace')}
            >
              <Select.Value placeholder={t('details.pickSpace')} />
              <Select.Icon>
                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
              </Select.Icon>
            </Select.Trigger>
            <Select.Portal>
              <Select.Content
                position="popper"
                sideOffset={4}
                className="z-50 max-h-72 overflow-hidden rounded-md border border-border bg-card text-foreground shadow-md"
              >
                <Select.Viewport className="p-1">
                  {selectedSpaces.map((space) => (
                    <Select.Item
                      key={space.nameId}
                      value={space.nameId}
                      className={cn(
                        'relative flex cursor-pointer select-none items-center rounded px-7 py-1.5 text-sm outline-none',
                        'data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground',
                      )}
                    >
                      <Select.ItemIndicator className="absolute left-2 inline-flex items-center">
                        <Check className="h-4 w-4" aria-hidden />
                      </Select.ItemIndicator>
                      <Select.ItemText>
                        {space.displayName} ({gemeenteCountByNameId.get(space.nameId) ?? 0})
                      </Select.ItemText>
                    </Select.Item>
                  ))}
                </Select.Viewport>
              </Select.Content>
            </Select.Portal>
          </Select.Root>
        </div>

        {current && (
          <>
            {/* Header + tagline */}
            <header>
              <h2 className="text-2xl font-semibold tracking-tight text-foreground">
                {current.displayName}
              </h2>
              {tagline && <p className="mt-2 max-w-3xl text-base text-muted-foreground">{tagline}</p>}
            </header>

            {leads.length > 0 && (
              <section className="space-y-2" data-testid="initiative-leads">
                <h3 className="text-sm font-semibold text-foreground">{t('details.leads', { defaultValue: 'Trekkers' })}</h3>
                <LeadsList leads={leads} />
              </section>
            )}

            {/* Curated classifications — named, editor-chosen facets, deliberately
                distinct from the free-text keyword tags shown elsewhere. Renders
                nothing at all when the space carries none. */}
            {classifications.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold text-foreground">
                  {t('dashboard.classificationsHeading', { defaultValue: 'Classifications' })}
                </h3>
                <dl className="flex flex-col gap-2">
                  {classifications.map((group) => (
                    <div key={group.id} className="flex flex-wrap items-baseline gap-2">
                      <dt className="text-xs font-medium text-muted-foreground">{group.label}</dt>
                      <dd className="flex flex-wrap gap-1.5">
                        {group.values.map((v) => (
                          <span
                            key={v.id}
                            className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-foreground"
                          >
                            {v.label}
                          </span>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {/* Map of participating gemeentes */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-foreground">{t('details.mapTitle')}</h3>
                {provinceOptions.length > 0 && (
                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <span>{t('details.filterProvince', { defaultValue: 'Provincie' })}</span>
                    <select
                      value={provinceRegion}
                      onChange={(e) => setProvinceRegion(e.target.value as GraphMapRegion)}
                      className="rounded-md border border-border bg-card px-2 py-1 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    >
                      <option value="netherlands">
                        {t('details.allProvinces', { defaultValue: 'Alle provincies' })}
                      </option>
                      {provinceOptions.map((p) => (
                        <option key={p.region} value={p.region}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="relative rounded-xl border border-border bg-card p-4">
                {graphFirstLoading ? (
                  <>
                    <div className="h-72" />
                    <LoadingOverlay
                      progress={progress}
                      currentSpace={currentSpaceLabel}
                      labels={{
                        loading: t('details.loading'),
                        transforming: t('states.graphTransforming', {
                          defaultValue: 'Netwerk opbouwen…',
                        }),
                        acquiring: t('states.graphAcquiring', {
                          defaultValue: 'Initiatieven ophalen',
                        }),
                        building: t('states.graphBuilding', { defaultValue: 'Netwerk' }),
                        hint: t('states.loadingGraphHint', { defaultValue: 'Dit kan even duren' }),
                      }}
                    />
                  </>
                ) : (
                  <InitiativeMap gemeentes={visibleGemeentes} mapRegion={provinceRegion} />
                )}
              </div>
            </section>

            {/* Avatar-card grid of gemeentes (~10 per row) — collapsible */}
            <section className="space-y-3">
              <button
                type="button"
                onClick={() => setGemeentesCollapsed((v) => !v)}
                className="flex items-center gap-1.5 text-sm font-semibold text-foreground"
                aria-expanded={!gemeentesCollapsed}
              >
                {gemeentesCollapsed ? (
                  <ChevronRight className="h-4 w-4" aria-hidden />
                ) : (
                  <ChevronDown className="h-4 w-4" aria-hidden />
                )}
                {t('details.gemeentesTitle')} ({visibleGemeentes.length})
              </button>
              {gemeentesCollapsed ? null : graphFirstLoading ? (
                <p className="text-sm text-muted-foreground">{t('details.loading')}</p>
              ) : visibleGemeentes.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('details.noGemeentes')}</p>
              ) : (
                <div className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-[repeat(10,minmax(0,1fr))]">
                  {visibleGemeentes.map((g) => {
                    const avatar = g.avatarUrl ? proxyImageUrl(g.avatarUrl) : null;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => openCity(g.id)}
                        className={cn(
                          'flex flex-col items-center gap-1.5 rounded-lg border border-border bg-card p-2 text-center',
                          'transition-colors hover:border-primary hover:bg-muted/50',
                          'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                        )}
                        title={g.displayName}
                      >
                        <SafeImage
                          src={avatar}
                          alt=""
                          entityUrl={g.url}
                          entityName={g.displayName}
                          entityType={g.type}
                          className="h-12 w-12 rounded-full border border-border object-cover"
                          fallback={
                            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
                              {initials(g.displayName)}
                            </div>
                          }
                        />
                        <span className="line-clamp-2 text-[11px] font-medium leading-tight text-foreground">
                          {g.displayName.replace(/^gemeente\s+/i, '')}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
