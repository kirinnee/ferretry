import { AGENT_ORIGIN } from '@ferretry/core-ferrets/contract';
import { guestAuthor, guestCommand, guestFrame } from '../../contract/index.ts';
import type { TypedSend } from '../send-request.ts';
import { SessionSendError } from './delivery/mounts/session-send.ts';

/** What the route hands over of a guest's send; `guest.device` is the person's own word for the device. */
export interface GuestSend extends Pick<TypedSend, 'message' | 'sendId' | 'attachmentIds'> {
  readonly guest: { readonly device: string };
}

/** Refuses a guest's command to the agent, before anything is prepared or kept. */
export function refuseGuestCommand(message: string): void {
  if (guestCommand(message))
    throw new SessionSendError(
      'refused',
      'A guest cannot send a command to the agent, only a message. Nothing was sent.',
    );
}

/**
 * A guest's send as the send path takes it: the words framed as a guest's, from the daemon's lane (never the owner's) and named after the
 * device. ONLY these fields go on: it cuts no step, waits for no answer, speaks for no ferret and starts no stopped one, whatever was asked.
 */
export const guestSend = (request: GuestSend): TypedSend => ({
  sendId: request.sendId,
  message: guestFrame(request.guest.device, request.message),
  ...(request.attachmentIds === undefined ? {} : { attachmentIds: request.attachmentIds }),
  origin: AGENT_ORIGIN,
  guest: true,
  by: guestAuthor(request.guest.device),
});
