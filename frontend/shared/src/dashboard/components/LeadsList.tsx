import { cn, proxyImageUrl, SafeImage } from '@ea/shared';
import type { CommunityLead } from '@server/types/api.js';

/** Leads of a Space: face (round) or logo (square) and name, linked to their Alkemio profile. */
export function LeadsList({ leads }: { leads: CommunityLead[] }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2.5">
      {leads.map((l) => {
        const body = (
          <>
            <SafeImage
              src={l.avatarUrl ? proxyImageUrl(l.avatarUrl) : null}
              alt=""
              entityUrl={l.url}
              entityName={l.displayName}
              entityType={l.kind === 'user' ? 'USER' : 'ORGANIZATION'}
              className={cn('h-9 w-9 shrink-0 border border-border bg-card object-cover', l.kind === 'user' ? 'rounded-full' : 'rounded-[7px]')}
              fallback={
                <span className={cn('grid h-9 w-9 shrink-0 place-items-center bg-[#e7edf7] text-[13px] font-semibold text-[#2c4f8a]', l.kind === 'user' ? 'rounded-full' : 'rounded-[7px]')}>
                  {l.displayName[0]?.toUpperCase()}
                </span>
              }
            />
            <span className="min-w-0 truncate text-[13.5px] font-semibold text-foreground">{l.displayName}</span>
          </>
        );
        return (
          <li key={l.id} className="min-w-0">
            {l.url ? (
              <a href={l.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 items-center gap-2.5 rounded-md hover:underline">
                {body}
              </a>
            ) : (
              <span className="flex min-w-0 items-center gap-2.5">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
