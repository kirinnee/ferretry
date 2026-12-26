import { z } from 'zod';
import { defineState } from '../../contract/define.ts';
import type { StatePort } from '../../contract/ports.ts';

/**
 * Who made each held file, kept across a restart (`state/kernel/held-makers.json`): a path, an etag and a ferret id each, at most
 * two hundred, never a sentence and never a value. Without it every file waiting at a restart would be "maker not known" and the
 * owner would be asked about each one alone again. A file that cannot be read means each file is asked about alone, its maker
 * not known: a maker is never guessed. A build before this one ignores the file.
 */
export const heldMakersFile = defineState({
  name: 'held-makers',
  path: 'held-makers.json',
  store: 'json',
  format: 1,
  maxBytes: 64 * 1024,
  schema: z.strictObject({
    makers: z
      .array(
        z.strictObject({
          path: z.string().min(1).max(256),
          etag: z.string().min(1).max(128),
          ferret: z.string().min(1).max(128),
        }),
      )
      .max(200),
  }),
  onDamaged: { narrower: 'each held file is asked about alone, its maker not known' },
});

/** The raiser's two calls over the state port: read what was kept, keep what is now. */
export function heldMakersStore(state: StatePort) {
  return {
    async load(): Promise<readonly { readonly path: string; readonly etag: string; readonly ferret: string }[]> {
      const read = await state.read(heldMakersFile);
      if (!read.ok) throw new Error('who made the held changes cannot be read');
      return read.value?.makers ?? [];
    },
    async save(
      rows: readonly { readonly path: string; readonly etag: string; readonly ferret: string }[],
    ): Promise<void> {
      await state.write(heldMakersFile, { makers: [...rows] });
    },
  };
}
