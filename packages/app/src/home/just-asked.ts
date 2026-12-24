/**
 * "A FERRET JUST ASKED SOMETHING", ONE ANSWER FOR BOTH PAGES. A question a ferret asked stands for its first minute with no task
 * and no notice (the Warden may answer it in that time), so for that minute no line can say it waits. Without this the Agenda
 * and the first page would say "All done" / "Nothing needs you" above a ferret that is parked on a question.
 *
 * The page hands over the ferret list it ALREADY reads (a second list read every few seconds is what this must not cost). The
 * hook looks at the stored prompt (`GET /v1/ferrets/:id/prompt`, the same read the chat's card is filled from) of each ferret that
 * went idle in the last 215 seconds: a question comes out of a working turn, so such a ferret's `stateAt` is fresh. `yes`: one is
 * parked on a question. `no`: none is. `unknown`: the list is not read yet, or a prompt read failed or is still out, and a page
 * never claims "All done" on that. A device that may not read the prompt route (a limited one) is told `no`: nothing is known there
 * to wait for, and "unknown" for ever would be a page that never settles.
 *
 * There is no daemon clock in the app, so "now" is the phone's, raised to what the daemon itself said: the newest `stateAt` in the
 * list is a time the daemon had already reached, so a phone BEHIND it never sees a ferret's idle time in its own future as
 * anything but just now. What remains: a phone far AHEAD of the daemon cannot be told from a quiet daemon, so a question can stay
 * unnamed on this text for as long as the gap exceeds 215 s (the line itself does not depend on this). It asks only while the
 * page is visible, and only for the few ferrets that just went idle (none, when every ferret has long been idle).
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';

export type JustAsked = 'yes' | 'no' | 'unknown';

/**
 * How long after a ferret went idle its question may still be unnamed by a line: a screen whose reading flips is told only after
 * 3 minutes (Conversation's `STAND_CAP_MS`, 180 s), and a sweep wakes every few seconds after that, so the window is the cap plus one
 * wake. A row of Conversation's tests reads this number from this file and keeps it above the cap, so they cannot drift.
 */
export const JUST_ASKED_WITHIN_MS = 215_000;
/** How often the page asks again while it is open and visible: a line that stays after the question was answered is wrong. */
export const JUST_ASKED_POLL_MS = 5_000;
/**
 * The most prompts one read looks at (newest idle first), read ONE BATCH at a time and not past the first question found. Dozens of
 * ferrets going idle within 215 seconds is an ordinary moment on a busy computer, so the limit is generous; a machine with more
 * than this all idle in the same window is still not read in full, and a read that left some out and found no question says "not
 * known", never "no".
 */
const MOST_LOOKED_AT = 24;
/** How many prompts are read at once. */
const BATCH = 8;
/**
 * How long the last settled answer is kept while the next read is out: a refresh of the list must not flip the text. Known cost: a
 * kept "no" stands until the next read is back, so on a very slow line "All done" can stay up to this long after a new question.
 */
export const JUST_ASKED_KEEP_MS = 15_000;

const PROMPT_ROUTE = 'GET /v1/ferrets/:ferretId/prompt';

/** The part of a listed ferret this needs; the list's own rows carry more. */
export interface JustAskedRow {
  readonly id: string;
  /** The ferret's lead, when it is a helper (the list's own `parent`). */
  readonly parent?: string | undefined;
  readonly state: string;
  readonly stateAt: string;
}

const PromptSchema = z.looseObject({ turnState: z.string().optional(), turnStateAt: z.string().optional() });

type JustAskedClient = Pick<PluginClient, 'call'>;

/** A refusal (the device may not read this) is not a failure to read: the status the shell puts on what it throws. */
const refused = (failure: unknown): boolean => {
  const status = typeof failure === 'object' && failure !== null ? (failure as { status?: unknown }).status : undefined;
  return status === 401 || status === 403 || status === 404;
};

/**
 * Whether the question of this ferret goes to a lead that can answer it: it is a helper, and its lead stands in the list and is not
 * stopped. That question is the lead's business for the first minutes (Conversation holds it five minutes), not the owner's, so "all
 * done" is honest for the owner meanwhile. A lead that is stopped or not in the list cannot answer: the helper counts like any ferret.
 * A lead parked on the owner is itself a row of the list and says `yes` by its own row. Judged from the WHOLE list, not the idle rows.
 */
const goesToItsLead = (row: JustAskedRow, byId: ReadonlyMap<string, JustAskedRow>): boolean => {
  const lead = row.parent === undefined ? undefined : byId.get(row.parent);
  return lead !== undefined && lead.state !== 'stopped';
};

