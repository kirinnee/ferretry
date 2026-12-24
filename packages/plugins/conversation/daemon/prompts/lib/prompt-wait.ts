import { createHash } from 'node:crypto';
import { z } from 'zod';
import { type PromptAskRef, PromptAskRefSchema } from '../../../contract/wire-prompt.ts';
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';

/** What Ferrets says a pane is asking (`FerretsApi.prompt`), as far as a wait on the owner is read from it. */
export interface PromptRead {
  readonly turnState?: 'working' | 'your-turn' | 'needs-input';
  /** When the turn watch recorded `turnState` (its stored instant: it survives a restart). */
  readonly turnStateAt?: string;
  readonly prompt?: string;
  readonly permissionRequest?: unknown;
  readonly dialog?: unknown;
}

/** One wait of a ferret on the owner that is not a structured question: the card it is, and the words behind it. */
export interface PromptWait {
  readonly ref: PromptAskRef;
  /** The wait's own words, whole and on one line: the card's context, never its subject. */
  readonly words: string;
}

/**
 * What one look at a pane means for the card: parked on a wait of this source, positively NOT waiting (the turn moved
 * on, or the question is its own card), or no evidence either way (nothing recorded, nothing readable). Only `ended`
 * closes a card: an empty or failed read says nothing about whether the wait is over.
 */
export type PromptReading =
  | { readonly kind: 'waiting'; readonly wait: PromptWait }
  | { readonly kind: 'ended' }
  | { readonly kind: 'unknown' };

/** Only the words the card needs; the pane's whole prompt (options, cursor) is Ferrets' and stays there. */
const PermissionWords = z.looseObject({
  id: z.string().min(1),
  tool: z.string().min(1),
  what: z.string().min(1).optional(),
  question: z.string().min(1),
});
const DialogWords = z.looseObject({ id: z.string().min(1), title: z.string().min(1) });

/** One line: whitespace collapsed and trimmed. The identity of a prompt is hashed from THIS whole, never a clipped copy. */
const oneLine = (words: string): string => words.replace(/\s+/gu, ' ').trim();

const digestOf = (words: string): string => createHash('sha256').update(words).digest('hex').slice(0, 32);

/**
 * What the ferret is waiting on besides a question, or `undefined` when it is not parked on a prompt. A permission
 * prompt, a harness dialog and the pane's own words are read in that order (the first that is there names the wait);
 * a `needs-input` with none of them is a structured question, whose card is the question's own. Total.
 */
export function promptWait(read: PromptRead | undefined): PromptWait | undefined {
  if (read?.turnState !== 'needs-input') return undefined;
  const permission = PermissionWords.safeParse(read.permissionRequest);
  if (permission.success)
    return {
      ref: { kind: 'permission', prompt: permission.data.id },
      words: oneLine(
        `Permission: ${permission.data.tool}${permission.data.what === undefined ? '' : ` ${permission.data.what}`}. ${permission.data.question}`,
      ),
    };
  const dialog = DialogWords.safeParse(read.dialog);
  if (dialog.success)
    return { ref: { kind: 'dialog', prompt: dialog.data.id }, words: oneLine(`Dialog: ${dialog.data.title}`) };
  const words = read.prompt === undefined ? '' : oneLine(read.prompt);
  if (words === '') return undefined;
  return { ref: { kind: 'prompt', prompt: digestOf(words) }, words };
}

/** Reads one look at a pane for the card: see {@link PromptReading}. Total. */
export function readPrompt(read: PromptRead | undefined): PromptReading {
  if (read?.turnState === undefined) return { kind: 'unknown' };
  const wait = promptWait(read);
  return wait === undefined ? { kind: 'ended' } : { kind: 'waiting', wait };
}

/** The wait's kind and the prompt's own id: what makes a different prompt a different wait. */
export const promptKey = (ref: PromptAskRef): string => `${ref.kind}:${ref.prompt}`;

/** The wait a key names (the inverse of {@link promptKey}), or `undefined` for a key that names none. Total. */
export function promptRefOfKey(key: string): PromptAskRef | undefined {
  const colon = key.indexOf(':');
  const parsed = PromptAskRefSchema.safeParse({ kind: key.slice(0, colon), prompt: key.slice(colon + 1) });
  return parsed.success ? parsed.data : undefined;
}

