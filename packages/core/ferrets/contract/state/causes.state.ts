import { defineState } from '@ferretry/kernel/contract';
import { CauseRecordSchema } from '../causes.ts';

/**
 * Why each start, stop and revive of a ferret happened: `state/ferrets/<ferret>/causes.jsonl`, append-only, one
 * {@link CauseRecordSchema} line each, written before the act. A line that does not check is skipped on a read, never
 * repaired. Private to Ferrets.
 */
export const FerretCauseFiles = defineState({
  name: 'causes',
  path: '*/causes.jsonl',
  store: 'jsonl',
  format: 1,
  schema: CauseRecordSchema,
  mode: 0o600,
});
