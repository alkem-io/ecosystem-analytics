/**
 * MOBILE NAVIGATION AND DISPLAY — the shared dashboard shell (@ea/shared).
 *
 * Drives the REAL VNG dashboard with the BFF mocked at the network layer, exactly like
 * vng-city-perspective.spec.mjs, so it needs no Alkemio login and no backend:
 *
 *     pnpm -C frontend/vng start        # :5174
 *     pnpm run test:visual              # this spec runs; otherwise it SKIPS
 *
 * WHY THIS SPEC EXISTS. Before the mobile work, at an iPhone viewport the shell put an
 * 18rem selection column and an eight-tab row side by side inside 390px. The result was
 * not "cramped": the content column measured 102px, the document scrolled to 1193px, and
 * SEVEN OF THE EIGHT TABS COULD NOT BE CLICKED AT ALL — the app was unnavigable on a
 * phone. Every assertion below is anchored to that: the page must never scroll
 * horizontally, and every tab must be reachable at every width.
 *
 * The three widths are the three layouts, not three arbitrary sizes:
 *   390px  phone      — drawer nav, card lists, disclosure filters
 *   820px  tablet     — still below `lg`, so still drawer + cards
 *   1440px desktop    — static column + inline tabs; asserted so the mobile work cannot
 *                       silently change the layout it was supposed to leave alone.
 */
import { test, expect, devices } from '@playwright/test';
import { scopeOf } from './fixtures/bff-mock.mjs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * An iPhone 13 profile minus `defaultBrowserType` — Playwright refuses a browser switch
 * inside a describe block, and the point here is the viewport, the touch pointer and the
 * mobile user agent, not WebKit specifically.
 */
const { defaultBrowserType: _iphoneBrowser, ...IPHONE_13 } = devices['iPhone 13'];

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(resolve(HERE, 'fixtures', 'vng-city-fixtures.json'), 'utf8'));
const VNG_URL = process.env.VNG_URL ?? 'http://localhost:5174';

/** The nine tabs the VNG dashboard opts into, in shell order. */
const TAB_NAMES = [
  'Dashboard',
  'Initiatief informatie',
  'Initiatieven',
  'Gemeente informatie',
  'Gemeenten',
  'Gebruiksverkenner',
  'Funnel',
  'Ecosysteem',
  'Graph',
];

/** The funnel needs a phase per space; the fixture predates the field (see vng-funnel.spec). */
const PHASES = [
  { key: 'v1', label: 'Pre-intake' },
  { key: 'v2', label: 'Intake' },
  { key: 'v3', label: 'Initiatief' },
  { key: 'v4', label: 'Formalisatie' },
  { key: 'v5', label: 'Beheer' },
];
const PHASED = F.dataset.nodes.filter((n) => n.type === 'SPACE_L0').slice(0, 5);
const dataset = {
  ...F.dataset,
  nodes: F.dataset.nodes.map((n) => {
    const i = PHASED.findIndex((p) => p.id === n.id);
    return i >= 0 ? { ...n, phase: { ...PHASES[i], nr: i } } : n;
  }),
};
const dashboard = {
  ...F.dashboard,
  phaseDistribution: {
    phases: PHASES.map((p, i) => ({
      key: p.key,
      label: p.label,
      nr: i,
      count: 1,
      items: [PHASED[i].label ?? PHASED[i].id],
      ids: [PHASED[i].id],
    })),
    unphasedCount: 1,
    unphasedItems: [],
  },
};

/** Skip the whole file unless the VNG dev server is actually up. */
let reachable = false;
test.beforeAll(async () => {
  try {
    const res = await fetch(VNG_URL, { signal: AbortSignal.timeout(2500) });
    reachable = res.ok;
  } catch {
    reachable = false;
  }
});
test.beforeEach(() => {
  test.skip(!reachable, `No VNG dev server at ${VNG_URL} — run \`pnpm -C frontend/vng start\``);
});

