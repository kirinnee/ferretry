import { ApiError } from '@ferretry/kernel/contract';
import { type MailboxRefusal, SendDraftRefused, SendPending, SendRefused } from '../../contract/index.ts';
import { ATTACHMENT_HAND_OFF_CODE, AttachmentHandOffError } from '../../contract/index.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';

/**
 * The code a refusal answers with on the port: the route's own code, else the word the send route answers for that
 * refusal (`composer_occupied` for a draft in the way, `send_unconfirmed` for a typed send nothing proved).
 */
export const refusalCode = (error: unknown): string => {
  if (error instanceof ApiError) return error.code ?? 'send_refused';
  if (!(error instanceof SessionSendError)) return 'send_refused';
  if (error instanceof AttachmentHandOffError) return ATTACHMENT_HAND_OFF_CODE;
  if (error.failure === 'refused' && error.draft !== undefined) return 'composer_occupied';
  return (
    (
      {
        invalid: 'invalid',
        not_found: 'not_found',
        refused: 'send_refused',
        pending: 'session_launching',
        unconfirmed: 'send_unconfirmed',
        failed: 'session_send_failed',
      } as Readonly<Record<string, string>>
    )[error.failure] ?? 'send_refused'
  );
};

/** A refusal of one of the send path's acts, as the port answers it: the route's own code, and the words. */
export const actRefusal = (error: unknown): MailboxRefusal => ({
  code: refusalCode(error),
  message: error instanceof Error ? error.message : String(error),
});

/** Today's session-layer refusals (`SendRefused` and its kinds), in the send route's taxonomy. */
export const sendRefusal = (error: unknown): never => {
  if (error instanceof SendRefused) throw new SessionSendError('refused', error.message);
  throw error;
};

/**
 * The send path's own refusals (`SessionSendService`'s acts), in the send route's taxonomy: a person's draft rides along
 * so the app can act on exactly that text, and a launch still in flight is pending (503), not refused.
 */
export const sendActRefusal = (error: unknown): never => {
  if (error instanceof SendPending) throw new SessionSendError('pending', error.message);
  if (error instanceof SendDraftRefused) throw new SessionSendError('refused', error.message, error.draft);
  return sendRefusal(error);
};
