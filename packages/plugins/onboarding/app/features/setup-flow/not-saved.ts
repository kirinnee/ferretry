/**
 * WHAT THE SETUP LEFT WITHOUT AN ANSWER, for the page the person is on now. The first setup goes to the ferret after at most
 * `OPENING_WAIT_MS`, whatever the machine has not said yet (setup-flow.tsx), so the setup page is gone when there is something to
 * say; the steps opener (mounted at the frame root) says it in one line. This page's memory only: a reload starts with none, and
 * Settings › Setup then says from the machine's own record which steps have no answer.
 *
 * A step is taken off again the moment the machine does say it is saved (`nowSaved`), so the line never says "not saved" of a thing
 * that is.
 */

/** One machine's unsaved steps: the step key to its name in words. */
type Steps = ReadonlyMap<string, string>;
type All = ReadonlyMap<string, Steps>;

let all: All = new Map();
const listeners = new Set<() => void>();

const put = (daemon: string, steps: Steps): void => {
  const next = new Map(all);
  if (steps.size === 0) next.delete(daemon);
  else next.set(daemon, steps);
  all = next;
  for (const listener of [...listeners]) listener();
};

/** For `useSyncExternalStore`: the same object until something changes. */
export const readNotSaved = (): All => all;
export const subscribeNotSaved = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The setup of `daemon` was left with these steps not saved; it replaces what was said before. */
export const leaveNotSaved = (daemon: string, steps: Steps): void => {
  if (steps.size > 0 || all.has(daemon)) put(daemon, steps);
};

/** The machine said this step is saved after all. */
export const nowSaved = (daemon: string, key: string): void => {
  const steps = all.get(daemon);
  if (steps?.has(key) !== true) return;
  put(daemon, new Map([...steps].filter(([known]) => known !== key)));
};
