/**
 * "A FERRET JUST ASKED SOMETHING", ONE ANSWER FOR BOTH PAGES. A question a ferret asked stands for its first minute with no task
 * and no notice (the Warden may answer it in that time), so for that minute no line can say it waits. Without this the Agenda
 * and the first page would say "All done" / "Nothing needs you" above a ferret that is parked on a question.
 *
 * The page hands over the ferret list it ALREADY reads (a second list read every few seconds is what this must not cost). The
 * hook looks at the stored prompt (`GET /v1/ferrets/:id/prompt`, the same read the chat's card is filled from) of each ferret that
 * went idle in the last 100 seconds: a question comes out of a working turn, so such a ferret's `stateAt` is fresh. `yes`: one is
 * parked on a question. `no`: none is. `unknown`: the list is not read yet, or a prompt read failed or is still out, and a page
 * never claims "All done" on that. A device that may not read the prompt route (a limited one) is told `no`: nothing is known there
 * to wait for, and "unknown" for ever would be a page that never settles.
 *
 * There is no daemon clock in the app, so "now" is the phone's, raised to what the daemon itself said: the newest `stateAt` in the
 * list is a time the daemon had already reached, so a phone BEHIND it never sees a ferret's idle time in its own future as
 * anything but just now. What remains: a phone far AHEAD of the daemon cannot be told from a quiet daemon, so a question can stay
 * unnamed on this text for as long as the gap exceeds 100 s (the line itself does not depend on this). It asks only while the
 * page is visible, and only for the few ferrets that just went idle (none, when every ferret has long been idle).
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { z } from 'zod';

export type JustAsked = 'yes' | 'no' | 'unknown';

/** How long after a ferret went idle its question may still be held (a minute, and room for the wake after it). */
export const JUST_ASKED_WITHIN_MS = 100_000;
/** How often the page asks again while it is open and visible: a line that stays after the question was answered is wrong. */
export const JUST_ASKED_POLL_MS = 5_000;
/** The most prompts one read looks at: a machine with many ferrets all idle in the same 100 seconds is not read in full. */
const MOST_LOOKED_AT = 8;

const PROMPT_ROUTE = 'GET /v1/ferrets/:ferretId/prompt';

/** The part of a listed ferret this needs; the list's own rows carry more. */
export interface JustAskedRow {
  readonly id: string;
  readonly state: string;
  readonly stateAt: string;
}

const PromptSchema = z.looseObject({ turnState: z.string().optional() });

type JustAskedClient = Pick<PluginClient, 'call'>;

/** A refusal (the device may not read this) is not a failure to read: the status the shell puts on what it throws. */
const refused = (failure: unknown): boolean => {
  const status = typeof failure === 'object' && failure !== null ? (failure as { status?: unknown }).status : undefined;
  return status === 401 || status === 403 || status === 404;
};

/** One read of whether a ferret just asked something. Total: it never throws. */
export async function readJustAsked(
  client: JustAskedClient,
  rows: readonly JustAskedRow[],
  now: number,
): Promise<JustAsked> {
  const stamped = rows.map(row => ({ ...row, ms: Date.parse(row.stateAt) })).filter(row => !Number.isNaN(row.ms));
  const reached = stamped.reduce((newest, row) => Math.max(newest, row.ms), Number.NEGATIVE_INFINITY);
  const daemonNow = Math.max(now, reached);
  const recent = stamped
    .filter(row => row.state === 'idle' && daemonNow - row.ms < JUST_ASKED_WITHIN_MS)
    .slice(0, MOST_LOOKED_AT);
  let unknown = false;
  for (const row of recent) {
    try {
      const prompt = PromptSchema.safeParse(
        await client.call(PROMPT_ROUTE, { params: { ferretId: row.id }, quiet: true }),
      );
      if (!prompt.success) unknown = true;
      else if (prompt.data.turnState === 'needs-input') return 'yes';
    } catch (failure) {
      if (!refused(failure)) unknown = true;
    }
  }
  return unknown ? 'unknown' : 'no';
}

/**
 * The answer for a page, from the list it reads (`undefined` while that is not read: `unknown`). Asked when the list changes, while
 * the page stays open and visible, and at once when it is shown again.
 */
export function useFerretJustAsked(
  client: JustAskedClient | undefined,
  rows: readonly JustAskedRow[] | undefined,
  options: { readonly now?: () => number; readonly pollMs?: number } = {},
): JustAsked {
  const [answer, setAnswer] = useState<{ readonly rows: unknown; readonly value: JustAsked } | undefined>(undefined);
  const { now = Date.now, pollMs = JUST_ASKED_POLL_MS } = options;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` and `pollMs` are fixed for a page's life; a new client or list is a new read.
  useEffect(() => {
    if (client === undefined || rows === undefined) return undefined;
    let live = true;
    const read = async (): Promise<void> => {
      const value = await readJustAsked(client, rows, now());
      if (live) setAnswer({ rows, value });
    };
    void read();
    // A page nobody is looking at asks nothing; showing it again asks at once.
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void read();
    }, pollMs);
    const shown = (): void => {
      if (document.visibilityState !== 'hidden') void read();
    };
    document.addEventListener('visibilitychange', shown);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [client, rows]);
  if (client === undefined) return 'no';
  // An answer about an OLDER list is not an answer about this one: until it is read again, not known.
  return rows !== undefined && answer?.rows === rows ? answer.value : 'unknown';
}
