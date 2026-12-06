import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Building2,
  ChevronDown,
  Filter,
  FlaskConical,
  Landmark,
  LayoutDashboard,
  Lightbulb,
  List,
  Map as MapIcon,
  MoreHorizontal,
  Orbit,
  Share2,
  SlidersHorizontal,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn, useAppConfig } from '@ea/shared';
import { AlkemioSymbol } from './AlkemioSymbol.js';
import { useAccessLevel } from '../hooks/AccessLevelContext.js';
import { openAdmin } from '../../admin/navigation.js';

/**
 * Layout A ("sidebar") navigation — opt-in per dashboard via `AppConfig.layout`.
 *
 * The same tab keys, labels and `role="tab"` semantics as the tab strip, so every
 * view, bridge (graph→details, cities→city) and test that addresses a tab by its
 * accessible name keeps working. Only the presentation changes:
 *
 *  • `SideNav`   — the persistent left column at `lg` and up;
 *  • `BottomNav` — below `lg`, four primary views in a bottom bar plus "Meer",
 *                  which opens a sheet with the remaining views (and Beheer).
 */

export const NAV_ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  details: Lightbulb,
  initiatives: List,
  cityDetails: Landmark,
  cities: Building2,
  usage: MapIcon,
  funnel: Filter,
  ecosystem: Orbit,
  graph: Share2,
};

/**
 * Views still being tried out. In the sidebar they sit in a collapsed "Experimenteel"
 * section just above Beheer; in the phone's "Meer" sheet under a heading of that name.
 */
/** The two tables: they sit under their own "Data" heading in the sidebar. */
export const DATA_TABS: readonly string[] = ['initiatives', 'cities'];
export const EXPERIMENTAL_TABS: readonly string[] = ['ecosystem', 'graph'];

function useCanManage() {
  const { flags } = useAppConfig();
  const level = useAccessLevel();
  return flags?.managedScope === true && level === 'manage';
}

