/**
 * How a login reads on the Runtimes screens: the smallest local copy of the words Logins' own screens use for it
 * (cross-plugin imports go through contracts only, and a login's wire shape is `LoginView`).
 */

import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { harnessWords, supportedHarnessKeys } from '../../contract/harness-words.ts';

export type HarnessKind = HarnessKey;

/** The harnesses Runtimes has behaviour for: the ones its screens offer. */
export const HARNESSES: readonly HarnessKind[] = supportedHarnessKeys();

/** The short name used in "Claude settings will be skipped on Codex". */
const harnessShort = (harness: HarnessKind): string => harnessWords(harness)?.short ?? harness;

/** The words for what a harness skips: the short names of the other harnesses Runtimes runs ("Claude"; "Claude and Codex"). */
export const otherHarnessesShort = (harness: HarnessKind): string =>
  HARNESSES.filter(other => other !== harness)
    .map(harnessShort)
    .join(' and ');

/** Every CLI a login drives, Claude Code first: both for an environment login with a `claude-code:` and a `codex:` half, else its one. */
export const credentialHarnesses = (credential: Pick<LoginView, 'harnesses'>): readonly HarnessKind[] =>
  credential.harnesses;

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;
