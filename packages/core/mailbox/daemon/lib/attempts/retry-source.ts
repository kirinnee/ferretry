import { AGENT_ORIGIN, PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { SendRefused, type LedgerRecord, type SendLedger, type SessionId } from '../../../contract/index.ts';
import type { RenderedWords, TypedSend, TypedTextRequest } from '../../send-request.ts';
import { senderContext } from './sender-context.ts';

/** The normal send door receives the original sender and already delivered files, never a new author or force flag. */
export function retryRequest(source: LedgerRecord, sendId: string): TypedSend {
  const { sender } = senderContext(source);
  return {
    sendId,
    retryOf: source.sendId,
    message: source.message,
    origin: sender === 'human' ? PERSON_ORIGIN : AGENT_ORIGIN,
    ...(source.from === undefined ? {} : { senderSessionId: source.from }),
    ...(source.by === undefined ? {} : { by: source.by }),
    ...(source.attachmentIds === undefined ? {} : { attachmentIds: [...source.attachmentIds] }),
    ...(source.attachmentNames === undefined ? {} : { attachmentNames: [...source.attachmentNames] }),
    ...(source.replyExpected === undefined ? {} : { replyExpected: source.replyExpected }),
    ...(sender === 'daemon' ? { notice: true as const } : {}),
    ...(source.by?.kind === 'ferretry' && source.by.feature === 'Warden' ? { warden: true as const } : {}),
  };
}

/** Only an explicit id relation supplies rendered words or provenance. No banner is stripped or parsed. */
export async function retryWords(
  ledger: Pick<SendLedger, 'list'>,
  ferret: SessionId,
  request: TypedTextRequest,
): Promise<RenderedWords> {
  const source =
    request.retryOf === undefined ? undefined : (await ledger.list(ferret)).find(row => row.sendId === request.retryOf);
  if (
    source?.owner !== 'tail' ||
    source.message !== request.message ||
    (source.senderKind === 'agent' && source.from !== request.senderSessionId)
  )
    throw new SendRefused('this Retry no longer matches the original; send changed words as a new message');
  return {
    text: source.message,
    ...(source.fromName === undefined ? {} : { fromName: source.fromName }),
    retry: source,
  };
}

export function retryShape(words: RenderedWords) {
  return words.retry === undefined ? {} : { retry: words.retry };
}
