import type { LedgerPath, LedgerRecord } from '../../../contract/index.ts';
import type { TypedSend } from '../../send-request.ts';
import { carriedFields } from '../passive-lead.ts';
import { ferretryAuthor } from '../ferretry-author.ts';

export interface SendAcceptanceShape {
  readonly path: LedgerPath;
  readonly matchText?: string;
  readonly turn?: number;
  readonly carry?: Parameters<typeof carriedFields>[0];
  readonly retry?: LedgerRecord;
}

/** The existing acceptance metadata, kept in one place for ordinary transport and an early native offer. */
export function sendAcceptance(
  request: TypedSend,
  text: string,
  fromName: string | undefined,
  shape: SendAcceptanceShape,
  at: string,
): LedgerRecord {
  const by = request.by ?? ferretryAuthor(request);
  const row: LedgerRecord = {
    sendId: request.sendId,
    ...(request.retryOf === undefined ? {} : { retryOf: request.retryOf }),
    acceptedAt: at,
    acceptedTurn: 0,
    path: shape.path,
    message: text,
    ...carriedFields(shape.carry),
    ...(request.attachmentIds === undefined ? {} : { attachmentIds: [...request.attachmentIds] }),
    ...(shape.matchText === undefined ? {} : { matchText: shape.matchText }),
    ...(shape.turn === undefined ? {} : { turn: shape.turn }),
    fate: 'accepted',
    attempt: 1,
    attemptAt: at,
    senderKind:
      request.warden === true || request.notice === true || request.agenda === true || request.loops === true
        ? 'daemon'
        : request.senderSessionId === undefined
          ? 'human'
          : 'agent',
    ...(by === undefined ? {} : { by }),
    ...(request.parts === undefined || request.parts.length < 2
      ? {}
      : { batch: request.parts.map(part => ({ queueId: part.queueId, from: part.senderReference })) }),
    ...(request.senderSessionId === undefined ? {} : { from: request.senderSessionId }),
    ...(fromName === undefined ? {} : { fromName }),
  };
  const source = shape.retry;
  if (source === undefined) return row;
  return {
    ...row,
    retryOf: source.sendId,
    message: source.message,
    from: source.from,
    fromName: source.fromName,
    senderKind: source.senderKind,
    by: source.by,
    replyExpected: source.replyExpected,
    attachmentIds: source.attachmentIds === undefined ? undefined : [...source.attachmentIds],
    batch: source.batch === undefined ? undefined : source.batch.map(member => ({ ...member })),
  };
}
