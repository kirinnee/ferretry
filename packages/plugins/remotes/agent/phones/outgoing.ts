import { type WorkerMessage, WorkerMessageSchema } from '../../contract/index.ts';

/**
 * EVERYTHING THE WORKER SENDS IS CHECKED AGAINST THE CHANNEL'S OWN TABLE FIRST. The daemon's reader fails closed: one message it cannot
 * read ends the whole link, browsers included. What reaches `send` was made from what a phone said, so the worker does not trust its
 * own parts to have cleaned it: a message that does not parse is dropped (the caller logs the KIND only), and a request that would have
 * been answered by it is still answered, with a plain refusal.
 */
export type Outgoing =
  | { readonly send: WorkerMessage; readonly dropped?: undefined }
  | { readonly dropped: WorkerMessage['t']; readonly send?: WorkerMessage };

export function checked(message: WorkerMessage): Outgoing {
  if (WorkerMessageSchema.safeParse(message).success) return { send: message };
  if (message.t === 'tree' || message.t === 'result') {
    const answer: WorkerMessage = {
      t: 'result',
      req: message.req,
      ok: false,
      sentence: 'The phone gave an answer that could not be sent.',
    };
    return WorkerMessageSchema.safeParse(answer).success
      ? { dropped: message.t, send: answer }
      : { dropped: message.t };
  }
  return { dropped: message.t };
}
