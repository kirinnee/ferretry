/**
 * THE READ OF THE REQUESTS for the Inbox without an Agenda: one core route (`GET /v1/requests/rows`, the owner's), so it works with the Agenda off and calls no
 * route of a plugin. A Request is what the MACHINE marks as one (`request` on the row, `request-rows.ts`); this file never decides it.
 *
 * A read is QUIET (it never raises a passkey prompt); a refusal that wants the step-up is the caller's to show.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { z } from 'zod';
import { type AskRow, AskRowSchema, withoutTwins } from '../../../contract/v2/index.ts';

type RowsClient = Pick<PluginClient, 'call'>;

const ROUTE = 'GET /v1/requests/rows';

const AnswerSchema = z.looseObject({
  open: z.array(z.unknown()),
  ended: z.array(z.unknown()),
  later: z.array(z.unknown()).optional(),
  moreOpen: z.literal(true).optional(),
});

/** What the page draws: the Requests that wait on the owner, the ones that ended or were answered lately, and what could not be read. */
export interface RequestRows {
  /** Waiting on the owner, most urgent first, each once. */
  readonly open: readonly AskRow[];
  /** Parked until later (open, not waiting on the owner now), the one coming back first. */
  readonly later: readonly AskRow[];
  /** Ended or answered lately, newest first. */
  readonly ended: readonly AskRow[];
  /** More Requests wait than were read: a count made of these is a floor. */
  readonly moreOpen: boolean;
  /** Rows this app could not read (a newer or older daemon): counted, never dropped without a word. */
  readonly unreadable: number;
}

const rowsOf = (raw: readonly unknown[]): { readonly rows: readonly AskRow[]; readonly unreadable: number } => {
  const rows: AskRow[] = [];
  let unreadable = 0;
  for (const each of raw) {
    const parsed = AskRowSchema.safeParse(each);
    if (parsed.success) rows.push(parsed.data);
    else unreadable += 1;
  }
  return { rows: withoutTwins(rows), unreadable };
};

/** When a Later comes back: tomorrow at 9 AM on the device's own clock. */
export const laterUntil = (now: Date): string =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0).toISOString();

/** Later: park one Request until `until` (or take it back with `null`). Notices count too: an approval on the phone and an ended login are not agenda rows. */
export async function laterRequest(client: RowsClient, id: string, until: string | null): Promise<void> {
  await client.call('POST /v1/requests/:id/later', {
    params: { id },
    body: { until },
    headers: { 'x-fy-request-id': crypto.randomUUID() },
  });
}

/** Bring a parked Request back: it waits on the owner again at once. */
export const bringBackRequest = (client: RowsClient, id: string): Promise<void> => laterRequest(client, id, null);

/** Put away: take an ended login or a signed-out GitHub account off the page (the daemon refuses anything else). */
export async function putAwayRequest(client: RowsClient, id: string): Promise<void> {
  await client.call('POST /v1/requests/:id/put-away', {
    params: { id },
    headers: { 'x-fy-request-id': crypto.randomUUID() },
  });
}

export async function readRequestRows(client: RowsClient, options: { readonly quiet: boolean }): Promise<RequestRows> {
  const answer = AnswerSchema.parse(await client.call(ROUTE, { quiet: options.quiet }));
  const open = rowsOf(answer.open);
  const ended = rowsOf(answer.ended);
  const later = rowsOf(answer.later ?? []);
  return {
    open: open.rows,
    later: later.rows,
    ended: ended.rows,
    moreOpen: answer.moreOpen === true,
    unreadable: open.unreadable + ended.unreadable + later.unreadable,
  };
}
