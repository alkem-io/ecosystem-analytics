import { loadConfig } from '../../config.js';
import { getLogger } from '../../logging/logger.js';
import { getOidcConfiguration } from './client.js';

/**
 * Can anyone sign in right now? Asked BEFORE the sign-in button is offered, so a person
 * is never sent to Alkemio only to land on Hydra's bare "The OAuth2 request resulted in an
 * error" page — which is what happens when EA's OAuth client is not (yet) registered with
 * the issuer, e.g. after Alkemio moved to a new identity set-up.
 */
export interface SignInStatus {
  available: boolean;
  /** Why not — for the log and for operators; the SPAs show one general notice. */
  reason?: 'issuer-unreachable' | 'client-unknown' | 'redirect-not-registered';
}

const PROBE_TIMEOUT_MS = 5_000;
/** Re-check soon while unavailable (so the button returns by itself), rarely while fine. */
const TTL_UNAVAILABLE_MS = 30_000;
const TTL_AVAILABLE_MS = 5 * 60_000;

/**
 * Classify the issuer's answer to an authorization request. Deliberately conservative:
 * only Hydra's two explicit "this client cannot be used" answers count as unavailable.
 * Anything else (the login UI, an error delivered to our own redirect URI, an answer we
 * do not recognise) leaves sign-in enabled — wrongly hiding it would be worse.
 */
export function classifyAuthorizeAnswer(location: string | null): SignInStatus {
  if (!location) return { available: true };
  let params: URLSearchParams;
  try {
    params = new URL(location, 'https://issuer.invalid').searchParams;
  } catch {
    return { available: true };
  }
  const error = params.get('error');
  if (error === 'invalid_client') return { available: false, reason: 'client-unknown' };
  if (error === 'invalid_request' && /redirect_uri/i.test(params.get('error_description') ?? '')) {
    return { available: false, reason: 'redirect-not-registered' };
  }
  return { available: true };
}

/**
 * One probe: discovery, then an authorization request for OUR client and redirect URI
 * that is not followed. It carries no `response_type`, so it can never start a login.
 */
export async function probeSignIn(fetchImpl: typeof fetch = fetch): Promise<SignInStatus> {
  const { oidc: cfg } = loadConfig();
  let endpoint: string | undefined;
  try {
    endpoint = (await getOidcConfiguration()).serverMetadata().authorization_endpoint;
  } catch {
    return { available: false, reason: 'issuer-unreachable' };
  }
  if (!endpoint) return { available: false, reason: 'issuer-unreachable' };

  const url = new URL(endpoint);
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', cfg.redirectUri);
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', 'ea-sign-in-readiness-probe');
  try {
    const res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (res.status >= 500) return { available: false, reason: 'issuer-unreachable' };
    return classifyAuthorizeAnswer(res.headers.get('location'));
  } catch {
    return { available: false, reason: 'issuer-unreachable' };
  }
}

let cached: { status: SignInStatus; at: number } | null = null;
let inFlight: Promise<SignInStatus> | null = null;

/** The current answer, re-probed when stale; concurrent callers share one probe. */
export function signInStatus(now: number = Date.now()): Promise<SignInStatus> {
  if (cached) {
    const ttl = cached.status.available ? TTL_AVAILABLE_MS : TTL_UNAVAILABLE_MS;
    if (now - cached.at < ttl) return Promise.resolve(cached.status);
  }
  if (inFlight) return inFlight;
  const before = cached?.status;
  inFlight = probeSignIn()
    .then((status) => {
      cached = { status, at: Date.now() };
      if (!before || before.available !== status.available || before.reason !== status.reason) {
        const log = getLogger();
        if (status.available) log.info('Sign-in is available', { context: 'OIDC' });
        else {
          log.warn(
            `Sign-in is NOT available (${status.reason}): the sign-in buttons are disabled and a ` +
              'notice is shown until the issuer accepts this client',
            { context: 'OIDC' },
          );
        }
      }
      return status;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Test hook. */
export function resetSignInStatus(): void {
  cached = null;
  inFlight = null;
}
