import { z } from 'zod';
import { defineState } from '../../contract/define.ts';
import type { StatePort } from '../../contract/ports.ts';

/** One ask as it is kept: ids and the ferret's own words, never a file's text. */
const RowSchema = z.strictObject({
  id: z.string().min(1).max(64),
  ferret: z.string().min(1).max(128),
  ferretName: z.string().min(1).max(200).optional(),
  /** The plugins it asked for, and every one that changes with them (fixed when it was asked). */
  asked: z.array(z.string().min(1).max(64)).min(1).max(5),
  ids: z.array(z.string().min(1).max(64)).min(1).max(64),
  to: z.enum(['on', 'off']),
  why: z.string().max(400),
  raisedAt: z.string().min(1).max(40),
  /**
   * `writing`: a yes was given and the file is being written. Only a daemon that died in between is ever read back in it: what the file
   * says then decides whether the yes happened.
   */
  phase: z.enum(['open', 'writing', 'restart']),
  /** The agenda item it was raised as. */
  item: z.string().min(1).max(64).optional(),
});
export type PluginAskRow = z.infer<typeof RowSchema>;

const StateSchema = z.strictObject({
  asks: z.array(RowSchema).max(40),
  /** What a person said no to, and until when no ferret may ask for it again. */
  refused: z
    .array(z.strictObject({ id: z.string().min(1).max(64), to: z.enum(['on', 'off']), untilMs: z.number().int() }))
    .max(400),
  /** What a ferret still has to be told (the words of a decision), by the id it is sent under once. */
  owed: z
    .array(
      z.strictObject({
        ferret: z.string().min(1).max(128),
        text: z.string().min(1).max(1000),
        sendId: z.string().min(1).max(200),
      }),
    )
    .max(80),
});
export type PluginAsksState = z.infer<typeof StateSchema>;
export const NO_PLUGIN_ASKS: PluginAsksState = { asks: [], refused: [], owed: [] };

/** What ferrets asked to have turned on or off (`state/kernel/plugin-asks.json`). A build before this one ignores the file. */
export const pluginAsksFile = defineState({
  name: 'plugin-asks',
  path: 'plugin-asks.json',
  store: 'json',
  format: 1,
  maxBytes: 512 * 1024,
  schema: StateSchema,
  onDamaged: { narrower: 'the asks are gone and nothing was changed; a ferret asks anew' },
});

export interface PluginAsksStore {
  load(): Promise<PluginAsksState>;
  save(state: PluginAsksState): Promise<void>;
}

export function pluginAsksStore(state: StatePort): PluginAsksStore {
  return {
    async load() {
      const read = await state.read(pluginAsksFile);
      if (!read.ok) throw new Error('what ferrets asked for cannot be read');
      return read.value ?? NO_PLUGIN_ASKS;
    },
    async save(next) {
      await state.write(pluginAsksFile, next);
    },
  };
}

/** Kept in memory only: a host that has no state folder (a test's). */
export function memoryPluginAsks(): PluginAsksStore {
  let held = NO_PLUGIN_ASKS;
  return {
    load: async () => held,
    save: async next => {
      held = next;
    },
  };
}
