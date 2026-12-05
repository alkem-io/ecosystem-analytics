import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Minus, Plus } from 'lucide-react';
import type { Map as MlMap, ExpressionSpecification, FilterSpecification } from 'maplibre-gl';
import { cn } from '@ea/shared';
import { POSITRON_STYLE } from '../../../map/basemap.js';
import { MapAttribution } from '../../../map/MapAttribution.js';
import { GemeenteMap } from './GemeenteMap.js';
import { useTipApi, type TipContent } from './primitives.js';

/**
 * Layout A's shaded gemeente map, drawn in MapLibre on the shared OpenFreeMap basemap.
 *
 * Every gemeente is filled by `fill(code)`, and the fill sits INSIDE the basemap style,
 * between the ground and what is built on it:
 *
 *   land, water, parks  →  gemeente fill + borders  →  rivers, roads, rail, buildings, names  →  white mask
 *
 * So the colours replace the grey ground while the streets and place names stay on top.
 * The streets come in by importance as you zoom (see `stepDetail`), counted from the zoom
 * that fits the whole country, so "zoomed out" means the same thing at any card width.
 *
 * Constitution §VII: a white fill of the world with the Netherlands cut out covers every
 * road, river and building outside the border. It sits BELOW the names, because the
 * outline leaves out the IJsselmeer and Markermeer and a cover above would clip "Lelystad"
 * or "Amsterdam" where the name reaches over the water. Instead every name layer is
 * filtered to features `within` the country, so no Belgian or German name is drawn either.
 * Attribution sits below the map (MapAttribution).
 *
 * Why not the SVG-overlay pattern of `nl-basemap.ts`: there the overlay is above the whole
 * canvas, so the roads could only ever be underneath the colours. Here the colours are a
 * layer of the basemap itself; the imagery path is still the one shared positron style.
 *
 * When MapLibre cannot draw (no WebGL, the style unreachable) it falls back to the flat
 * outline map, which needs nothing from outside.
 */

interface GemeenteProps {
  code: string;
  name: string;
  province: string;
}
type Gem = GeoJSON.FeatureCollection<GeoJSON.Polygon | GeoJSON.MultiPolygon, GemeenteProps>;

interface Outlines {
  gem: Gem;
  mask: GeoJSON.Feature<GeoJSON.Polygon>;
  /** The country itself, to keep the basemap's names to those inside it. */
  land: GeoJSON.MultiPolygon;
  /** A point inside each gemeente (its largest part's box centre), for "in view". */
  centre: Map<string, [number, number]>;
  bounds: Map<string, [number, number, number, number]>;
}

let outlines: Promise<Outlines> | null = null;
function loadOutlines(): Promise<Outlines> {
  const json = (r: Response) => {
    if (!r.ok) throw new Error(`map outline ${r.status}`);
    return r.json();
  };
  outlines ??= Promise.all([fetch('/maps/gemeenten.json').then(json), fetch('/maps/netherlands.geojson').then(json)]).then(
    ([gem, nl]: [Gem, GeoJSON.FeatureCollection]) => {
      const centre = new Map<string, [number, number]>();
      const bounds = new Map<string, [number, number, number, number]>();
      for (const f of gem.features) {
        const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
        let best: [number, number] = [0, 0];
        let area = -1;
        const all = [Infinity, Infinity, -Infinity, -Infinity] as [number, number, number, number];
        for (const p of polys) {
          let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
          for (const [x, y] of p[0]) {
            x0 = Math.min(x0, x);
            y0 = Math.min(y0, y);
            x1 = Math.max(x1, x);
            y1 = Math.max(y1, y);
          }
          if ((x1 - x0) * (y1 - y0) > area) {
            area = (x1 - x0) * (y1 - y0);
            best = [(x0 + x1) / 2, (y0 + y1) / 2];
          }
          all[0] = Math.min(all[0], x0);
          all[1] = Math.min(all[1], y0);
          all[2] = Math.max(all[2], x1);
          all[3] = Math.max(all[3], y1);
        }
        centre.set(f.properties.code, best);
        bounds.set(f.properties.code, all);
      }
      // The world with the Netherlands cut out of it.
      const holes: GeoJSON.Position[][] = [];
      const land: GeoJSON.Position[][][] = [];
      for (const f of nl.features) {
        const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
        const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
        for (const p of polys) {
          holes.push(p[0]);
          land.push(p);
        }
      }
      const world: GeoJSON.Position[] = [[-60, 20], [60, 20], [60, 80], [-60, 80], [-60, 20]];
      return {
        gem,
        mask: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, ...holes] } },
        land: { type: 'MultiPolygon', coordinates: land },
        centre,
        bounds,
      };
    },
  );
  outlines.catch(() => {
    outlines = null;
  });
  return outlines;
}

