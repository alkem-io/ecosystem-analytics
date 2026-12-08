import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Check, ChevronDown, RotateCcw, Search, X } from 'lucide-react';
import { cn, proxyImageUrl, useAppConfig, useIsCompact } from '@ea/shared';
import { useCityRows, useCoreLoadState, useCounts, useGraphDataset } from '../../data/derive/index.js';
import { shortCat } from './charts.js';
import { useSelectionContext } from '../../hooks/SelectionContext.js';
import type { CityRow } from '../../utils/cities.js';
import { Card, TipProvider } from './primitives.js';
import { BinLegend, binColor, useCodeOf } from './GemeenteMap.js';
import { EMPHASIS_COLOR, ShadedGemeenteMap } from './ShadedGemeenteMap.js';
import { GemeenteMark, InitiativeMark } from './InitiativeA.js';
import { TermCloud, tally } from './Cities.js';

const GROEI = 'var(--series-groei)';
const GD = 'var(--series-gd)';
const plain = (n: string) => n.replace(/^gemeente\s+/i, '');
type Show = 'all' | 'groei' | 'gd';
type CloudKind = 'none' | 'nds' | 'vng2030';
/** The filter entry for initiatives that carry no value of a classification. */
const NONE = '\u0000none';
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
  // Which classification values count. Empty = all of them (no filter).
  const [ndsPick, setNdsPick] = useState<string[]>([]);
  const [vngPick, setVngPick] = useState<string[]>([]);
  // Which word cloud the map's popup carries for a gemeente.
  const [cloudKind, setCloudKind] = useState<CloudKind>('nds');
  // The initiative picked in the list: its gemeenten are marked on the map. The page stays.
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [inView, setInView] = useState<Set<string>>(new Set());
  const [resetKey, setResetKey] = useState(0);

  const openSpace = (spaceId: string) => window.dispatchEvent(new CustomEvent(`${eventPrefix}:openSpace`, { detail: { spaceId } }));
  const openCity = (cityId: string) => window.dispatchEvent(new CustomEvent(`${eventPrefix}:openCity`, { detail: { cityId } }));

  const keep = (kind: 'groei' | 'gd') => show === 'all' || show === kind;
  // An initiative counts when it passes the source switch AND, per classification with a
  // choice made, carries at least one chosen value. Everything on the page — the map's
  // counts, the lists, the word cloud, a picked initiative — reads this one rule.
  const passes = (values: string[], pick: string[]) =>
    !pick.length || (values.length ? values.some((v) => pick.includes(v)) : pick.includes(NONE));
  const keepInit = (i: { kind: 'groei' | 'gd'; nds: string[]; vng2030: string[] }) =>
    keep(i.kind) && passes(i.nds, ndsPick) && passes(i.vng2030, vngPick);
  const filtered = ndsPick.length > 0 || vngPick.length > 0;
  const codeOf = useCodeOf(cities);
  const byCode = useMemo(() => new Map(cities.map((c) => [codeOf(c), c] as const).filter((e): e is [string, CityRow] => !!e[0])), [cities, codeOf]);
  const count = (c: CityRow | undefined) => (c ? c.initiatives.filter(keepInit).length : 0);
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
        if (!keepInit(i)) continue;
        const e = m.get(i.id) ?? { id: i.id, name: i.name, kind: i.kind, n: 0 };
        e.n++;
        m.set(i.id, e);
      }
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'nl'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, byCode, show, ndsPick, vngPick]);

  const focused = focus ? byCode.get(focus) : undefined;

  // The values on offer: the authored vocabulary in its own order, then anything else the
  // initiatives carry, then "none" when some initiative has no value at all.
  const { data: counts } = useCounts();
  const optionsOf = (key: 'nds' | 'vng2030') => {
    const dim = counts?.dimensions.find((d) => d.key === key);
    const authored = (dim?.categories ?? []).flatMap((c) => (c.key !== 'uncategorised' && c.label ? [c.label] : []));
    const known = new Set(authored);
    const extra = new Set<string>();
    let none = false;
    for (const c of cities)
      for (const i of c.initiatives) {
        if (!i[key].length) none = true;
        for (const v of i[key]) if (!known.has(v)) extra.add(v);
      }
    return [
      ...[...authored, ...[...extra].sort((a, b) => a.localeCompare(b, 'nl'))].map((v) => ({ value: v, label: shortCat(v), title: v })),
      ...(none ? [{ value: NONE, label: t('dashboard.uncategorised', { defaultValue: 'Geen classificatie' }), title: '' }] : []),
    ];
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ndsOptions = useMemo(() => optionsOf('nds'), [counts, cities]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const vngOptions = useMemo(() => optionsOf('vng2030'), [counts, cities]);
  // Behind each option: how many initiatives carry it — distinct initiatives, within the
  // source switch and the OTHER classification's choice, so the number is what ticking it
  // would bring in. A menu's own choice never lowers its own numbers.
  const tallies = useMemo(() => {
    const seen = new Map<string, CityRow['initiatives'][number]>();
    for (const c of cities) for (const i of c.initiatives) if (!seen.has(i.id)) seen.set(i.id, i);
    const tallyOf = (key: 'nds' | 'vng2030', otherKey: 'nds' | 'vng2030', otherPick: string[]) => {
      const m = new Map<string, number>();
      for (const i of seen.values()) {
        if (!keep(i.kind) || !passes(i[otherKey], otherPick)) continue;
        for (const v of i[key].length ? new Set(i[key]) : [NONE]) m.set(v, (m.get(v) ?? 0) + 1);
      }
      return m;
    };
    return { nds: tallyOf('nds', 'vng2030', vngPick), vng2030: tallyOf('vng2030', 'nds', ndsPick) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cities, show, ndsPick, vngPick]);
  const emph = EMPHASIS_COLOR;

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
      if (!i || !keepInit(i)) continue;
      found ??= { id: i.id, name: i.name, kind: i.kind };
      codes.add(code);
    }
    return found ? { ...found, codes } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedId, byCode, show, ndsPick, vngPick]);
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
    setNdsPick([]);
    setCloudKind('nds');
    setVngPick([]);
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
      {focused.initiatives.some(keepInit) && (
        <div className="mb-3.5 rounded-lg bg-muted px-3.5 py-3" data-testid="usage-focus-nds">
          <h4 className="mb-1.5 text-[11.5px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">
            {t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' })}
          </h4>
          <TermCloud terms={tally(focused.initiatives.filter(keepInit).map((i) => i.nds))} max={14} grow={6} />
        </div>
      )}
      <div className="-mx-2 flex flex-col">
        {focused.initiatives.filter(keepInit).length ? (
          focused.initiatives
            .filter((i) => keepInit(i) && matches(i.name))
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
            <FilterMenu
              label={t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' })}
              options={ndsOptions}
              counts={tallies.nds}
              picked={ndsPick}
              onChange={setNdsPick}
              compact={compact}
              testId="usage-filter-nds"
            />
            <FilterMenu
              label={t('citiesTab.colVng2030', { defaultValue: 'VNG 2030' })}
              options={vngOptions}
              counts={tallies.vng2030}
              picked={vngPick}
              onChange={setVngPick}
              compact={compact}
              testId="usage-filter-vng2030"
            />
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
            <label className={cn('flex items-center gap-2 text-[13px] text-muted-foreground', compact && 'flex-1')}>
              {t('usageExplorer.a.cloud', { defaultValue: 'Woordwolk' })}
              <select
                value={cloudKind}
                onChange={(e) => setCloudKind(e.target.value as CloudKind)}
                data-testid="usage-cloud"
                title={t('usageExplorer.a.cloudHint', { defaultValue: 'De woordwolk die je ziet als je een gemeente op de kaart aanwijst' })}
                className={cn('h-[34px] rounded-md border border-border bg-card px-2 text-[13px] text-foreground', compact && 'h-11 flex-1 text-[15px]')}
              >
                <option value="nds">{t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' })}</option>
                <option value="vng2030">{t('citiesTab.colVng2030', { defaultValue: 'VNG 2030' })}</option>
                <option value="none">{t('usageExplorer.a.cloudNone', { defaultValue: 'Geen' })}</option>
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
                <BinLegend
                  title={
                    filtered
                      ? t('usageExplorer.a.perGemeenteFiltered', { defaultValue: 'Initiatieven per gemeente binnen het filter' })
                      : t('dashboard.a.perGemeente', { defaultValue: 'Initiatieven per gemeente' })
                  }
                />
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
                fill={(code) => binColor(count(byCode.get(code)))}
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
                    ],
                    cloud:
                      c && cloudKind !== 'none'
                        ? {
                            heading: cloudKind === 'nds' ? t('dashboard.a.ndsPriority', { defaultValue: 'NDS-prioriteit' }) : t('citiesTab.colVng2030', { defaultValue: 'VNG 2030' }),
                            terms: tally(c.initiatives.filter(keepInit).map((i) => i[cloudKind])),
                          }
                        : null,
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

/**
 * One classification as a filter: a button that says how many values are chosen and a
 * list of checkboxes under it. Nothing chosen means "all" — the filter is off.
 */
function FilterMenu({ label, options, counts, picked, onChange, compact, testId }: {
  label: string;
  options: { value: string; label: string; title: string }[];
  /** Initiatives carrying each value. */
  counts: Map<string, number>;
  picked: string[];
  onChange: (next: string[]) => void;
  compact: boolean;
  testId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  if (!options.length) return null;
  const toggle = (v: string) => onChange(picked.includes(v) ? picked.filter((x) => x !== v) : [...picked, v]);
  const on = picked.length > 0;
  return (
    <div ref={ref} className={cn('relative', compact && 'flex-1')} data-testid={testId}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
        className={cn(
          'inline-flex h-[34px] w-full items-center gap-1.5 rounded-md border px-2.5 text-[13px] font-medium',
          on ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-card text-foreground hover:bg-muted',
          compact && 'h-11 justify-between text-[15px]',
        )}
      >
        <span className="truncate">
          {label}
          <span className={cn('ml-1.5 font-normal', on ? 'text-foreground' : 'text-muted-foreground')}>
            {on
              ? picked.length === 1
                ? (options.find((o) => o.value === picked[0])?.label ?? 1)
                : t('usageExplorer.a.filterCount', { defaultValue: '{{count}} gekozen', count: picked.length })
              : t('usageExplorer.a.filterAll', { defaultValue: 'Alle' })}
          </span>
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-30 mt-1 w-[300px] max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-card p-1.5 shadow-lg" role="group" aria-label={label}>
          <div className="max-h-[320px] overflow-auto">
            {options.map((o) => {
              const checked = picked.includes(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  title={o.title || undefined}
                  onClick={() => toggle(o.value)}
                  className={cn('flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13.5px] text-foreground hover:bg-muted', compact && 'min-h-11 text-[15px]')}
                >
                  <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border', checked ? 'border-primary bg-primary text-primary-foreground' : 'border-[#cbd5e1] bg-card')}>
                    {checked && <Check className="h-3 w-3" aria-hidden />}
                  </span>
                  <span className={cn('min-w-0 flex-1 truncate', !counts.get(o.value) && !checked && 'text-muted-foreground')}>{o.label}</span>
                  <span className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums">{counts.get(o.value) ?? 0}</span>
                </button>
              );
            })}
          </div>
          <div className="mt-1 flex items-center justify-between border-t border-border px-2 pt-1.5 text-[12.5px] text-muted-foreground">
            <span>{t('usageExplorer.a.filterHint', { defaultValue: 'Niets gekozen = alles telt mee' })}</span>
            {on && (
              <button type="button" onClick={() => onChange([])} className="font-medium text-foreground underline-offset-2 hover:underline">
                {t('usageExplorer.a.filterClear', { defaultValue: 'Wissen' })}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
