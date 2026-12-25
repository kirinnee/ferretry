/**
 * Loop limits that a file may name and nothing acts on yet. A loop asks only the start gate (rounds/ports.ts `RoundLimits`), so every
 * number here is saved and used by nobody: it promises a limit that is not there. The lists are PLAIN DATA, one line per key, money first,
 * so the work that makes a limit real takes exactly its own line out (`docs/config-files.md`, the file's warning).
 */
import { notInEffectYet } from '@ferretry/kernel/contract';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from './limits.ts';

/** One saved key nothing reads: where it sits in the file, and what a person believes it does, in the page's words. */
export interface DeadKey {
  readonly path: readonly string[];
  readonly words: string;
}

/** `config/loops.yaml`. Money first. */
export const MACHINE_DEAD_KEYS: readonly DeadKey[] = [
  { path: ['usdPerDay'], words: 'the most money all loops may spend in a day (usdPerDay)' },
  { path: ['runsPerDay'], words: 'how many loop runs may start in a day (runsPerDay)' },
  { path: ['startsPerMinute'], words: 'how many ferrets loops may start in a minute (startsPerMinute)' },
  { path: ['queueMax'], words: 'how many runs one loop may keep waiting (queueMax)' },
  { path: ['concurrentRuns'], words: 'how many runs may be alive at once on the machine (concurrentRuns)' },
];

/** `config/loop-projects/<id>.yaml`. Money first. */
export const PROJECT_DEAD_KEYS: readonly DeadKey[] = [
  { path: ['run', 'usd'], words: 'the most one run may spend (run.usd)' },
  { path: ['perLoop', 'usdPerDay'], words: 'the most one loop may spend in a day (perLoop.usdPerDay)' },
  { path: ['usdPerDay'], words: 'the most the whole project may spend in a day (usdPerDay)' },
  { path: ['perLoop', 'runsPerDay'], words: 'how many runs one loop may start in a day (perLoop.runsPerDay)' },
  { path: ['runsPerDay'], words: 'how many runs the whole project may start in a day (runsPerDay)' },
  { path: ['perLoop', 'maxRuns'], words: 'how many rounds one trigger may get (perLoop.maxRuns)' },
  { path: ['perLoop', 'concurrent'], words: 'how many runs of one loop may be alive at once (perLoop.concurrent)' },
  {
    path: ['run', 'minutes'],
    words: 'how long one run may take (run.minutes; how long each seat may take is build.minutes)',
  },
  { path: ['haltAfter'], words: 'how many failures of one kind in a row halt a loop (haltAfter)' },
  { path: ['selfHalt'], words: 'how many loops halting within an hour pause the project (selfHalt)' },
  { path: ['concurrentRuns'], words: 'how many runs of the project may be alive at once (concurrentRuns)' },
];

const valueAt = (value: unknown, path: readonly string[]): unknown =>
  path.reduce<unknown>(
    (at, key) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined),
    value,
  );

/** The words of every listed key the file NAMES with a value that is not the default (a default is nothing to warn about). */
const standingAway = (dead: readonly DeadKey[], written: unknown, defaults: unknown): readonly string[] =>
  dead
    .filter(({ path }) => {
      const named = valueAt(written, path);
      return named !== undefined && named !== valueAt(defaults, path);
    })
    .map(({ words }) => words);

export const machineCeilingNotes = (written: unknown) =>
  notInEffectYet(standingAway(MACHINE_DEAD_KEYS, written, DEFAULT_MACHINE_LOOP_CEILING));

export const projectSettingsNotes = (written: unknown) =>
  notInEffectYet(standingAway(PROJECT_DEAD_KEYS, written, DEFAULT_PROJECT_LOOP_SETTINGS));

/**
 * `config/loops/<slug>.yaml`: a loop file moves its ROW between off and on (and a person pauses or halts it), and that is all.
 * Nothing starts a run from a loop file, so a loop that says "on" runs nothing, and its trigger, time zone, budget, stop rule
 * and report are read by nobody. One warning, for a file that says `enabled: true`.
 */
export const loopFileNotes = (written: unknown) =>
  (written as { readonly enabled?: unknown } | undefined)?.enabled === true
    ? notInEffectYet(
        [
          'a loop that is on starting its runs (a loop file only shows as on; nothing starts a run from it)',
          'its trigger (on), time zone (tz), budget, stop rule and report',
        ],
        'What a loop file does today: its row shows on or off, and a person can pause or halt it.',
      )
    : [];