/**
 * How long a helper's question stays its lead's business before the daemon makes a line for the owner (Conversation's
 * `HELPER_HOLD_MS`: a test of Conversation reads this number and ties them). The list says "waits for its lead" for that long.
 */
export const LEAD_HOLD_MS = 300_000;

/**
 * The ferrets that went idle in the last 215 seconds, newest first (the only ones a question can be parked on), but for a helper whose
 * lead can answer. With `withLeadHelpers` those are kept too, for the list that names who each one waits for, and they stay for the
 * hold of the lead as well (the daemon makes the owner's line only after it).
 */
export function recentIdle(
  rows: readonly JustAskedRow[],
  now: number,
  withLeadHelpers = false,
): readonly JustAskedRow[] {
  const byId = new Map(rows.map(row => [row.id, row]));
  const stamped = rows
    .filter(row => row.state === 'idle')
    .map(row => ({ row, ms: Date.parse(row.stateAt), lead: goesToItsLead(row, byId) }))
    .filter(each => !Number.isNaN(each.ms) && (withLeadHelpers || !each.lead));
  const reached = stamped.reduce((newest, each) => Math.max(newest, each.ms), Number.NEGATIVE_INFINITY);
  const daemonNow = Math.max(now, reached);
  return stamped
    .filter(each => daemonNow - each.ms < JUST_ASKED_WITHIN_MS + (each.lead ? LEAD_HOLD_MS : 0))
    .sort((a, b) => b.ms - a.ms)
    .map(each => each.row);
}

/** What a list says to this hook, by content: a list built anew with the same idle ferrets is the same list. */
const signatureOf = (rows: readonly JustAskedRow[]): string => {
  const byId = new Map(rows.map(row => [row.id, row]));
  return rows
    .filter(row => row.state === 'idle')
    .map(row => `${row.id} ${row.stateAt} ${goesToItsLead(row, byId) ? 'lead' : '-'}`)
    .sort()
    .join('\n');
};

/** One read of whether a ferret just asked something. Total: it never throws. */
export async function readJustAsked(
  client: JustAskedClient,
  rows: readonly JustAskedRow[],
  now: number,
): Promise<JustAsked> {
  const all = recentIdle(rows, now);
  const recent = all.slice(0, MOST_LOOKED_AT);
  let unknown = all.length > recent.length;
  for (let from = 0; from < recent.length; from += BATCH) {
    const said = await Promise.all(recent.slice(from, from + BATCH).map(async row => await promptOf(client, row.id)));
    if (said.includes('yes')) return 'yes';
    if (said.includes('unknown')) unknown = true;
  }
  return unknown ? 'unknown' : 'no';
}

/** Who a parked ferret waits for: its lead (a helper whose lead can answer, for the hold) or the owner. */
export type AskingKind = 'you' | 'lead';

/**
 * Which of the recent idle ferrets are parked on a question and for whom, for the list. Every one of them is read (up to 24, eight at
 * a time), a read that failed leaves that ferret unmarked, and a refusal marks none. Total: it never throws.
 */
export async function readAsking(
  client: JustAskedClient,
  rows: readonly JustAskedRow[],
  now: number,
): Promise<ReadonlyMap<string, AskingKind>> {
  const byId = new Map(rows.map(row => [row.id, row]));
  const recent = recentIdle(rows, now, true).slice(0, MOST_LOOKED_AT);
  const asking = new Map<string, AskingKind>();
  for (let from = 0; from < recent.length; from += BATCH) {
    const batch = recent.slice(from, from + BATCH);
    const said = await Promise.all(batch.map(async row => await promptRead(client, row.id)));
    batch.forEach((row, at) => {
      const read = said[at];
      if (read?.verdict !== 'yes') return;
      const since = Date.parse(read.at ?? row.stateAt);
      const waitsForLead = goesToItsLead(row, byId) && now - since < LEAD_HOLD_MS;
      asking.set(row.id, waitsForLead ? 'lead' : 'you');
    });
  }
  return asking;
}

/** One ferret's stored prompt, with the instant its turn state was stored. */
async function promptRead(
  client: JustAskedClient,
  ferretId: string,
): Promise<{ readonly verdict: JustAsked; readonly at?: string | undefined }> {
  try {
    const prompt = PromptSchema.safeParse(await client.call(PROMPT_ROUTE, { params: { ferretId }, quiet: true }));
    if (!prompt.success) return { verdict: 'unknown' };
    return { verdict: prompt.data.turnState === 'needs-input' ? 'yes' : 'no', at: prompt.data.turnStateAt };
  } catch (failure) {
    return { verdict: refused(failure) ? 'no' : 'unknown' };
  }
}