const json = (route, body) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

async function boot(page) {
  // Registered FIRST, so every specific mock below still wins — Playwright matches the
  // most recently added route. Anything this spec forgot is ABORTED rather than allowed
  // out to a real BFF: a running backend answers an unauthenticated call with 401, and
  // `api.ts` turns a 401 into a redirect to Alkemio's sign-in page. Every assertion below
  // then fails against a page that is not the app at all. Aborting reproduces the
  // no-backend behaviour this spec's header promises, whether or not one is running.
  await page.route('**/api/**', (r) => r.abort());
  await page.route('**/api/auth/me', (r) => json(r, F.me));
  await page.route('**/api/hubs?*', (r) => json(r, F.hubs));
  await page.route('**/api/hubs/*/spaces', (r) => json(r, F.hubSpaces));
  // Feature 027: VNG reads its Spaces from the monitor scope, not a hub.
  await page.route('**/api/vng/scope', (r) => json(r, scopeOf(F)));
  await page.route('**/api/graph/generate', (r) => json(r, dataset));
  await page.route('**/api/graph/progress', (r) =>
    json(r, { step: 'ready', spacesTotal: 6, spacesCompleted: 6 }),
  );
  await page.route('**/api/vng/dashboard', (r) => json(r, dashboard));
  await page.route('**/api/vng/initiatives', (r) => json(r, []));
  await page.route('**/api/features', (r) => json(r, {}));
  await page.route('**/api/meta', (r) => json(r, { environment: 'test' }));
  // Avatars and basemap tiles would hit the network; stub them so nothing hangs.
  await page.route('**/api/image-proxy*', (r) => r.abort());
  await page.route('**://tiles.openfreemap.org/**', (r) => r.abort());

  await page.goto(VNG_URL, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tablist').waitFor({ timeout: 30_000 });
}

/**
 * The document must never scroll sideways. This is the single assertion that would have
 * caught the original defect, and it catches every future one of the same shape: any
 * element too wide for the viewport widens `documentElement.scrollWidth` unless it has
 * been given its own scroll container.
 */
async function expectNoHorizontalPageScroll(page, label) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `page scrolls horizontally on ${label}`).toBeLessThanOrEqual(clientWidth + 1);
}

