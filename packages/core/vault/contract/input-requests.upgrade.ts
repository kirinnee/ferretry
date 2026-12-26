import { z } from 'zod';

/**
 * Format 1 → 2 of `state/vault/input-requests/<id>.json`: the record learned an optional `results` list (what each secret row of a
 * many-secrets request came to) and the target kind `secrets`. Every format 1 record is already a format 2 record, so the body
 * stays as it was; the step only checks that what it was handed is a request record at all, and throws if it is not.
 */
const OldRecord = z.looseObject({
  id: z.string().min(1),
  ferret: z.string().min(1),
  raise: z.looseObject({ target: z.looseObject({ kind: z.string() }) }),
  state: z.string().min(1),
});

export const run = (old: unknown): unknown => OldRecord.parse(old);
