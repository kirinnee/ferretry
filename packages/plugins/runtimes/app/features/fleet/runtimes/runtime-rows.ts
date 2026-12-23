/**
 * THE RUNTIMES SCREEN'S ROWS: one flat list, one row per runtime. The default first, then those that can start, then those that need one
 * thing from the person, then those switched off.
 *
 * Pure. Whether a runtime can start is the daemon's answer (`runtimeUnavailableReason`, the fact a start is judged by); this only
 * says it in plain words and names the ONE thing that helps.
 */

import { keyRefused, type LoginView } from '@ferretry/plugin-logins/contract';
import { isSupportedHarnessKey } from '../../../../contract/harness-words.ts';
import type { MachineView, RuntimeView } from '../../../../contract/index.ts';
import { runtimeUnavailableReason } from '../../../lib/account-picker-catalog.ts';
import { notChosen } from '../../../lib/chosen-runtimes.ts';
import { type RuntimeWords, runtimeWords } from '../../../lib/runtime-words.ts';
import { isDefaultRuntime } from './default-runtime-model.ts';
import { harnessInstalled } from './runtimes-model.ts';

/** What a runtime is missing: `help` is the one button that is offered for it. */
export interface MissingThing {
  readonly help: 'sign-in' | 'key' | 'new-key' | 'install' | 'look';
  readonly sentence: string;
}

/**
 * What stands between this runtime and a start, or `null` when nothing does. A switched-off runtime is not asked. A refused key is said
 * here too, though the start is still allowed: its work would most likely fail at the first question.
 */
export const missingThing = (
  runtime: RuntimeView,
  machine: MachineView | null,
  login?: LoginView,
): MissingThing | null => {
  // A tool nobody can run here has nothing to install: its own sentence stands.
  if (
    (runtime.discovery !== undefined || isSupportedHarnessKey(runtime.harness)) &&
    !harnessInstalled(machine, runtime.harness)
  )
    return { help: 'install', sentence: 'Not installed' };
  // A login that is a key has nothing to sign in to.
  if (runtime.credential.status === 'needs_sign_in')
    return runtime.credential.store === 'environment'
      ? { help: 'key', sentence: 'Needs a key' }
      : { help: 'sign-in', sentence: 'Signed out' };
  const reason = runtimeUnavailableReason(runtime);
  if (reason !== null) return { help: 'look', sentence: reason };
  return login !== undefined && keyRefused(login) ? { help: 'new-key', sentence: 'Key refused' } : null;
};

export interface RuntimeRow {
  readonly runtime: RuntimeView;
  readonly words: RuntimeWords;
  readonly missing: MissingThing | null;
  readonly isDefault: boolean;
}

/** The rows, in the order they are drawn. */
export const runtimeRows = (
  runtimes: readonly RuntimeView[],
  logins: readonly LoginView[],
  machine: MachineView | null,
): readonly RuntimeRow[] => {
  const unasked = notChosen(runtimes, logins, machine?.defaultRuntime);
  const shown = runtimes.filter(runtime => !unasked.has(runtime.name));
  const words = runtimeWords(shown, logins, runtimes);
  const loginOf = new Map(logins.map(login => [login.id as string, login]));
  const place = (row: RuntimeRow): number =>
    row.isDefault ? 0 : row.runtime.disabled !== undefined ? 3 : row.missing === null ? 1 : 2;
  return shown
    .flatMap((runtime): readonly RuntimeRow[] => {
      const said = words.get(runtime.name);
      return said === undefined
        ? []
        : [
            {
              runtime,
              words: said,
              missing:
                runtime.disabled === undefined
                  ? missingThing(runtime, machine, loginOf.get(runtime.credential.id))
                  : null,
              isDefault: isDefaultRuntime(machine, runtime),
            },
          ];
    })
    .toSorted((left, right) => place(left) - place(right));
};
