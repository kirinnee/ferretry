import { z } from 'zod';

/** The ferret's own read of why it has not started (`GET /v1/ferrets/:ferretId/start-wait`): `{ note }`, or `{}` when it is not in the start line. */
const StartWaitSchema = z.object({ note: z.string().min(1).max(300) });

/** The route a message to a ferret waiting in the start line asks, once, to say the true reason. */
export const START_WAIT_ROUTE = 'GET /v1/ferrets/:ferretId/start-wait';

/**
 * The start line's sentence for a ferret, or `undefined` for anything else: nothing waits there, an older daemon without the
 * route (404), a refusal, an error, a shape nobody knows. Never throws: the words of a send are only ever made better by it.
 */
export async function readStartWait(read: () => Promise<unknown>): Promise<string | undefined> {
  try {
    const parsed = StartWaitSchema.safeParse(await read());
    return parsed.success ? parsed.data.note : undefined;
  } catch {
    return undefined;
  }
}
