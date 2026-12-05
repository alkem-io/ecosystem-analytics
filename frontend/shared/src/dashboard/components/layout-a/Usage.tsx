import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, RotateCcw, Search, X } from 'lucide-react';
import { cn, proxyImageUrl, useAppConfig, useIsCompact } from '@ea/shared';
import { useCityRows, useCoreLoadState, useCounts, useGraphDataset } from '../../data/derive/index.js';
import { categoryScale, NONE_COLOR, OTHER_COLOR, OTHER_KEY } from '../../utils/funnel-colors.js';
import { shortCat } from './charts.js';
import { useSelectionContext } from '../../hooks/SelectionContext.js';
import type { CityRow } from '../../utils/cities.js';
import { Card, TipProvider } from './primitives.js';
import { BinLegend, binColor, useCodeOf, ZERO } from './GemeenteMap.js';
import { EMPHASIS_COLOR, ShadedGemeenteMap } from './ShadedGemeenteMap.js';
import { GemeenteMark, InitiativeMark } from './InitiativeA.js';
import { TermCloud, tally } from './Cities.js';

const GROEI = 'var(--series-groei)';
const GD = 'var(--series-gd)';
const plain = (n: string) => n.replace(/^gemeente\s+/i, '');
type Show = 'all' | 'groei' | 'gd';
/** What the map's fill shows: how many initiatives, or one classification. */
type ColorBy = 'count' | 'nds' | 'vng2030';
/** A gemeente whose most frequent category is shared by two or more: no single colour is true. */
const MIXED_COLOR = '#3d4a5c';
/** The mark for a picked initiative when the fills are categorical (orange is a category). */
const EMPHASIS_ON_CATEGORIES = '#111827';
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

const PROVINCES: [string, string][] = [
  ['groningen', 'Groningen'],
  ['fryslan', 'Fryslân'],
  ['drenthe', 'Drenthe'],
  ['overijssel', 'Overijssel'],
  ['flevoland', 'Flevoland'],
  ['gelderland', 'Gelderland'],
  ['utrecht', 'Utrecht'],
  ['noord-holland', 'Noord-Holland'],
  ['zuid-holland', 'Zuid-Holland'],
  ['zeeland', 'Zeeland'],
  ['noord-brabant', 'Noord-Brabant'],
  ['limburg', 'Limburg'],
];

/**
 * Layout A Gebruiksverkenner: every gemeente shaded by how many initiatives it takes part
 * in (Alle / Groei / GemeenteDelers) on the shared street map — roads and names on top of the
 * colours, more of them as you zoom — with the side list ranking the initiatives
 * in use in the area on screen. Clicking a gemeente focuses it: the list then shows its
 * initiatives and a way to its profile. Derived from the same city rows as the Gemeenten
 * table, so the numbers agree everywhere.
 */
