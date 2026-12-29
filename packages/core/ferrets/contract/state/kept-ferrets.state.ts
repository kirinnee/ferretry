import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FerretIdSchema } from '../ids.ts';

/**
 * `kept-ferrets.json`: the archived ferrets the owner pressed Keep for, and when. A kept one is deleted by nothing, neither by age nor by
 * `fy purge`, until the owner lets go of it, and then for one more day (`letGo`: when). It stays archived: keeping is no pin, and brings nothing back into a list. A file that cannot be
 * read deletes nothing.
 */
export const KeptFerretsFile = defineState({
  name: 'kept-ferrets',
  path: 'kept-ferrets.json',
  store: 'json',
  format: 1,
  maxBytes: 4 * 1024 * 1024, // some 70,000 ferrets at ~60 bytes each; a Keep past it is refused, and what was kept stays kept
  schema: z.strictObject({
    kept: z.record(FerretIdSchema, InstantSchema),
    letGo: z.record(FerretIdSchema, InstantSchema),
  }),
});