// ───────────────────────────────────────────────────────────────────────────────
// Phone
// ───────────────────────────────────────────────────────────────────────────────
test.describe('phone (390px)', () => {
  test.use({ ...IPHONE_13 });

  test('every tab is reachable, and no tab makes the page scroll sideways', async ({ page }) => {
    await boot(page);
    // The full set is present — the mobile shell hides no destination.
    expect(await page.getByRole('tab').allTextContents()).toEqual(TAB_NAMES);

    for (const name of TAB_NAMES) {
      const tab = page.getByRole('tab', { name, exact: true });
      // `click` (not `dispatchEvent`) on purpose: this is exactly what failed before —
      // the tab existed in the DOM but was scrolled outside a container with no way to
      // reach it, so Playwright's actionability check timed out.
      await tab.click({ timeout: 10_000 });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await page.waitForTimeout(700);
      await expectNoHorizontalPageScroll(page, `tab "${name}"`);
    }
  });

  test('the content area gets the viewport, not a sliver of it', async ({ page }) => {
    await boot(page);
    const main = await page.locator('main').boundingBox();
    const viewport = page.viewportSize();
    // Before the drawer, `main` was 102px of a 390px viewport. Anything under ~90% now
    // means a persistent column has crept back in.
    expect(main.width).toBeGreaterThan(viewport.width * 0.9);
  });

  test('has no Space selection; the data controls sit under the header (feature 027)', async ({
    page,
  }) => {
    await boot(page);
    // The monitor reports on its managers' Spaces: no drawer, no selection list.
    await expect(page.getByRole('button', { name: 'Selectie' })).toHaveCount(0);
    await expect(page.getByText('Geselecteerde initiatieven')).toHaveCount(0);

    const gd = page.getByTestId('gd-switch');
    await expect(gd).toBeVisible();
    await expect(gd).toHaveAttribute('aria-checked', 'false');
    await gd.click();
    await expect(gd).toHaveAttribute('aria-checked', 'true');

    // The data controls are in their own row under the tabs, refresh included; the
    // header above them is the same on every screen.
    await expect(page.getByTestId('header-refresh')).toBeVisible();
    const header = await page.locator('header').boundingBox();
    const controls = await page.getByTestId('data-controls').boundingBox();
    expect(controls.y).toBeGreaterThanOrEqual(header.y + header.height);
    // The GemeenteDelers info opens on screen, not off its edge.
    await page.getByTestId('gd-info').click();
    const panel = await page.getByTestId('gd-panel').boundingBox();
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(page.viewportSize().width);
    await page.keyboard.press('Escape');
    await expectNoHorizontalPageScroll(page, 'phone header');
  });

  test('wide tables become card lists that keep their sort and their filters', async ({ page }) => {
    await boot(page);
    await page.getByRole('tab', { name: 'Gemeenten', exact: true }).click();

    // No table at this width — the same rows are re-laid as cards.
    await expect(page.locator('main table')).toHaveCount(0);
    const cards = page.locator('main article');
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    expect(await cards.count()).toBe(F.dashboard.cityPopulation.participating.length);

    // Sorting survives the loss of column headers: the default is participation
    // descending, and reversing it must reverse the list.
    const sortToggle = page.getByRole('button', { name: /gesorteerd/i });
    const firstBefore = await cards.first().locator('h3, button').first().textContent();
    await sortToggle.click();
    await page.waitForTimeout(300);
    const firstAfter = await cards.first().locator('h3, button').first().textContent();
    expect(firstAfter).not.toBe(firstBefore);

    // Filtering survives too: the dropdowns are behind a disclosure that reports how
    // many are active, and picking one narrows the list.
    const before = await cards.count();
    await page.getByRole('button', { name: /Filters/ }).click();
    // By accessible name, not by position: the first <select> in the toolbar is the
    // SORT control, not a filter.
    await page.getByRole('combobox', { name: 'Provincie' }).selectOption({ index: 1 });
    await page.waitForTimeout(300);
    expect(await cards.count()).toBeLessThan(before);
    await expectNoHorizontalPageScroll(page, 'Cities cards, filtered');
  });

  test('a card opens its city, and the destination tab is scrolled into view', async ({ page }) => {
    await boot(page);
    await page.getByRole('tab', { name: 'Gemeenten', exact: true }).click();
    const card = page.locator('main article').first();
    await card.waitFor({ timeout: 20_000 });
    const name = (await card.getByRole('button').first().textContent())?.trim();
    await card.getByRole('button').first().click();
    await page.waitForTimeout(700);

    // FR-018 still holds on a phone: THAT city, not the first one.
    const active = page.locator('[role=tab][aria-selected=true]');
    expect((await active.textContent())?.trim()).toBe('Gemeente informatie');
    expect((await page.locator('main h2').first().textContent())?.trim()).toBe(name);

    // …and the tab the shell switched to is visible in the strip, not scrolled off it.
    const strip = await page.locator('[role=tablist] > div').first().boundingBox();
    const box = await active.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(strip.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(strip.x + strip.width + 1);
  });

  test('touch targets on the navigation chrome are at least 44px', async ({ page }) => {
    await boot(page);
    // WCAG 2.5.5 / iOS HIG. Checked on the controls that navigate, which are the ones a
    // mistap actually costs you something on.
    for (const target of [
      page.getByTestId('gd-switch'),
      page.getByRole('tab', { name: 'Dashboard', exact: true }),
      page.getByRole('tab', { name: 'Graph', exact: true }),
    ]) {
      const box = await target.boundingBox();
      expect(box.height, `${await target.textContent()} is too short to tap`).toBeGreaterThanOrEqual(
        44,
      );
    }
  });

  test('a focused filter input does not trigger iOS zoom (16px minimum)', async ({ page }) => {
    await boot(page);
    await page.getByRole('tab', { name: 'Gemeenten', exact: true }).click();
    const size = await page
      .locator('main input[type=search]')
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    // Under 16px, iOS Safari zooms the viewport on focus and never zooms back — which
    // strands the whole layout off-screen for the rest of the session.
    expect(size).toBeGreaterThanOrEqual(16);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Tablet — still below `lg`, so still the compact layout
// ───────────────────────────────────────────────────────────────────────────────
test.describe('tablet (820px)', () => {
  test.use({ viewport: { width: 820, height: 1180 } });

  test('has no selection drawer, keeps the card lists, and never scrolls sideways', async ({ page }) => {
    await boot(page);
    await expect(page.getByRole('button', { name: 'Selectie' })).toHaveCount(0);
    await expect(page.getByTestId('gd-switch')).toBeVisible();

    await page.getByRole('tab', { name: 'Initiatieven', exact: true }).click();
    await expect(page.locator('main table')).toHaveCount(0);
    await expect(page.locator('main article').first()).toBeVisible({ timeout: 20_000 });
    await expectNoHorizontalPageScroll(page, 'tablet Initiatives');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Desktop — the layout the mobile work must leave untouched
// ───────────────────────────────────────────────────────────────────────────────
test.describe('desktop (1440px)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('has no selection column, the data controls in their own row, every tab in view, and the real tables', async ({
    page,
  }) => {
    await boot(page);
    // Feature 027: no selection column or drawer; GD switch and refresh have their own row.
    await expect(page.getByRole('button', { name: 'Selectie' })).toHaveCount(0);
    await expect(page.getByText('Geselecteerde initiatieven')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Vernieuwen' })).toBeVisible();
    await expect(page.getByRole('switch', { name: /GemeenteDelers/ })).toBeVisible();
    // The data controls do not share the tab row, so every tab fits at desktop width.
    const lastTab = await page.getByRole('tab').last().boundingBox();
    expect(lastTab.x + lastTab.width).toBeLessThanOrEqual(page.viewportSize().width);

    await page.getByRole('tab', { name: 'Gemeenten', exact: true }).click();
    await expect(page.locator('main table')).toHaveCount(1);
    await expect(page.locator('main article')).toHaveCount(0);
    await expectNoHorizontalPageScroll(page, 'desktop Cities');
  });

  test('the usage map follows a change of the window’s height alone', async ({ page }) => {
    await boot(page);
    // Registered last, so it wins over boot()'s catch-all.
    await page.route('**/api/vng/gemeente-locations', (r) =>
      r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          locations: [
            { nameId: 'gemeente-utrecht', title: 'Utrecht', cbsCode: 'GM0344', latitude: 52.09, longitude: 5.12, provinceCode: 'PV26', provinceName: 'Utrecht' },
          ],
          generatedAt: new Date().toISOString(),
        }),
      }),
    );
    await page.getByRole('tab', { name: 'Gebruiksverkenner', exact: true }).click();
    const map = page.getByTestId('usage-map-box');
    const height = async () => Math.round((await map.locator('svg').first().boundingBox()).height);
    await expect(map.locator('svg').first()).toBeVisible({ timeout: 20_000 });
    await expect.poll(height).toBeGreaterThan(600); // capped at 75% of 900
    await page.setViewportSize({ width: 1440, height: 640 });
    await expect.poll(height).toBeLessThanOrEqual(480);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Feature 027 — the admin area (`/admin`) at every width (FR-034)
// ───────────────────────────────────────────────────────────────────────────────
const ADMIN_SPACES = Array.from({ length: 6 }, (_, i) => ({
  nameId: `initiatief-met-een-heel-lange-naam-${i}`,
  spaceId: `id-${i}`,
  position: i,
  displayName: `Een initiatief met een opvallend lange naam die moet afbreken ${i}`,
  url: `https://alkem.io/initiatief-${i}`,
  readable: i !== 3,
  found: true,
  classificationStatus: i !== 3 ? { set: 2, designated: 4 } : null,
  visibility: i !== 3 ? { contentPublic: i % 2 === 0, status: i === 5 ? 'ARCHIVED' : 'ACTIVE' } : null,
  classifications:
    i !== 3
      ? [
          { key: 'nds', present: true, values: ['Centrale (digitale) dienstverlening', 'Data'] },
          { key: 'vng2030', present: true, values: ['Bestaanszekerheid'] },
          { key: 'phase', present: true, values: ['Pre-intake'] },
          { key: 'trl', present: false, values: [] },
        ]
      : null,
}));

async function bootAdmin(page) {
  await page.route('**/api/**', (r) => r.abort());
  await page.route('**/api/auth/me', (r) =>
    json(r, {
      ...F.me,
      access: { app: 'vng', status: 'admitted', level: 'manage', gated: true, viewerSpaces: [] },
    }),
  );
  await page.route('**/api/features', (r) => json(r, {}));
  await page.route('**/api/meta', (r) => json(r, { environment: 'test' }));
  const pg = { key: 'kenniscentruminnovatie', displayName: 'Kenniscentrum Innovatie', url: 'https://alkem.io/kenniscentruminnovatie', exists: 'yes' };
  await page.route('**/api/vng/admin/access', (r) =>
    json(r, { viewers: [pg], admins: [pg], me: { displayName: 'Mia', viewer: true, manager: true } }),
  );
  await page.route('**/api/vng/admin/included-spaces', (r) =>
    json(r, {
      revision: 1,
      designations: [
        { key: 'nds', label: 'NDS-prioriteit' },
        { key: 'vng2030', label: 'VNG 2030 thema' },
        { key: 'phase', label: 'Fase' },
        { key: 'trl', label: 'TRL' },
      ],
      spaces: ADMIN_SPACES,
      lastChange: { revision: 1, kind: 'seed', at: '2026-11-14T08:00:00Z', actorName: null, added: [], removed: [], note: 'from starting set v1' },
    }),
  );
  await page.route('**/api/vng/admin/initiatives*', (r) => json(r, { initiatives: [] }));
  await page.route('**/api/vng/admin/gd-source', (r) =>
    json(r, {
      space: { displayName: 'gemeentedelers', url: 'https://alkem.io/gemeentedelers' },
      available: true, error: null, total: 1, viaSubspaces: 1, viaPosts: 0,
      initiatives: [], superseded: [], ambiguous: [], readAt: null, nextRefreshAt: null, migrationComplete: true,
    }),
  );
  await page.goto(`${VNG_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('admin-section-included')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('included-row').first()).toBeVisible({ timeout: 20_000 });
}

for (const [label, viewport, cards] of [
  ['phone', { width: 390, height: 844 }, true],
  ['tablet', { width: 820, height: 1180 }, true],
  ['desktop', { width: 1440, height: 900 }, false],
]) {
  test.describe(`admin area (${viewport.width}px)`, () => {
    test.use({ viewport });

    test(`never scrolls sideways, and lists the Spaces as ${cards ? 'cards' : 'a table'}`, async ({ page }) => {
      await bootAdmin(page);
      await expect(page.getByTestId(cards ? 'included-cards' : 'included-table')).toBeVisible();
      await expect(page.getByTestId(cards ? 'included-table' : 'included-cards')).toHaveCount(0);
      await expectNoHorizontalPageScroll(page, `${label} admin`);
      await page.getByTestId('included-edit').click();
      await expectNoHorizontalPageScroll(page, `${label} admin editing`);
    });
  });
}
