/**
 * WHAT A STORED DRAFT COMES BACK AS: decided only from what the MACHINE says of the file now, never from the stored row.
 *
 * The device kept the text (`file-drafts.ts`, `held-drafts.ts` in the app shell); whether a person may see it again is the
 * machine's to say. So the file is read FIRST, every time, and until it answers nothing of the draft is shown:
 *
 *   the file, at the version the draft was made from ─→ offer (the editor, unsaved)
 *   the file, at another version ───────────────────→ offer (the conflict view)
 *   the file, holding exactly the typed text ───────→ already saved: the row goes, nothing is offered
 *   404 ────────────────────────────────────────────→ offer (the typed text, with the "deleted" words)
 *   masked, denied, 403 for this file or this device ─→ removed: the row is deleted, nothing of it is shown
 *   readable but not editable any more (not text, too large, …) ─→ offer, as a refusal: the text is KEPT, the row stays until Save or Discard
 *   offline, locked (401, a passkey step-up), 5xx, no answer in 10 s ─→ wait: the row stays and nothing is shown
 */
import { callFailure } from '../../lib/client.ts';
import { editOffer, type RestoreAnswer, type StoredDraft } from './file-edit-model.ts';
import { fsApi } from './files-api.ts';
import type { FilesScope } from './scope.ts';
import type { FsFile } from './wire.ts';

export type RestoreVerdict =
  | { readonly kind: 'offer'; readonly answer: RestoreAnswer }
  | { readonly kind: 'already-saved' }
  /** This device may no longer read the file: its draft is deleted. */
  | { readonly kind: 'removed' }
  | { readonly kind: 'wait' };

/** The sentence that says a draft was taken away, and why. One line, no text of the draft (the file's name is not secret from this device: it asked for it). */
export const removedWords = (path: string): string =>
  `A saved draft of ${path} was removed because this device may no longer read that file.`;

/** A failed read, sorted. Only a refusal that is about this file or this device ends the draft; anything that could pass waits. */
const verdictOfFailure = (error: unknown): RestoreVerdict => {
  const failure = callFailure(error);
  if (failure?.status === 404 && failure.code !== 'unknown_route') return { kind: 'offer', answer: { kind: 'gone' } };
  const code = typeof failure?.code === 'string' ? failure.code : '';
  // A locked device (`401 unlock_required`) or a passkey step-up is the machine saying "not yet", not "never".
  if (failure?.status === 401 || code === 'grant_step_up_required') return { kind: 'wait' };
  // The daemon could not read its own grant document: no answer about this file.
  if (failure?.status === 403 && code !== 'grants_undetermined' && code !== 'grant_undetermined')
    return { kind: 'removed' };
  return { kind: 'wait' };
};

/** How long the machine has to answer the restore's read: the client sets no deadline of its own, and a read that never ends would hold the draft (and Edit) for ever. */
export const RESTORE_DEADLINE_MS = 10_000;
const NO_ANSWER = Symbol('no answer');

/** The read's answer, or `NO_ANSWER` once `ms` pass (the read itself is not cancelled: its late answer, or failure, is ignored). */
const within = (read: Promise<FsFile>, ms: number): Promise<FsFile | typeof NO_ANSWER> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(NO_ANSWER), ms);
    read.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

export const restoreVerdict = async (
  scope: FilesScope,
  path: string,
  stored: StoredDraft,
  deadlineMs: number = RESTORE_DEADLINE_MS,
): Promise<RestoreVerdict> => {
  let file: FsFile;
  try {
    const answered = await within(fsApi.file(scope, path, undefined, undefined), deadlineMs);
    // No answer is no answer: the row stays and nothing of it is shown.
    if (answered === NO_ANSWER) return { kind: 'wait' };
    file = answered;
  } catch (error) {
    return verdictOfFailure(error);
  }
  if (file.redacted === true || file.denied === true || file.ignored === true) return { kind: 'removed' };
  const offer = editOffer(file);
  // The editor's own rule: typed text is dropped only by a choice. A file that can no longer be edited keeps the text, as a refusal.
  if (offer.kind !== 'edit')
    return {
      kind: 'offer',
      answer: {
        kind: 'uneditable',
        note: `${offer.kind === 'read-only' ? offer.why : 'This file can no longer be edited here.'} Your text is kept.`,
      },
    };
  if (offer.content === stored.text) return { kind: 'already-saved' };
  return { kind: 'offer', answer: { kind: 'file', content: offer.content, version: offer.version } };
};
