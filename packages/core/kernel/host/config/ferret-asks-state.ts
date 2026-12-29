import { z } from 'zod';
import { ConfigAskInputSchema } from '../../contract/ferret-ask.ts';
import { defineState } from '../../contract/define.ts';
import type { StatePort } from '../../contract/ports.ts';

const Common = {
  id: z.string().min(1).max(64),
  ferret: z.string().min(1).max(128),
  ferretName: z.string().min(1).max(200).optional(),
  why: z.string().max(400),
  raisedAt: z.string().min(1).max(40),
  /**
   * `writing`: a yes was given and the file is being written. Only a daemon that died in between is ever read back in it: what the file
   * says then decides whether the yes happened.
   */
  phase: z.enum(['open', 'writing', 'restart']),
  /** The agenda item it was raised as. */
  item: z.string().min(1).max(64).optional(),
};
/** One ask as it is kept: what was wished for and the ferret's own words, never a file's text. */
const RowSchema = z.discriminatedUnion('wish', [
  z.strictObject({
    ...Common,
    wish: z.literal('plugins'),
    /** The plugins it asked for, and every one that changes with them (fixed when it was asked). */
    asked: z.array(z.string().min(1).max(64)).min(1).max(5),
    ids: z.array(z.string().min(1).max(64)).min(1).max(64),
    to: z.enum(['on', 'off']),
  }),
  z.strictObject({
    ...Common,
    wish: z.literal('settings'),
    changes: ConfigAskInputSchema.shape.changes,
    /** A digest of each single setting that changes (its file and full name), so a no holds whichever way the same setting is named. */
    each: z.array(z.string().min(1).max(64)).min(1).max(40),
    /** A digest of every line that was shown: when the files now make other lines of the same wish, it is not that ask any more. */
    shown: z.string().min(1).max(64),
  }),
]);
export type FerretAskRow = z.infer<typeof RowSchema>;

const StateSchema = z.strictObject({
  asks: z.array(RowSchema).max(40),
  /** What a person said no to, and until when no ferret may ask for it again. */
  refused: z
    .array(
      z.strictObject({
        /** A plugin's id, or a digest of one setting's file and name. */
        id: z.string().min(1).max(64),
        to: z.enum(['on', 'off', 'set']),
        untilMs: z.number().int(),
      }),
    )
    .max(400),
  /** What a ferret still has to be told (the words of a decision), by the id it is sent under once. */
  owed: z
    .array(
      z.strictObject({
        ferret: z.string().min(1).max(128),
        text: z.string().min(1).max(1000),
        sendId: z.string().min(1).max(200),
        /** Until when it is kept for a ferret that is stopped: after that the word is old. */
        untilMs: z.number().int(),
      }),
    )
    .max(80),
});
export type FerretAsksState = z.infer<typeof StateSchema>;
export const NO_FERRET_ASKS: FerretAsksState = { asks: [], refused: [], owed: [] };

export type PluginsRow = Extract<FerretAskRow, { readonly wish: 'plugins' }>;
export type SettingsRow = Extract<FerretAskRow, { readonly wish: 'settings' }>;

/** What ferrets asked the owner for (`state/kernel/ferret-asks.json`). A build before this one ignores the file. */
export const ferretAsksFile = defineState({
  name: 'ferret-asks',
  path: 'ferret-asks.json',
  store: 'json',
  format: 1,
  maxBytes: 1024 * 1024,
  schema: StateSchema,
  onDamaged: { narrower: 'the asks are gone and nothing was changed; a ferret asks anew' },
});

export interface FerretAsksStore {
  load(): Promise<FerretAsksState>;
  save(state: FerretAsksState): Promise<void>;
}

export function ferretAsksStore(state: StatePort): FerretAsksStore {
  return {
    async load() {
      const read = await state.read(ferretAsksFile);
      if (!read.ok) throw new Error('what ferrets asked for cannot be read');
      return read.value ?? NO_FERRET_ASKS;
    },
    async save(next) {
      await state.write(ferretAsksFile, next);
    },
  };
}

/** Kept in memory only: a host that has no state folder (a test's). */
export function memoryFerretAsks(): FerretAsksStore {
  let held = NO_FERRET_ASKS;
  return {
    load: async () => held,
    save: async next => {
      held = next;
    },
  };
}
