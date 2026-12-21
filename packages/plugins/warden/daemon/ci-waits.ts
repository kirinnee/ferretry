import { MAX_BOARD_PAGE, UNFILED_PROJECT_ID, type BoardApi } from '@ferretry/plugin-board/contract';
import type { PullsApi } from '@ferretry/plugin-pulls/contract';
import type { ConversationApi } from '@ferretry/plugin-conversation/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { conflictStands, failsOnBase } from './lib/ci-waits.ts';
import type { CiPull, CiWaitsPorts, OpenPulls } from './lib/ci-waits-service.ts';
import type { LeadStill } from './lib/lead-teller.ts';
import { isTerminalStatus, type WardenSessionView } from './lib/types.ts';

/** The most pages of cards one look reads; a board larger than that is judged on the part read (fewer pull requests, never a wrong one). */
const MAX_PAGES = 4;

/**
 * The open pull requests the board's open cards link, each with the ferret that holds it (the card's assignee, else its owner).
 * A card of the Unfiled board has no project to read a repository through, and a pull request linked on two cards is one.
 * `undefined` when Board is off or a page cannot be read: nothing is judged on a half-read board. `complete` is false when the
 * board had more pages than one look reads: a pull request missing from a part-read board is not thereby over.
 */
export async function openPulls(board: BoardApi | undefined): Promise<OpenPulls | undefined> {
  if (board === undefined) return undefined;
  try {
    const seen = new Set<string>();
    const pulls: CiPull[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await board.cardsPage({
        state: 'open',
        limit: MAX_BOARD_PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const card of answer.cards) {
        if (card.projectId === UNFILED_PROJECT_ID) continue;
        for (const pr of card.links.prs) {
          const [owner, name] = pr.repo.split('/');
          if (pr.state !== 'open' || owner === undefined || name === undefined || seen.has(pr.url)) continue;
          seen.add(pr.url);
          pulls.push({
            holder: card.assignee ?? card.owner,
            project: card.projectId,
            repo: { owner, name },
            number: pr.number,
            url: pr.url,
            ...(pr.baseRefName === undefined ? {} : { base: pr.baseRefName }),
          });
        }
      }
      if (answer.nextCursor === null) return { pulls, complete: true };
      cursor = answer.nextCursor;
    }
    return { pulls, complete: false };
  } catch {
    return undefined;
  }
}

/**
 * Whether what a CI report was written about is still true, read again at the moment of delivery. A base: it still fails the check
 * on the SAME head. A conflict: the pull request still has the SAME head, still conflicts with no CI begun, and its builder is
 * still stopped. A green or moved-on read, one that did not answer and Pulls being off are no (the report is then dropped).
 */
export const stillTrueOf =
  (pulls: () => PullsApi | undefined) =>
  async (still: LeadStill, fleet: readonly WardenSessionView[]): Promise<boolean> => {
    const port = pulls();
    if (port === undefined) return false;
    if (still.kind === 'base') {
      const read = await port.ciRuns(still.project, still.repo, { branch: still.base });
      return failsOnBase(read, still.check, still.sha);
    }
    // A builder that is live again can read its own conflict: the lead need not be told.
    const holder = fleet.find(session => session.config.id === still.holder);
    if (holder !== undefined && !isTerminalStatus(holder.state.status)) return false;
    return conflictStands(await port.ciRuns(still.project, still.repo, { pr: still.pr }), still.sha, still.base);
  };

/** Pulls' own read of one head's checks (newest run per check, skipped and cancelled copies ignored); Pulls off: it did not answer. */
export const ciRunsOf =
  (pulls: () => PullsApi | undefined): CiWaitsPorts['ciRuns'] =>
  async (pull, target) => {
    const port = pulls();
    return port === undefined
      ? { kind: 'unknown', why: 'Pulls is off' }
      : await port.ciRuns(pull.project, pull.repo, target);
  };

/** The most attempts one episode makes at a builder: each is a message of its own (see {@link freshSendId}); past it nothing more is sent. */
export const MAX_BUILDER_ATTEMPTS = 12;

/** Mailbox's answers that say a message may be in the ferret's box (or may yet be typed there): never a refusal that typed nothing. */
const MAY_HAVE_TYPED: ReadonlySet<string> = new Set(['send_unconfirmed', 'session_send_failed']);

/**
 * What this ferret's Mailbox holds of one episode, read for EVERY id of the family `<base>-1` … `<base>-N` (never the local told
 * memory, which a busy look evicts): `told` when any earlier attempt may have been typed (a waiting or typed queue entry, a ledger row
 * that was not taken back, or an answer that could not be read: unknown counts as told), else `fresh` with the first id the Mailbox
 * has never seen (a taken-back id keeps its name for good, so each new attempt asks under the next one), `exhausted` once
 * {@link MAX_BUILDER_ATTEMPTS} are all used and taken back, or `unreadable` when the Mailbox could not list the queue at all.
 * It is the ONE reader of an episode's earlier sends: the builder route and the stopped-builder route both ask it.
 */
export type EpisodeSends =
  | { readonly kind: 'told' }
  | { readonly kind: 'fresh'; readonly id: string }
  | { readonly kind: 'exhausted' }
  | { readonly kind: 'unreadable' };

export async function episodeSends(
  conversation: Pick<ConversationApi, 'queue' | 'sendRecord'>,
  ferret: FerretId,
  base: string,
): Promise<EpisodeSends> {
  try {
    const queued = new Map((await conversation.queue(ferret)).messages.map(message => [message.id, message.state]));
    for (let attempt = 1; attempt <= MAX_BUILDER_ATTEMPTS; attempt += 1) {
      const id = `${base}-${attempt}`;
      const waiting = queued.has(id);
      // A queue entry that is not taken back may be typed (or was); a taken-back one is nobody's message.
      if (waiting && queued.get(id) !== 'cancelled') return { kind: 'told' };
      const row = await conversation.sendRecord(ferret, id).catch(() => 'unread' as const);
      if (row === 'unread') return { kind: 'told' };
      if (row !== undefined && row.fate !== 'cancelled') return { kind: 'told' };
      if (!waiting && row === undefined) return { kind: 'fresh', id };
    }
    return { kind: 'exhausted' };
  } catch {
    return { kind: 'unreadable' };
  }
}

/** Whether an earlier send of this episode may have reached the ferret (anything but a proof that none did). */
export const episodeTold =
  (conversation: Pick<ConversationApi, 'queue' | 'sendRecord'>): NonNullable<CiWaitsPorts['builderTold']> =>
  async (id, episodeId) => {
    const kind = (await episodeSends(conversation, id as FerretId, episodeId)).kind;
    return kind === 'told' || kind === 'unreadable';
  };

/**
 * Takes back a notice the Mailbox accepted and did not type (the answer was `queued`, `queued-for-revive` or `revived`). The
 * Mailbox's own queue holds a waiting message with NO send-ledger row until the moment it is typed, so the queue's cancel (only
 * a message still waiting, nothing of it ever typed) is the take-back; a message already handed over has a ledger row, which the
 * send cancel takes back (its effect says whether anything is left on the screen). `held`: nothing is left to be typed.
 * `unsure`: it may still be, or already was.
 */
async function takeBack(
  conversation: Pick<ConversationApi, 'cancelQueued' | 'cancelSend' | 'sendRecord'>,
  ferret: FerretId,
  sendId: string,
): Promise<'held' | 'unsure'> {
  const queued = await conversation.cancelQueued(ferret, sendId).catch(() => undefined);
  if (queued?.ok === true) {
    // Nothing of it was typed. A ledger row beside it (a refused hand-over that kept one) is taken back too.
    const row = await conversation.sendRecord(ferret, sendId).catch(() => 'unread' as const);
    if (row === undefined) return 'held';
  }
  const back = await conversation.cancelSend(ferret, sendId).catch(() => undefined);
  return back?.ok === true && (back.value.cancelEffect === 'cleared' || back.value.cancelEffect === 'not_in_pane')
    ? 'held'
    : 'unsure';
}

/**
 * The ferret holding a conflicting pull request is typed to merge the base, and ONLY when the Mailbox types it now. A send that
 * Mailbox accepts but keeps waiting (a hold on the screen that came after the check, a busy pane, a revive) would be typed
 * later, when the notice may no longer be true (the base moved, the head changed), and nothing here would check it again: so it
 * is taken back ({@link takeBack}). `held` when nothing is left to be typed (tried again with a fresh read, under a NEW send id:
 * a taken-back one is never reused); `unsure` when it may have been typed or may still be, which is settled and never sent again,
 * to this ferret or another: the Mailbox's `send_unconfirmed` and an uncertain failure are that, not a refusal. `refused` only
 * when the Mailbox said nothing was typed. Never throws.
 */
export const builderSender =
  (
    conversation: Pick<ConversationApi, 'send' | 'cancelSend' | 'cancelQueued' | 'queue' | 'sendRecord'>,
    ladderHeld: (id: string) => Promise<string | undefined>,
  ): CiWaitsPorts['builder'] =>
  async (id, message, episodeId) => {
    if ((await ladderHeld(id)) !== undefined) return 'held';
    const ferret = id as FerretId;
    const sends = await episodeSends(conversation, ferret, episodeId);
    // An earlier attempt of this episode may have been typed, whatever the local memory says: settled, never sent again.
    if (sends.kind === 'told') return 'unsure';
    if (sends.kind === 'unreadable') return 'refused';
    if (sends.kind === 'exhausted') return 'held';
    const fresh = sends.id;
    let sent: Awaited<ReturnType<typeof conversation.send>>;
    try {
      sent = await conversation.send(ferret, { kind: 'warden' }, { message, sendId: fresh, label: 'action' });
    } catch {
      // It threw somewhere inside the send: nothing says no key went.
      return 'unsure';
    }
    if (!sent.ok) return MAY_HAVE_TYPED.has(sent.error.code) ? 'unsure' : 'refused';
    const { fate, disposition } = sent.value;
    if (fate === 'unaccounted' || fate === 'timed_out') return 'unsure';
    // An echo of a send the Mailbox took back: nothing was typed by this attempt.
    if (fate === 'cancelled') return 'refused';
    if (disposition === 'sent' || disposition === 'delivered') return 'sent';
    return await takeBack(conversation, ferret, sent.value.sendId ?? fresh);
  };
