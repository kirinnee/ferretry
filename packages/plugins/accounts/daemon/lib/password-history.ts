/**
 * THE PURE RULES OF AN ACCOUNT'S PASSWORD HISTORY AND USES (W4-1a): what is kept, in what order, and what falls off. No
 * store, no value: the records hold seals and names/times only. `accounts.ts` calls these inside its one transaction, so
 * a replaced seal and the record that names it change together.
 */
import {
  MAX_PASSWORD_HISTORY,
  MAX_USES,
  type PasswordHistoryRecord,
  type UseRecordSchema,
} from '../../contract/routes/password-history.ts';
import type { z } from 'zod';

type UseRecord = z.infer<typeof UseRecordSchema>;

/** The old password goes to the end (newest last); past the cap the oldest drops, and its seal is swept with the index. */
export function withReplaced(
  history: PasswordHistoryRecord[] | undefined,
  seal: string,
  replacedAt: string,
): PasswordHistoryRecord[] {
  return [...(history ?? []), { seal, replacedAt }].slice(-MAX_PASSWORD_HISTORY);
}

/** One more use, newest last, the last {@link MAX_USES} kept. */
export function withUse(uses: UseRecord[] | undefined, use: UseRecord): UseRecord[] {
  return [...(uses ?? []), use].slice(-MAX_USES);
}

/** Two accounts' uses as one list, oldest first, the newest {@link MAX_USES} kept. */
export function mergedUses(a: UseRecord[] | undefined, b: UseRecord[] | undefined): UseRecord[] {
  return [...(a ?? []), ...(b ?? [])].toSorted((x, y) => x.at.localeCompare(y.at)).slice(-MAX_USES);
}

/**
 * The newest {@link MAX_PASSWORD_HISTORY} of two accounts' histories, oldest first, each tagged with whose it was: the
 * destination's stay as they are, the source's must be resealed under the destination's key. A tie keeps the destination's.
 */
export function mergedHistory(
  keep: PasswordHistoryRecord[] | undefined,
  from: PasswordHistoryRecord[] | undefined,
): { readonly record: PasswordHistoryRecord; readonly fromSource: boolean }[] {
  return [
    ...(keep ?? []).map(record => ({ record, fromSource: false })),
    ...(from ?? []).map(record => ({ record, fromSource: true })),
  ]
    .toSorted((x, y) => x.record.replacedAt.localeCompare(y.record.replacedAt))
    .slice(-MAX_PASSWORD_HISTORY);
}
