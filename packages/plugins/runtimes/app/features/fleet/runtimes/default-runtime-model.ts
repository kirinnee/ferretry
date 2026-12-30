/**
 * What the "Default for new agents" control on the Runtimes tab SAYS — the pure half of
 * `./default-runtime.tsx`.
 *
 * Each option names its runtime and says its state in words, from what the Runtimes tab already read:
 * a runtime that is switched off, whose CLI is not installed or whose login cannot start anything says
 * so BEFORE it is picked, so a broken default is visible at a glance.
 */

import { isResting, keyRefused, type LoginView, RESTING_LABEL } from '@ferretry/plugin-logins/contract';
import type { RuntimeWords } from '../../../../contract/index.ts';
import { type MachineView, type RuntimeView, terminalSignInWords } from '../../../../contract/index.ts';
import { untilWords } from '../shell/disable-model.ts';
import { harnessInstalled } from './runtimes-model.ts';
import { harnessName } from '../../../../contract/harness-words.ts';

export const DEFAULT_RUNTIME_LABEL = 'Default for new ferrets';
export const DEFAULT_RUNTIME_HINT = 'Used when nothing else is picked.';

/** Said when no default is set: the daemon picks one itself. */
export const AUTOMATIC_DEFAULT = 'automatic';

const LOGIN_WORDS: Readonly<Record<NonNullable<RuntimeView['credential']['status']> | 'checking', string>> = {
  ready: 'ready',
  refresh_due: 'refresh due',
  needs_sign_in: 'needs sign-in',
  checking: 'checking',
};

/** One runtime's state in a few words: "ready", "uses the sign-in on this machine", "disabled until 4 Nov 2026", "Codex not installed". */
export const runtimeStateWords = (runtime: RuntimeView, machine: MachineView | null, login?: LoginView): string => {
  if (runtime.disabled !== undefined)
    return runtime.disabled.until === undefined
      ? 'switched off'
      : `switched off until ${untilWords(runtime.disabled.until)}`;
  if (!harnessInstalled(machine, runtime.harness)) return `${harnessName(runtime.harness)} not installed`;
  const word = runtime.credential.status ?? 'checking';
  if (word === 'needs_sign_in' && runtime.credential.store === 'environment') return 'needs a key';
  if (login !== undefined && keyRefused(login)) return 'key refused';
  if (isResting({ harness: runtime.harness, status: { word, reason: 'access_expired_refreshable' } }))
    return RESTING_LABEL.toLowerCase();
  return terminalSignInWords(runtime.credential.store, word)?.toLowerCase() ?? LOGIN_WORDS[word];
};

/** An option of the select: its name, then its harness ("GLM work (OpenCode)"); its state is the badge beside the select. */
export const defaultOptionLabel = (words: RuntimeWords): string => `${words.name} (${words.harness})`;

/** Whether this runtime is the machine's default for new agents. */
export const isDefaultRuntime = (machine: MachineView | null, runtime: RuntimeView): boolean =>
  machine?.defaultRuntime === runtime.name;

/** The "Keep …" button's words. */
export const keepDefaultLabel = (current: string | null): string => `Keep ${current ?? AUTOMATIC_DEFAULT}`;
