/**
 * WHAT IS TYPED ON THE NEW FERRET PAGE OUTLIVES A RELOAD (an update loads an open page again by itself). Kept in this
 * browser, apart for each machine: the first message, the name, the folder and what was chosen beside them (runtime, model,
 * mode, switches, the conversation to continue). The choices come back only over a reload; a page opened anew chooses anew.
 * A start that was sent and not yet confirmed keeps its request id and its exact body, so the same press after a reload is
 * the same request and never starts a second ferret.
 *
 * A machine holds a few of these, the newest first: words another page handed over stand in the box INSTEAD of the kept
 * ones and never wipe them, and two tabs each write their own. One goes when its ferret has started, when the person
 * empties the box, or with the machine. A browser that refuses storage simply keeps nothing.
 *
 * No React here: the app half's `forget` loads this module.
 */

import { localKey, type KeyValueStore, readRecord, removeRecord, writeRecord } from '@ferretry/app';
import { ConversationSourceSchema, HarnessKeySchema } from '@ferretry/core-ferrets/contract';
import { z } from 'zod';

const KeptPickSchema = z.object({
  key: z.string(),
  harness: HarnessKeySchema,
  conversation: z.string(),
  source: ConversationSourceSchema.optional(),
  folder: z.string(),
  title: z.string(),
});

const KeptFormSchema = z.object({
  id: z.string().min(1),
  prompt: z.string(),
  title: z.string(),
  folder: z.string(),
  /** Set while the folder is one that was picked, not typed (see `NewFerretDraft.folderExact`). */
  folderExact: z.string().optional(),
  /** Where these words were typed: the place in the browser's history (`fyEntry`) and what its address named. */
  link: z
    .object({ entry: z.string().optional(), agent: z.string().optional(), folder: z.string().optional() })
    .optional(),
  /** What was chosen beside the words. */
  chosen: z
    .object({
      runtime: z.string(),
      model: z.string(),
      mode: z.enum(['auto', 'interactive']),
      fast: z.boolean(),
      remoteControl: z.boolean(),
      task: z.object({ id: z.string().min(1), title: z.string() }).optional(),
      harnessConversation: z.string().optional(),
      conversationSource: ConversationSourceSchema.optional(),
      harness: HarnessKeySchema.optional(),
    })
    .optional(),
  /** The conversation picked to continue, as its row said it. */
  picked: KeptPickSchema.optional(),
  /** How many files were in the box when this was kept (never the files): a reload says they must be added again. */
  files: z.number().int().min(1).optional(),
  /** The start that was sent for these words and not confirmed yet. */
  /**
   * A start with no files keeps its whole body (`payload`). A start WITH files keeps only the digest of the body (`digest`, SHA-256): the
   * files are the person's own and too big for the browser's store, and the by-request question needs no more. Records of the old form read as before.
   */
  attempt: z
    .object({
      requestId: z.string().min(1),
      payload: z.string().optional(),
      digest: z.string().optional(),
      words: z.string().optional(),
    })
    .refine(each => each.payload !== undefined || each.digest !== undefined)
    .optional(),
});
export type KeptForm = z.infer<typeof KeptFormSchema>;

/** How many a machine holds; the oldest goes first. */
const MAX_KEPT_FORMS = 10;

const keyOf = (daemon: string): string => localKey('ferrets', 'new-ferret', daemon);

/** Browser privacy settings may make even touching `localStorage` throw. */
const browserStorage = (): KeyValueStore | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

const readForms = (daemon: string): readonly KeptForm[] =>
  readRecord(browserStorage(), keyOf(daemon), z.array(KeptFormSchema)) ?? [];

/** What was typed last for this machine and has not started yet. */
export const keptForm = (daemon: string): KeptForm | undefined => readForms(daemon)[0];

/** Keeps the form as the newest. `false` when the browser took nothing: what was kept before stays as it was. */
export const keepForm = (daemon: string, form: KeptForm): boolean =>
  writeRecord(
    browserStorage(),
    keyOf(daemon),
    [form, ...readForms(daemon).filter(each => each.id !== form.id)].slice(0, MAX_KEPT_FORMS),
  );

/** This one is over: its ferret has started, or its box was emptied. */
export const dropForm = (daemon: string, id: string): void => {
  const held = readForms(daemon);
  const rest = held.filter(each => each.id !== id);
  if (rest.length === held.length) return;
  if (rest.length === 0) forgetForms(daemon);
  else writeRecord(browserStorage(), keyOf(daemon), rest);
};

/** Every one of a machine this browser is no longer paired with. */
export const forgetForms = (daemon: string): void => removeRecord(browserStorage(), keyOf(daemon));
