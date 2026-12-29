import { defineConfig, notInEffectYet } from '@ferretry/kernel/contract';
import { type LessonsConfig, LessonsConfigSchema } from './wire.ts';

/** The schedule a daemon with no `lessons.yaml` behaves as (today's `DEFAULT_LEARNING_CONFIG`). */
export const DEFAULT_LESSONS_CONFIG: LessonsConfig = {
  enabled: true,
  agent: 'claude',
  intervalMinutes: 60,
  batchSize: 20,
  maxMinersPerRun: 2,
  maxFerretsPerRun: 40,
  minSpawnGapMinutes: 30,
  passiveDefault: true,
};

/** `lessons.yaml` as written: every setting optional, an unknown key refused. */
export const LessonsFileSchema = LessonsConfigSchema.strict().partial();
export type LessonsFile = typeof LessonsFileSchema extends { _output: infer O } ? O : never;

/** The settings a parsed `lessons.yaml` means. */
export function lessonsConfigFromFile(file: Partial<LessonsConfig> | undefined): LessonsConfig {
  return LessonsConfigSchema.parse({ ...DEFAULT_LESSONS_CONFIG, ...file });
}

const raised = (before: number, after: number, what: string): readonly string[] =>
  after > before ? [`${what} goes up from ${String(before)} to ${String(after)}`] : [];

const lowered = (before: number, after: number, what: string): readonly string[] =>
  after < before ? [`${what} goes down from ${String(before)} to ${String(after)}`] : [];

const switchedOn = (before: boolean, after: boolean, what: string): readonly string[] =>
  !before && after ? [what] : [];

/**
 * Which edits of `lessons.yaml` LOOSEN what lesson mining may spend (docs/config-files.md rule 2, today's
 * `learningLoosening`): a loosening edit is HELD for the owner and the tighter version stays in effect. Mining is real
 * ferret launches, so switching it on, raising how many miners or ferrets one run may take, or shortening its cadence
 * spends. Each entry is a plain sentence naming what widened. Switching mining off, lowering a cap, lengthening the
 * cadence, the agent or model a miner runs on and the passive default never loosen.
 */
export function lessonsLoosens(before: LessonsFile | undefined, after: LessonsFile | undefined): readonly string[] {
  const was = lessonsConfigFromFile(before);
  const now = lessonsConfigFromFile(after);
  return [
    ...switchedOn(was.enabled, now.enabled, 'lesson mining may now spend on ferrets'),
    ...raised(was.maxMinersPerRun, now.maxMinersPerRun, 'the lesson miners one run may start'),
    ...raised(was.maxFerretsPerRun, now.maxFerretsPerRun, 'the ferrets one lesson run may read'),
    ...raised(was.batchSize, now.batchSize, 'the ferrets one lesson miner reads'),
    ...lowered(was.intervalMinutes, now.intervalMinutes, 'the minutes between lesson runs'),
    ...lowered(was.minSpawnGapMinutes, now.minSpawnGapMinutes, 'the minutes between two lesson miners'),
  ];
}

/** The settings nothing reads, in the words {@link lessonsLoosens} uses, each with its key. */
const NOT_IN_EFFECT_WORDS = {
  enabled: 'whether lesson mining is on (enabled)',
  intervalMinutes: 'the minutes between lesson runs (intervalMinutes)',
  maxMinersPerRun: 'how many lesson miners one run may start (maxMinersPerRun)',
  minSpawnGapMinutes: 'the minutes between two lesson miners (minSpawnGapMinutes)',
} as const;

/**
 * `lessons.yaml` picks a schedule, the miner's agent and a default; a hand edit that loosens what mining may spend
 * ({@link lessonsLoosens}) is held for the owner.
 */
export const LESSONS_CONFIG = defineConfig({
  file: 'lessons.yaml',
  names: {
    enabled: 'Look for lessons',
    agent: 'What looks for lessons',
    intervalMinutes: 'Minutes between two looks for lessons',
    batchSize: 'Ferrets read at a time',
    maxMinersPerRun: 'Helpers one look may start',
    maxFerretsPerRun: 'Ferrets one look may read',
    minSpawnGapMinutes: 'Minutes between two helpers',
    passiveDefault: 'New ferrets are asked to write lessons down',
  },
  inForce: lessonsConfigFromFile,
  schema: LessonsFileSchema,
  axis: 'configure',
  loosens: lessonsLoosens,
  // Nothing reads these four (nothing schedules a scan, and a scan starts one miner per batch and never waits between them; docs/learning.md), so naming a
  // value that is not the default promises a limit that is not there.
  notes: written => {
    const file = (written ?? {}) as Partial<Record<keyof typeof NOT_IN_EFFECT_WORDS, unknown>>;
    return notInEffectYet(
      (['enabled', 'intervalMinutes', 'maxMinersPerRun', 'minSpawnGapMinutes'] as const)
        .filter(key => file[key] !== undefined && file[key] !== DEFAULT_LESSONS_CONFIG[key])
        .map(key => NOT_IN_EFFECT_WORDS[key]),
      'A scan starts only when somebody starts one, with mining on or off. What limits a scan today: how many ferrets one run reads (maxFerretsPerRun) and how many go into one batch (batchSize).',
    );
  },
});