export function SideNav<T extends string>({
  tabs,
  active,
  onSelect,
  admin = false,
}: {
  tabs: T[];
  active: T | null;
  onSelect: (tab: T) => void;
  /** The admin area is open: no view is current, Beheer is. */
  admin?: boolean;
}) {
  const { t } = useTranslation();
  const { Logo, storagePrefix } = useAppConfig();
  const canManage = useCanManage();
  const main = tabs.filter((tab) => !EXPERIMENTAL_TABS.includes(tab));
  const experimental = tabs.filter((tab) => EXPERIMENTAL_TABS.includes(tab));
  // Collapsed until asked for; remembered per browser. Whatever was remembered, the
  // section is open while one of its views is the current one — the current view must
  // never be hidden.
  const openKey = `${storagePrefix}:nav-experimental-open`;
  const [wantOpen, setWantOpen] = useState(() => {
    try {
      return window.localStorage.getItem(openKey) === '1';
    } catch {
      return false;
    }
  });
  const holdsActive = active != null && EXPERIMENTAL_TABS.includes(active);
  const experimentalOpen = wantOpen || holdsActive;
  const toggleExperimental = () => {
    const next = !experimentalOpen;
    setWantOpen(next);
    try {
      window.localStorage.setItem(openKey, next ? '1' : '0');
    } catch {
      /* not remembered, still works */
    }
  };
  const tabButton = (tab: T) => {
    const Icon = NAV_ICONS[tab] ?? List;
    const on = active === tab;
    return (
      <button
        key={tab}
        type="button"
        role="tab"
        aria-selected={on}
        onClick={() => onSelect(tab)}
        className={cn(
          'flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-[17.5px] font-medium transition-colors',
          'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
          on
            ? 'bg-primary text-primary-foreground'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground',
        )}
      >
        <Icon
          className={cn('h-[22px] w-[22px] shrink-0', on ? 'text-[#8fd3f2]' : 'opacity-80')}
          aria-hidden
        />
        {t(`tabs.${tab}`)}
      </button>
    );
  };
  return (
    <aside
      className="flex h-full w-[280px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-border bg-card px-3 pt-[max(1.1rem,var(--safe-top))] pb-3"
      data-testid="side-nav"
    >
      <div className="flex flex-col items-start gap-3 px-2">
        <Logo className="h-7 w-auto" />
        <span className="text-[1.19rem] font-semibold leading-snug text-foreground">
          {t('app.title')}
        </span>
      </div>
      {/* One tablist for every view, so a view is addressed the same wherever it sits. It
          fills the column: the experimental section is pushed to its foot, above Beheer. */}
      <nav
        className="flex flex-1 flex-col gap-0.5"
        role="tablist"
        aria-orientation="vertical"
        aria-label={t('tabs.label')}
      >
        {main.filter((tab) => !DATA_TABS.includes(tab)).map(tabButton)}
        {main.some((tab) => DATA_TABS.includes(tab)) && (
          <div
            data-testid="nav-data"
            className="mt-5 flex flex-col gap-0.5 border-t border-border pt-4"
          >
            {/* A section label, not a view: no icon, small caps, so it cannot be read as
                one more entry in the list above. */}
            <span className="px-2.5 pb-2 text-[13px] font-bold tracking-[0.12em] text-foreground/60 uppercase">
              {t('nav.data', { defaultValue: 'Data' })}
            </span>
            {main.filter((tab) => DATA_TABS.includes(tab)).map(tabButton)}
          </div>
        )}
        <div className="min-h-5 flex-1" />
        {experimental.length > 0 && (
          <>
            <button
              type="button"
              onClick={toggleExperimental}
              aria-expanded={experimentalOpen}
              aria-controls="nav-experimental"
              // Open because the current view lives here: it cannot be closed from under it.
              disabled={holdsActive}
              data-testid="nav-experimental-toggle"
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[15px] font-semibold tracking-wide uppercase transition-colors',
                'text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                !holdsActive && 'hover:bg-muted hover:text-foreground',
              )}
            >
              <FlaskConical className="h-[22px] w-[22px] shrink-0 opacity-80" aria-hidden />
              <span className="flex-1">{t('nav.experimental', { defaultValue: 'Experimenteel' })}</span>
              <ChevronDown
                className={cn('h-4 w-4 shrink-0 transition-transform', experimentalOpen && 'rotate-180', holdsActive && 'opacity-40')}
                aria-hidden
              />
            </button>
            {experimentalOpen && (
              <div id="nav-experimental" className="flex flex-col gap-0.5" data-testid="nav-experimental">
                {experimental.map(tabButton)}
              </div>
            )}
          </>
        )}
      </nav>
      {canManage && (
        <div className="flex flex-col gap-2">
          <hr className="mx-2 border-border" />
          <button
            type="button"
            onClick={() => !admin && openAdmin()}
            aria-current={admin ? 'page' : undefined}
            data-testid="admin-entry"
            className={cn(
              'flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left text-[17.5px] font-medium transition-colors',
              'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              admin
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            <SlidersHorizontal
              className={cn('h-[22px] w-[22px] shrink-0', admin ? 'text-[#8fd3f2]' : 'opacity-80')}
              aria-hidden
            />
            {t('nav.manage', { defaultValue: 'Beheer' })}
          </button>
        </div>
      )}
      <PoweredBy />
    </aside>
  );
}

export function PoweredBy({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <a
      href="https://alkem.io"
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'flex items-center gap-2 rounded-md px-2 py-1 text-[15px] text-muted-foreground hover:text-foreground',
        className,
      )}
    >
      <AlkemioSymbol className="h-auto w-7 shrink-0" />
      <span className="leading-snug">
        {t('nav.poweredBy', { defaultValue: 'Mogelijk gemaakt door' })} Alkemio
      </span>
    </a>
  );
}

/** The four views that get their own slot in the phone bar; everything else lives in "Meer". */
const PRIMARY = ['dashboard', 'initiatives', 'cities', 'funnel'];
/** A detail view lights up its list view's slot. */
const SLOT_OF: Record<string, string> = { details: 'initiatives', cityDetails: 'cities' };

