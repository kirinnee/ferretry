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
 *   not editable any more (not text, too large, …) ──→ removed, for that reason
 *   offline, locked (401, a passkey step-up), 5xx, … ─→ wait: the row stays and nothing is shown
 */
import { callFailure } from '../../lib/client.ts';
import { editOffer, type RestoreAnswer, type StoredDraft } from './file-edit-model.ts';
import { fsApi } from './files-api.ts';
import type { FilesScope } from './scope.ts';
import type { FsFile } from './wire.ts';

export type RestoreVerdict =
  | { readonly kind: 'offer'; readonly answer: RestoreAnswer }
  | { readonly kind: 'already-saved' }
  /** `unreadable`: this device may no longer read the file. `uneditable`: it can be read but no longer edited here. */
  | { readonly kind: 'removed'; readonly why: 'unreadable' | 'uneditable' }
  | { readonly kind: 'wait' };

/** The sentence that says a draft was taken away, and why. One line, no text of the draft. */
export const removedWords = (path: string, why: 'unreadable' | 'uneditable'): string =>
  why === 'unreadable'
    ? `A saved draft of ${path} was removed because this device may no longer read that file.`
    : `A saved draft of ${path} was removed because that file can no longer be edited here.`;

/** A failed read, sorted. Only a refusal that is about this file or this device ends the draft; anything that could pass waits. */
export const verdictOfFailure = (error: unknown): RestoreVerdict => {
  const failure = callFailure(error);
  if (failure?.status === 404 && failure.code !== 'unknown_route') return { kind: 'offer', answer: { kind: 'gone' } };
  const code = typeof failure?.code === 'string' ? failure.code : '';
  // A locked device (`401 unlock_required`) or a passkey step-up is the machine saying "not yet", not "never".
  if (failure?.status === 401 || code === 'grant_step_up_required') return { kind: 'wait' };
  // The daemon could not read its own grant document: no answer about this file.
  if (failure?.status === 403 && code !== 'grants_undetermined' && code !== 'grant_undetermined')
    return { kind: 'removed', why: 'unreadable' };
  return { kind: 'wait' };
};

export const restoreVerdict = async (scope: FilesScope, path: string, stored: StoredDraft): Promise<RestoreVerdict> => {
  let file: FsFile;
  try {
    file = await fsApi.file(scope, path, undefined, undefined);
  } catch (error) {
    return verdictOfFailure(error);
  }
  if (file.redacted === true || file.denied === true || file.ignored === true)
    return { kind: 'removed', why: 'unreadable' };
  const offer = editOffer(file);
  if (offer.kind !== 'edit') return { kind: 'removed', why: 'uneditable' };
  if (offer.content === stored.text) return { kind: 'already-saved' };
  return { kind: 'offer', answer: { kind: 'file', content: offer.content, version: offer.version } };
};
