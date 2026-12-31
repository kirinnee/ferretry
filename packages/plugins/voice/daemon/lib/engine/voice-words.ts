/**
 * WHICH VOICE RUNS, in the words a person reads: "Fast voice", or "Slow voice, because ..." with the one plain reason.
 * One line for hearing and one for the reply voice, said the same way: no engine, library or file name, no path, no
 * error text. Those wait beside the line as `detail` (behind the (i)) and in the log. Shared by the speech engine and
 * the reply voice, which tell the same story.
 */

/** What the person is told when the fast engine runs (whichever fast engine it is). */
export const FAST_VOICE = 'Fast voice.';

/** What is known about why the slow engine is the one that runs. */
interface SlowFacts {
  /** The fast engine was tried here and is not what runs: it would not start, or it stopped too often in a row. */
  readonly gaveUp: 'start' | 'stopped' | 'install' | undefined;
  /** The fast engine can be fetched now (a button offers it). */
  readonly installable: boolean;
  /** This kind of machine has no fast engine at all. */
  readonly nothingHere: boolean;
}

/** `Slow voice, because ...`: the one plain reason the fast voice is not running. */
export function slowVoice({ gaveUp, installable, nothingHere }: SlowFacts): string {
  const because =
    gaveUp === 'stopped'
      ? 'the fast voice would not keep running.'
      : gaveUp === 'start'
        ? 'the fast voice would not start on this machine.'
        : gaveUp === 'install'
          ? 'the fast voice could not be installed.'
          : installable
            ? 'the fast voice is not installed yet.'
            : nothingHere
              ? 'there is no fast voice for this kind of machine.'
              : 'the fast voice is not available on this machine.';
  return `Slow voice, because ${because}`;
}
