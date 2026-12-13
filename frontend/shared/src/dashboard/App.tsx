import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  cn,
  fetchMe,
  logout,
  type MeResponse,
  BrokenVisualsPanel,
  useAppConfig,
  useIsCompact,
  useAccessControl,
  useServiceStatus,
  NoAccessScreen,
  AccessCheckFailedScreen,
  ACCESS_STRINGS_EN,
  type AccessStrings,
} from '@ea/shared';
import { LoginScreen } from './components/LoginScreen.js';
import { MaintenanceScreen } from './components/MaintenanceScreen.js';
import { LoadingScreen } from './components/LoadingScreen.js';
import { BrandingHeader } from './components/BrandingHeader.js';
import { AuthorizationWarning } from './components/AuthorizationWarning.js';
import { SelectedSpacesPanel } from './components/SelectedSpacesPanel.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { SelectionProvider, useSelectionContext } from './hooks/SelectionContext.js';
import { DashboardDataProvider } from './data/DashboardDataProvider.js';
import { useLoadedData } from './data/hooks.js';
import { AccessReportContext } from './hooks/AccessLevelContext.js';
import { HeaderDataControls } from './components/HeaderDataControls.js';
import { isAdminPath, usePathname } from '../admin/navigation.js';

// Feature 027: the admin area is its own chunk — viewers never download it.
const AdminApp = lazy(() => import('../admin/AdminApp.js'));
import { LoadStrip } from './components/LoadStrip.js';
import { SideNav, BottomNav } from './components/SideNav.js';
import { UserMenu } from './components/UserMenu.js';
import { GraphTab } from './pages/GraphTab.js';
import { SpaceDetailsTab } from './pages/SpaceDetailsTab.js';
import { DashboardTab } from './pages/DashboardTab.js';
import { InitiativesTab } from './pages/InitiativesTab.js';
import { CitiesTab } from './pages/CitiesTab.js';
import { CityDetailsTab } from './pages/CityDetailsTab.js';
import { UsageExplorerTab } from './pages/UsageExplorerTab.js';
import { UsageA } from './components/layout-a/Usage.js';
import { FunnelTab } from './pages/FunnelTab.js';
import { EcosystemTab } from './pages/EcosystemTab.js';

type TabKey =
  | 'dashboard'
  | 'details'
  | 'initiatives'
  | 'cityDetails'
  | 'cities'
  | 'usage'
  | 'funnel'
  | 'ecosystem'
  | 'graph';
const BASE_TABS: TabKey[] = ['dashboard', 'details', 'initiatives', 'cityDetails', 'cities'];

/**
 * VNG app shell (FR-006/007): persistent branding header, authorisation warning,
 * a persistent data-selection panel (hub + toggles + selected initiatives, on the
 * left and shared by every tab), and a tabbed layout — the initiative pair
 * (Initiative information / Initiatives) followed by the city pair
 * (City information / Cities), with Dashboard leading and Graph last.
 *
 * Lives inside <SelectionProvider> so it can feed the shared selection straight
 * into GraphTab as props (rather than relying on the localStorage fallback), and
 * bridge graph→details cross-tab navigation (T042/FR-015).
 *
 * ── Responsive scheme ──────────────────────────────────────────────────────
 * Below Tailwind's `lg` (1024px) the two pieces of persistent chrome cannot both
 * stay on screen — an 18rem selection column and eight tabs laid side by side
 * leave a phone with a ~100px content sliver and tabs that scroll off the right
 * edge with nothing to scroll them. So on a compact viewport:
 *
 *  • the selection panel becomes an off-canvas drawer behind a header button,
 *    dismissed by the backdrop, Escape, or picking a tab;
 *  • the tab row becomes a horizontally scrollable strip that keeps the active
 *    tab scrolled into view, so every destination stays one gesture away.
 *
 * At `lg` and up the layout is byte-for-byte what it was: a static column plus a
 * single inline row of tabs.
 */
/**
 * Views that are rebuilt on every visit instead of kept mounted: the force-directed graph
 * and the ecosystem map size themselves to their container when they mount and keep a
 * simulation running, neither of which a hidden (zero-sized) panel can serve.
 */
