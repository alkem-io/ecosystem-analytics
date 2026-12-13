import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Loader2, LogIn, Users, Wrench } from 'lucide-react';
import { AccessSpaceList, cn, login, useAppConfig, useServiceStatus } from '@ea/shared';

// Full Alkemio logo (symbol + wordmark), bundled as an asset and shown small in the
// login footer to indicate the sign-in identity provider.
const alkemioLogoUrl = new URL('../assets/alkemio-logo.svg', import.meta.url).href;

function deriveEnvironmentName(url: string | null): string | null {
  if (!url) return null;
  const l = url.toLowerCase();
  if (l.includes('acc-alkem.io')) return 'Acceptance';
  if (l.includes('alkem.io')) return 'Production';
  if (l.includes('localhost') || l.includes('127.0.0.1')) return 'Local';
  return null;
}

interface AccessSpaces {
  /** `null` while loading. */
  gated: boolean | null;
  spaces: Array<{ key: string; displayName: string; url: string }>;
  error: boolean;
}

/**
 * Feature 027 (FR-001/FR-002): who can use this monitor, before sign-in — the public
 * `GET /api/auth/access/spaces`. Fetched like `/api/features`; never blocks sign-in.
 */
function useAccessSpaces(): AccessSpaces {
  const [state, setState] = useState<AccessSpaces>({ gated: null, spaces: [], error: false });
  useEffect(() => {
    let active = true;
    fetch('/api/auth/access/spaces')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(
        (data: { gated?: boolean; spaces?: AccessSpaces['spaces'] }) =>
          active && setState({ gated: !!data.gated, spaces: data.spaces ?? [], error: false }),
      )
      .catch(() => active && setState({ gated: null, spaces: [], error: true }));
    return () => {
      active = false;
    };
  }, []);
  return state;
}

const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/$/, '');

/** Read the `?error=` code the BFF sets on a cancelled/failed OIDC sign-in. */
function useAuthError(): string | null {
  return useMemo(() => new URLSearchParams(window.location.search).get('error'), []);
}

/**
 * VNG identity gate — one centered card on the Alkemio-navy brand background.
 * No in-app credential form; sign-in redirects to Alkemio's hosted login. Always
 * states the Alkemio environment being connected to.
 */
