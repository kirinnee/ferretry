import { useEveryDaemon, useScreenHref } from '@ferretry/app';
import { ArrowUpRight } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import type { MovedStore } from '../lib/moved-store.ts';

/**
 * "Moved to <machine>" on a ferret's row in the fleet list (`ferrets.list-row-mark`). The stub on this machine kept every
 * file; this mark says where the ferret went and links to it. A machine this device is not paired with is named plainly,
 * with no link: a link to nowhere is worse than none.
 */
export function MovedMark({
  store,
  ferret,
  inRow = false,
}: {
  readonly store: MovedStore;
  readonly ferret: string;
  /**
   * On a fleet-list row the mark shares one clipped line, so it is TEXT ONLY there: a link that may be clipped would stay in
   * the tab order unseen. The way there is the row's ⋯ menu ("Open on <machine>"), which is always reachable.
   */
  readonly inRow?: boolean;
}) {
  const ledger = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const machines = useEveryDaemon();
  const hrefOf = useScreenHref();
  const gone = ledger.moved[ferret];
  if (gone === undefined) return null;
  const there = machines.find(machine => machine.daemon === gone.daemonId);
  const href = hrefOf(gone.daemonId, 'conversation', 'chat', { ferret: gone.ferretId });
  const words = `Moved to ${there?.machine ?? 'another machine'}`;
  if (inRow)
    return (
      <>
        {/* An icon with the words as its accessible name, and the words apart: the list's one clipped line hides the words
            when they do not fit, and the icon (like the Browser page dot) survives. Neither is a link: the way there is the ⋯ menu. */}
        <span
          aria-label={`${words}. Open it from the ⋯ menu.`}
          className="inline-flex shrink-0 items-center text-muted"
          data-moved-to=""
          role="img"
          title={`${words}. Open it from the ⋯ menu.`}
        >
          <ArrowUpRight aria-hidden="true" size={13} />
        </span>
        <span aria-hidden="true" className="text-meta text-muted" data-moved-to-text="">
          {words}
        </span>
      </>
    );
  return href === undefined ? (
    <span className="text-meta text-muted" data-moved-to="">
      {words}
    </span>
  ) : (
    <a className="inline-flex items-center gap-1 text-meta text-muted underline" data-moved-to="" href={href}>
      {words}
      <span>· Open there</span>
      <ArrowUpRight aria-hidden="true" size={12} />
    </a>
  );
}