export function BottomNav<T extends string>({
  tabs,
  active,
  onSelect,
  admin = false,
}: {
  tabs: T[];
  active: T | null;
  onSelect: (tab: T) => void;
  /** The admin area is open: "Meer" (where Beheer lives) is current. */
  admin?: boolean;
}) {
  const { t } = useTranslation();
  const canManage = useCanManage();
  const [moreOpen, setMoreOpen] = useState(false);
  const primary = tabs.filter((tab) => PRIMARY.includes(tab));
  const rest = tabs.filter((tab) => !PRIMARY.includes(tab));
  const slot = active ? (SLOT_OF[active] ?? active) : '';
  const moreOn = admin || !PRIMARY.includes(slot);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  const pick = (tab: T) => {
    setMoreOpen(false);
    onSelect(tab);
  };

  return (
    <>
      <nav
        className="grid shrink-0 grid-cols-5 border-t border-border bg-card px-1.5 pt-1.5 pb-[max(0.5rem,var(--safe-bottom))]"
        aria-label={t('tabs.label')}
        data-testid="bottom-nav"
      >
        {primary.map((tab) => {
          const Icon = NAV_ICONS[tab] ?? List;
          const on = slot === tab;
          return (
            <button
              key={tab}
              type="button"
              aria-current={on ? 'page' : undefined}
              onClick={() => pick(tab)}
              data-touch-target
              className={cn(
                'flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md text-[11px] font-medium',
                on ? 'font-semibold text-primary' : 'text-muted-foreground',
              )}
            >
              <Icon className={cn('h-[21px] w-[21px]', on && 'text-[#007fb8]')} aria-hidden />
              <span className="max-w-full truncate px-0.5">{t(`tabs.${tab}`)}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          aria-current={moreOn ? 'page' : undefined}
          data-touch-target
          className={cn(
            'flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-md text-[11px] font-medium',
            moreOn ? 'font-semibold text-primary' : 'text-muted-foreground',
          )}
        >
          <MoreHorizontal className={cn('h-[21px] w-[21px]', moreOn && 'text-[#007fb8]')} aria-hidden />
          <span>{t('nav.more', { defaultValue: 'Meer' })}</span>
        </button>
      </nav>
      {moreOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end bg-foreground/40"
          role="presentation"
          onClick={() => setMoreOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('nav.more', { defaultValue: 'Meer' })}
            className="w-full rounded-t-2xl bg-card pb-[max(1.25rem,var(--safe-bottom))] shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 pt-3 pb-1">
              <span className="text-base font-semibold text-foreground">
                {t('nav.more', { defaultValue: 'Meer' })}
              </span>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label={t('nav.close', { defaultValue: 'Sluiten' })}
                className="inline-flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </div>
            <div className="flex flex-col px-2">
              {rest.map((tab, index) => {
                const Icon = NAV_ICONS[tab] ?? List;
                const startsExperimental =
                  EXPERIMENTAL_TABS.includes(tab) && !EXPERIMENTAL_TABS.includes(rest[index - 1] ?? '');
                return (
                  <Fragment key={tab}>
                  {startsExperimental && (
                    <span className="mt-1 flex items-center gap-2 border-t border-border px-3 pt-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                      <FlaskConical className="h-4 w-4" aria-hidden />
                      {t('nav.experimental', { defaultValue: 'Experimenteel' })}
                    </span>
                  )}
                  <button
                    key={tab}
                    type="button"
                    onClick={() => pick(tab)}
                    aria-current={active === tab ? 'page' : undefined}
                    className={cn(
                      'flex min-h-12 items-center gap-3 rounded-md px-3 text-[15px] font-medium',
                      active === tab ? 'bg-muted text-foreground' : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
                    {t(`tabs.${tab}`)}
                  </button>
                  </Fragment>
                );
              })}
              {canManage && (
                <>
                  <hr className="mx-3 my-1 border-border" />
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      if (!admin) openAdmin();
                    }}
                    className="flex min-h-12 items-center gap-3 rounded-md px-3 text-[15px] font-medium text-foreground hover:bg-muted"
                  >
                    <SlidersHorizontal className="h-5 w-5 text-muted-foreground" aria-hidden />
                    {t('nav.manage', { defaultValue: 'Beheer' })}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
