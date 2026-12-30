import { z } from 'zod';
import { defineState } from '../../contract/define.ts';
import type { StatePort } from '../../contract/ports.ts';

/** The most text of one file, and of one change, that is kept to be put back: a bigger one is not offered an Undo. */
export const MAX_BEFORE_FILE = 100_000;
export const MAX_BEFORE_ALL = 150_000;
/** The most changes kept at once: each lives {@link UNDO_WINDOW_MS} only. */
export const MAX_UNDO_ENTRIES = 5;

const FileSchema = z.strictObject({
  path: z.string().min(1).max(200),
  /** The file was there before; not: putting back takes it away. */
  existed: z.boolean(),
  /** What the file said before the yes. Settings text only: a key or password is only ever its placeholder. */
  before: z.string().max(MAX_BEFORE_FILE),
  /** The version the yes wrote: a put back names it, so a file the person changed since is never written. */
  afterEtag: z.string().min(1).max(128),
  /** Can blind the app (`BLINDING`): goes back by itself. */
  blinding: z.boolean(),
  /** What the way back does, as the writer judged it when the yes was given: `loosens` takes the passkey and never goes by itself. */
  back: z.enum(['narrows', 'loosens']),
});

const EntrySchema = z.strictObject({
  /** The id of the ask it answers. */
  id: z.string().min(1).max(64),
  /** The daemon's clock, ms: when the window ends. */
  untilMs: z.number().int(),
  wish: z.enum(['plugins', 'settings']),
  /** What the card calls it: the files' titles, or the plugins' titles. */
  names: z.array(z.string().min(1).max(200)).min(1).max(64),
  /** Plugins: the ids that changed and the way, so the words can say whether a restart is needed too. */
  ids: z.array(z.string().min(1).max(64)).max(64),
  to: z.enum(['on', 'off']).optional(),
  ferret: z.string().min(1).max(128),
  ferretName: z.string().min(1).max(200).optional(),
  raisedAt: z.string().min(1).max(40),
  files: z.array(FileSchema).min(1).max(40),
});
export type UndoEntry = z.infer<typeof EntrySchema>;
export type UndoFile = UndoEntry['files'][number];

const StateSchema = z.strictObject({ entries: z.array(EntrySchema).max(MAX_UNDO_ENTRIES) });
export type FerretUndoState = z.infer<typeof StateSchema>;
export const NO_FERRET_UNDO: FerretUndoState = { entries: [] };

/** The earlier text of what a ferret's yes changed, for a few seconds (`state/kernel/ferret-undo.json`). Gone when the window ends. */
export const ferretUndoFile = defineState({
  name: 'ferret-undo',
  path: 'ferret-undo.json',
  store: 'json',
  format: 1,
  maxBytes: 2 * 1024 * 1024,
  schema: StateSchema,
  onDamaged: { narrower: 'nothing can be put back by an Undo; the files stand as they are' },
});

export interface FerretUndoStore {
  load(): Promise<FerretUndoState>;
  save(state: FerretUndoState): Promise<void>;
}

export function ferretUndoStore(state: StatePort): FerretUndoStore {
  return {
    async load() {
      const read = await state.read(ferretUndoFile);
      if (!read.ok) throw new Error('what an Undo would put back cannot be read');
      return read.value ?? NO_FERRET_UNDO;
    },
    async save(next) {
      await state.write(ferretUndoFile, next);
    },
  };
}

/** Kept in memory only: a host that has no state folder (a test's). */
export function memoryFerretUndo(): FerretUndoStore {
  let held = NO_FERRET_UNDO;
  return {
    load: async () => held,
    save: async next => {
      held = next;
    },
  };
}
