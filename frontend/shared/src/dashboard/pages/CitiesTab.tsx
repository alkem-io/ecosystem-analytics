import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronsUpDown, Loader2 } from 'lucide-react';
import {
  cn,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useAppConfig,
  useIsCompact,
} from '@ea/shared';
import { RecordCard, RecordCardList, RecordSortControl } from '../components/RecordCards.js';
import { TableFilterBar, FILTER_ALL } from '../components/TableFilterBar.js';
import type { CityRow } from '../utils/cities.js';
import { useSelectionContext } from '../hooks/SelectionContext.js';
import { useCityRows, useCoreLoadState, useGraphDataset } from '../data/derive/index.js';
import { CitiesTableA } from '../components/layout-a/Cities.js';

const ALL = FILTER_ALL;

type SortKey =
  | 'name'
  | 'province'
  | 'population'
  | 'initiatives'
  | 'groei'
  | 'gd'
  | 'vng2030'
  | 'nds'
  | 'themes';
type SortDir = 'asc' | 'desc';

/** Text columns default to A→Z; numeric columns default to high→low. */
const TEXT_KEYS = new Set<SortKey>(['name', 'province', 'vng2030', 'nds', 'themes']);

/**
 * The same sort keys the column headers expose, in column order — used by the card
 * view's sort control, which has no headers to hang them off. Kept as one list so a
 * new sortable column cannot end up sortable on a desktop and not on a phone.
 */
const SORT_OPTIONS: SortKey[] = [
  'name',
  'province',
  'population',
  'initiatives',
  'groei',
  'gd',
  'vng2030',
  'nds',
  'themes',
];
const SORT_LABEL_KEYS: Record<SortKey, string> = {
  name: 'citiesTab.colName',
  province: 'citiesTab.colProvince',
  population: 'citiesTab.colPopulation',
  initiatives: 'citiesTab.colInitiatives',
  groei: 'citiesTab.colGroei',
  gd: 'citiesTab.colGd',
  vng2030: 'citiesTab.colVng2030',
  nds: 'citiesTab.colNds',
  themes: 'citiesTab.colThemes',
};

/**
 * Cities tab (feature 018, US1) — the city-first counterpart of the Initiatives tab.
 * One row per gemeente, with the number of initiatives it takes part in, its province
 * and population, and the classification profile of those initiatives.
 *
 * Built entirely from the shared graph dataset via {@link buildCityRows} — the same
 * dataset the other tabs already fetch, so opening this tab costs no extra request and
 * its counts are the transpose of the Initiatives tab's gemeente column (FR-028).
 */
