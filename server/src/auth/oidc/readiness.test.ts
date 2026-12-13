import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../config.js', () => ({
  loadConfig: () => ({
    oidc: { clientId: 'ecosystem-analytics', redirectUri: 'https://ea.example/api/auth/oidc/callback' },
  }),
}));
vi.mock('../../logging/logger.js', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
const discovery = vi.fn();
vi.mock('./client.js', () => ({ getOidcConfiguration: () => discovery() }));

const { classifyAuthorizeAnswer, probeSignIn } = await import('./readiness.js');

const FALLBACK = 'https://identity.example/oauth2/fallbacks/error';
const answer = (location: string | null, status = 302) =>
  vi.fn(async () => new Response(null, { status, headers: location ? { location } : {} })) as unknown as typeof fetch;

describe('sign-in readiness', () => {
  beforeEach(() => {
    discovery.mockResolvedValue({
      serverMetadata: () => ({ authorization_endpoint: 'https://identity.example/oauth2/auth' }),
    });
  });

  it('is unavailable when the issuer does not know the client', () => {
    expect(
      classifyAuthorizeAnswer(`${FALLBACK}?error=invalid_client&error_description=The+requested+OAuth+2.0+Client+does+not+exist.`),
    ).toEqual({ available: false, reason: 'client-unknown' });
  });

  it('is unavailable when the redirect URI is not registered', () => {
    expect(
      classifyAuthorizeAnswer(
        `${FALLBACK}?error=invalid_request&error_description=The+%27redirect_uri%27+parameter+does+not+match+any+pre-registered+redirect+urls.`,
      ),
    ).toEqual({ available: false, reason: 'redirect-not-registered' });
  });

  it('stays available for every other answer', () => {
    expect(classifyAuthorizeAnswer(null).available).toBe(true);
    expect(classifyAuthorizeAnswer('https://alkem.io/login?login_challenge=abc').available).toBe(true);
    expect(
      classifyAuthorizeAnswer('https://ea.example/api/auth/oidc/callback?error=unsupported_response_type').available,
    ).toBe(true);
    expect(classifyAuthorizeAnswer(`${FALLBACK}?error=invalid_request&error_description=something+else`).available).toBe(true);
  });

  it('probes with our client and redirect URI, without following and without a response_type', async () => {
    const fetchImpl = answer(`${FALLBACK}?error=invalid_client`);
    expect(await probeSignIn(fetchImpl)).toEqual({ available: false, reason: 'client-unknown' });
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [URL, RequestInit];
    expect(url.searchParams.get('client_id')).toBe('ecosystem-analytics');
    expect(url.searchParams.get('redirect_uri')).toBe('https://ea.example/api/auth/oidc/callback');
    expect(url.searchParams.has('response_type')).toBe(false);
    expect(init.redirect).toBe('manual');
  });

  it('is unavailable when the issuer cannot be reached', async () => {
    discovery.mockRejectedValue(new Error('no discovery'));
    expect(await probeSignIn(answer(null))).toEqual({ available: false, reason: 'issuer-unreachable' });
    discovery.mockResolvedValue({ serverMetadata: () => ({ authorization_endpoint: 'https://identity.example/oauth2/auth' }) });
    expect(await probeSignIn(answer(null, 503))).toEqual({ available: false, reason: 'issuer-unreachable' });
    const failing = vi.fn(async () => { throw new Error('timeout'); }) as unknown as typeof fetch;
    expect(await probeSignIn(failing)).toEqual({ available: false, reason: 'issuer-unreachable' });
  });
});
