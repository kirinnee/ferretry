/**
 * THE VERSION BEFORE THE ONE THAT COUNTS (`state/kernel/config-before/`), kept for the chat's Undo and for nothing else.
 *
 * It is a second small record beside the accepted one (`./accepted.ts`) and not a key in it: the holds stand on the accepted
 * record alone, so its shape stays. This one may be lost. It names the version it came before (`of`), so one left over from a
 * crash, or from a file that was put back whole, speaks of a version that does not count and is not used. Nothing that is in
 * effect or held is ever read from here.
 *
 * Only files that hold a declared setting of the computer are kept (`ui.settables`), one version each.
 */
import { CONFIG_FILE_MAX_BYTES } from '@ferretry/std/yaml';
import { z } from 'zod';
import { defineState } from '../../contract/define.ts';
import type { ConfigBefore, Log, StatePort } from '../../contract/ports.ts';
import { acceptedName } from './accepted.ts';

export const configBeforeFile = defineState({
  name: 'config-before',
  path: 'config-before/*.json',
  store: 'json',
  format: 1,
  /** The largest config file, with room for the escapes of JSON. A text over it is not kept, and only that Undo is lost. */
  maxBytes: 2 * CONFIG_FILE_MAX_BYTES,
  schema: z.strictObject({
    /** The etag of the version that took its place. */
    of: z.string().min(1),
    /** `null`: there was no file. */
    text: z.string().nullable(),
    /** When it was replaced, epoch ms. */
    at: z.number().int().nonnegative(),
    /** The ferret whose own door wrote the new version. */
    ferret: z.string().min(1).optional(),
    /** The new version was found in the file: an editor's save, by nobody this daemon can name. */
    found: z.literal(true).optional(),
  }),
  onDamaged: { narrower: 'the chat offers no Undo for the last change of that file; what is in effect stays' },
});

/** Who put the new version there, as far as this daemon knows. */
export type ConfigChanger = Pick<ConfigBefore, 'ferret' | 'found'>;

export interface ConfigBefores {
  /** `text` (`null`: no file) was in effect until the version `of` took its place. Never throws: only an Undo is lost. */
  keep(path: string, of: string, text: string | null, changer: ConfigChanger): Promise<void>;
  /** What was in effect before the version `of`; `undefined` when that is not known. */
  read(path: string, of: string): Promise<ConfigBefore | undefined>;
}

export function configBefores(options: {
  readonly state: StatePort;
  readonly files: ReadonlySet<string>;
  readonly nowMs: () => number;
  readonly log: Pick<Log, 'warn'>;
}): ConfigBefores {
  const { state, files, nowMs, log } = options;
  return {
    keep: async (path, of, text, changer) => {
      if (!files.has(path)) return;
      try {
        await state.write(configBeforeFile, { of, text, at: nowMs(), ...changer }, acceptedName(path));
      } catch (error) {
        log.warn(
          `config ${path}: the version before could not be kept, so the chat offers no Undo (${error instanceof Error ? error.message : String(error)})`,
        );
      }
    },
    read: async (path, of) => {
      if (!files.has(path)) return undefined;
      const read = await state.read(configBeforeFile, acceptedName(path)).catch(() => undefined);
      if (read?.ok !== true || read.value === undefined || read.value.of !== of) return undefined;
      const { of: _version, ...before } = read.value;
      return before;
    },
  };
}