export function LoginScreen() {
  const { t } = useTranslation();
  const { Logo, prototypeInfoUrl: communityUrl } = useAppConfig();
  // Asked BEFORE the button is usable: is sign-in possible at all? While Alkemio does not
  // accept sign-ins from this application the button stays disabled and a notice says why,
  // instead of sending the person to the issuer's bare error page.
  const service = useServiceStatus();
  const { alkemioServerUrl: url, loading } = service;
  const signInBlocked = !loading && !service.signInAvailable;
  const name = useMemo(() => deriveEnvironmentName(url), [url]);
  const authError = useAuthError();
  const access = useAccessSpaces();
  const authErrorMessage = authError
    ? authError === 'cancelled'
      ? t('login.errorCancelled', {
          defaultValue: 'Your sign-in was cancelled before it completed. You can try again below.',
        })
      : authError === 'expired'
        ? t('login.errorExpired', {
            defaultValue:
              'That sign-in request is no longer valid — it took too long, or it was already ' +
              'completed in another tab. Please sign in again.',
          })
        : t('login.errorFailed', {
          defaultValue:
            "We couldn't complete sign-in with Alkemio. This is usually a temporary problem " +
            'with the sign-in service rather than your account. Please try again — if it keeps ' +
            'happening, contact your Alkemio administrator.',
        })
    : null;
  // True from the moment Sign-in is clicked until the browser navigates away, so
  // the button shows "Redirecting…" instead of looking unresponsive.
  const [redirecting, setRedirecting] = useState(false);

  // When the environment is recognised (Acceptance/Production/Local) show just the
  // friendly name; only fall back to the raw host when the name is unknown.
  const envValue = name
    ? name
    : url
      ? hostOf(url)
      : loading
        ? t('login.envDetecting', { defaultValue: 'detecting…' })
        : t('login.envUnknown', { defaultValue: 'unknown' });

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-primary px-6 py-12">
      {/* Brand background: navy with cyan glows */}
      <div
        aria-hidden
        className="pointer-events-none absolute -right-32 -top-32 h-[28rem] w-[28rem] rounded-full bg-[#09bcd4]/25 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-40 -left-24 h-[28rem] w-[28rem] rounded-full bg-[#09bcd4]/15 blur-3xl"
      />

      {/* Per-side padding (NOT the p-10/sm:p-12 shorthand): a small bottom padding (pb-3 = 12px)
          can't be silently reset by a shorthand at the sm breakpoint, so the "Powered by Alkemio"
          footer sits a small, even gap above the card edge — matching the gap above its divider. */}
      <main className="relative w-full max-w-lg rounded-2xl bg-card px-10 pt-10 pb-3 text-center shadow-2xl sm:px-12 sm:pt-12">
        {/* App brand logo (Digicampus for GovTech, VNG mark for VNG) */}
        <div className="flex items-center justify-center">
          <Logo className="h-10 w-auto max-w-full" title={t('app.title')} />
        </div>

        {/* Product title */}
        <h1 className="mt-8 text-2xl font-semibold leading-snug tracking-tight text-foreground sm:whitespace-nowrap sm:text-[1.75rem]">
          {t('app.title')}
        </h1>
        <p className="mt-3 inline-block rounded-full bg-primary/10 px-3 py-1 text-sm font-bold uppercase tracking-[0.18em] text-primary">
          {t('login.dashboardLabel', { defaultValue: 'Analytics Dashboard' })}
        </p>

        <div className="my-8 h-px w-full bg-border" />

        {/* OIDC error — surfaced instead of a credential re-prompt when sign-in fails/cancels */}
        {authErrorMessage && (
          <div
            role="alert"
            className="mb-6 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-left text-sm leading-relaxed text-destructive"
          >
            {authErrorMessage}
          </div>
        )}

        {/* Who can use this monitor. An app with a community Space says so in one prominent
            box — who has access, and where to read more and get involved — instead of
            listing every Space that grants access. Shown whether or not the Space list
            loaded: the box needs nothing from it. */}
        {communityUrl && (access.gated || access.error) && (
          <div
            className="mb-6 rounded-xl border-2 border-primary/30 bg-primary/5 px-5 py-4 text-left"
            data-testid="login-access"
          >
            <div className="flex items-start gap-3">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
                <Users className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-base font-semibold leading-snug text-foreground">
                  {t('login.communityHeading', {
                    defaultValue: 'Members of the Innovation monitor Space have access',
                  })}
                </p>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  {t('login.communityBody', {
                    defaultValue:
                      'Not a member yet? The Space on Alkemio has more information and is where you can get involved.',
                  })}
                </p>
              </div>
            </div>
            <a
              href={communityUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="login-access-link"
              className={cn(
                'mt-3 inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-card px-4',
                'text-sm font-semibold text-primary hover:bg-primary/10',
                'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
              )}
            >
              {t('login.communityCta', { defaultValue: 'More information and get involved' })}
              <ArrowUpRight className="h-4 w-4" aria-hidden />
            </a>
          </div>
        )}

        {/* Sign-in is not possible right now: say so, and keep the button disabled. */}
        {signInBlocked && (
          <div
            role="status"
            data-testid="login-maintenance"
            className="mb-6 flex items-start gap-3 rounded-xl border-2 border-amber-400/60 bg-amber-50 px-5 py-4 text-left"
          >
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-amber-500 text-white">
              <Wrench className="h-[18px] w-[18px]" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-base font-semibold leading-snug text-amber-950">
                {t('maintenance.heading', { defaultValue: 'We are carrying out maintenance' })}
              </p>
              <p className="mt-1 text-sm leading-relaxed text-amber-900">
                {t('maintenance.signInBody', {
                  defaultValue:
                    'Alkemio has moved to a new version and this application is being connected to it. ' +
                    'Signing in is temporarily unavailable. We expect to be back soon.',
                })}
              </p>
            </div>
          </div>
        )}

        {/* Prompt + CTA */}
        {!signInBlocked && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t('login.prompt', { defaultValue: 'Sign in with your Alkemio account to continue.' })}
          </p>
        )}
        <button
          type="button"
          data-testid="login-cta"
          disabled={redirecting || loading || signInBlocked}
          onClick={() => {
            setRedirecting(true);
            login(window.location.origin + '/');
          }}
          className={cn(
            'mt-6 inline-flex h-12 w-full items-center justify-center gap-2 rounded-lg px-4',
            'bg-primary text-base font-semibold text-primary-foreground',
            'shadow-md shadow-primary/25 ring-1 ring-inset ring-white/10',
            'transition-all hover:bg-primary-hover hover:shadow-lg hover:shadow-primary/30 active:translate-y-px',
            'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            signInBlocked
              ? 'disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none'
              : 'disabled:cursor-wait disabled:opacity-80',
          )}
        >
          {redirecting ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          ) : (
            <LogIn className="h-4 w-4" aria-hidden />
          )}
          {redirecting
            ? t('states.redirecting', { defaultValue: 'Redirecting to Alkemio…' })
            : signInBlocked
              ? t('maintenance.signInUnavailable', { defaultValue: 'Sign-in temporarily unavailable' })
              : t('login.cta', { defaultValue: 'Sign in' })}
        </button>

        {/* Apps without a community Space (feature 027): the Spaces that grant access. An
            ungated app shows nothing; a failed lookup shows a generic line instead of a list. */}
        {!communityUrl && access.gated && access.spaces.length > 0 && (
          <div className="mt-6 rounded-lg border border-border px-4 py-3 text-left" data-testid="login-access">
            <AccessSpaceList
              heading={t('login.accessHeading', {
                defaultValue: 'Members of these Spaces can use the monitor',
              })}
              spaces={access.spaces}
              testId="login-access-link"
              className=""
            />
          </div>
        )}
        {!communityUrl && access.error && (
          <p className="mt-6 text-left text-xs text-muted-foreground" data-testid="login-access-generic">
            {t('login.accessGeneric', {
              defaultValue: 'Access is granted to members of designated Spaces on Alkemio.',
            })}
          </p>
        )}

        {/* Environment */}
        <div className="mt-8 rounded-lg bg-muted/50 px-4 py-3 text-left">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('login.environment', { defaultValue: 'Environment' })}
          </span>
          <div className="mt-0.5 break-all text-sm font-medium text-foreground">{envValue}</div>
        </div>

        {/* Prototype disclaimer */}
        <p className="mt-6 text-sm font-semibold uppercase tracking-wide text-amber-600">
          {t('login.disclaimer', { defaultValue: 'Prototype for exploration' })}
        </p>

        {/* Identity-provider footer — reads "Powered by [Alkemio logo]" on a single line.
            pt-2 (8px) above the row pairs with the card's pb-3 below it for a small, even gap
            around the row. Inline logo height (not a Tailwind class) keeps the wordmark small. */}
        <div className="mt-8 flex items-center justify-center gap-2 border-t border-border pt-2">
          <span className="text-xs uppercase tracking-wide text-muted-foreground">
            {t('login.poweredBy', { defaultValue: 'Powered by' })}
          </span>
          <img
            src={alkemioLogoUrl}
            alt="Alkemio"
            style={{ height: 16, width: 'auto' }}
            className="shrink-0"
          />
        </div>
      </main>
    </div>
  );
}
