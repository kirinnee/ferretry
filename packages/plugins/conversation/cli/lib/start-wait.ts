import { z } from 'zod';

/** The ferret's own read of why it has not started (`GET /v1/ferrets/:ferretId/start-wait`): `{ note }`, or `{}` when it is not in the start line. */
const StartWaitSchema = z.object({ note: z.string().min(1).max(300) });

/** The route a message to a ferret waiting in the start line asks, once, to say the true reason. */
export const START_WAIT_ROUTE = 'GET /v1/ferrets/:ferretId/start-wait';

/**
 * How long the extra read may take, as the client's own limit on the call: it asks a computer that is busy, and `fy send` prints
 * "queued, do not resend" only AFTER it, so a sender under a short limit of his own must never wait the ordinary minute for it.
 * A read that has not answered by then fails like any other error, and today's words stand.
 */
export const START_WAIT_TIMEOUT_MS = 2_000;

/**
 * The start line's sentence for a ferret, or `undefined` for anything else: nothing waits there, an older daemon without the
 * route (404), a refusal, an error (a read past its limit included), a shape nobody knows. Never throws: the words of a send are
 * only ever made better by it.
 */
export async function readStartWait(read: () => Promise<unknown>): Promise<string | undefined> {
  try {
    const parsed = StartWaitSchema.safeParse(await read());
    return parsed.success ? parsed.data.note : undefined;
  } catch {
    return undefined;
  }
}
