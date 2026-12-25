import type { TabRest } from '@ferretry/app';

/** The page's rest rule by hand: `rest()` is "hidden for long enough", and whatever is kept wins over it, as on the page. */
export const handTab = (): TabRest & {
  readonly rest: () => void;
  readonly show: () => void;
  readonly kept: () => number;
} => {
  const listeners = new Set<() => void>();
  let hidden = false;
  let kept = 0;
  let resting = false;
  const look = (): void => {
    const next = hidden && kept === 0;
    if (next === resting) return;
    resting = next;
    for (const listener of [...listeners]) listener();
  };
  const see = (next: boolean) => (): void => {
    hidden = next;
    look();
  };
  return {
    resting: () => resting,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    keep: () => {
      kept += 1;
      look();
      return () => {
        kept -= 1;
        look();
      };
    },
    rest: see(true),
    show: see(false),
    kept: () => kept,
  };
};
