import type { FerretId, StatePort } from '@ferretry/kernel/contract';
import { CODEX_LAUNCH_SETTINGS, type CodexLaunchSettingsRecord } from '../../contract/index.ts';
import type { HarnessContext } from './parts/context.ts';

/** Where in the conversation file a launch begins (`CodexLaunchSettingsRecord['rollout']`). */
export type CodexLaunchRollout = NonNullable<CodexLaunchSettingsRecord['rollout']>;

/**
 * Where in the conversation file this launch begins: a fresh start has no file yet (everything it writes is after position
 * 0, but only when the baseline saw every rollout already there: one it missed could later be taken for this launch's, and
 * its calls would all sit after position 0); a resume appends to the conversation it names, from the length that file has
 * now. A file that cannot be measured is no position at all, and the record then proves no pane call.
 */
export async function rolloutPosition(
  rollouts: Pick<HarnessContext['rollouts'], 'committedLength'>,
  ferret: FerretId,
  native: string | undefined,
  baselineComplete: boolean,
): Promise<CodexLaunchRollout | undefined> {
  if (native === undefined) return baselineComplete ? { position: 0 } : undefined;
  const length = await rollouts.committedLength(ferret, native);
  return length === undefined ? undefined : { conversation: native, position: length };
}

/** Whether this launch's record is now the one on disk. */
export async function commitLaunchRecord(
  state: Pick<StatePort, 'write' | 'remove'>,
  record: CodexLaunchSettingsRecord,
  ferret: FerretId,
): Promise<boolean> {
  try {
    await state.write(CODEX_LAUNCH_SETTINGS, record, ferret);
    return true;
  } catch {
    try {
      await state.remove(CODEX_LAUNCH_SETTINGS, ferret);
      // A damaged record fails the write above (the kernel guard refuses to write over it) and the remove clears it:
      // write once more, so this launch is recorded and the answer is current now, not unknown until the next launch.
      await state.write(CODEX_LAUNCH_SETTINGS, record, ferret);
      return true;
    } catch {
      // Nothing more can be done: whatever record is left (an earlier launch's, when the clear failed too) is NOT this
      // launch's, so it is never served for it: the ferret stays uncommitted until a later launch commits.
      return false;
    }
  }
}