const NL: [number, number, number, number] = [3.31, 50.75, 7.23, 53.56];

/**
 * The emphasis mark: a hue the count scale (light to dark blue) never uses, so marking a
 * gemeente says nothing about its count. Exported for the legend that explains it.
 */
export const EMPHASIS_COLOR = '#f97316';
const codeIn = (codes: Iterable<string>): FilterSpecification =>
  ['in', ['get', 'code'], ['literal', [...codes]]] as unknown as FilterSpecification;

/**
 * Bring the basemap's detail in by zoom, counted from `z`, the zoom that fits the country:
 * +0 whole country, +1.5 a province, +3 a region, +4.5 a city, +6 streets.
 */
function stepDetail(map: MlMap, z: number) {
  const fade = (d0: number, a0: number, d1: number, a1: number): ExpressionSpecification => [
    'interpolate', ['linear'], ['zoom'], z + d0, a0, z + d1, a1,
  ];
  const lines = (ids: string[], e: ExpressionSpecification) =>
    ids.forEach((id) => map.getLayer(id) && map.setPaintProperty(id, 'line-opacity', e));
  const from = (ids: string[], d: number) => ids.forEach((id) => map.getLayer(id) && map.setLayerZoomRange(id, z + d, 24));
  // Motorways: a faint hint for the whole country, full at province level.
  lines(
    ['highway_motorway_casing', 'highway_motorway_inner', 'highway_motorway_subtle', 'highway_motorway_bridge_casing', 'highway_motorway_bridge_inner', 'tunnel_motorway_casing', 'tunnel_motorway_inner'],
    fade(0, 0.15, 2, 1),
  );
  // Main roads and rail: from a province towards a region.
  lines(
    ['highway_major_casing', 'highway_major_inner', 'highway_major_subtle', 'railway', 'railway_dashline', 'railway_transit', 'railway_transit_dashline'],
    fade(1.5, 0, 3, 1),
  );
  // Small roads at city level, paths at street level.
  lines(['highway_minor', 'railway_service', 'railway_service_dashline', 'road_pier'], fade(4, 0, 5, 1));
  lines(['highway_path'], fade(5.5, 0, 6.5, 1));
  // Buildings only at street level, and faint, so the gemeente's colour still reads.
  if (map.getLayer('building')) map.setPaintProperty('building', 'fill-opacity', fade(5, 0, 6.5, 0.35));
  // Names: cities always, towns from a province, villages and road names closer in.
  from(['label_town'], 1.5);
  from(['label_village', 'label_other', 'highway-name-major', 'highway-shield-non-us'], 3.5);
  from(['highway-name-minor', 'highway-name-path', 'water_name_line_label', 'waterway_line_label'], 5.5);
}

