/**
 * A MESSAGE THAT WAS NEVER SENT: the person's own message the queue gave back and nothing of which was ever typed (a Stop called
 * it off while it waited, or it is proven absent). It stands in the chat whole, says "Not sent", and one press sends it again.
 *
 * THE PRESS IS A NEW MESSAGE through the ordinary send, so it follows every rule of one: who may send, that a person's own message
 * starts a stopped ferret, and that nothing else does. Its id is worked out from the old one ({@link sentAgainAs}), so a second
 * press, a second device and a press after a lost answer all name the SAME message, and the machine keeps it once.
 */
import { readOwnMessageFiles } from '../chat/own-message-files.ts';
import type { LedgerSendRecord } from '../chat/send-ledger.ts';
import { isSessionEndedTimeout } from '../chat/send-ledger.ts';
import { startSend } from '../composer/instant-send.ts';
import type { SendOutbox } from '../composer/send-outbox.ts';

const AGAIN = /-again-(\d+)$/u;

/** The id a message goes by when it is sent once more: the same one for everybody who presses. */
export const sentAgainAs = (sendId: string): string => {
  const again = AGAIN.exec(sendId);
  return again === null ? `${sendId}-again-1` : `${sendId.slice(0, again.index)}-again-${Number(again[1]) + 1}`;
};

/** The owner's own words: no ferret, no Ferretry feature and no notice behind them. */
const isPersons = (record: LedgerSendRecord): boolean => {
  const by = record.queue?.by;
  return (
    (record.senderKind === undefined || record.senderKind === 'human') &&
    record.from === undefined &&
    record.fromName === undefined &&
    (by === undefined || (by.kind === 'owner' && by.feature === undefined))
  );
};

/** Is this the person's own message that never reached the ferret? One that MAY have landed is not: it keeps its own warning. */
export const isNotSent = (record: LedgerSendRecord): boolean =>
  record.queue?.state === 'failed' && record.fate === 'timed_out' && !isSessionEndedTimeout(record) && isPersons(record);

/** The rows without those that were sent again: the newer message stands for the old one. */
export const withoutSentAgain = (records: readonly LedgerSendRecord[]): readonly LedgerSendRecord[] => {
  if (!records.some(isNotSent)) return records;
  const ids = new Set(records.map(record => record.sendId));
  return records.filter(record => !isNotSent(record) || !ids.has(sentAgainAs(record.sendId)));
};

/** Why the last press was refused, by the message: its row was away while the new one was on its way, so the row cannot keep it. */
const refusals = new Map<string, string>();
export const sendAgainRefusal = (sendId: string): string | undefined => refusals.get(sendId);

/** Sends a message that was never sent once more, with its files. Throws the machine's own sentence when it is refused. */
export const sendNotSentAgain = async (
  where: { readonly outbox: SendOutbox | null; readonly daemonId: string; readonly ferretId: string },
  record: LedgerSendRecord,
): Promise<void> => {
  refusals.delete(record.sendId);
  // The machine wrote the list of files under the words; it writes it anew from the ids, so the words go without it.
  const listed = readOwnMessageFiles(record.message, { ferretId: where.ferretId, attachmentIds: record.attachmentIds });
  const files = (listed?.attachments ?? []).flatMap(file =>
    file.attachmentId === undefined ? [] : [{ id: file.attachmentId, name: file.filename, type: file.mime }],
  );
  const whole = listed === null || files.length !== listed.attachments.length;
  const { end } = startSend(
    { ...where, api: undefined },
    {
      id: sentAgainAs(record.sendId),
      message: whole ? record.message : listed.message,
      attachmentIds: whole ? [] : files.map(file => file.id),
      ...(whole ? {} : { attachmentNames: files.map(file => file.name), uploaded: files }),
      files: [],
      interrupt: false,
      references: [],
      clear: undefined,
    },
  );
  const ended = await end;
  if (ended.ok) return;
  const sentence = ended.cause instanceof Error && ended.cause.message !== '' ? ended.cause.message : 'It was refused.';
  refusals.set(record.sendId, sentence);
  throw ended.cause instanceof Error ? ended.cause : new Error(sentence);
};