const SUBJECT_KIND: Readonly<Record<PromptAskRef['kind'], string>> = {
  permission: 'for permission',
  dialog: 'for your choice',
  prompt: 'for your answer',
};

/**
 * The card's subject: WHO waits (the ferret's name, in the form a person reads: `derron` is "Derron") and for what. The
 * prompt's own words are the context. A blank name reads as no name: the card says "A ferret", never the id. The name is
 * cut at a word (`ferretInTitle`), so the longest title ("<22 letters> is waiting for permission") is 48 characters.
 */
export const promptSubject = (name: string | undefined, ref: PromptAskRef): string =>
  `${ferretInTitle(name)} is waiting ${SUBJECT_KIND[ref.kind]}`;

/** The card's one line of why: the subject already says who and on what, so this says what the wait is. */
export const PROMPT_WHY = 'It cannot go on until it gets an answer.';

/**
 * What the card says to do (maleigha's words, agreed): its chat carries the card to answer a permission question or a
 * dialog. The card takes no answer itself and closes by itself when the wait ends.
 */
export const PROMPT_HOW_TO_RESOLVE = 'Open its chat and answer there. Then this closes by itself.';

/** The same, for a wait whose answer is only possible in the ferret's terminal: the pane's own words, or a screen that could not be read. */
export const PROMPT_HOW_TO_RESOLVE_TERMINAL = 'Open its terminal and answer there. Then this closes by itself.';

/** The one line of how to resolve a wait: the chat where the chat can answer it, the terminal where only the terminal can. */
export const promptHowToResolve = (ref: PromptAskRef): string =>
  ref.kind === 'prompt' ? PROMPT_HOW_TO_RESOLVE_TERMINAL : PROMPT_HOW_TO_RESOLVE;

/** The context of a wait whose screen could not be read: no word of the screen is claimed. */
const UNREAD_WORDS = 'Ferretry could not read this question.';

/**
 * Whether a structured question of the ferret still stands: one is stored AND it was not answered (the answer is stamped before
 * the question is cleared, so a question that was answered but not yet cleared must not hide an unreadable screen after it).
 */
export const questionStands = (stored: StateRead, answered: StateRead): boolean => {
  // Unreadable evidence is a question that stands: nothing is told twice on a guess.
  if (!stored.ok || !answered.ok) return true;
  return stored.value !== undefined && stored.value.toolUseId !== answered.value?.toolUseId;
};

/** The two ways a state read comes back, as far as the question's id goes. */
type StateRead =
  | { readonly ok: false }
  | { readonly ok: true; readonly value: { readonly toolUseId: string } | undefined };

/** The wait of a ferret parked on a screen nobody could read: one id, so it stays one wait for as long as it stands. */
export const UNREAD_WAIT: PromptWait = { ref: { kind: 'prompt', prompt: 'unread' }, words: UNREAD_WORDS };

/**
 * A ferret's name as the card may say it: the roster's `name` is the callsign, else the title made into a name, else (with
 * neither) the ferret's own id, which is no word the owner knows. Ferrets says that last case itself (`unnamed`), so a long
 * id that was cut to 64 characters is no more taken for a name than a short one; it reads as no name.
 */
export const nameOfFerret = (ferret: {
  readonly name?: string | undefined;
  readonly unnamed?: true | undefined;
}): string | undefined => (ferret.unnamed === true ? undefined : ferret.name);

/**
 * The card's entry id: the ferret, the prompt and which OCCURRENCE of waiting it is. The same prompt of the same ferret
 * is the same card for as long as the wait lasts, and the same prompt asked again after the wait ended is a new one.
 */
export const promptEntry = (ferret: string, ref: PromptAskRef, occurrence: number): string =>
  `p:${ref.kind}:${createHash('sha256').update(ferret).update('\0').update(ref.kind).update('\0').update(ref.prompt).update('\0').update(String(occurrence)).digest('hex').slice(0, 40)}`;
