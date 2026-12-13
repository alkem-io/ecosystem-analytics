/**
 * @ea/shared — code shared by the Ecosystem Analytics frontends
 * (Explorer + VNG Kenniscentrum Innovatie).
 *
 * Extraction is incremental (see specs/016-vng-frontend/tasks.md T007/T009/T012):
 * graph (ForceGraph), map (MapOverlay), panels (DetailsDrawer), services (api/auth),
 * and shadcn ui primitives land here over time.
 */
export { cn } from './lib/cn.js';
export { proxyImageUrl } from './lib/imageProxy.js';
export {
  bumpImageCacheBust,
  getImageCacheBust,
  withImageCacheBust,
  scopeImageCacheBustToUser,
} from './lib/imageCacheBust.js';
export {
  isImageFailed,
  markImageFailed,
  clearBrokenVisuals,
  getBrokenVisuals,
  subscribeBrokenVisuals,
  type BrokenVisual,
  type FailureContext,
} from './lib/badImageCache.js';
export { SafeImage } from './ui/SafeImage.js';
export { BrokenVisualsPanel, useBrokenVisuals } from './ui/BrokenVisualsPanel.js';
// Viewport-aware layout primitives. The dashboard shell and its pages branch on
// these to swap a desktop layout for a mobile one (drawer nav, card lists).
export {
  useMediaQuery,
  useIsMobile,
  useIsCompact,
  useIsTouch,
  usePrefersReducedMotion,
  BREAKPOINT_MOBILE,
  BREAKPOINT_TABLET,
  MOBILE_QUERY,
  COMPACT_QUERY,
  COARSE_POINTER_QUERY,
  REDUCED_MOTION_QUERY,
} from './hooks/useMediaQuery.js';

export { api, apiStream, NetworkError, StreamNotSupportedError } from './services/api.js';
// Feature 025 — the dashboard data layer: ONE loaded dataset per selection, derivations
// on top, tabs only display. See frontend/shared/src/dashboard/data/README.md.
export { DashboardDataProvider, useDashboardData } from './dashboard/data/DashboardDataProvider.js';
export { useLoadedData, useLoadPlan, useExtraItem } from './dashboard/data/hooks.js';
export type { LoadItem, LoadPlan, LoadRequester, LoadedData, Selection } from './dashboard/data/store.js';
export { memoiseByDataset } from './dashboard/data/derive/memo.js';
export {
  login,
  logout,
  fetchMe,
  recheckAccess,
  redirectToLogin,
  type MeResponse,
} from './services/auth.js';
// Feature 026 — the access gate's shared UI and client-side signal.
export { accessScreenFor, type AccessScreen } from './access/access-screen.js';
export {
  AccessDeniedError,
  onAccessDenied,
  resetAccessSignal,
  signalAccessDenied,
  throwIfAccessDenied,
  type AccessDeniedReason,
} from './access/access-signal.js';
export {
  ACCESS_STRINGS_EN,
  AccessCheckFailedScreen,
  AccessSpaceList,
  NoAccessScreen,
  type AccessStrings,
} from './access/AccessScreens.js';
export { useAccessControl, type AccessControl } from './access/useAccessControl.js';
export { useServiceStatus, type ServiceStatus } from './maintenance/useMaintenance.js';

// Per-app configuration primitive + the shared dashboard application shell.
// Each wrapper app (VNG, GovTech) supplies an AppConfig and renders DashboardApp.
export { AppConfigProvider, useAppConfig, type AppConfig } from './app/AppConfig.js';
export { default as DashboardApp } from './dashboard/App.js';

// Graph + map visualization (force-directed network over a static basemap).
export { default as ForceGraph } from './graph/ForceGraph.js';
export { default as HoverCard } from './graph/HoverCard.js';
export { default as MapOverlay } from './map/MapOverlay.js';
// The shared basemap (feature 021) — the ONE implementation of map imagery and the
// region mask, consumed by the dashboards' ForceGraph/UsageMap and by the Explorer.
export { renderNlBasemap, buildComplementPath, type NlBasemap } from './map/nl-basemap.js';
export { MapAttribution } from './map/MapAttribution.js';
export { MapFallback } from './map/MapFallback.js';
export { UsageMap } from './map/UsageMap.js';
export { buildCityRows, type CityRow } from './dashboard/utils/cities.js';
// One row per initiative (feature 022) — shared by the Initiatives table and the Funnel.
export {
  buildInitiativeRows,
  type InitiativeRow,
  type InitiativeKind,
} from './dashboard/utils/initiatives.js';
export {
  layoutFunnel,
  envelope,
  radiusFor,
  FORMATION_STAGE_KEY,
  MIN_R,
  type FunnelLayout,
  type FunnelStage,
  type FunnelDot,
  type FunnelInput,
  type StageKind,
} from './dashboard/utils/funnel.js';
export {
  type MapRegion,
  type GraphMapRegion,
  type ProvinceRegion,
  type ResolvedMapConfig,
  resolveMapConfig,
  isProvinceRegion,
  PROVINCE_REGION_OPTIONS,
} from './map/mapConfig.js';
export { computeClusters, type Cluster, type ClusterMode } from './graph/clustering.js';
export {
  computeProximityGroups,
  type ProximityCluster,
  type ProximityNode,
} from './graph/proximityClustering.js';
export {
  isWithinRegion,
  computePinnedNodeIds,
  computeMapBounds,
} from './graph/mapBoundary.js';

// UI primitives (shadcn-style: Radix + Tailwind + CVA). Shared copies of the
// reusable shadcn primitives so every SPA consumes one source of truth. These
// rely on the consuming app's Tailwind theme tokens (see @ea/shared/styles).
export { Avatar, AvatarImage, AvatarFallback } from './ui/avatar.js';
export { Badge, badgeVariants, type BadgeProps } from './ui/badge.js';
export { Button, buttonVariants, type ButtonProps } from './ui/button.js';
export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardDescription,
  CardContent,
} from './ui/card.js';
export { Checkbox } from './ui/checkbox.js';
export { Input } from './ui/input.js';
export { Label } from './ui/label.js';
export { ScrollArea, ScrollBar } from './ui/scroll-area.js';
export { Separator } from './ui/separator.js';
export { Textarea, type TextareaProps } from './ui/textarea.js';
export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from './ui/tooltip.js';
