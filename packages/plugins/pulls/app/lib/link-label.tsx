/** The words of a link that was only an address: `#5301 Water the beds by a timer`, and how its CI stands as a sign of one size. */
import { useCallback, useSyncExternalStore } from 'react';
import { CI_ROW_WORDS } from '../features/list/model.ts';
import { CI_STATUS } from '../features/list/pull-row.tsx';
import { StatusIcon } from '../features/ci-run/ci-status.tsx';
import { VisibleText } from '../features/diff/visible-text.tsx';
import type { LinkNamesStore } from './link-names.ts';
import type { Thing } from './thing.ts';

/** The title is in the line of somebody's words: the rest of a long one is on the page. */
const MAX_TITLE = 60;

export function LinkLabel({
  store,
  thing,
  title,
}: {
  readonly store: LinkNamesStore;
  readonly thing: Thing;
  readonly title: string;
}) {
  const read = () => store.of(thing)?.ci;
  // Only the sign follows what happens: it keeps its size, so the line never moves. The words are those the link was drawn with.
  const watch = useCallback((listener: () => void) => store.watch(thing.project, listener), [store, thing.project]);
  const ci = useSyncExternalStore(watch, read, read);
  const status = ci === undefined ? undefined : CI_STATUS[ci];
  const cut = [...title];
  return (
    <span data-link-label={thing.kind}>
      {thing.kind === 'run' ? 'CI ' : `#${String(thing.number)} `}
      <VisibleText text={cut.length > MAX_TITLE ? `${cut.slice(0, MAX_TITLE - 1).join('')}…` : title} />
      <span
        className="ml-1 inline-flex size-3.5 items-center justify-center align-[-0.125em]"
        data-link-ci={ci}
        title={ci === undefined ? undefined : CI_ROW_WORDS[ci]}
      >
        {status !== undefined && ci !== undefined && (
          <>
            <StatusIcon size={14} status={status} />
            <span className="sr-only">, {CI_ROW_WORDS[ci]}</span>
          </>
        )}
      </span>
    </span>
  );
}