export function CitiesTab() {
  const { t, i18n } = useTranslation();
  const cfg = useAppConfig();
  // Below `lg` the nine-column table is re-laid as one card per gemeente.
  const compact = useIsCompact();
  const { effectiveSpaceIds, selectedSpaces, state } = useSelectionContext();

  // Choosing a city opens its profile on the City information tab (FR-018).
  const openCity = (cityId: string) =>
    window.dispatchEvent(new CustomEvent(`${cfg.eventPrefix}:openCity`, { detail: { cityId } }));
  // Feature 025: the dataset is loaded once by the shared provider; this tab derives.
  const dataset = useGraphDataset();
  const { loading, error, progress } = useCoreLoadState();

  // Name the space currently being fetched (mirrors the other tabs' loading feedback).
  const currentSpaceLabel = (() => {
    const nameId = progress?.currentSpace;
    if (!nameId) return null;
    return selectedSpaces.find((s) => s.nameId === nameId)?.displayName ?? nameId;
  })();

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sortKey, setSortKey] = useState<SortKey>('initiatives');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  const allRows: CityRow[] = useCityRows();

  const numberFormat = useMemo(() => new Intl.NumberFormat(i18n.language), [i18n.language]);

  // Distinct values per categorical column, for the dropdown filters above the table.
  const distinct = (pick: (r: CityRow) => string[]): string[] => {
    const set = new Set<string>();
    for (const r of allRows) for (const v of pick(r)) set.add(v);
    return [...set].sort((a, b) => a.localeCompare(b));
  };

  // Filter definitions — each renders a dropdown, narrows the rows, and carries a
  // per-option count. Only filters with options render.
  const filterDefs = useMemo(() => {
    const defs = [
      {
        key: 'province',
        labelKey: 'citiesTab.filterProvince',
        options: distinct((r) => (r.provinceName ? [r.provinceName] : [])).map((v) => ({
          value: v,
          label: v,
        })),
        matches: (r: CityRow, v: string) => r.provinceName === v,
      },
      {
        key: 'vng2030',
        labelKey: 'citiesTab.filterVng2030',
        options: distinct((r) => r.vng2030).map((v) => ({
          value: v,
          label: v,
        })),
        matches: (r: CityRow, v: string) => r.vng2030.includes(v),
      },
      {
        key: 'nds',
        labelKey: 'citiesTab.filterNds',
        options: distinct((r) => r.nds).map((v) => ({
          value: v,
          label: v,
        })),
        matches: (r: CityRow, v: string) => r.nds.includes(v),
      },
      {
        key: 'theme',
        labelKey: 'citiesTab.filterTheme',
        options: distinct((r) => r.themes).map((v) => ({ value: v, label: v })),
        matches: (r: CityRow, v: string) => r.themes.includes(v),
      },
    ];
    return defs.map((f) => ({
      ...f,
      options: f.options.map((o) => ({
        ...o,
        count: allRows.reduce((n, r) => n + (f.matches(r, o.value) ? 1 : 0), 0),
      })),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allRows, t]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const active = filterDefs.filter((f) => filters[f.key] && filters[f.key] !== ALL);
    const filtered = allRows.filter((r) => {
      for (const f of active) if (!f.matches(r, filters[f.key])) return false;
      if (!q) return true;
      return r.name.toLowerCase().includes(q);
    });
    // Per-column sort value. `null` means "not applicable / unknown" and always sinks
    // to the bottom, whichever direction is active.
    const value = (r: CityRow): string | number | null => {
      switch (sortKey) {
        case 'province':
          return r.provinceName;
        case 'population':
          return r.population;
        case 'initiatives':
          return r.initiativeCount;
        case 'groei':
          return r.groeiCount;
        case 'gd':
          return r.gdCount;
        case 'vng2030':
          return r.vng2030.join(', ');
        case 'nds':
          return r.nds.join(', ');
        case 'themes':
          return r.themes.join(', ');
        default:
          return r.name;
      }
    };
    const dir = sortDir === 'asc' ? 1 : -1;
    const cmp = (a: CityRow, b: CityRow) => {
      const av = value(a);
      const bv = value(b);
      if (av == null && bv == null) return 0;
      if (av == null) return 1; // unknown/non-applicable always last
      if (bv == null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    };
    return [...filtered].sort(cmp);
  }, [allRows, filterDefs, filters, query, sortKey, sortDir]);

  /**
   * Clicking a column header re-sorts by it, and clicking the ACTIVE header flips
   * the direction. The card view's sort <select> must not flip: re-picking the
   * option you are already on has to be a no-op, not a reversal — hence `pick`.
   */
  const toggleSort = (key: SortKey, pick = false) => {
    if (key === sortKey) {
      if (!pick) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(key);
    setSortDir(TEXT_KEYS.has(key) ? 'asc' : 'desc');
  };

  const SortIcon = ({ column }: { column: SortKey }) => {
    if (column !== sortKey) return <ChevronsUpDown className="h-3.5 w-3.5 opacity-40" aria-hidden />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3.5 w-3.5" aria-hidden />
    ) : (
      <ArrowDown className="h-3.5 w-3.5" aria-hidden />
    );
  };

  const headerBtn = (key: SortKey, label: string) => (
    <button
      type="button"
      onClick={() => toggleSort(key)}
      className={cn(
        'inline-flex items-center gap-1 text-left font-semibold text-foreground',
        'hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
      )}
      aria-label={label}
    >
      {label}
      <SortIcon column={key} />
    </button>
  );

  const groupTh =
    'border-l border-border px-3 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-muted-foreground';

  const chips = (values: string[], labelFor?: (v: string) => string) =>
    values.length === 0 ? (
      <span className="text-muted-foreground">—</span>
    ) : (
      <div className="flex flex-wrap gap-1">
        {values.map((v) => (
          <span
            key={v}
            className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-foreground"
          >
            {labelFor ? labelFor(v) : v}
          </span>
        ))}
      </div>
    );

  /**
   * A per-city word cloud for a classification column (themes / VNG-2030 / NDS). Each
   * value is sized by how many of the city's initiatives carry it, so recurring values
   * read larger than one-offs. The values are arranged biggest-in-the-middle with the
   * rest fanning outward, and the container is centred — a compact cloud rather than a
   * left-aligned list. `pick` selects the value list from an initiative; `labelFor`
   * localises the value for display (themes are shown verbatim).
   */
  const wordCloud = (
    row: CityRow,
    values: string[],
    pick: (init: CityRow['initiatives'][number]) => string[],
    labelFor?: (v: string) => string,
  ) => {
    if (values.length === 0) return <span className="text-muted-foreground">—</span>;
    const freq = new Map<string, number>();
    for (const init of row.initiatives)
      for (const v of pick(init)) freq.set(v, (freq.get(v) ?? 0) + 1);
    // Only the row's union values, each with its frequency (≥ 1).
    const entries = values.map((v) => [v, freq.get(v) ?? 1] as [string, number]);
    const counts = entries.map((e) => e[1]);
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    const MIN_PX = 11;
    const MAX_PX = 20;
    const sizeOf = (n: number) =>
      max === min ? MIN_PX : MIN_PX + ((n - min) / (max - min)) * (MAX_PX - MIN_PX);
    // Sort by weight, then fan out around the centre so the biggest word sits in the
    // middle and smaller words flank it (alternately prepended/appended).
    const sorted = [...entries].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const arranged: [string, number][] = [];
    sorted.forEach((e, i) => (i % 2 === 0 ? arranged.push(e) : arranged.unshift(e)));
    return (
      <div className="flex max-w-[22rem] flex-wrap items-center justify-center gap-x-2 gap-y-0.5 text-center leading-tight">
        {arranged.map(([v, n]) => (
          <span
            key={v}
            title={t('citiesTab.wordFrequency', {
              count: n,
              word: labelFor ? labelFor(v) : v,
              defaultValue: '{{word}} — {{count}} initiative(s)',
            })}
            className="text-foreground"
            style={{
              fontSize: `${sizeOf(n)}px`,
              opacity: max === min ? 1 : 0.55 + 0.45 * ((n - min) / (max - min)),
            }}
          >
            {labelFor ? labelFor(v) : v}
          </span>
        ))}
      </div>
    );
  };

  /** Unknown population/province renders as an explicit marker, never as 0 (FR-005). */
  const unknown = (
    <span className="text-muted-foreground" title={t('citiesTab.unknown')}>
      {t('citiesTab.unknown')}
    </span>
  );

  const empty = !loading && !error && effectiveSpaceIds.length === 0;

  return (
    <TooltipProvider delayDuration={120}>
      <div className="flex h-full min-h-0 flex-col">
        {cfg.layout === 'sidebar' && (
          <div className="px-4 pt-4 lg:px-7 lg:pt-[22px]">
            <h1 className="text-2xl font-semibold tracking-[-0.015em] text-foreground">{t('tabs.cities', { defaultValue: 'Gemeenten' })}</h1>
            <p className="mt-0.5 text-[14px] text-muted-foreground">{t('citiesTab.count', { count: rows.length })}</p>
          </div>
        )}
        {/* Filter bar — search + a dropdown per categorical column. Below `lg` the
            dropdowns move behind a disclosure and the card view's sort joins them. */}
        <TableFilterBar
          query={query}
          onQueryChange={setQuery}
          searchPlaceholder={t('citiesTab.search')}
          filters={filterDefs}
          values={filters}
          onFilterChange={(key, value) => setFilters((prev) => ({ ...prev, [key]: value }))}
          allLabel={t('citiesTab.filterAll')}
          countLabel={t('citiesTab.count', { count: rows.length })}
          sortControl={
            <RecordSortControl
              options={SORT_OPTIONS.map((k) => ({ key: k, label: t(SORT_LABEL_KEYS[k]) }))}
              sortKey={sortKey}
              sortDir={sortDir}
              onSortKey={(k) => toggleSort(k, true)}
              onToggleDir={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            />
          }
        />

        {/* Table */}
        <div className="load-strip-clearance min-h-0 flex-1 overflow-auto">
          {loading && !dataset ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
              <div className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('citiesTab.loading')}
              </div>
              {currentSpaceLabel && (
                <span className="text-sm font-semibold text-primary" title={currentSpaceLabel}>
                  {currentSpaceLabel}
                </span>
              )}
            </div>
          ) : error ? (
            <div className="flex h-full items-center justify-center text-sm text-destructive">
              {t('states.error')}: {error}
            </div>
          ) : empty ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t('selection.empty')}
            </div>
          ) : rows.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t('citiesTab.noResults')}
            </div>
          ) : (
            cfg.layout === 'sidebar' ? (
              <div className={cn(compact ? 'px-4 pt-1' : 'mx-7 mb-4 overflow-x-auto rounded-[10px] border border-border bg-card')}>
                <CitiesTableA
                  rows={rows}
                  onOpen={openCity}
                  unknown={unknown}
                  fmt={(n) => numberFormat.format(n)}
                  cloud={(r, column) => wordCloud(r, r[column], (i) => i[column])}
                  header={
                    <thead className="sticky top-0 z-10 bg-card">
                      <tr className="border-b border-[#e8eef5]">
                        <th />
                        <th className="border-l border-border px-3 pt-[7px] pb-[5px] text-center text-[11.5px] font-semibold text-muted-foreground" colSpan={2}>
                          {t('citiesTab.groupCity')}
                        </th>
                        <th className="border-l border-border px-3 pt-[7px] pb-[5px] text-center text-[11.5px] font-semibold text-muted-foreground" colSpan={3}>
                          {t('citiesTab.groupParticipation')}
                        </th>
                        <th className="border-l border-border px-3 pt-[7px] pb-[5px] text-center text-[11.5px] font-semibold text-muted-foreground" colSpan={3}>
                          {t('citiesTab.groupClassification')}
                        </th>
                      </tr>
                      <tr className="border-b border-border text-left text-[12.5px] font-medium text-muted-foreground [&_button]:font-medium [&_button]:text-muted-foreground">
                        <th className="px-5 py-2">{headerBtn('name', t('citiesTab.colName'))}</th>
                        <th className="border-l border-border px-3 py-2">{headerBtn('province', t('citiesTab.colProvince'))}</th>
                        <th className="px-3 py-2 text-right">{headerBtn('population', t('citiesTab.colPopulation'))}</th>
                        <th className="border-l border-border px-3 py-2">{headerBtn('initiatives', t('citiesTab.colInitiatives'))}</th>
                        <th className="px-3 py-2 text-right">{headerBtn('groei', t('citiesTab.colGroei'))}</th>
                        <th className="px-3 py-2 text-right">{headerBtn('gd', t('citiesTab.colGd'))}</th>
                        <th className="border-l border-border px-3 py-2">{headerBtn('vng2030', t('citiesTab.colVng2030'))}</th>
                        <th className="px-3 py-2">{headerBtn('nds', t('citiesTab.colNds'))}</th>
                        <th className="px-3 py-2 pr-5">{headerBtn('themes', t('citiesTab.colThemes'))}</th>
                      </tr>
                    </thead>
                  }
                />
              </div>
            ) : compact ? (
            <RecordCardList>
              {rows.map((r) => (
                <RecordCard
                  key={r.id}
                  title={r.name}
                  onTitleClick={() => openCity(r.id)}
                  fields={[
                    { label: t('citiesTab.colProvince'), value: r.provinceName ?? unknown },
                    {
                      label: t('citiesTab.colPopulation'),
                      value:
                        r.population == null ? unknown : numberFormat.format(r.population),
                    },
                    {
                      label: t('citiesTab.colInitiatives'),
                      value: <span className="tabular-nums">{r.initiativeCount}</span>,
                    },
                    {
                      label: `${t('citiesTab.colGroei')} / ${t('citiesTab.colGd')}`,
                      value: (
                        <span className="tabular-nums">
                          {r.groeiCount} / {r.gdCount}
                        </span>
                      ),
                    },
                    // The table shows these as centred word clouds sized by frequency;
                    // at 390px a cloud is unreadable, so the card falls back to the
                    // plain chip list the other classification columns already use.
                    { label: t('citiesTab.colVng2030'), value: chips(r.vng2030), full: true },
                    { label: t('citiesTab.colNds'), value: chips(r.nds), full: true },
                    { label: t('citiesTab.colThemes'), value: chips(r.themes), full: true },
                  ]}
                />
              ))}
            </RecordCardList>
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead className="sticky top-0 z-10 bg-card">
                  <tr className="border-b border-border">
                    <th className="px-6 py-1.5 text-left" rowSpan={2}>
                      {headerBtn('name', t('citiesTab.colName'))}
                    </th>
                    <th className={groupTh} colSpan={2}>
                      {t('citiesTab.groupCity')}
                    </th>
                    <th className={groupTh} colSpan={3}>
                      {t('citiesTab.groupParticipation')}
                    </th>
                    <th className={groupTh} colSpan={3}>
                      {t('citiesTab.groupClassification')}
                    </th>
                  </tr>
                  <tr className="border-b border-border text-left">
                    <th className="w-36 border-l border-border px-3 py-2.5">
                      {headerBtn('province', t('citiesTab.colProvince'))}
                    </th>
                    <th className="w-28 px-3 py-2.5">
                      {headerBtn('population', t('citiesTab.colPopulation'))}
                    </th>
                    <th className="w-28 border-l border-border px-3 py-2.5">
                      {headerBtn('initiatives', t('citiesTab.colInitiatives'))}
                    </th>
                    <th className="w-20 px-3 py-2.5">
                      {headerBtn('groei', t('citiesTab.colGroei'))}
                    </th>
                    <th className="w-20 px-3 py-2.5">{headerBtn('gd', t('citiesTab.colGd'))}</th>
                    <th className="border-l border-border px-3 py-2.5">
                      {headerBtn('vng2030', t('citiesTab.colVng2030'))}
                    </th>
                    <th className="px-3 py-2.5">{headerBtn('nds', t('citiesTab.colNds'))}</th>
                    <th className="px-3 py-2.5">{headerBtn('themes', t('citiesTab.colThemes'))}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className="border-b border-border align-top hover:bg-muted/40">
                      <td className="px-6 py-2.5 font-medium text-foreground">
                        <button
                          type="button"
                          onClick={() => openCity(r.id)}
                          className={cn(
                            'text-left font-medium text-foreground underline-offset-2 hover:text-primary hover:underline',
                            'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                          )}
                        >
                          {r.name}
                        </button>
                      </td>
                      <td className="border-l border-border px-3 py-2.5 text-muted-foreground">
                        {r.provinceName ?? unknown}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                        {r.population == null ? unknown : numberFormat.format(r.population)}
                      </td>
                      <td className="border-l border-border px-3 py-2.5 tabular-nums text-muted-foreground">
                        {r.initiativeCount === 0 ? (
                          <span>0</span>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="cursor-default underline decoration-dotted underline-offset-2">
                                {r.initiativeCount}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="right" className="max-w-xs">
                              <ul className="max-h-60 space-y-0.5 overflow-auto whitespace-normal">
                                {r.initiatives.map((i) => (
                                  <li key={i.id}>
                                    {i.name}
                                    <span className="ml-1 text-muted-foreground">
                                      (
                                      {i.kind === 'groei'
                                        ? t('initiativesTab.typeGroei')
                                        : t('initiativesTab.typeGd')}
                                      )
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{r.groeiCount}</td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">{r.gdCount}</td>
                      <td className="border-l border-border px-3 py-2.5">
                        {wordCloud(r, r.vng2030, (i) => i.vng2030, (v) =>
                          v,
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {wordCloud(r, r.nds, (i) => i.nds, (v) =>
                          v,
                        )}
                      </td>
                      <td className="px-3 py-2.5">{wordCloud(r, r.themes, (i) => i.themes)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
