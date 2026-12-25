/**
 * A SETUP THAT IS OVER AND ONLY FINISHING: its first ferret is started, its last defaults are being set, and the person waits on
 * "Opening your ferret…". The shell may draw the setup page anew in that moment (it rebuilds every plugin's screens when what the
 * machine offers changes, and it does right after a first setup), and a new page knows nothing: it read the plan again, asked its
 * first question again or left with nothing saved and nothing said. So where the run goes and what is still open live here, outside
 * the page, per machine: the new page goes on finishing. This tab's memory only; it is forgotten when the page goes on to the ferret.
 */

/** The plugin whose last page starts the first ferret and remembers where its conversation is. */
export const PROJECTS_PLUGIN = 'projects';

interface Finishing {
  /** Where the run goes, and the ferret it started. */
  readonly href: string;
  readonly ferret: string;
  /** `performance.now()` when the wait began: a page drawn anew does not begin it again. */
  readonly since: number;
  /** What the machine has not said is saved, by step key, in words: said if the plan cannot be read again in time. */
  readonly open: ReadonlyMap<string, string>;
}

const runs = new Map<string, Finishing>();

/** A run nobody came back to (the person left the page by hand) is over after this long: the setup then opens as it always does. */
const KEPT_MS = 60_000;

export const finishingOf = (daemon: string | undefined): Finishing | undefined => {
  const run = daemon === undefined ? undefined : runs.get(daemon);
  return run === undefined || performance.now() - run.since > KEPT_MS ? undefined : run;
};
export const keepFinishing = (daemon: string, run: Finishing): void => void runs.set(daemon, run);
export const endFinishing = (daemon: string): void => void runs.delete(daemon);
