import { rememberOwn } from '@ferretry/std/testing/own-property';
import { type CheckRun, runCheck } from '../../host/check-run.ts';

/**
 * `fyd --check` inside a test process. The check is written for a process of its own: it leaves timers behind that end that process, seconds
 * after its answer, and copies `setTimeout` and `process.exit` in its first lines, before it waits for anything. So both are stood in for only
 * until `runCheck` has handed back its promise, and every timer it armed is taken away with the answer: none goes off in another file's test, and
 * the real `process.exit` is never in its hands.
 */
export async function heldCheck(run: CheckRun): Promise<{
  /** How long each timer waits that the check would have left behind or used, in milliseconds. */
  readonly armed: readonly number[];
  /** The codes it asked to end the process with while it ran. */
  readonly exits: readonly number[];
}> {
  const timers: ReturnType<typeof setTimeout>[] = [];
  const armed: number[] = [];
  const exits: number[] = [];
  const realArm = globalThis.setTimeout;
  const putArmBack = rememberOwn(globalThis, 'setTimeout');
  const putExitBack = rememberOwn(process, 'exit');
  const putWriteBack = rememberOwn(process.stdout, 'write');
  try {
    let answer: Promise<number>;
    try {
      globalThis.setTimeout = ((fn: () => void, ms?: number) => {
        const timer = realArm(fn, ms);
        timers.push(timer);
        armed.push(ms ?? 0);
        return timer;
      }) as typeof globalThis.setTimeout;
      process.exit = ((code?: number) => void exits.push(code ?? 0)) as typeof process.exit;
      process.stdout.write = (() => true) as typeof process.stdout.write;
      answer = runCheck(run);
    } finally {
      putArmBack();
      putExitBack();
    }
    await answer;
  } finally {
    putWriteBack();
    for (const timer of timers) clearTimeout(timer);
  }
  return { armed, exits };
}