export function ShadedGemeenteMap({
  fill,
  tip,
  onClick,
  province = null,
  highlight = null,
  emphasis = null,
  emphasisColor = EMPHASIS_COLOR,
  className,
  ariaLabel,
  onView,
}: {
  fill: (code: string) => string;
  tip?: (code: string, name: string) => TipContent | null;
  onClick?: (code: string) => void;
  /** Province slug: frames that province and fades the rest. */
  province?: string | null;
  highlight?: string | null;
  /**
   * Gemeenten to make stand out WITHOUT touching their colour: an orange outline (white
   * cased, above the roads) and a dot at the centre, which is what still reads for a small
   * gemeente when the whole country is on screen.
   */
  emphasis?: ReadonlySet<string> | null;
  /** The mark's colour, for when the fills themselves use the default one's hue. */
  emphasisColor?: string;
  className?: string;
  ariaLabel: string;
  /** Called with the gemeenten whose centre is on screen, whenever the view settles. */
  onView?: (codes: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const tipApi = useTipApi();
  const boxRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const geoRef = useRef<Outlines | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  // Latest props for MapLibre's handlers, which are bound once.
  const live = useRef({ fill, tip, onClick, onView, province, tipApi });
  live.current = { fill, tip, onClick, onView, province, tipApi };

  const report = () => {
    const map = mapRef.current;
    const geo = geoRef.current;
    const cb = live.current.onView;
    if (!map || !geo || !cb) return;
    const b = map.getBounds();
    const codes = new Set<string>();
    for (const f of geo.gem.features) {
      const p = live.current.province;
      if (p && f.properties.province !== p) continue;
      const c = geo.centre.get(f.properties.code);
      if (c && b.contains(c)) codes.add(f.properties.code);
    }
    cb(codes);
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  // Build the map once.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let cancelled = false;
    let map: MlMap | null = null;
    (async () => {
      try {
        const [maplibre, geo] = await Promise.all([import('maplibre-gl'), loadOutlines()]);
        if (cancelled) return;
        geoRef.current = geo;
        map = new maplibre.Map({
          container: box,
          style: POSITRON_STYLE,
          bounds: [NL[0], NL[1], NL[2], NL[3]],
          fitBoundsOptions: { padding: 12 },
          maxBounds: [[NL[0] - 2.5, NL[1] - 1.2], [NL[2] + 2.5, NL[3] + 1.2]],
          // North-up and flat: the mask is a flat shape.
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
          attributionControl: false,
          // The page scrolls past the map; ⌘/Ctrl + scroll zooms, two fingers pan.
          cooperativeGestures: true,
          locale: {
            'CooperativeGesturesHandler.WindowsHelpText': t('usageExplorer.zoomHintWindows', { defaultValue: 'Use Ctrl + scroll to zoom the map' }),
            'CooperativeGesturesHandler.MacHelpText': t('usageExplorer.zoomHintMac', { defaultValue: 'Use ⌘ + scroll to zoom the map' }),
            'CooperativeGesturesHandler.MobileHelpText': t('usageExplorer.zoomHintMobile', { defaultValue: 'Use two fingers to move the map' }),
          },
        });
        map.touchZoomRotate.disableRotation();
        mapRef.current = map;
        let reported = false;
        map.on('error', (e) => {
          // A failed tile is not a failed map; only a style that never loads is.
          if (!map?.isStyleLoaded() && !reported) {
            reported = true;
            console.warn(`[ShadedGemeenteMap] basemap unavailable: ${e?.error?.message ?? 'unknown'}`);
            setFailed(true);
          }
        });
        map.on('load', () => {
          if (!map) return;
          const m = map;
          // The card may have grown since the map was made: measure, frame the country,
          // and count the detail steps from THAT zoom.
          m.resize();
          m.fitBounds(NL, { padding: 12, duration: 0 });
          const z = m.getZoom();
          for (const l of m.getStyle().layers) {
            // The whole map is the Netherlands: no country or province names.
            if (/^label_(country|state)/.test(l.id)) m.setLayoutProperty(l.id, 'visibility', 'none');
            // Dutch names where the map has them (The Hague → Den Haag). Only labels that show
            // a NAME: the motorway signs show the road number (`ref`) and go blank otherwise.
            else if (l.type === 'symbol' && /name/.test(JSON.stringify(l.layout?.['text-field'] ?? '')))
              m.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:nl'], ['get', 'name']]);
          }
          m.addSource('gem', { type: 'geojson', data: geo.gem, promoteId: 'code' });
          // Under the rivers and everything after them.
          const above = m.getLayer('waterway') ? 'waterway' : undefined;
          m.addLayer({ id: 'gem-fill', type: 'fill', source: 'gem', paint: { 'fill-color': '#ebeff4', 'fill-opacity': 0.94 } }, above);
          m.addLayer({ id: 'gem-line', type: 'line', source: 'gem', paint: { 'line-color': '#ffffff', 'line-width': 0.7 } }, above);
          m.addLayer({ id: 'gem-hover', type: 'line', source: 'gem', paint: { 'line-color': '#1b3560', 'line-width': 2 }, filter: ['==', ['get', 'code'], ''] }, above);
          m.addLayer({ id: 'gem-focus', type: 'line', source: 'gem', paint: { 'line-color': '#009BDC', 'line-width': 2.5 }, filter: ['==', ['get', 'code'], ''] }, above);
          // Main roads white, so they hold up on the darkest blue.
          for (const id of ['highway_major_inner', 'highway_motorway_inner'])
            if (m.getLayer(id)) m.setPaintProperty(id, 'line-color', '#ffffff');
          stepDetail(m, z);
          // §VII: everything outside the border white — beneath the names, which are kept
          // to the Netherlands by a filter instead (see the comment at the top).
          const firstName = m.getStyle().layers.find((l) => l.type === 'symbol')?.id;
          m.addSource('mask', { type: 'geojson', data: geo.mask });
          m.addLayer({ id: 'nl-mask', type: 'fill', source: 'mask', paint: { 'fill-color': '#ffffff' } }, firstName);
          // The emphasis marks: above the roads so they are never cut up, below the mask
          // and the names. Empty until `emphasis` names some gemeenten.
          m.addSource('gem-centre', {
            type: 'geojson',
            data: {
              type: 'FeatureCollection',
              features: [...geo.centre].map(([code, c]) => ({ type: 'Feature', properties: { code }, geometry: { type: 'Point', coordinates: c } })),
            },
          });
          const none = codeIn([]);
          const round = { 'line-join': 'round' } as const;
          m.addLayer({ id: 'gem-emph-casing', type: 'line', source: 'gem', layout: round, paint: { 'line-color': '#ffffff', 'line-width': 5.5 }, filter: none }, 'nl-mask');
          m.addLayer({ id: 'gem-emph', type: 'line', source: 'gem', layout: round, paint: { 'line-color': EMPHASIS_COLOR, 'line-width': 3 }, filter: none }, 'nl-mask');
          m.addLayer(
            {
              id: 'gem-emph-dot',
              type: 'circle',
              source: 'gem-centre',
              paint: {
                'circle-color': EMPHASIS_COLOR,
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 2,
                'circle-radius': ['interpolate', ['linear'], ['zoom'], z, 4.5, z + 3, 7],
              },
              filter: none,
            },
            'nl-mask',
          );
          for (const l of m.getStyle().layers) {
            if (l.type !== 'symbol') continue;
            const own = m.getFilter(l.id);
            const inside = ['within', geo.land] as unknown as FilterSpecification;
            m.setFilter(l.id, own ? (['all', own, inside] as unknown as FilterSpecification) : inside);
          }

          // Hover and click.
          let hovered: string | null = null;
          const out = (code: string) => {
            const p = live.current.province;
            return !!p && geo.gem.features.find((f) => f.properties.code === code)?.properties.province !== p;
          };
          m.on('mousemove', 'gem-fill', (e) => {
            const f = e.features?.[0];
            if (!f) return;
            const { code, name } = f.properties as GemeenteProps;
            if (out(code)) return;
            m.getCanvas().style.cursor = live.current.onClick ? 'pointer' : '';
            if (hovered !== code) {
              hovered = code;
              m.setFilter('gem-hover', ['==', ['get', 'code'], code]);
              const c = live.current.tip?.(code, name);
              if (c) live.current.tipApi?.show(e.originalEvent, c);
              else live.current.tipApi?.hide();
            } else live.current.tipApi?.move(e.originalEvent);
          });
          m.on('mouseleave', 'gem-fill', () => {
            hovered = null;
            m.getCanvas().style.cursor = '';
            m.setFilter('gem-hover', ['==', ['get', 'code'], '']);
            live.current.tipApi?.hide();
          });
          m.on('click', 'gem-fill', (e) => {
            const code = (e.features?.[0]?.properties as GemeenteProps | undefined)?.code;
            if (code && !out(code)) live.current.onClick?.(code);
          });
          m.on('moveend', () => reportRef.current());
          setReady(true);
        });
      } catch (err) {
        console.warn(`[ShadedGemeenteMap] map could not start: ${(err as Error).message}`);
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      live.current.tipApi?.hide();
      try {
        map?.remove();
      } catch {
        /* already gone */
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Colours: one match expression from code to colour, rebuilt when the colours change.
  const geo = geoRef.current;
  const colourKey = ready && geo ? geo.gem.features.map((f) => fill(f.properties.code)).join() : '';
  useEffect(() => {
    const map = mapRef.current;
    const g = geoRef.current;
    if (!ready || !map || !g) return;
    const pairs: string[] = [];
    for (const f of g.gem.features) pairs.push(f.properties.code, live.current.fill(f.properties.code));
    map.setPaintProperty('gem-fill', 'fill-color', ['match', ['get', 'code'], ...pairs, '#ebeff4'] as unknown as ExpressionSpecification);
  }, [ready, colourKey]);

  // Province: frame it and fade the rest.
  useEffect(() => {
    const map = mapRef.current;
    const g = geoRef.current;
    if (!ready || !map || !g) return;
    map.setPaintProperty('gem-fill', 'fill-opacity', province ? ['case', ['==', ['get', 'province'], province], 0.94, 0.25] : 0.94);
    let b: [number, number, number, number] = NL;
    if (province) {
      const bs = g.gem.features.filter((f) => f.properties.province === province).map((f) => g.bounds.get(f.properties.code)!);
      if (bs.length)
        b = [Math.min(...bs.map((x) => x[0])), Math.min(...bs.map((x) => x[1])), Math.max(...bs.map((x) => x[2])), Math.max(...bs.map((x) => x[3]))];
    }
    map.fitBounds(b, { padding: 16, duration: 0 });
    reportRef.current();
  }, [ready, province]);

  // The focused gemeente's outline.
  useEffect(() => {
    if (ready) mapRef.current?.setFilter('gem-focus', ['==', ['get', 'code'], highlight ?? '']);
  }, [ready, highlight]);

  // The gemeenten made to stand out.
  const emphasisKey = emphasis ? [...emphasis].sort().join() : '';
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const f = codeIn(emphasisKey ? emphasisKey.split(',') : []);
    for (const id of ['gem-emph-casing', 'gem-emph', 'gem-emph-dot']) map.setFilter(id, f);
  }, [ready, emphasisKey]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setPaintProperty('gem-emph', 'line-color', emphasisColor);
    map.setPaintProperty('gem-emph-dot', 'circle-color', emphasisColor);
  }, [ready, emphasisColor]);

  // Keep the canvas sized to the card.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !ready) return;
    const ro = new ResizeObserver(() => mapRef.current?.resize());
    ro.observe(box);
    return () => ro.disconnect();
  }, [ready]);

  if (failed)
    return (
      <GemeenteMap
        className={className}
        ariaLabel={ariaLabel}
        fill={fill}
        tip={tip}
        onClick={onClick}
        province={province}
        highlight={highlight}
        emphasis={emphasis}
        emphasisColor={emphasisColor}
        onView={onView}
      />
    );

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-md">
        <div ref={boxRef} className="absolute inset-0" role="img" aria-label={ariaLabel} data-testid="shaded-gemeente-map" />
        {!ready && (
          <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">{t('states.loading', { defaultValue: 'Laden…' })}</div>
        )}
        {ready && (
          <div className="absolute right-2 bottom-2 flex flex-col gap-1.5">
            <button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label={t('dashboard.a.zoomIn', { defaultValue: 'Inzoomen' })} className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground">
              <Plus className="h-4 w-4" aria-hidden />
            </button>
            <button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label={t('dashboard.a.zoomOut', { defaultValue: 'Uitzoomen' })} className="grid h-9 w-9 place-items-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground">
              <Minus className="h-4 w-4" aria-hidden />
            </button>
          </div>
        )}
      </div>
      <MapAttribution />
    </div>
  );
}

