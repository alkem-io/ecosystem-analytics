import type {
  AddClassificationsResult,
  AdminAccessView,
  AuditLogView,
  ClassificationChangeResult,
  ClassificationSourcesView,
  GdSourceSummaryView,
  IncludedSpaceProblem,
  IncludedSpacesView,
  InitiativeClassificationsView,
  RegistrationInput,
  RegistrationPreflight,
  RegistrationResult,
  SpaceCandidate,
} from '@server/types/admin.js';
import { redirectToLogin } from '../services/auth.js';
import { API_BASE, NetworkError } from '../services/api.js';
import { throwIfAccessDenied } from '../access/access-signal.js';

/**
 * Typed client for `/api/vng/admin/*` (feature 027, contracts/api-admin.md). Unlike the
 * plain `api` helper it keeps the status and body of a refusal (409, 422, 404), because
 * the admin screens act on them. A 401 goes to sign-in and a 403 ACCESS_DENIED raises the
 * shared access signal, exactly as every other request does.
 */
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: { error?: string; [k: string]: unknown },
  ) {
    super(body?.error ?? `HTTP ${status}`);
    this.name = 'AdminApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string>) },
    });
  } catch (cause) {
    throw new NetworkError(cause);
  }
  if (res.status === 401) {
    redirectToLogin(window.location.origin + window.location.pathname + window.location.search);
    throw new Error('Session expired');
  }
  await throwIfAccessDenied(res);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AdminApiError(res.status, body);
  return body as T;
}

const BASE = '/api/vng/admin';
const get = <T>(path: string) => request<T>(`${BASE}${path}`);
const put = <T>(path: string, body: unknown) =>
  request<T>(`${BASE}${path}`, { method: 'PUT', body: JSON.stringify(body) });

export const adminApi = {
  access: () => get<AdminAccessView>('/access'),
  includedSpaces: () => get<IncludedSpacesView>('/included-spaces'),
  saveAccess: (body: { baseRevision: number; viewers: string[]; admins: string[] }) =>
    put<AdminAccessView>('/access', body),
  /** The one audit log of every edit, newest first; `before` is the previous page's `next`. */
  history: (before?: string, limit = 20) =>
    get<AuditLogView>(`/history?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  saveIncludedSpaces: (body: {
    baseRevision: number;
    spaceNameIds: string[];
    confirmEmpty?: boolean;
    /** Which of them stay in the monitor but are hidden from viewers; omitted keeps them. */
    hiddenNameIds?: string[];
  }) =>
    put<IncludedSpacesView>('/included-spaces', body),
  /** One Space out of the monitor — also one that no longer exists on Alkemio. */
  removeIncludedSpace: (nameId: string, spaceId: string | null) =>
    request<{ revision: number }>(
      `${BASE}/included-spaces/${encodeURIComponent(nameId)}${spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : ''}`,
      { method: 'DELETE' },
    ),
  searchSpaces: (q: string) =>
    get<{ results: SpaceCandidate[] }>(`/space-search?q=${encodeURIComponent(q)}`),
  resolveSpace: (ref: string) =>
    get<{ space: SpaceCandidate }>(`/space-resolve?ref=${encodeURIComponent(ref)}`),
  classifications: (nameId: string) =>
    get<InitiativeClassificationsView>(`/initiatives/${encodeURIComponent(nameId)}/classifications`),
  saveClassifications: (
    nameId: string,
    changes: Array<{ entryId: string; expectedSelectedValueIds: string[]; selectedValueIds: string[] }>,
  ) =>
    put<{ results: ClassificationChangeResult[]; classifications: InitiativeClassificationsView }>(
      `/initiatives/${encodeURIComponent(nameId)}/classifications`,
      { changes },
    ),
  /** Initiatives that have the classifications this one lacks, the suggestion first. */
  classificationSources: (nameId: string) =>
    get<ClassificationSourcesView>(`/initiatives/${encodeURIComponent(nameId)}/classification-sources`),
  addClassifications: (nameId: string, from: string) =>
    request<AddClassificationsResult>(`${BASE}/initiatives/${encodeURIComponent(nameId)}/classifications`, {
      method: 'POST',
      body: JSON.stringify({ from }),
    }),
  gdSource: () => get<GdSourceSummaryView>('/gd-source'),
  /** "Register an initiative": the checks first, then the creation on Alkemio. */
  registration: () => get<RegistrationPreflight>('/registration'),
  register: (body: RegistrationInput) =>
    request<RegistrationResult>(`${BASE}/registration`, { method: 'POST', body: JSON.stringify(body) }),
};

export type { IncludedSpaceProblem };
