import { expect } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from './real-daemon.ts';

/** The steps of a wish that a ferret calls tiny, shared by the file of what is held to a plan and the one of what starts at once: each boots a daemon. */

interface Shown {
  readonly task: {
    readonly id: string;
    readonly work?: { readonly stage: string; readonly topic?: { readonly id: string } };
  };
}

export const TINY = ['--kind', 'make', '--size', 'tiny', '--risk', 'low'];

/** The words read here are those of a machine with Loops on, which its owner turned on. */
export const bootWithLoops = async (): Promise<RealDaemon> =>
  await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {}, { workOn: 'work: on\nplugins:\n  rounds: on\n' });

export const steps = (daemon: RealDaemon) => {
  const ran = async (who: string, ...args: string[]) => {
    const done = await daemon.fy(who, args);
    expect(done.code, done.err).toBe(0);
    return done;
  };
  const workOf = async (id: string) => ((await ran('owner', 'task', 'show', id, '--json')).json as Shown).task.work;
  const stageOf = async (id: string) => (await workOf(id))?.stage;

  /** The owner's own ask, held by `f1`. */
  const wish = async (title: string, ask: string): Promise<string> => {
    const flags = ['--kind', 'feature', '--ask', ask, '--ask-source', 'the owner', '--assignee', 'f1', '--json'];
    return ((await ran('owner', 'task', 'new', title, ...flags)).json as Shown).task.id;
  };
  return { ran, workOf, stageOf, wish };
};
