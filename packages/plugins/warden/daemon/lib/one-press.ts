/**
 * The one-press save: the Warden form's settings AND the "allowed for automatic moves" mark of the logins it names, written
 * as ONE act the caller confirms with ONE passkey (the route opens that act; this file only orders and records the writes).
 *
 * Order: marks taken away first (tightening, applies at once), then `warden.yaml`, then marks given (the loosening). A plan
 * file lists every file before the first write and each one's status after it, so a daemon that ends part-way can say which
 * files are in effect, which may be, and which never started. Each file keeps its own rule: a login's mark still lives in the
 * login's own file, and a write the kernel holds for the owner is reported as `held`, never as done.
 *
 * Names only. A login is named by its id; nothing it holds is read.
 */
import {
  onePressSentence,
  type OnePressPlanFile,
  type OnePressReport,
  type OnePressStep,
  type WardenAutoMoveLogins,
} from '../../contract/one-press.ts';

/** A refusal the route answers as a plain sentence; nothing was written when `written` is empty. */
export class OnePressRefused extends Error {
  constructor(
    readonly code: 'login_unknown' | 'settings_refused' | 'login_change_refused' | 'one_press_unfinished',
    message: string,
    readonly report?: OnePressReport,
  ) {
    super(message);
    this.name = 'OnePressRefused';
  }
}

/**
 * A write that is KNOWN not to have landed (refused, or the file moved before the write): its file reads "not saved". Any other
 * throw says nothing about whether the file was written, so it reads "may be in effect" until the live state is looked at again.
 */
export class NotWritten extends Error {
  readonly notWritten = true as const;
  constructor(message: string) {
    super(message);
    this.name = 'NotWritten';
  }
}

/** What the live state says of one file after its write threw. */
export type OnePressSighting = 'in-effect' | 'not-in-effect' | 'unknown';

/** The plan of the last save, kept between daemon runs. */
export interface OnePressPlanStore {
  read(): Promise<OnePressPlanFile | undefined>;
  write(plan: OnePressPlanFile): Promise<void>;
}

/** What the save needs of the rest of the daemon. */
export interface OnePressDeps {
  /** Every login on this machine by id, with whether its mark is in effect now. */
  readonly marks: () => Promise<ReadonlyMap<string, boolean>>;
  /** Stage one login's mark change and apply exactly that change. `held`: written, but waits for the owner. */
  readonly setMark: (id: string, allowed: boolean) => Promise<{ readonly held: readonly string[] }>;
  /** The settings write (`warden.yaml`): the sentences of what the kernel held, none when it is in effect. */
  readonly saveSettings: () => Promise<{ readonly held: readonly string[] }>;
  /** After a write threw: is the file's change in effect, looking at the live state (never at what the write said). */
  readonly sight: (step: OnePressStep) => Promise<OnePressSighting>;
  readonly plans: OnePressPlanStore;
  readonly now: () => string;
}

/** The marks this save would really change, after the ones already in the wanted state are dropped. */
export interface OnePressEffect {
  readonly stop: readonly string[];
  readonly allow: readonly string[];
}

/** Whether the report says a file may or may not have landed. */
export const reportOf = (plan: OnePressPlanFile): OnePressReport => {
  const landed = plan.steps.some(step => step.status === 'done' || step.status === 'held');
  return {
    startedAt: plan.startedAt,
    files: plan.steps,
    // Not finished: a file whose write left no word (`running`), or some files landed and others never did. A save of which
    // NOTHING landed was answered to the person when it failed and leaves nothing half done.
    unfinished:
      plan.steps.some(step => step.status === 'running') ||
      (landed && plan.steps.some(step => step.status === 'waiting' || step.status === 'failed')),
  };
};

/**
 * The plan of the last save read against what is live NOW: a mark whose write left no word (`running`) is in effect when the
 * file says so and not when it does not; the settings file cannot be compared and stays `running`.
 */
