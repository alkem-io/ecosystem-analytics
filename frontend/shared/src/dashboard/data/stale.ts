/**
 * "What the dashboard holds is out of date": dispatched after a manager changed an
 * initiative's classifications in `/admin`. The dashboard stays mounted underneath, so
 * without this it would keep showing the dataset it loaded before the change.
 */
const STALE_EVENT = 'ea:dashboard-data-stale';

export function markDashboardDataStale(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(STALE_EVENT));
}

export function onDashboardDataStale(listener: () => void): () => void {
  window.addEventListener(STALE_EVENT, listener);
  return () => window.removeEventListener(STALE_EVENT, listener);
}