const REMOUNT_TABS: ReadonlySet<TabKey> = new Set<TabKey>(['graph', 'ecosystem']);

function AppShell() {
  const { t } = useTranslation();
  const cfg = useAppConfig();
  const compact = useIsCompact();
  // Feature 027: a managed-scope dashboard (VNG) has no Space selection at all — the
  // monitor reports on the Spaces its managers chose, and its data controls sit in the
  // header — so it has neither the selection column nor its drawer.
  const hasSelectionPanel = !cfg.flags?.managedScope;
  // Layout A's Beheer can name the view to open when the dashboard was not mounted yet.
  const [active, setActive] = useState<TabKey>(() => {
    const wanted = (typeof window !== 'undefined' && (window.history.state as { openTab?: TabKey } | null)?.openTab) || null;
    const known: TabKey[] = [...BASE_TABS, 'usage', 'funnel', 'ecosystem', 'graph'];
    return wanted && known.includes(wanted) ? wanted : 'dashboard';
  });
  const [navOpen, setNavOpen] = useState(false);
  // Every view opened so far — they stay mounted (see the tab panels below).
  const [visited, setVisited] = useState<ReadonlySet<TabKey>>(() => new Set([active]));
  useEffect(() => {
    setVisited((v) => (v.has(active) ? v : new Set(v).add(active)));
  }, [active]);

  // The Usage Explorer is VNG-only for now (feature 019, FR-003). Dashboards opt in via
  // their AppConfig rather than by forking this shell — Graph stays last either way.
  // Optional tabs are opt-in per dashboard via AppConfig rather than by forking this
  // shell; Graph stays last whatever is enabled.
  // Layout A's sidebar has its own order: the overviews first (Dashboard, Funnel, Usage
  // Explorer), then the two information pages, then the two data tables. Ecosystem and
  // Graph come last — the sidebar tucks those into its "Experimenteel" section. The tab
  // row keeps its own order.
  const TABS: TabKey[] =
    cfg.layout === 'sidebar'
      ? [
          'dashboard',
          ...(cfg.funnel ? (['funnel'] as TabKey[]) : []),
          ...(cfg.usageExplorer ? (['usage'] as TabKey[]) : []),
          'details',
          'cityDetails',
          'initiatives',
          'cities',
          ...(cfg.ecosystem ? (['ecosystem'] as TabKey[]) : []),
          'graph',
        ]
      : [
          ...BASE_TABS,
          ...(cfg.usageExplorer ? (['usage'] as TabKey[]) : []),
          ...(cfg.funnel ? (['funnel'] as TabKey[]) : []),
          ...(cfg.ecosystem ? (['ecosystem'] as TabKey[]) : []),
          'graph',
        ];
  const {
    effectiveSpaceIds,
    state,
    refreshNonce,
    setShowGemeentes,
    resolvingHub,
    hubResolveError,
    loadHubSpaces,
  } = useSelectionContext();
  const scopeNotice = !hasSelectionPanel
    ? managedScopeNotice(t, {
        loading: resolvingHub,
        error: hubResolveError,
        count: effectiveSpaceIds.length,
        retry: loadHubSpaces,
      })
    : null;

  // The space whose details should be shown when the Space details tab opens
  // via a graph node click. Bumped together with `requestSeq` so re-clicking the
  // same space still re-selects it after the user navigated away.
  const [openSpaceId, setOpenSpaceId] = useState<string | null>(null);
  const [openSpaceSeq, setOpenSpaceSeq] = useState(0);

  // Same bridge, city side (feature 018, FR-018/019): the Cities table and an
  // initiative's gemeente grid broadcast `<app>:openCity`.
  const [openCityId, setOpenCityId] = useState<string | null>(null);
  const [openCitySeq, setOpenCitySeq] = useState(0);

  // T042 — clicking a space node in GraphTab broadcasts `<app>:openSpace`; switch
  // to the Space details tab and request that space.
  useEffect(() => {
    const onOpenSpace = (e: Event) => {
      const detail = (e as CustomEvent<{ spaceId?: string }>).detail;
      const spaceId = detail?.spaceId;
      if (!spaceId) return;
      setOpenSpaceId(spaceId);
      setOpenSpaceSeq((n) => n + 1);
      setActive('details');
      setNavOpen(false);
    };
    const evt = `${cfg.eventPrefix}:openSpace`;
    window.addEventListener(evt, onOpenSpace as EventListener);
    return () => window.removeEventListener(evt, onOpenSpace as EventListener);
  }, [cfg.eventPrefix]);

  // Choosing a city (in the Cities table, or on an initiative's gemeente grid)
  // broadcasts `<app>:openCity`; switch to the City information tab.
  useEffect(() => {
    const onOpenCity = (e: Event) => {
      const cityId = (e as CustomEvent<{ cityId?: string }>).detail?.cityId;
      if (!cityId) return;
      setOpenCityId(cityId);
      setOpenCitySeq((n) => n + 1);
      setActive('cityDetails');
      setNavOpen(false);
    };
    const evt = `${cfg.eventPrefix}:openCity`;
    window.addEventListener(evt, onOpenCity as EventListener);
    return () => window.removeEventListener(evt, onOpenCity as EventListener);
  }, [cfg.eventPrefix]);

  // Layout A pages link back to their list (breadcrumb): `<app>:openTab` switches tab.
  useEffect(() => {
    const onOpenTab = (e: Event) => {
      const tab = (e as CustomEvent<{ tab?: TabKey }>).detail?.tab;
      if (tab && TABS.includes(tab)) setActive(tab);
    };
    const evt = `${cfg.eventPrefix}:openTab`;
    window.addEventListener(evt, onOpenTab as EventListener);
    return () => window.removeEventListener(evt, onOpenTab as EventListener);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.eventPrefix]);

  // Growing past `lg` turns the drawer back into a static column; leaving it
  // "open" would then also leave the backdrop armed over a perfectly good layout.
  useEffect(() => {
    if (!compact) setNavOpen(false);
  }, [compact]);

  // Escape closes the drawer, and while it is open the page behind it must not
  // scroll under the finger (iOS will happily scroll the body through a fixed overlay).
  useEffect(() => {
    if (!navOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previous;
    };
  }, [navOpen]);

  const renderTab = (tab: TabKey) => (
    <>
          {tab === 'graph' && (
            <GraphTab
              spaceIds={effectiveSpaceIds}
              includeInitiatives={state.includeInitiatives}
              showGemeentes={state.showGemeentes}
              onShowGemeentesChange={setShowGemeentes}
              refreshNonce={refreshNonce}
            />
          )}
          {tab === 'details' && (
            <SpaceDetailsTab openSpaceId={openSpaceId} openSpaceSeq={openSpaceSeq} />
          )}
          {tab === 'initiatives' && <InitiativesTab />}
          {tab === 'cityDetails' && (
            <CityDetailsTab openCityId={openCityId} openCitySeq={openCitySeq} />
          )}
          {tab === 'cities' && <CitiesTab />}
          {tab === 'usage' &&
            (cfg.layout === 'sidebar' ? (
              <div className="load-strip-clearance h-full overflow-auto px-4 pt-4 pb-[max(1rem,var(--safe-bottom))] lg:px-7 lg:pt-[22px]">
                <UsageA />
              </div>
            ) : (
              <UsageExplorerTab />
            ))}
          {tab === 'funnel' && <FunnelTab />}
          {tab === 'ecosystem' && <EcosystemTab />}
          {tab === 'dashboard' && <DashboardTab />}
    </>
  );

  const content = (
    <>
      {/* Feature 025: the one progress strip, outside the tab switch so it is the
          same on every tab and never restarts when the viewer moves (FR-007/009).
          It floats over the bottom of the content rather than taking a row, so a
          reload (GemeenteDelers switch, refresh) never shifts the page. */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <LoadStrip />

      <main className="min-h-0 min-w-0 flex-1">
        {/* Feature 027: a managed-scope dashboard has no selection to fall back on, so
            its scope's loading, failure and emptiness are said once, here, instead of
            every tab asking the viewer to "select" something they cannot select. */}
        {!hasSelectionPanel && scopeNotice ? (
          scopeNotice
        ) : (
          // A view that has been opened STAYS mounted, hidden, while the viewer is
          // elsewhere: coming back is instant and finds the view as it was left (its
          // filters, its scroll, its map). Tearing a view down on every click made each
          // visit start over — maps re-created, layouts recomputed — which read as a
          // reload although no data was requested. Only the open view is visible.
          TABS.filter((tab) => tab === active || (visited.has(tab) && !REMOUNT_TABS.has(tab))).map((tab) => (
            <div key={tab} hidden={tab !== active} className="h-full min-h-0 min-w-0" data-tab-panel={tab}>
              <ErrorBoundary label={t(`tabs.${tab}`)}>{renderTab(tab)}</ErrorBoundary>
            </div>
          ))
        )}
      </main>
      </div>
    </>
  );

  const selectTab = (tab: TabKey) => {
    setActive(tab);
    setNavOpen(false);
  };

  // Layout A (AppConfig.layout = 'sidebar'): a persistent navigation column at `lg`+,
  // a bottom bar below it. Same tabs, same content, same bridges — only the chrome moves.
  if (cfg.layout === 'sidebar') {
    return (
      <div className="flex h-dvh overflow-hidden bg-background text-foreground" data-layout="sidebar">
        {!compact && <SideNav tabs={TABS} active={active} onSelect={selectTab} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {compact ? (
            <BrandingHeader />
          ) : (
            <div className="flex h-[57px] shrink-0 items-center gap-2 border-b border-border bg-card px-7">
              {cfg.flags?.managedScope && <HeaderDataControls />}
              <span className="flex-1" />
              <UserMenu />
            </div>
          )}
          <AuthorizationWarning />
          {compact && cfg.flags?.managedScope && (
            <HeaderDataControls className="no-scrollbar flex-nowrap overflow-x-auto border-b border-border bg-card px-3 py-2" />
          )}
          {content}
          {compact && <BottomNav tabs={TABS} active={active} onSelect={selectTab} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      <BrandingHeader
        onMenuClick={compact && hasSelectionPanel ? () => setNavOpen(true) : undefined}
        menuOpen={navOpen}
      />
      <AuthorizationWarning />

      <div className="flex min-h-0 min-w-0 flex-1">
        {hasSelectionPanel && (
          <>
        {/* Selection panel. One instance, two presentations: a static column at
            `lg`+, an off-canvas drawer below it. Rendered in both cases (never
            unmounted) so the drawer does not lose scroll position or in-flight
            hub state each time it is dismissed. */}
        {compact && navOpen && (
          <div
            role="presentation"
            onClick={() => setNavOpen(false)}
            className="fixed inset-0 z-40 bg-foreground/40 backdrop-blur-[1px] lg:hidden"
          />
        )}
        <div
          className={cn(
            'shrink-0',
            compact
              ? cn(
                  'fixed inset-y-0 left-0 z-50 flex w-[85vw] max-w-80 transition-transform duration-200 ease-out',
                  navOpen ? 'translate-x-0' : 'pointer-events-none -translate-x-full',
                )
              : 'flex',
          )}
          // Hidden from assistive tech (and from Playwright's `getByRole`) while
          // it is parked off-screen, so a closed drawer is genuinely absent.
          aria-hidden={compact && !navOpen}
          inert={compact && !navOpen}
        >
          <ErrorBoundary label="Selectie">
            <SelectedSpacesPanel onClose={compact ? () => setNavOpen(false) : undefined} />
          </ErrorBoundary>
        </div>
          </>
        )}

        {/* Right-hand area: the tab bar sits over the content, not the selection panel. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* Feature 027: on a managed-scope dashboard (VNG) the data controls — what the
              monitor covers, GemeenteDelers, refresh — have their own row above the tabs,
              so the header can be the same on every screen (settings included) and the
              tabs keep the full width. */}
          {cfg.flags?.managedScope && (
            <HeaderDataControls className="border-b border-border px-3 py-2 sm:px-6" />
          )}
          <div className="min-w-0 border-b border-border">
            <TabBar
              tabs={TABS}
              active={active}
              onSelect={(tab) => {
                setActive(tab);
                setNavOpen(false);
              }}
            />
          </div>

          {content}
        </div>
      </div>
    </div>
  );
}

/**
 * Feature 027 — what a managed-scope dashboard shows instead of a tab while its scope is
 * loading, could not be loaded, or holds no Spaces. `null` once there is something to show.
 */
function managedScopeNotice(
  t: ReturnType<typeof useTranslation>['t'],
  s: { loading: boolean; error: string | null; count: number; retry: () => void },
) {
  const box = 'mx-auto mt-10 max-w-md px-6 text-center text-sm text-muted-foreground';
  if (s.error) {
    return (
      <div role="alert" className={box} data-testid="scope-error">
        <p className="text-destructive">
          {t('scope.error', { defaultValue: 'The monitor’s initiatives could not be loaded.' })}
        </p>
        <button
          type="button"
          onClick={s.retry}
          className="mt-3 rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
        >
          {t('scope.retry', { defaultValue: 'Try again' })}
        </button>
      </div>
    );
  }
  if (s.count > 0) return null;
  if (s.loading) {
    return (
      <p role="status" className={box} data-testid="scope-loading">
        {t('scope.loading', { defaultValue: 'Loading the monitor’s initiatives…' })}
      </p>
    );
  }
  return (
    <p className={box} data-testid="scope-empty">
      {t('scope.empty', {
        defaultValue: 'The monitor’s managers have not chosen any initiatives yet.',
      })}
    </p>
  );
}

/**
 * The tab row. One markup for every width; the responsiveness is in the scroll
 * container rather than in a second mobile-only component, so the tabs a test (or
 * a screen reader) enumerates are the same eight everywhere.
 *
 * The strip is always horizontally scrollable and always keeps the selected tab
 * in view — which is what makes eight tabs usable at 390px, where roughly two fit.
 * At `lg`+ the content is narrower than the strip, so nothing scrolls and it reads
 * exactly like the original inline row.
 */
function TabBar<T extends string>({
  tabs,
  active,
  onSelect,
}: {
  tabs: T[];
  active: T;
  onSelect: (tab: T) => void;
}) {
  const { t } = useTranslation();
  const stripRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  // Keep the selected tab visible. This matters most when the tab was chosen for
  // the user — the graph→details and cities→city-details bridges both switch tabs
  // from elsewhere, and on a phone the destination is usually off-screen.
  useEffect(() => {
    const btn = activeRef.current;
    const strip = stripRef.current;
    if (!btn || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const b = btn.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    if (b.left < s.left || b.right > s.right) {
      strip.scrollTo({
        left: strip.scrollLeft + (b.left - s.left) - (s.width - b.width) / 2,
        behavior: 'smooth',
      });
    }
  }, [active]);

  return (
    <nav
      className="relative min-w-0 flex-1"
      role="tablist"
      aria-label={t('tabs.label')}
    >
      <div
        ref={stripRef}
        className="no-scrollbar snap-x snap-mandatory overflow-x-auto overscroll-x-contain px-3 py-2 sm:px-6 sm:py-2.5"
      >
        <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/50 p-1">
          {tabs.map((tab) => (
            <button
              key={tab}
              ref={active === tab ? activeRef : undefined}
              type="button"
              role="tab"
              aria-selected={active === tab}
              onClick={() => onSelect(tab)}
              data-touch-target
              className={cn(
                'snap-start whitespace-nowrap rounded-md px-3.5 py-1.5 text-sm font-medium transition-all',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                active === tab
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`tabs.${tab}`)}
            </button>
          ))}
        </div>
      </div>
      {/* A hint that the strip continues past the right edge. Purely decorative,
          and inert so it can never swallow a tap meant for the last tab. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-background to-transparent lg:hidden"
      />
    </nav>
  );
}

/**
 * Feature 027: the managed scope (VNG) carries nameIDs only, so the selection learns each
 * Space's display name from the loaded dataset — read with the viewer's own token, like
 * everything else on the dashboard.
 */
function SelectionNamesFromDataset() {
  const { flags } = useAppConfig();
  const loaded = useLoadedData();
  const { learnDisplayNames } = useSelectionContext();
  useEffect(() => {
    if (!flags?.managedScope || !loaded) return;
    const names: Record<string, string> = {};
    for (const node of loaded.dataset.nodes) {
      if (node.type === 'SPACE_L0' && node.nameId) names[node.nameId] = node.displayName;
    }
    learnDisplayNames(names);
  }, [flags?.managedScope, loaded, learnDisplayNames]);
  return null;
}

/**
 * Auth gate (US5/FR-004): resolve the shared `ea_session` identity. While loading,
 * show a branded loading screen (so the app never looks frozen); if unauthenticated,
 * show the login screen (which displays the environment); otherwise render the app.
 */
export default function App() {
  const { t } = useTranslation();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready'>('loading');
  const service = useServiceStatus();

  useEffect(() => {
    let active = true;
    fetchMe()
      .then((result) => {
        if (active) {
          setMe(result);
          setStatus('ready');
        }
      })
      .catch(() => active && setStatus('ready'));
    return () => {
      active = false;
    };
  }, []);

  // Maintenance mode wins over everything, a still-valid session included: the API answers
  // 503 throughout, so the dashboard behind it could only show errors.
  if (service.maintenance) return <MaintenanceScreen />;
  if (status === 'loading' || service.loading) return <LoadingScreen message={t('states.connecting')} />;
  if (!me) return <LoginScreen />;
  return <AccessGate me={me} />;
}

/**
 * Feature 026 — the dashboard renders only for a person this application admits.
 * Otherwise the "no access" or "could not verify" screen, which also takes over when a
 * request is refused mid-session (FR-013–FR-015).
 */
function AccessGate({ me }: { me: MeResponse }) {
  const { t } = useTranslation();
  const { Logo, flags } = useAppConfig();
  const { screen, access, checking, recheck } = useAccessControl(me);
  const managedScope = flags?.managedScope === true;
  const pathname = usePathname();
  const dashboardShown = useRef(false);
  const logo = <Logo className="h-9 w-auto max-w-full" title={t('app.title')} />;
  const signOut = () => void logout('/');

  if (screen !== 'app') {
    const strings = (Object.keys(ACCESS_STRINGS_EN) as Array<keyof AccessStrings>).reduce(
      (acc, key) => ({
        ...acc,
        // `{{space}}` is filled per Space by the screen itself, so keep it literal here.
        [key]: t(`access.${key}`, {
          defaultValue: ACCESS_STRINGS_EN[key],
          space: '{{space}}',
          interpolation: { escapeValue: false },
        }),
      }),
      {} as AccessStrings,
    );
    if (screen === 'no-access' && access) {
      return (
        <NoAccessScreen
          accountName={me.displayName}
          spaces={access.viewerSpaces ?? []}
          strings={strings}
          checking={checking}
          onCheckAgain={() => void recheck()}
          onSignOut={signOut}
          logo={logo}
        />
      );
    }
    return (
      <AccessCheckFailedScreen
        strings={strings}
        checking={checking}
        onRetry={() => void recheck()}
        onSignOut={signOut}
        logo={logo}
      />
    );
  }

  // Feature 027: `/admin` is the monitor's settings area, for a managed-scope dashboard.
  // Opened from the dashboard, the dashboard stays MOUNTED underneath (invisible and
  // inert), so coming back finds the same tab, open initiative or city, scroll position
  // and loaded data. Opened directly, only the admin area loads.
  const onAdmin = managedScope && isAdminPath(pathname);
  if (!onAdmin) dashboardShown.current = true;
  const keepDashboard = !onAdmin || dashboardShown.current;

  return (
    <>
      {keepDashboard && (
        <div
          className={onAdmin ? 'invisible fixed inset-0 overflow-hidden' : undefined}
          aria-hidden={onAdmin || undefined}
          inert={onAdmin}
        >
          <AccessReportContext.Provider value={access ?? null}>
            <SelectionProvider>
              {/* Feature 025: ONE loaded dataset per selection for every tab, mounted above the
                  tab switch so tab (un)mounting never touches it. */}
              <DashboardDataProvider>
                <SelectionNamesFromDataset />
                <AppShell />
                <BrokenVisualsPanel />
              </DashboardDataProvider>
            </SelectionProvider>
          </AccessReportContext.Provider>
        </div>
      )}
      {onAdmin && (
        <div className="relative z-10">
          <AccessReportContext.Provider value={access ?? null}>
            <Suspense fallback={<LoadingScreen message={t('states.connecting')} />}>
              <AdminApp canManage={access?.level === 'manage'} />
            </Suspense>
          </AccessReportContext.Provider>
        </div>
      )}
    </>
  );
}
