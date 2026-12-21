import type { FerretTurnAuthor } from '@ferretry/core-ferrets/contract';
import type { SendLedger, SessionId } from '../../../contract/index.ts';
import type { TurnPayload } from '../../turn-document.ts';
import type { SendEntry } from './rules.ts';
import { wordKey } from './words.ts';

/** Reserve today's real document/pointer on Main while prepared, before the attempt saves its outbound bytes. */
export function preparedTypedPayload(
  ledger: Pick<SendLedger, 'list' | 'revise'>,
  document: (ferret: SessionId, text: string, by: FerretTurnAuthor | undefined) => Promise<TurnPayload>,
  mask: (text: string) => Promise<string>,
): (ferret: SessionId, entry: SendEntry) => Promise<{ readonly text: string; readonly matchWords: string }> {
  return async (ferret, entry) => {
    const row = (await ledger.list(ferret)).find(row => row.sendId === entry.sendId);
    if (row?.owner !== 'tail' || (row.fate !== 'accepted' && row.fate !== 'queued'))
      throw new Error('this prepared send no longer owns its typed payload');
    // A crash after Main reserved the document but before the attempt appended must reuse that exact pointer.
    if ((row.path === 'turn-file' || (row.path === 'direct' && row.turn !== undefined)) && row.matchText !== undefined)
      return { text: row.matchText, matchWords: wordKey(await mask(row.matchText)) };
    const by =
      row.by ??
      (row.senderKind === 'agent'
        ? { kind: 'ferret' as const, ...(row.fromName === undefined ? {} : { name: row.fromName }) }
        : undefined);
    const payload = await document(ferret, row.message + (row.passiveBlock ?? ''), by);
    const matchWords = wordKey(await mask(payload.typed));
    const kept = await ledger.revise(ferret, entry.sendId, {
      path: payload.path,
      matchText: payload.typed,
      turn: payload.turn,
    });
    if (kept === undefined) throw new Error('the prepared typed payload could not be reserved');
    return { text: payload.typed, matchWords };
  };
}
