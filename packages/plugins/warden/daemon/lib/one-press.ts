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
import type { OnePressPlanFile, OnePressReport, OnePressStep, WardenAutoMoveLogins } from '../../contract/one-press.ts';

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
  readonly plans: OnePressPlanStore;
  readonly now: () => string;
}

/** The marks this save would really change, after the ones already in the wanted state are dropped. */
export interface OnePressEffect {
  readonly stop: readonly string[];
  readonly allow: readonly string[];
}

/** Whether the report says a file may or may not have landed. */
export const reportOf = (plan: OnePressPlanFile): OnePressReport => ({
  startedAt: plan.startedAt,
  files: plan.steps,
  unfinished: plan.steps.some(
    step => step.status === 'running' || step.status === 'waiting' || step.status === 'failed',
  ),
});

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
      await set(index, 'failed').catch(() => undefined);
      const report = reportOf({ ...plan, steps: [...plan.steps] });
      const sentence = error instanceof Error ? error.message : 'the file was refused';
      throw new OnePressRefused(
        step.kind === 'settings' ? 'settings_refused' : 'login_change_refused',
        `${step.file} was not saved: ${sentence}. ${describe(report)}`,
        report,
      );
    }
  }
  return { report: reportOf({ ...plan, steps: [...plan.steps] }), held };
}

/** One plain sentence of where a save stands: what is in effect, what may be, what never started. */
export function describe(report: OnePressReport): string {
  const of = (...statuses: OnePressStep['status'][]): string[] =>
    report.files.filter(step => statuses.includes(step.status)).map(step => step.file);
  const parts = [
    of('done').length > 0 ? `In effect: ${of('done').join(', ')}.` : '',
    of('held').length > 0 ? `Waiting for your OK: ${of('held').join(', ')}.` : '',
    of('running').length > 0 ? `May be in effect: ${of('running').join(', ')}.` : '',
    of('waiting', 'failed').length > 0 ? `Not saved: ${of('waiting', 'failed').join(', ')}.` : '',
  ].filter(part => part !== '');
  return parts.join(' ');
}
