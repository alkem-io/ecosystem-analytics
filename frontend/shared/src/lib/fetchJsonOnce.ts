/**
 * A static JSON file (map outlines), fetched ONCE per page and shared by every caller.
 *
 * The maps are mounted and unmounted as the viewer moves between views, and several of
 * them read the same outline; without this each mount asked the network again. A failed
 * fetch is not kept, so the next caller tries afresh. The parsed value is shared — treat
 * it as read-only.
 */
const hits = new Map<string, Promise<unknown>>();

export function fetchJsonOnce<T = unknown>(url: string): Promise<T> {
  let hit = hits.get(url);
  if (!hit) {
    hit = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      return res.json() as Promise<unknown>;
    });
    hits.set(url, hit);
    hit.catch(() => hits.delete(url));
  }
  return hit as Promise<T>;
}
