/**
 * NOBODY KNOWS WHETHER WHAT THE PERSON SENT ARRIVED: one line under the top bar, on whatever page they are, until they close it.
 *
 * The request is over the moment that is known, so its card leaves every place it is drawn in (the window, an item, a chat) and can say
 * nothing any more. The card therefore tells it here, and Vault's own background view draws it ({@link UnsureLines}). It is kept in this
 * page only, and holds words and nothing else: never a value, a field or an address.
 */
import { useSyncExternalStore } from 'react';

interface UnsureLine {
  readonly daemon: string;
  /** The request it is about: said once, however often its answer comes back. */
  readonly request: string;
  readonly words: string;
}

let lines: readonly UnsureLine[] = [];
const listeners = new Set<() => void>();

function keep(next: readonly UnsureLine[]): void {
  lines = next;
  for (const listener of [...listeners]) listener();
}

/** Says of a request of `daemon` that nobody knows whether its value arrived. */
export function sayUnsure(line: UnsureLine): void {
  if (lines.some(each => each.daemon === line.daemon && each.request === line.request)) return;
  keep([...lines, line]);
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The lines of one machine, the oldest first, each with its own Close. */
export function UnsureLines({ daemon }: { readonly daemon: string }) {
  const all = useSyncExternalStore(
    subscribe,
    () => lines,
    () => lines,
  );
  return all
    .filter(line => line.daemon === daemon)
    .map(line => (
      <div
        className="fy-shell-line flex flex-wrap items-center gap-x-3 gap-y-1"
        data-input-unsure={line.request}
        key={line.request}
        role="alert"
      >
        <p className="m-0 min-w-0 flex-1 text-ui leading-base text-fg">{line.words}</p>
        <button
          className="kt-btn shrink-0"
          data-input-unsure-close=""
          onClick={() => keep(lines.filter(each => each !== line))}
          type="button"
        >
          Close
        </button>
      </div>
    ));
}
