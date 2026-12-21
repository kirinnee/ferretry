import { Badge, useNow } from '@ferretry/app/ui';
import { GitBranch } from 'lucide-react';
import type { ProjectInfo } from '../../../contract/index.ts';
import { headerFacts } from './header-model.ts';

/**
 * WHAT A PROJECT IS, IN ONE LINE UNDER ITS NAME (Projects design, "Project page"): the account it pushes as (a wrong
 * one shows at a glance), the repositories, and how recently anything happened. Facts only; nothing here acts.
 */
export function HeaderFacts({ project, nowMs }: { readonly project: ProjectInfo; readonly nowMs?: number }) {
  const now = useNow(nowMs);
  const facts = headerFacts(project, now);
  return (
    <ul className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-sm gap-y-xs p-0" data-project-facts="">
      {facts.accounts.length === 0 ? (
        <li>
          <Badge tone="pend" data-project-header-account="none">
            No account linked
          </Badge>
        </li>
      ) : (
        facts.accounts.map(handle => (
          <li key={handle}>
            <Badge tone="accent" data-project-header-account={handle}>
              {handle}
            </Badge>
          </li>
        ))
      )}
      <li className="flex min-w-0 items-center gap-xs text-meta text-muted" data-project-header-repos="">
        <GitBranch size={14} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{facts.repos}</span>
      </li>
      <li className="text-meta text-muted" data-project-age="">
        {facts.age}
      </li>
    </ul>
  );
}
