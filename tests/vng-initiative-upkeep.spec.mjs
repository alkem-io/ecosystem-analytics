// @ts-check
/**
 * Keeping the Groei initiatives in order, in the real VNG app with the BFF mocked: taking
 * out a Space that is gone from Alkemio, giving a Space the classifications it lacks, and
 * the leads on the initiative page.
 *
 * Needs a VNG dev server (default http://localhost:5174, override with VNG_URL).
 * SHOTS=<dir> also writes a screenshot of each state there.
 */
import { test, expect } from '@playwright/test';
import { generateJson, scopeOf } from './fixtures/bff-mock.mjs';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const F = JSON.parse(readFileSync(resolve(HERE, 'fixtures', 'vng-ecosystem-fixtures.json'), 'utf8'));
const VNG_URL = process.env.VNG_URL ?? 'http://localhost:5174';
const PG = { key: 'kenniscentruminnovatie', displayName: 'Kenniscentrum Innovatie', url: 'https://alkem.io/kenniscentruminnovatie', exists: 'yes' };

const DESIGNATIONS = [
  { key: 'nds', label: 'NDS-prioriteit' },
  { key: 'phase', label: 'Fase' },
];
const none = DESIGNATIONS.map(({ key }) => ({ key, present: false, values: [], rank: null }));
const space = (nameId, displayName, over = {}) => ({
  nameId, spaceId: `id-${nameId}`, position: 0, displayName, url: `https://alkem.io/${nameId}`, readable: true, found: true,
  lookupFailed: false, hidden: false, visibility: { contentPublic: true, status: 'ACTIVE' }, classificationStatus: null,
  classifications: [{ key: 'nds', present: true, values: ['Data'], rank: 0 }, { key: 'phase', present: true, values: ['Beheer'], rank: 4 }],
  ...over,
});
const unseen = { displayName: null, url: null, readable: false, visibility: null, classifications: null };
const INCLUDED = {
  revision: 3,
  designations: DESIGNATIONS,
  lastChange: null,
  spaces: [
    space('signalen', 'Signalen'),
    space('nieuw', 'Nieuw initiatief', { classifications: none }),
    space('weg', null, { ...unseen, found: false }),
    space('hapert', null, { ...unseen, lookupFailed: true }),
  ],
};
const view = (present, canEdit = true) => ({
  initiative: { nameId: 'nieuw', displayName: 'Nieuw initiatief', kind: 'included', url: 'https://alkem.io/nieuw' },
  canEdit,
  reason: canEdit ? null : 'NO_UPDATE_RIGHT',
  classifications: DESIGNATIONS.map((d) =>
    present.includes(d.label)
      ? { ...d, present: true, entryId: d.key, cardinality: 'SINGLE_SELECT', values: [{ id: 'a', label: 'Cloud' }, { id: 'b', label: 'Data' }], selectedValueIds: [] }
      : { ...d, present: false, entryId: null, cardinality: null, values: [], selectedValueIds: [] },
  ),
});

let reachable = false;
test.beforeAll(async () => {
  reachable = await fetch(VNG_URL, { signal: AbortSignal.timeout(2500) }).then((r) => r.ok, () => false);
});
test.beforeEach(() => {
  test.skip(!reachable, `No VNG dev server at ${VNG_URL} — run \`pnpm -C frontend/vng dev\``);
});

const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: resolve(process.env.SHOTS, `${name}.png`) }) : null);

