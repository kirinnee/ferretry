/**
 * WHAT A FERRET THAT WAS STOPPED HEARS (the owner, 2026-12-30): ONE line, the same words each time, however many topics and items of it another lead
 * closed or joined while it was stopped. The line is held (it wakes nobody and starts nobody: a stopped ferret reads it when it runs, the outbox keeps
 * it for ever), carries the send id of the ferret and its LAST STOP, so every later act of the same stop repeats the same message and adds none, and
 * names nothing: the ferret reads what happened with `fy topic ls`, so a close that was taken back meanwhile can never be believed. A ferret that
 * is started and stopped again is another stop: another line. Only acts of FERRETS: what the owner closes has its own line.
 */
import { isOwner } from '../../../contract/v2/index.ts';
import type { TopicsContext } from './context.ts';
import { standing } from './other-questions.ts';

/** The one line. */
export const TIDIED_WHILE_STOPPED =
  'While you were stopped, another lead of your project closed or joined topics or items of yours. See which: fy topic ls';

/**
 * Tells the lead of what a ferret did, with the one line, when that lead stands stopped (or gone) by its record: `true` when the act is a ferret's
 * and the lead is one that stopped, so the caller says nothing more of it. `false`: the owner acted, nobody leads it, the lead did it itself, or the
 * lead lives or ended for good (then the caller's own line, as ever). A failure to tell never undoes the act.
 */
export async function tellWhileStopped(
  ctx: TopicsContext,
  lead: string | null | undefined,
  by: string | undefined,
): Promise<boolean> {
  if (
    by === undefined ||
    isOwner(by) ||
    lead === null ||
    lead === undefined ||
    lead === '' ||
    isOwner(lead) ||
    lead === by
  )
    return false;
  const stands = await standing(ctx, lead);
  if (stands.state !== 'stopped' && stands.state !== 'gone') return false;
  const stoppedAt = (await ctx.deps.ferretFacts?.(lead))?.stoppedAt;
  if (stoppedAt === undefined) return false;
  try {
    await ctx.deps.tell?.(lead, TIDIED_WHILE_STOPPED, `tidied:${lead}:${stoppedAt}`);
  } catch {
    // What was done stays done; the ferret reads it with fy topic ls when it runs.
  }
  return true;
}
