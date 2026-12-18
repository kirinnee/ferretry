import { defineState } from '@ferretry/kernel/contract';
import { CauseRecordSchema } from '../causes.ts';

/**
 * The owner's stop of a ferret, while it holds: `state/ferrets/<ferret>/owner-stop.json` is the one {@link CauseRecordSchema}
 * line the owner's stop wrote, and it is gone once the owner starts the ferret again. It is its own small document, written
 * and read WHOLE, so how long `causes.jsonl` grows (or is cut) never decides whether "your stop sticks". Private to Ferrets.
 */
export const FerretOwnerStopFiles = defineState({
  name: 'owner-stop',
  path: '*/owner-stop.json',
  store: 'json',
  format: 1,
  schema: CauseRecordSchema,
  maxBytes: 4 * 1024, // one record, at most ~600 bytes
  mode: 0o600,
});
