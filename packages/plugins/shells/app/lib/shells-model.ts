/** Pure helpers for the Shells tab: the words on screen and the request a form makes. No React, no daemon. */
import { waitingChangeWords } from '@ferretry/kernel/contract';
import type { ShellAddRequest, ShellBuildState, ShellSummary } from '../../contract/index.ts';
import { ShellNameSchema } from '../../contract/index.ts';

export const BUILD_WORDS: Readonly<Record<ShellBuildState, string>> = {
  'not-built': 'Not built',
  building: 'Building',
  built: 'Built',
  failed: 'Build failed',
};

export type BuildTone = 'ok' | 'warn' | 'err' | 'pend';
export const BUILD_TONES: Readonly<Record<ShellBuildState, BuildTone>> = {
  'not-built': 'pend',
  building: 'warn',
  built: 'ok',
  failed: 'err',
};

/** One line under a shell's name: what it is, whether it is pinned, and who uses it. */
export function shellLine(shell: ShellSummary): string {
  const source = shell.kind === 'flake' ? 'Flake reference' : 'Package list';
  const pin = shell.locked ? (shell.floating ? 'locked, floating' : 'locked') : 'not locked';
  const used = shell.usedBy.length === 0 ? 'used by nothing yet' : `used by ${shell.usedBy.join(', ')}`;
  return `${source} · ${pin} · ${used}`;
}

/**
 * What the page says while the newer lock of a shell is being made again (`making`): one sentence, the reason in words of ours.
 * `undefined` when nothing is being made again.
 */
export function makingWords(shell: ShellSummary): string | undefined {
  // The old version is only there for a shell that had a lock: a new shell with a typo never had one, so that sentence is left out.
  if (shell.gaveUp === true)
    return `The newer version of this shell could not be built, and nothing tries again by itself.${shell.locked ? ' The old version is used.' : ''} Look at the packages in its file; changing the file tries again.`;
  switch (shell.making) {
    case undefined:
      return undefined;
    case 'cannot-build':
      return 'The newer version of this shell could not be built yet. It is being made again.';
    case 'failed':
      return 'The newer version of this shell could not be fetched yet. It is being made again.';
    case 'not-made':
      return 'The newer version of this shell is being made again.';
  }
}

export interface AddDraft {
  readonly name: string;
  readonly kind: 'flake' | 'packages';
  /** A flake reference, or package names separated by spaces or commas. */
  readonly source: string;
  readonly floating: boolean;
}

export const EMPTY_DRAFT: AddDraft = { name: '', kind: 'packages', source: '', floating: false };

export const packageNames = (text: string): readonly string[] =>
  text
    .split(/[\s,]+/u)
    .map(part => part.trim())
    .filter(part => part !== '');

/** The request a draft makes, or the sentence that says what is missing. */
export function addRequestOf(draft: AddDraft): { ok: true; request: ShellAddRequest } | { ok: false; why: string } {
  const name = ShellNameSchema.safeParse(draft.name.trim());
  if (!name.success)
    return { ok: false, why: 'Name it with lowercase letters, digits and dashes, starting with a letter.' };
  if (draft.kind === 'flake') {
    const flake = draft.source.trim();
    if (flake === '') return { ok: false, why: 'Say which flake reference to use.' };
    return { ok: true, request: { name: name.data, item: { flake, floating: draft.floating } } };
  }
  const packages = [...packageNames(draft.source)];
  if (packages.length === 0) return { ok: false, why: 'List at least one package.' };
  return { ok: true, request: { name: name.data, item: { packages, floating: false } } };
}

/**
 * What the page says after a save the OWNER still has to confirm. The daemon stores no lock for it, so the shell is not pinned
 * or re-locked yet. The waiting sentences are the kernel's (`waitingChangeWords`: each quoted, separated, made safe for one
 * line, and none sends a person to Settings: the page draws the one Decide line beside them); the way on after the OK is the
 * CLI's: resolve it again, then re-lock it.
 */
export const heldRelockWords = (name: string, held: readonly string[], hasLock: boolean): string =>
  `${name} ${hasLock ? 'still uses its old lock.' : 'is not pinned yet.'} ${waitingChangeWords(held)} Once it is allowed, press Resolve again on ${name}, then Re-lock it.`;

/** What a held note says once its edit is no longer waiting (the owner decided, here or elsewhere): the frame cannot say which way. */
export const decidedAddWords = (name: string): string =>
  `${name} is not pinned yet. Press Resolve again on ${name}, then Re-lock it.`;

/** A held relock of a shell that HAS a lock: the old one stays in use whichever way the owner decided. */
export const decidedMovedWords = (name: string): string =>
  `${name} still uses its old lock. To use a new one, press Resolve again, then Re-lock it.`;

/** The shell a `kernel.config-changed` frame of Shells is about (`shells/<name>.yaml`), or undefined for any other path. */
export const shellOfPath = (path: string): string | undefined => /^shells\/([^/]+)\.yaml$/u.exec(path)?.[1];

export const heldAddWords = (name: string, held: readonly string[]): string =>
  `${name} is not pinned yet. ${waitingChangeWords(held)} Once it is allowed, press Resolve again on ${name}, then Re-lock it.`;