export async function resolveAgainst(
  plan: OnePressPlanFile,
  sight: (step: OnePressStep) => Promise<OnePressSighting>,
): Promise<OnePressPlanFile> {
  const steps = await Promise.all(
    plan.steps.map(async (step): Promise<OnePressStep> => {
      if (step.status !== 'running') return step;
      const seen = await sight(step).catch((): OnePressSighting => 'unknown');
      if (seen === 'in-effect') return { ...step, status: 'done' };
      return seen === 'not-in-effect' ? { ...step, status: 'failed' } : step;
    }),
  );
  return { ...plan, steps };
}

const fileOf = (id: string): string => `logins/${id}.yaml`;

/** Which marks a save changes. An unknown login refuses the whole save before anything is written. */
export async function effectOf(
  deps: Pick<OnePressDeps, 'marks'>,
  marks: WardenAutoMoveLogins,
): Promise<OnePressEffect> {
  const known = await deps.marks();
  for (const id of [...marks.allow, ...marks.stop])
    if (!known.has(id))
      throw new OnePressRefused('login_unknown', `there is no login called "${id}" on this machine; nothing was saved`);
  return {
    stop: marks.stop.filter(id => known.get(id) === true),
    allow: marks.allow.filter(id => known.get(id) !== true),
  };
}

/** Run the save. `hasSettings`: the save also writes `warden.yaml`. Returns the report of every file. */
export async function onePressSave(
  deps: OnePressDeps,
  effect: OnePressEffect,
  hasSettings: boolean,
): Promise<{ readonly report: OnePressReport; readonly held: readonly string[] }> {
  const steps: OnePressStep[] = [
    ...effect.stop.map(
      (id): OnePressStep => ({ file: fileOf(id), kind: 'mark', id, allowed: false, status: 'waiting' }),
    ),
    ...(hasSettings ? [{ file: 'warden.yaml', kind: 'settings', status: 'waiting' } satisfies OnePressStep] : []),
    ...effect.allow.map(
      (id): OnePressStep => ({ file: fileOf(id), kind: 'mark', id, allowed: true, status: 'waiting' }),
    ),
  ];
  const plan: { -readonly [K in keyof OnePressPlanFile]: OnePressPlanFile[K] } = {
    format: 1,
    startedAt: deps.now(),
    steps,
  };
  const persist = async (): Promise<void> => await deps.plans.write({ ...plan, steps: [...plan.steps] });
  const set = async (index: number, status: OnePressStep['status']): Promise<void> => {
    plan.steps = plan.steps.map((step, at) => (at === index ? { ...step, status } : step));
    await persist();
  };
  const held: string[] = [];
  await persist();
  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index] as OnePressStep;
    // Written BEFORE the write: a daemon that ends in it leaves `running`, which the report calls "may be in effect".
    await set(index, 'running');
    try {
      const outcome =
        step.kind === 'settings'
          ? await deps.saveSettings()
          : await deps.setMark(step.id as string, step.allowed === true);
      held.push(...outcome.held);
      await set(index, outcome.held.length > 0 ? 'held' : 'done');
    } catch (error) {
      // A write that threw may still have landed: only a refusal that says nothing was written reads "not saved"; the rest is
      // looked up in the live state, and when even that cannot be read the file stays "may be in effect".
      const seen: OnePressSighting =
        error instanceof NotWritten ? 'not-in-effect' : await deps.sight(step).catch((): OnePressSighting => 'unknown');
      const status = seen === 'in-effect' ? 'done' : seen === 'not-in-effect' ? 'failed' : 'running';
      await set(index, status).catch(() => undefined);
      const report = reportOf({ ...plan, steps: [...plan.steps] });
      const sentence = error instanceof Error ? error.message : 'the file was refused';
      const verdict =
        status === 'failed'
          ? 'was not saved'
          : status === 'done'
            ? 'was saved, but the write ended with an error'
            : 'may be in effect: the write ended with an error and the file could not be read again';
      throw new OnePressRefused(
        step.kind === 'settings' ? 'settings_refused' : 'login_change_refused',
        `${step.file} ${verdict}: ${sentence}. ${describe(report)}`,
        report,
      );
    }
  }
  return { report: reportOf({ ...plan, steps: [...plan.steps] }), held };
}

/** One plain sentence of where a save stands (the contract's, so the page says it in the same words). */
export const describe = onePressSentence;