async function boot(page, { path = '/admin#included', admin = {}, dataset = F.dataset } = {}) {
  const calls = [];
  await page.route('**/api/**', (r) => r.abort());
  await page.route('**/api/auth/me', (r) => json(r, { ...F.me, access: { app: 'vng', status: 'admitted', level: 'manage', gated: true, viewerSpaces: [PG] } }));
  await page.route('**/api/features', (r) => json(r, {}));
  await page.route('**/api/meta', (r) => json(r, { environment: 'test' }));
  await page.route('**/api/vng/scope', (r) => json(r, scopeOf(F)));
  await page.route('**/api/graph/generate', (r) => generateJson(r, dataset, F.dashboard));
  await page.route('**/api/vng/admin/**', (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname.replace('/api/vng/admin', '')}`;
    calls.push({ key: key + url.search, body: route.request().postDataJSON?.() ?? null });
    if (admin[key]) return admin[key](route);
    return key === 'GET /included-spaces' ? json(route, INCLUDED) : json(route, { error: 'NOT_MOCKED' }, 500);
  });
  await page.goto(`${VNG_URL}${path}`, { waitUntil: 'domcontentloaded' });
  return calls;
}
const row = (page, text) => page.getByTestId('included-row').filter({ hasText: text });

test('a Space that is gone from Alkemio can be taken out', async ({ page }) => {
  const calls = await boot(page, { admin: { 'DELETE /included-spaces/weg': (r) => json(r, { revision: 4 }) } });
  await expect(row(page, 'weg')).toContainText(/Niet gevonden|Not found/, { timeout: 20_000 });
  await expect(row(page, 'hapert')).toContainText(/Kon nu niet|Could not be read/);
  await expect(row(page, 'Nieuw initiatief')).toContainText(/Ontbreekt|Missing/);
  await shot(page, 'list');
  await row(page, 'weg').getByTestId('included-remove').click();
  await expect(page.getByTestId('remove-space-dialog')).toContainText(/bestaat niet meer|no longer exists/);
  await shot(page, 'remove');
  await page.getByTestId('remove-space-confirm').click();
  await expect(page.getByTestId('remove-space-dialog')).toHaveCount(0);
  await expect(page.getByTestId('included-row')).toHaveCount(3);
  expect(calls.map((c) => c.key)).toContain('DELETE /included-spaces/weg?spaceId=id-weg');
});

test('missing classifications are added from the suggested initiative', async ({ page }) => {
  const calls = await boot(page, {
    admin: {
      'GET /initiatives/nieuw/classifications': (r) => json(r, view([])),
      'GET /initiatives/nieuw/classification-sources': (r) =>
        json(r, { missing: ['NDS-prioriteit', 'Fase'], sources: [
          { nameId: 'signalen', displayName: 'Signalen', labels: ['NDS-prioriteit', 'Fase'] },
          { nameId: 'gdc', displayName: 'GDC', labels: ['Fase'] },
        ] }),
      'POST /initiatives/nieuw/classifications': (r) =>
        json(r, { results: [{ label: 'NDS-prioriteit', outcome: 'ADDED' }, { label: 'Fase', outcome: 'ADDED' }], classifications: view(['NDS-prioriteit', 'Fase']) }),
    },
  });
  await row(page, 'Nieuw initiatief').getByTestId('included-edit-classifications').click({ timeout: 20_000 });
  const add = page.getByTestId('classification-add');
  await expect(add.getByRole('combobox')).toHaveValue('signalen');
  await shot(page, 'add');
  await page.getByTestId('classification-add-button').click();
  await expect(add).toHaveCount(0);
  await expect(page.getByTestId('classification-phase').getByRole('combobox')).toBeEnabled();
  await shot(page, 'added');
  expect(calls.find((c) => c.key.startsWith('POST'))?.body).toEqual({ from: 'signalen' });
});

test('without the right to change the Space, a message says who can', async ({ page }) => {
  await boot(page, { admin: { 'GET /initiatives/nieuw/classifications': (r) => json(r, view([], false)) } });
  await row(page, 'Nieuw initiatief').getByTestId('included-edit-classifications').click({ timeout: 20_000 });
  await expect(page.getByTestId('classification-readonly')).toContainText(/Vraag een beheerder|Ask an admin/);
  await expect(page.getByTestId('classification-add')).toHaveCount(0);
  await shot(page, 'readonly');
});

test('the initiative page names its leads', async ({ page }) => {
  const first = F.dataset.nodes.find((n) => n.type === 'SPACE_L0' && scopeOf(F).spaceNameIds.includes(n.nameId));
  const org = F.dataset.nodes.find((n) => n.type === 'ORGANIZATION');
  const dataset = {
    ...F.dataset,
    nodes: [...F.dataset.nodes, { ...org, id: 'lead-user', type: 'USER', nameId: 'sam', displayName: 'Sam de Voorbeeld', url: 'https://alkem.io/user/sam', avatarUrl: null, isGemeente: false }],
    edges: [...F.dataset.edges, ...['lead-user', org.id].map((sourceId) => ({ ...F.dataset.edges[0], sourceId, targetId: first.id, type: 'LEAD' }))],
  };
  await boot(page, { path: '/', dataset });
  await page.waitForTimeout(3000);
  await page.evaluate((id) => window.dispatchEvent(new CustomEvent('vng:openSpace', { detail: { spaceId: id, nameId: id, id } })), first.nameId);
  const leads = page.getByTestId('initiative-leads');
  await expect(leads.getByRole('link', { name: 'Sam de Voorbeeld' })).toHaveAttribute('href', 'https://alkem.io/user/sam', { timeout: 15_000 });
  await expect(leads).toContainText(org.displayName);
  await shot(page, 'leads');
});
