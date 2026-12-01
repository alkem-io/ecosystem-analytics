import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A proxied logo that fails because the SESSION ended must send the reader back to sign
 * in (like every data request does), not leave the page full of broken logos. A logo that
 * fails while still signed in is genuinely broken and stays recorded.
 */
describe('broken proxied image → session check', () => {
  const href = { value: 'http://localhost/' };

  beforeEach(() => {
    vi.resetModules();
    href.value = 'http://localhost/';
    vi.stubGlobal('window', {
      location: {
        origin: 'http://localhost',
        pathname: '/',
        search: '',
        get href() {
          return href.value;
        },
        set href(v: string) {
          href.value = v;
        },
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('redirects to sign-in when the session is gone', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 401 });
    vi.stubGlobal('fetch', fetchMock);
    const { markImageFailed } = await import('@ea/shared/lib/badImageCache.js');
    markImageFailed('/api/image-proxy?url=a');
    await vi.waitFor(() => expect(href.value).toMatch(/^\/api\/auth\/login\?returnTo=/));
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/me', { credentials: 'include' });
  });

  it('keeps the page and the record when still signed in', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200 }));
    const { markImageFailed, getBrokenVisuals } = await import('@ea/shared/lib/badImageCache.js');
    markImageFailed('/api/image-proxy?url=b');
    await settle();
    expect(href.value).toBe('http://localhost/');
    expect(getBrokenVisuals().map((v) => v.imageUrl)).toEqual(['/api/image-proxy?url=b']);
  });

  it('checks at most once for a burst of failures', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    const { markImageFailed } = await import('@ea/shared/lib/badImageCache.js');
    for (let i = 0; i < 9; i++) markImageFailed(`/api/image-proxy?url=${i}`);
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not check for images that never went through the proxy', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { markImageFailed } = await import('@ea/shared/lib/badImageCache.js');
    markImageFailed('https://example.org/logo.png');
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