/** One ferret's stored prompt: `yes` parked on a question, `no` not, `unknown` unreadable or failed (a refusal is `no`). */
async function promptOf(client: JustAskedClient, ferretId: string): Promise<JustAsked> {
  try {
    const prompt = PromptSchema.safeParse(await client.call(PROMPT_ROUTE, { params: { ferretId }, quiet: true }));
    if (!prompt.success) return 'unknown';
    return prompt.data.turnState === 'needs-input' ? 'yes' : 'no';
  } catch (failure) {
    return refused(failure) ? 'no' : 'unknown';
  }
}

/** The polling shared by both hooks: one read of `read` per CONTENT of the list, again every few seconds while the page is visible. */
function usePolledRead<T>(
  client: JustAskedClient | undefined,
  rows: readonly JustAskedRow[] | undefined,
  read: (client: JustAskedClient, rows: readonly JustAskedRow[], now: number) => Promise<T>,
  options: { readonly now?: () => number; readonly pollMs?: number },
): T | undefined {
  const [last, setLast] = useState<
    { readonly client: JustAskedClient; readonly at: number; readonly value: T } | undefined
  >(undefined);
  const { now = Date.now, pollMs = JUST_ASKED_POLL_MS } = options;
  const newest = useRef(rows);
  newest.current = rows;
  const started = useRef(0);
  const applied = useRef(0);
  const key = rows === undefined ? undefined : signatureOf(rows);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now`, `pollMs` and `read` are fixed for a page's life; a new client or a new list CONTENT is a new read.
  useEffect(() => {
    if (client === undefined || key === undefined) return undefined;
    let live = true;
    const once = async (): Promise<void> => {
      const list = newest.current;
      if (list === undefined) return;
      started.current += 1;
      const mine = started.current;
      const value = await read(client, list, now());
      if (!live || mine < applied.current) return;
      applied.current = mine;
      setLast({ client, at: now(), value });
    };
    void once();
    // A page nobody is looking at asks nothing; showing it again asks at once.
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void once();
    }, pollMs);
    const shown = (): void => {
      if (document.visibilityState !== 'hidden') void once();
    };
    document.addEventListener('visibilitychange', shown);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [client, key]);
  return last !== undefined && last.client === client && now() - last.at <= JUST_ASKED_KEEP_MS ? last.value : undefined;
}

/**
 * The answer for a page, from the list it reads (`undefined` while that is not read). The list is compared by CONTENT (the idle
 * ferrets, id and instant), because a page may hand a new array at every draw. The last settled answer stands for 15 seconds
 * while the next read is out, so a refresh of the list never flips the text; `unknown` is only for no answer yet, or a last read
 * that failed. With no ferret idle for under 215 seconds the answer is `no` at once. A read that was started earlier never
 * replaces the answer of a later one.
 */
export function useFerretJustAsked(
  client: JustAskedClient | undefined,
  rows: readonly JustAskedRow[] | undefined,
  options: { readonly now?: () => number; readonly pollMs?: number } = {},
): JustAsked {
  const { now = Date.now } = options;
  const polled = usePolledRead(client, rows, readJustAsked, options);
  if (client === undefined) return 'no';
  if (rows !== undefined && recentIdle(rows, now()).length === 0) return 'no';
  return polled ?? 'unknown';
}

const NO_ONE: ReadonlyMap<string, AskingKind> = new Map();

/**
 * For the LIST: who each just-idle ferret that is parked on a question waits for, by ferret id (`lead`: a helper whose lead can answer,
 * for its first five minutes; `you` otherwise). Empty while nothing is known and when no ferret just went idle, and a ferret whose
 * read failed is not in it: the list adds a mark and never takes one away. The same one read per list content and the same polling as
 * `useFerretJustAsked`.
 */
export function useFerretsAsking(
  client: JustAskedClient | undefined,
  rows: readonly JustAskedRow[] | undefined,
  options: { readonly now?: () => number; readonly pollMs?: number } = {},
): ReadonlyMap<string, AskingKind> {
  const { now = Date.now } = options;
  const polled = usePolledRead(client, rows, readAsking, options);
  if (client === undefined || rows === undefined || recentIdle(rows, now(), true).length === 0) return NO_ONE;
  return polled ?? NO_ONE;
}
