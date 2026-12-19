import type { Redaction } from '@ferretry/kernel/contract';
import type { LedgerRecord } from '../../contract/index.ts';
import { pacedMask } from './paced-mask.ts';

/**
 * The words of a send as the transcript reads back, for the send tracker. A message can be up to the body cap (48.9 MB), so
 * each text is masked through the scope's sliced `textAsync` (the Vault's always has it) with the event loop handed back
 * between slices; a scope without it masks with its own `text`. A scope that throws fails the read closed: nothing is
 * returned, never the raw words.
 */
type Words = Pick<LedgerRecord, 'message' | 'matchText'>;

/** Every record with its `message` and `matchText` masked, one text at a time, in the ledger's order. */
export async function maskedRecords<T extends Words>(
  redaction: Pick<Redaction, 'read'>,
  records: readonly T[],
): Promise<T[]> {
  return await redaction.read(async scope => {
    const text = pacedMask(scope);
    const masked: T[] = [];
    for (const record of records)
      masked.push({
        ...record,
        message: await text(record.message),
        ...(record.matchText === undefined ? {} : { matchText: await text(record.matchText) }),
      });
    return masked;
  });
}

/** The first record whose `matchText`, masked, is `masked` (what the tracker holds), or `undefined`. */
export async function recordMaskedAs<T extends Words>(
  redaction: Pick<Redaction, 'read'>,
  records: readonly T[],
  masked: string,
): Promise<T | undefined> {
  return await redaction.read(async scope => {
    const text = pacedMask(scope);
    for (const record of records) {
      if (record.matchText === undefined) continue;
      if ((await text(record.matchText)) === masked) return record;
    }
    return undefined;
  });
}