export function UsageA() {
  const { t } = useTranslation();
  const { eventPrefix } = useAppConfig();
  const compact = useIsCompact();
  const { state } = useSelectionContext();
  const cities = useCityRows();
  const dataset = useGraphDataset();
  const { loading } = useCoreLoadState();
  const [show, setShow] = useState<Show>('all');
  const [province, setProvince] = useState('');
  const [focus, setFocus] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [colorBy, setColorBy] = useState<ColorBy>('count');
  /** One category value singled out from the legend: the map then counts only that one. */
  const [only, setOnly] = useState<string | null>(null);
  // The initiative picked in the list: its gemeenten are marked on the map. The page stays.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [inView, setInView] = useState<Set<string>>(new Set());
  const [resetKey, setResetKey] = useState(0);

  const openSpace = (spaceId: string) => window.dispatchEvent(new CustomEvent(`${eventPrefix}:openSpace`, { detail: { spaceId } }));
  const openCity = (cityId: string) => window.dispatchEvent(new CustomEvent(`${eventPrefix}:openCity`, { detail: { cityId } }));

  const keep = (kind: 'groei' | 'gd') => show === 'all' || show === kind;
  const codeOf = useCodeOf(cities);
  const byCode = useMemo(() => new Map(cities.map((c) => [codeOf(c), c] as const).filter((e): e is [string, CityRow] => !!e[0])), [cities, codeOf]);
  const count = (c: CityRow | undefined) => (c ? c.initiatives.filter((i) => keep(i.kind)).length : 0);
  const nodes = useMemo(() => new Map((dataset?.nodes ?? []).map((n) => [n.id, n])), [dataset]);

  const visible = [...inView];
  const participating = visible.filter((code) => count(byCode.get(code)) > 0).length;

  // Initiatives in use in the area on screen, by how many gemeenten in view use them.
  const ranking = useMemo(() => {
    const m = new Map<string, { id: string; name: string; kind: 'groei' | 'gd'; n: number }>();
    for (const code of inView) {
      const c = byCode.get(code);
      if (!c) continue;
      for (const i of c.initiatives) {
        if (!keep(i.kind)) continue;
        const e = m.get(i.id) ?? { id: i.id, name: i.name, kind: i.kind, n: 0 };
        e.n++;
        m.set(i.id, e);
      }
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'nl'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, byCode, show]);

  const focused = focus ? byCode.get(focus) : undefined;

  // ── Colouring by a classification ────────────────────────────────────────────────
  // A gemeente takes part in several initiatives and an initiative can carry several
  // values, but a map area holds ONE colour. So there are two readings, and both are
  // offered: the overview colours each gemeente by its MOST FREQUENT value (a tie is
  // shown as "mixed", never decided arbitrarily), and singling one value out from the
  // legend switches to the count scale for that value alone — the exact reading.
  // Colours follow the value in authored vocabulary order, as in the Funnel.
  const { data: counts } = useCounts();
  const vocabulary = useMemo(() => {
    if (colorBy === 'count') return [];
    const dim = counts?.dimensions.find((d) => d.key === colorBy);
    const authored = (dim?.categories ?? []).flatMap((c) => (c.key !== 'uncategorised' && c.label ? [c.label] : []));
    const known = new Set(authored);
    const extra = new Set<string>();
    for (const c of cities) for (const i of c.initiatives) for (const v of i[colorBy]) if (!known.has(v)) extra.add(v);
    return [...authored, ...[...extra].sort((a, b) => a.localeCompare(b, 'nl'))];
  }, [colorBy, counts, cities]);
  const scale = useMemo(() => categoryScale(vocabulary), [vocabulary]);
  // MapLibre paints with real colours, not CSS variables.
  const real = useMemo(() => {
    const css = typeof window === 'undefined' ? null : getComputedStyle(document.documentElement);
    const cache = new Map<string, string>();
    return (color: string) => {
      const name = /^var\((--[\w-]+)\)$/.exec(color)?.[1];
      if (!name) return color;
      if (!cache.has(name)) cache.set(name, css?.getPropertyValue(name).trim() || '#8c8c87');
      return cache.get(name)!;
    };
  }, []);
  /** A gemeente's values under the current colouring, most frequent first. */
  const valuesOf = (c: CityRow | undefined): [string, number][] => {
    if (!c || colorBy === 'count') return [];
    const m = new Map<string, number>();
    for (const i of c.initiatives) if (keep(i.kind)) for (const v of new Set(i[colorBy])) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1] || vocabulary.indexOf(a[0]) - vocabulary.indexOf(b[0]));
  };
  const fillOf = (code: string): string => {
    const c = byCode.get(code);
    if (colorBy === 'count') return binColor(count(c));
    const values = valuesOf(c);
    if (only) return binColor(values.find(([v]) => v === only)?.[1]);
    if (!count(c)) return ZERO;
    if (!values.length) return real(NONE_COLOR);
    if (values.length > 1 && values[1][1] === values[0][1]) return MIXED_COLOR;
    return real(scale.colorOf(values[0][0]));
  };
  // The legend of the overview: the values that actually lead somewhere, then the rest.
  const categoryLegend = useMemo(() => {
    if (colorBy === 'count' || only) return [];
    const lead = new Map<string, number>();
    let mixed = 0;
    let none = 0;
    for (const c of byCode.values()) {
      if (!count(c)) continue;
      const values = valuesOf(c);
      if (!values.length) none++;
      else if (values.length > 1 && values[1][1] === values[0][1]) mixed++;
      else lead.set(values[0][0], (lead.get(values[0][0]) ?? 0) + 1);
    }
    return [
      ...vocabulary.filter((v) => scale.keyOf(v) !== OTHER_KEY).map((v) => ({ value: v as string | null, label: shortCat(v), full: v, color: real(scale.colorOf(v)), n: lead.get(v) ?? 0 })),
      ...(vocabulary.some((v) => scale.keyOf(v) === OTHER_KEY)
        ? [{ value: null, label: t('funnel.legendOther', { defaultValue: 'Overig' }), full: '', color: real(OTHER_COLOR), n: vocabulary.filter((v) => scale.keyOf(v) === OTHER_KEY).reduce((s, v) => s + (lead.get(v) ?? 0), 0) }]
        : []),
      { value: null, label: t('usageExplorer.a.mixed', { defaultValue: 'Gemengd' }), full: t('usageExplorer.a.mixedHint', { defaultValue: 'Twee of meer waarden komen even vaak voor' }), color: MIXED_COLOR, n: mixed },
      { value: null, label: t('dashboard.uncategorised', { defaultValue: 'Geen classificatie' }), full: '', color: real(NONE_COLOR), n: none },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colorBy, only, byCode, vocabulary, scale, show]);
  const emph = colorBy !== 'count' && !only ? EMPHASIS_ON_CATEGORIES : EMPHASIS_COLOR;
  const colorLabel = colorBy === 'nds' ? t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' }) : t('citiesTab.colVng2030', { defaultValue: 'VNG 2030' });

  // The search narrows the lists, never the map.
  const q = fold(query.trim());
  const matches = (name: string) => !q || fold(name).includes(q);

  // The picked initiative and the gemeenten that use it — everywhere, not only on screen.
  // A pick the Alle / Groei / GemeenteDelers switch has filtered out counts as no pick.
  const picked = useMemo(() => {
    if (!pickedId) return null;
    const codes = new Set<string>();
    let found: { id: string; name: string; kind: 'groei' | 'gd' } | null = null;
    for (const [code, c] of byCode) {
      const i = c.initiatives.find((x) => x.id === pickedId);
      if (!i || !keep(i.kind)) continue;
      found ??= { id: i.id, name: i.name, kind: i.kind };
      codes.add(code);
    }
    return found ? { ...found, codes } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedId, byCode, show]);
  const pick = (id: string) => setPickedId((cur) => (cur === id ? null : id));
  const pickedInView = picked ? visible.filter((code) => picked.codes.has(code)).length : 0;

  const pickedBanner = picked && (
    <div className="mb-3.5 rounded-lg border px-3 py-2.5" style={{ borderColor: emph, background: `color-mix(in srgb, ${emph} 8%, transparent)` }} data-testid="usage-picked">
      <div className="flex items-start gap-2">
        <i className="mt-[3px] block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-white shadow-[0_0_0_1.5px_var(--tw-shadow-color)]" style={{ background: emph, ['--tw-shadow-color' as string]: emph }} aria-hidden />
        <span className="min-w-0 flex-1 text-[13px] leading-snug text-foreground">
          <b className="font-semibold">{picked.name}</b>
          <span className="block text-muted-foreground">
            {t('usageExplorer.a.pickedCount', { defaultValue: 'Gemarkeerd op de kaart: {{count}} gemeenten', count: picked.codes.size })}
            {pickedInView !== picked.codes.size && ` · ${t('usageExplorer.a.pickedInView', { defaultValue: '{{count}} in beeld', count: pickedInView })}`}
          </span>
        </span>
        <button
          type="button"
          onClick={() => setPickedId(null)}
          aria-label={t('usageExplorer.a.pickedClear', { defaultValue: 'Markering wissen' })}
          title={t('usageExplorer.a.pickedClear', { defaultValue: 'Markering wissen' })}
          className="-mt-0.5 -mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {picked.kind === 'groei' && (
        <button type="button" onClick={() => openSpace(picked.id)} className="mt-2 inline-flex h-[30px] items-center gap-1 rounded-md border border-[#cbd5e1] bg-card px-2.5 text-[13px] font-medium hover:bg-muted">
          {t('usageExplorer.a.openInitiative', { defaultValue: 'Initiatief openen' })}
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </div>
  );

  const reset = () => {
    setProvince('');
    setShow('all');
    setFocus(null);
    setPickedId(null);
    setQuery('');
    setColorBy('count');
    setOnly(null);
    setResetKey((k) => k + 1);
  };

  const segBtn = (key: Show, label: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={show === key}
      onClick={() => setShow(key)}
      className={cn('h-7 rounded-md px-[11px] text-[13px] font-medium whitespace-nowrap', show === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground', compact && 'h-10 flex-1')}
    >
      {label}
    </button>
  );

  const shownRanking = ranking.filter((r) => matches(r.name));
  const searchBox = (
    <label className="relative mb-3 block">
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('usageExplorer.a.search', { defaultValue: 'Zoek een initiatief' })}
        aria-label={t('usageExplorer.a.search', { defaultValue: 'Zoek een initiatief' })}
        data-testid="usage-search"
        className={cn('h-9 w-full rounded-md border border-border bg-card pr-2.5 pl-8 text-[13.5px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary', compact && 'h-11 text-base')}
      />
    </label>
  );

  const list = focused ? (
    <>
      <div className="mb-3.5 flex items-start gap-3">
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <GemeenteMark node={focused.node} name={focused.name} size={32} />
          <span className="min-w-0">
            <h3 className="text-[14.5px] font-semibold text-foreground">{plain(focused.name)}</h3>
            <small className="text-[12.5px] text-muted-foreground">
              {focused.provinceName} · {focused.population?.toLocaleString('nl-NL') ?? '—'} {t('dashboard.a.inhabitants', { defaultValue: 'inwoners' }).toLowerCase()}
            </small>
          </span>
        </span>
        <button type="button" onClick={() => setFocus(null)} className="h-[30px] rounded-md border border-[#cbd5e1] bg-card px-2.5 text-[13px] font-medium hover:bg-muted">
          {t('usageExplorer.a.clear', { defaultValue: 'Wissen' })}
        </button>
      </div>
      {pickedBanner}
      {searchBox}
      <button type="button" onClick={() => openCity(focused.id)} className="mb-3 inline-flex h-9 items-center self-start rounded-lg border border-[#cbd5e1] bg-card px-3.5 text-sm font-medium hover:bg-muted">
        {t('usageExplorer.a.openProfile', { defaultValue: 'Gemeenteprofiel openen' })}
      </button>
      {/* What this gemeente works on, by NDS priority: larger = more of its initiatives. */}
      {focused.initiatives.some((i) => keep(i.kind)) && (
        <div className="mb-3.5 rounded-lg bg-muted px-3.5 py-3" data-testid="usage-focus-nds">
          <h4 className="mb-1.5 text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
            {t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' })}
          </h4>
          <TermCloud terms={tally(focused.initiatives.filter((i) => keep(i.kind)).map((i) => i.nds))} max={14} grow={6} />
        </div>
      )}
      <div className="-mx-2 flex flex-col">
        {focused.initiatives.filter((i) => keep(i.kind)).length ? (
          focused.initiatives
            .filter((i) => keep(i.kind) && matches(i.name))
            .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, 'nl') : a.kind === 'groei' ? -1 : 1))
            .map((i) => (
              <Row key={i.id} name={i.name} sub={i.kind === 'groei' ? 'Groei' : 'GemeenteDelers'} node={nodes.get(i.id)} onClick={() => pick(i.id)} selected={picked?.id === i.id} mark={emph} />
            ))
        ) : (
          <span className="px-2 text-sm text-muted-foreground">{t('usageExplorer.a.none', { defaultValue: 'Deze gemeente doet in de huidige selectie aan geen enkel initiatief mee.' })}</span>
        )}
      </div>
    </>
  ) : (
    <>
      <div className="mb-3.5">
        <h3 className="text-[14.5px] font-semibold text-foreground">{t('usageExplorer.a.inUse', { defaultValue: 'Initiatieven in gebruik in dit gebied' })}</h3>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {t('usageExplorer.a.inUseSub', { defaultValue: 'Zoom of verschuif de kaart om het gebied te wijzigen.' })}{' '}
          {t('usageExplorer.a.pickHint', { defaultValue: 'Klik op een initiatief om de gemeenten die het gebruiken te markeren.' })}
        </p>
      </div>
      {searchBox}
      {pickedBanner}
      <div className="-mx-2 flex flex-col">
        {shownRanking.slice(0, 50).map((r) => (
          <Row
            key={r.id}
            name={r.name}
            sub={`${r.n} van ${visible.length} in beeld`}
            node={nodes.get(r.id)}
            onClick={() => pick(r.id)}
            selected={picked?.id === r.id}
            mark={emph}
            bar={<span className="block h-3.5 w-14 shrink-0"><i className="block h-full rounded-r" style={{ width: `${(r.n / (ranking[0]?.n || 1)) * 100}%`, background: r.kind === 'groei' ? GROEI : GD }} /></span>}
          />
        ))}
        {!ranking.length && <span className="px-2 text-sm text-muted-foreground">{t('usageExplorer.a.empty', { defaultValue: 'In het zichtbare gebied zijn geen initiatieven in gebruik.' })}</span>}
        {ranking.length > 0 && !shownRanking.length && (
          <span className="px-2 text-sm text-muted-foreground">{t('usageExplorer.a.noMatch', { defaultValue: 'Geen initiatief met “{{query}}” in dit gebied.', query: query.trim() })}</span>
        )}
        {shownRanking.length > 50 && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">+{shownRanking.length - 50} meer</p>}
      </div>
    </>
  );

  return (
    <TipProvider>
      <div className="mx-auto max-w-[1560px]">
        <div className="mb-4 flex flex-wrap items-end gap-4">
          <div className="min-w-0 flex-[1_1_320px]">
            <h1 className="text-2xl font-semibold tracking-[-0.015em] text-foreground">{t('tabs.usage', { defaultValue: 'Gebruiksverkenner' })}</h1>
            <p className="mt-0.5 text-[14px] text-muted-foreground">
              {visible.length} {t('usageExplorer.a.inView', { defaultValue: 'gemeenten in beeld' })} · {participating} {t('usageExplorer.a.participate', { defaultValue: 'doen mee' })}
            </p>
          </div>
          <div className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-2', compact && 'w-full')}>
            {state.includeInitiatives && (
              <div className={cn('inline-flex gap-0.5 rounded-lg bg-[#e8eef5] p-[3px]', compact && 'flex w-full')} role="group" aria-label={t('usageExplorer.a.show', { defaultValue: 'Toon' })}>
                {segBtn('all', t('usageExplorer.a.all', { defaultValue: 'Alle initiatieven' }))}
                {segBtn('groei', t('dashboard.groei', { defaultValue: 'Groei' }))}
                {segBtn('gd', t('dashboard.gemeenteDelers', { defaultValue: 'GemeenteDelers' }))}
              </div>
            )}
            <label className={cn('flex items-center gap-2 text-[13px] text-muted-foreground', compact && 'flex-1')}>
              {t('funnel.colorBy', { defaultValue: 'Kleur op' })}
              <select
                value={colorBy}
                onChange={(e) => {
                  setColorBy(e.target.value as ColorBy);
                  setOnly(null);
                }}
                data-testid="usage-color-by"
                className={cn('h-[34px] rounded-md border border-border bg-card px-2 text-[13px] text-foreground', compact && 'h-11 flex-1 text-[15px]')}
              >
                <option value="count">{t('usageExplorer.a.colorCount', { defaultValue: 'Aantal initiatieven' })}</option>
                <option value="nds">{t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' })}</option>
                <option value="vng2030">{t('citiesTab.colVng2030', { defaultValue: 'VNG 2030' })}</option>
              </select>
            </label>
            <label className={cn('flex items-center gap-2 text-[13px] text-muted-foreground', compact && 'flex-1')}>
              {t('usageExplorer.a.province', { defaultValue: 'Provincie' })}
              <select
                value={province}
                onChange={(e) => {
                  setProvince(e.target.value);
                  setFocus(null);
                }}
                className={cn('h-[34px] rounded-md border border-border bg-card px-2 text-[13px] text-foreground', compact && 'h-11 flex-1 text-[15px]')}
              >
                <option value="">{t('usageExplorer.a.allProvinces', { defaultValue: 'Heel Nederland' })}</option>
                {PROVINCES.map(([slug, name]) => (
                  <option key={slug} value={slug}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={reset} className={cn('inline-flex h-[34px] items-center gap-1.5 rounded-lg border border-[#cbd5e1] bg-card px-3 text-[13px] font-medium hover:bg-muted', compact && 'h-11')}>
              <RotateCcw className="h-[15px] w-[15px]" aria-hidden />
              {t('usageExplorer.a.reset', { defaultValue: 'Weergave herstellen' })}
            </button>
          </div>
        </div>

        <div className={cn('grid gap-4', compact ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_336px]')}>
          <Card
            className={cn(compact ? 'h-[500px]' : 'h-[calc(100dvh-230px)] min-h-[600px]')}
            title={t('usageExplorer.a.mapTitle', { defaultValue: 'Initiatieven per gemeente' })}
            footer={
              <>
                {colorBy === 'count' ? (
                  <BinLegend title={t('dashboard.a.perGemeente', { defaultValue: 'Initiatieven per gemeente' })} />
                ) : only ? (
                  <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1" data-testid="usage-only-legend">
                    <button
                      type="button"
                      onClick={() => setOnly(null)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[#cbd5e1] bg-card pr-1.5 pl-2.5 text-[12.5px] font-medium text-foreground hover:bg-muted"
                      title={t('usageExplorer.a.onlyClear', { defaultValue: 'Terug naar alle waarden' })}
                    >
                      <i className="block h-2.5 w-2.5 rounded-full" style={{ background: real(scale.colorOf(only)) }} aria-hidden />
                      {colorLabel}: {shortCat(only)}
                      <X className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                    </button>
                    <BinLegend title={t('usageExplorer.a.onlyTitle', { defaultValue: 'Initiatieven met deze waarde per gemeente' })} />
                  </span>
                ) : (
                  <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1" data-testid="usage-category-legend">
                    <span className="mr-2">{t('usageExplorer.a.dominant', { defaultValue: 'Meest voorkomende {{what}} per gemeente', what: colorLabel })}</span>
                    {categoryLegend.map((e) =>
                      e.value ? (
                        <button
                          key={e.label}
                          type="button"
                          onClick={() => setOnly(e.value)}
                          title={`${e.full} · ${t('usageExplorer.a.onlyHint', { defaultValue: 'klik om alleen deze waarde te tellen' })}`}
                          className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-[12.5px] text-foreground hover:bg-muted"
                        >
                          <i className="block h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: e.color }} aria-hidden />
                          {e.label}
                          <span className="text-muted-foreground tabular-nums">{e.n}</span>
                        </button>
                      ) : (
                        e.n > 0 && (
                          <span key={e.label} title={e.full || undefined} className="inline-flex h-7 items-center gap-1.5 px-2 text-[12.5px]">
                            <i className="block h-2.5 w-2.5 shrink-0 rounded-[2px]" style={{ background: e.color }} aria-hidden />
                            {e.label}
                            <span className="tabular-nums">{e.n}</span>
                          </span>
                        )
                      ),
                    )}
                  </span>
                )}
                {picked && (
                  <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="usage-picked-legend">
                    <i className="block h-3 w-3 shrink-0 rounded-full border-2 border-white" style={{ background: emph, boxShadow: `0 0 0 1.5px ${emph}` }} aria-hidden />
                    <span className="truncate">{t('usageExplorer.a.pickedLegend', { defaultValue: 'Gebruikt {{name}}', name: picked.name })}</span>
                  </span>
                )}
                <span className="flex-1" />
                {!compact && <span>{t('dashboard.a.zoomHint', { defaultValue: 'Gebruik ⌘ + scrollen om in te zoomen' })}</span>}
              </>
            }
          >
            {loading && !dataset ? (
              <div className="grid flex-1 place-items-center text-sm text-muted-foreground">{t('states.loading', { defaultValue: 'Laden…' })}</div>
            ) : (
              <ShadedGemeenteMap
                key={resetKey}
                className="min-h-0 flex-1"
                ariaLabel={t('usageExplorer.a.mapTitle', { defaultValue: 'Initiatieven per gemeente' })}
                province={province || null}
                highlight={focus}
                emphasis={picked?.codes ?? null}
                fill={fillOf}
                emphasisColor={emph}
                tip={(code, name) => {
                  const c = byCode.get(code);
                  return {
                    title: name,
                    image: c?.node.avatarUrl ? proxyImageUrl(c.node.avatarUrl) : null,
                    initial: name[0],
                    lines: [c?.provinceName ?? '', picked?.codes.has(code) ? t('usageExplorer.a.pickedLegend', { defaultValue: 'Gebruikt {{name}}', name: picked.name }) : ''].filter(Boolean),
                    rows: [
                      [t('dashboard.groei', { defaultValue: 'Groei' }), c?.groeiCount ?? 0],
                      ...(state.includeInitiatives ? ([[t('dashboard.gemeenteDelers', { defaultValue: 'GemeenteDelers' }), c?.gdCount ?? 0]] as [string, number][]) : []),
                      [t('dashboard.a.inhabitants', { defaultValue: 'Inwoners' }), c?.population?.toLocaleString('nl-NL') ?? '—'],
                      // Under a classification colouring: what is behind the one colour.
                      ...valuesOf(c).slice(0, 4).map(([v, n]) => [shortCat(v), n] as [string, number]),
                    ],
                  };
                }}
                onClick={(code) => setFocus((f) => (f === code ? null : code))}
                onView={setInView}
              />
            )}
          </Card>
          <section className={cn('flex min-w-0 flex-col rounded-[10px] border border-border bg-card px-5 py-[18px]', !compact && 'h-[calc(100dvh-230px)] min-h-[600px] overflow-y-auto')}>
            {list}
          </section>
        </div>
      </div>
    </TipProvider>
  );
}

function Row({ name, sub, node, onClick, bar, selected, mark = EMPHASIS_COLOR }: { name: string; sub: string; node: ReturnType<Map<string, import('@server/types/graph.js').GraphNode>['get']>; onClick?: () => void; bar?: React.ReactNode; selected?: boolean; mark?: string }) {
  const body = (
    <>
      <InitiativeMark node={node} name={name} size={32} />
      <span className="min-w-0 flex-1">
        <b className="block leading-snug font-semibold text-foreground">{name}</b>
        <small className="block text-[12.5px] text-muted-foreground">{sub}</small>
      </span>
      {bar}
    </>
  );
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected ?? false}
      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-muted"
      style={selected ? { boxShadow: `inset 3px 0 0 ${mark}`, background: `color-mix(in srgb, ${mark} 10%, transparent)` } : undefined}
    >
      {body}
    </button>
  ) : (
    <div className="flex w-full items-center gap-2.5 px-2 py-2">{body}</div>
  );
}
