/**
 * "BRING BACK <NAME>'S BOARD" (Projects design, "Re-added"): the folder or repository being added is one a deleted project had.
 * Two choices, the useful one first: bring its board back (the old id, so the board and the name return; its settings were deleted with
 * it and the GitHub account is picked again) or start fresh (a new project; the old one stays gone). Nothing was made yet: the daemon asked before it wrote.
 */
import { Button } from '@ferretry/app/ui';
import { History } from 'lucide-react';
import type { RestoreChoice, TombstoneRef } from '../../../contract/index.ts';

export interface BringBackOfferProps {
  readonly deleted: TombstoneRef;
  readonly busy?: boolean;
  readonly onChoose: (choice: RestoreChoice) => void;
}

export function BringBackOffer({ deleted, busy = false, onChoose }: BringBackOfferProps) {
  return (
    <div className="grid gap-xs" role="alert" data-bring-back={deleted.id}>
      <p className="m-0 flex items-start gap-xs text-meta leading-base text-fg">
        <History className="mt-0.5 shrink-0 text-muted" size={14} aria-hidden="true" />
        <span>
          This is where <strong>{deleted.name}</strong> was before it was deleted. Bring its board back, or start a new
          project. Only the board and its name come back; you pick the account again.
        </span>
      </p>
      <div className="flex flex-wrap items-center gap-sm">
        <Button
          variant="primary"
          className="min-h-control"
          disabled={busy}
          onClick={() => onChoose(deleted.id)}
          data-bring-back-yes=""
        >
          Bring back {deleted.name}’s board
        </Button>
        <Button
          variant="outline"
          className="min-h-control"
          disabled={busy}
          onClick={() => onChoose('fresh')}
          data-bring-back-fresh=""
        >
          Start fresh
        </Button>
      </div>
    </div>
  );
}
