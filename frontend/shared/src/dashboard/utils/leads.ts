import type { GraphDataset } from '@server/types/graph.js';
import type { CommunityLead } from '@server/types/api.js';

/**
 * Who leads an initiative: every person and organisation holding the LEAD role on the Space
 * itself (not on its subspaces), as far as the loaded dataset shows them — people first,
 * each group by name.
 */
export function leadsOf(dataset: GraphDataset | null, spaceNodeId: string | null | undefined): CommunityLead[] {
  if (!dataset || !spaceNodeId) return [];
  const ids = new Set<string>();
  for (const e of dataset.edges) if (e.type === 'LEAD' && e.targetId === spaceNodeId) ids.add(e.sourceId);
  return dataset.nodes
    .filter((n) => ids.has(n.id) && (n.type === 'USER' || n.type === 'ORGANIZATION') && !!n.displayName)
    .map(
      (n): CommunityLead => ({
        id: n.id,
        kind: n.type === 'USER' ? 'user' : 'organization',
        displayName: n.displayName,
        url: n.url ?? null,
        avatarUrl: n.avatarUrl ?? null,
      }),
    )
    .sort((a, b) => (a.kind === b.kind ? a.displayName.localeCompare(b.displayName, 'nl') : a.kind === 'user' ? -1 : 1));
}
