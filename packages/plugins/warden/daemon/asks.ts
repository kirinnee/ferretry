import { createHash } from 'node:crypto';
import { type FerretId, FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { type Instant, InstantSchema } from '@ferretry/std';
import {
  type AskRow,
  type AsksApiV2,
  ASK_STATES,
  type HarnessPromptKind,
  type AskId,
  type RaiseInput,
  NOTICE_BUZZ_URGENCY,
  isOwner,
  clipAtWord,
  type RaiseKey,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import { findAll, requestIdOf } from './ask-reads.ts';
import { ORPHANS_ENTRY, type OrphanItem } from './lib/orphan-item.ts';
import { STUCK_WORK_ENTRY, type StuckItem } from './lib/stuck-item.ts';
import type { RestingItem } from './lib/stuck-work.ts';
import type {
  AgendaBoardInput,
  WardenAgendaPort,
  WardenAgendaWrite,
  WardenEscalationBoard,
  WardenEscalationRaise,
} from './lib/index.ts';
import type { AgendaSource } from './lib/protocol.ts';
import type {
  ListedNoticesStore,
  MachineAgendaPort,
  MachineEpisodeCloser,
  MachineEpisodePort,
  MachineRaise,
} from './lib/machine-notices.ts';
import { parseWardenEscalationSourceRef } from './lib/escalation.ts';
import type { AutoMoveSessionMemory } from './lib/auto-move.ts';
import type { OldNotice } from './lib/old-notices.ts';
import {
  LEAVE_HERE,
  pickOf,
  type MoveProposal,
  type MoveProposalWords,
  proposalKey,
  proposalOfKey,
} from './lib/move-proposal.ts';

/** The reason the Warden closes a notice with: one that closed any other way was the owner's own decision. */
const WARDEN_CLOSE_REASON = 'source-gone';

/** A Warden dialog notice's raise key: `f.<ferret>.warden-dialog:<dialog id>`. */
const DIALOG_NOTICE_KEY = /^f\.([A-Za-z0-9_-]+)\.warden-dialog:(.+)$/u;

/** The plugin id Asks records as the raiser of Conversation's prompt asks. */
const CONVERSATION_RAISER = 'conversation';

/** One line of at most `max` characters, cut at a word (never within one) and ending in an ellipsis; `-` when nothing is said. */
const oneLine = (text: string, max: number): string => clipAtWord(text, max) || '-';

/**
 * What a machine notice's details say: the subject first when it says more than the title (a notice that has no title of its own
 * uses the subject AS its title, and repeating it would only say the same thing twice), then the feature's own details.
 */
const detailsOf = (request: { readonly title?: string; readonly subject: string; readonly context?: string }): string =>
  [request.title === undefined || request.title === request.subject ? undefined : request.subject, request.context]
    .filter((part): part is string => part !== undefined && part !== '')
    .join('\n\n');

/**
 * A per-ferret key: `f.<ferret>.<sourceRef>`. A ferret id has no `.`, and a notice's ref starts `warden:` (a flag's)
 * or `warden-` (the auto-revive breaker's).
 */
const PER_FERRET = /^f\.([A-Za-z0-9_-]+)\.(warden[:-].+)$/u;

/** Whether a notice is about the machine (one for every ferret the fault names), not about one ferret. */
const isFleetNotice = (sourceRef: string): boolean => parseWardenEscalationSourceRef(sourceRef)?.scope === 'fleet';

/**
 * A warden notice's own identity (`warden:ask:…`) as an Asks raise key. A key names ONE ask machine-wide, while today
 * each board was one ferret's own, so a notice about one ferret carries that ferret in its key (`f.<ferret>.<sourceRef>`):
 * two ferrets stuck the same way are two asks. A machine-wide (`fleet`) notice is one ask whatever board it lands on, so
 * its ref is the key as it is. A key that fits Asks' alphabet is used as it is, so the same notice finds itself again
 * after a restart and `refOf` reads the ref back out of it; a longer or odder one is hashed, and remembered for the life
 * of this process so the board can name it back.
 */
export class NoticeEntries {
  private readonly originals = new Map<string, string>();

  entryOf(sourceRef: string, ferret: string): RaiseKey {
    const key = isFleetNotice(sourceRef) ? sourceRef : `f.${ferret}.${sourceRef}`;
    const direct = RaiseKeySchema.safeParse(key);
    if (direct.success) return direct.data;
    const hashed = `w-${createHash('sha256').update(key).digest('hex').slice(0, 40)}`;
    this.originals.set(hashed, sourceRef);
    return hashed;
  }

  refOf(entry: string): string {
    return PER_FERRET.exec(entry)?.[2] ?? this.originals.get(entry) ?? entry;
  }
}

const sourceOf = (ask: AskRow): AgendaSource => {
  if (ask.type === 'task') return 'task';
  return ask.raisedBy === 'agent' && ask.type !== 'notice' ? 'question' : 'agent-raised';
};

/** One of the Warden's own open machine notices, as the surfaces say it. */
export interface OpenMachineNotice {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly since: Instant;
  /** A task: it waits on the owner. A plain notice only informs. */
  readonly needsOwner: boolean;
}

/** One of the Warden's own open notices about one ferret, as the status says it. */
export interface OpenFerretNotice {
  readonly id: string;
  readonly ferret: FerretId;
  readonly title: string;
  readonly why: string;
  readonly since: Instant;
}

/**
 * How the raise key of a notice that sits on a ferret begins: `f.<ferret>.…`, `w-…` when that did not fit a key ({@link NoticeEntries}), or
 * the escalation about several ferrets, which sits on one of them.
 */
const FERRET_KEYS = [
  RaiseKeySchema.parse('f.'),
  RaiseKeySchema.parse('w-'),
  RaiseKeySchema.parse('warden:ask:fleet:'),
] as const;

/** The most ferret notices the status carries: the newest. As he closes them the older ones come up, so none is lost and the read stays small. */
export const FERRET_NOTICES_MAX = 20;

/** The urgency of a notice that does not ask for the phone: one below the line Access buzzes from. */
const QUIET_NOTICE_URGENCY = NOTICE_BUZZ_URGENCY - 1;

/** A plain notice on one ferret's board that no flag stands behind; `ping` is the one thing that buzzes the phone. */
interface WardenNotice {
  readonly sourceRef: string;
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly context: string;
  readonly ping?: true;
}

/** What a notice says, as one ask: the Warden's words, bounded to what Asks takes. */
interface NoticeWords {
  readonly subject: string;
  readonly why: string;
  readonly howToResolve: string;
  readonly context: string | undefined;
}

/**
 * The warden's notices are Asks: a plain notification the daemon raises (`raisedBy: daemon`) about one ferret or about
 * the machine, kept ONE per raise key. A STANDING raise: while the notice is open its wording is replaced in place (nothing
 * written when it is the same); once the owner closed it, a raise makes a NEW ask. Each act carries a request id minted
 * from what it says, so a retry is a replay and never a second ask.
 */
export class AsksWardenAgenda implements WardenAgendaPort {
  constructor(
    private readonly asks: AsksApiV2,
    private readonly entries: NoticeEntries,
    /** Told why a board could not be read: the answer stays 'unreadable', and the reason is no longer lost. */
    private readonly onUnreadable: (sessionId: string, reason: string) => void = () => {},
  ) {}

  private unreadable(sessionId: string, error: unknown): undefined {
    try {
      this.onUnreadable(sessionId, error instanceof Error ? error.message : String(error));
    } catch {
      // Saying why must never turn an unreadable board into a thrown sweep.
    }
    return undefined;
  }

  private async openOn(sessionId: string): Promise<readonly AskRow[]> {
    return await findAll(this.asks, { in: `ferret:${sessionId}`, state: ['open'] });
  }

  /** The notices standing under one raise key. */
  private async openByKey(key: RaiseKey): Promise<readonly AskRow[]> {
    return await findAll(this.asks, { key, state: ['open'] });
  }

  /**
   * Raises (or re-words) the one standing notice for `key`. The request id names the key, the wording and the STATE of
   * the latest ask the key made (its id, state and version, which changes on every write and on close): a retry of the
   * same act is a replay, while a re-word back to an older wording, or a cause that comes back after its ask closed, is new.
   */
  private async raiseStanding(key: RaiseKey, input: RaiseInput): Promise<AskId> {
    const {
      rows: [latest],
    } = await this.asks.find({ key, state: [...ASK_STATES], limit: 1 });
    const version = latest === undefined ? undefined : (await this.asks.show(latest.id))?.version;
    const requestId = requestIdOf(
      'raise',
      key,
      latest?.id ?? 'none',
      latest?.state ?? 'none',
      String(version ?? 'none'),
      JSON.stringify(input),
    );
    return await this.asks.raise(input, { requestId, raiseKey: key, mode: 'standing' });
  }

  private async close(rows: readonly { readonly id: AskId }[]): Promise<void> {
    for (const ask of rows)
      await this.asks.close(ask.id, { reason: WARDEN_CLOSE_REASON }, { requestId: requestIdOf('close', ask.id) });
  }

  /** A notice buzzes the phone exactly when it says `ping`: Asks reads the buzz off the urgency, Access buzzes once per ask. */
  private noticeInput(
    about: RaiseInput['about'],
    words: NoticeWords,
    ping: boolean,
    kind: 'notice' | 'task' = 'notice',
  ): RaiseInput {
    return {
      kind,
      title: oneLine(words.subject, 240),
      why: oneLine(words.why, 2_048),
      howToResolve: oneLine(words.howToResolve, 2_048),
      ...(words.context === undefined || words.context === '' ? {} : { context: words.context }),
      raisedBy: 'daemon',
      urgency: ping ? NOTICE_BUZZ_URGENCY : QUIET_NOTICE_URGENCY,
      about,
    };
  }

  /** The ref a daemon notice was raised for, read back from its raise key; a notice this process never saw is named by its key. */
  private async refOfRow(ask: AskRow): Promise<string | null> {
    if (ask.raisedBy !== 'daemon') return null;
    return this.entries.refOf((await this.asks.show(ask.id))?.raiseKey ?? ask.id);
  }

  async board(sessionId: string): Promise<WardenEscalationBoard | undefined> {
    try {
      const open = await this.openOn(sessionId);
      return {
        sessionId,
        items: await Promise.all(
          open.map(async ask => ({
            source: sourceOf(ask),
            sourceRef: await this.refOfRow(ask),
            raisedBy: ask.raisedBy,
          })),
        ),
      };
    } catch (error) {
      return this.unreadable(sessionId, error);
    }
  }

  /** What the agenda view reads: the same open asks, restated as today's board rows. */
  async feed(sessionId: string): Promise<AgendaBoardInput | undefined> {
    try {
      const open = await this.openOn(sessionId);
      return {
        sessionId,
        parseErrors: 0,
        items: await Promise.all(
          open.map(async ask => {
            const sourceRef = await this.refOfRow(ask);
            return {
              id: ask.id,
              source: sourceOf(ask),
              subject: ask.title,
              why: ask.title,
              waitingSince: ask.at,
              howToResolve: 'Open the ask and answer it.',
              raisedBy: ask.raisedBy,
              ...(sourceRef === null ? {} : { sourceRef }),
            };
          }),
        ),
      };
    } catch (error) {
      return this.unreadable(sessionId, error);
    }
  }

  async raise(sessionId: string, request: WardenEscalationRaise): Promise<WardenAgendaWrite> {
    try {
      const key = this.entries.entryOf(request.sourceRef, sessionId);
      if ((await this.openByKey(key)).length > 0) return 'unchanged';
      await this.raiseStanding(
        key,
        this.noticeInput(
          { kind: 'ferret', ref: sessionId },
          {
            subject: request.subject,
            why: request.why,
            howToResolve: request.howToResolve,
            context: request.context,
          },
          request.ping === true,
        ),
      );
      return 'created';
    } catch {
      return 'rejected';
    }
  }

  /**
   * The one approval for moving a ferret to another login ("Move X to Y?"), raised once per proposal: the raise key IS the
   * proposal (`move-proposal.ts`), so the same one asked again is the same ask, and the owner's answer reaches
   * `approveMove` with everything needed to make the move. Throws, in the Asks port's own words, when it is refused.
   */
  async proposeMove(proposal: MoveProposal, words: MoveProposalWords): Promise<void> {
    const key = proposalKey(proposal);
    if (key === undefined) throw new Error('its login names cannot be written into an approval');
    await this.asks.raise(
      {
        // With logins to pick from the card is a CHOICE (one press moves), else the old yes or no.
        kind: words.options === undefined ? 'permission' : 'choice',
        ...(words.options === undefined ? {} : { options: words.options.map(option => ({ ...option })) }),
        title: oneLine(words.title, 240),
        why: oneLine(words.why, 2_048),
        // The trigger's own sentence is the FIRST line: the answer reads it back (`moveApprovals`), the points after it are for the owner.
        ...(words.because === undefined
          ? {}
          : { context: [oneLine(words.because, 2_048), '', ...(words.details ?? [])].join('\n') }),
        recommendation: oneLine(words.recommendation, 2_048),
        howToResolve: oneLine(words.howToResolve, 2_048),
        raisedBy: 'daemon',
        urgency: 2,
        about: { kind: 'ferret', ref: proposal.sessionId },
      },
      // The words are part of the request id: the same approval asked again in new words (after an update) is answered with the ask it
      // already holds, never refused as a changed replay.
      { requestId: requestIdOf('raise', key, JSON.stringify(words)), raiseKey: RaiseKeySchema.parse(key) },
    );
  }

  /**
   * Closes the open question "Move X to Y?" of a ferret whose login ENDED, because the login works again: what it asked about no longer holds.
   * An answer already given is never touched, and a question of another trigger or another login is left as it is. With `askId`: that one question of
   * this ferret and login, whatever asked it (the hour it was asked in is over).
   */
  async withdrawMove(sessionId: string, from: string, askId?: string): Promise<void> {
    const rows = await findAll(this.asks, {
      in: `ferret:${sessionId}`,
      type: ['permission', 'choice'],
      state: ['open'],
    });
    const own: { readonly id: AskId }[] = [];
    for (const row of rows) {
      const proposal = proposalOfKey((await this.asks.show(row.id))?.raiseKey);
      if (
        proposal?.sessionId === sessionId &&
        proposal.from === from &&
        (askId === undefined ? proposal.trigger === 'login_ended' : row.id === askId)
      )
        own.push(row);
    }
    await this.close(own);
  }

  /**
   * Resolve exact approvals, including archived answers, for a ferret and source login. Never close an approval here.
   * Missing rows, missing answer actors and unread pages are unknown: callers must hold, never move or re-ask.
   */
  async moveApprovals(
    sessionId: string,
    from: string,
    sinceMs = 0,
    askId?: string,
  ): Promise<{
    readonly open: number;
    readonly rejected: boolean;
    readonly approval?: NonNullable<AutoMoveSessionMemory['proposed']>;
    readonly answeredYes?: {
      readonly askId: string;
      readonly raiseKey: string;
      readonly at: string;
      /** The login the owner picked in a choice card (the key names the one the Warden proposed). */
      readonly chose?: string;
    };
  }> {
    const rows =
      askId === undefined
        ? await findAll(this.asks, {
            in: `ferret:${sessionId}`,
            type: ['permission', 'choice'],
            state: [...ASK_STATES],
          })
        : [{ id: askId as AskId }];
    let open = 0;
    let approval: NonNullable<AutoMoveSessionMemory['proposed']> | undefined;
    let answeredYes: { askId: string; raiseKey: string; at: string; chose?: string } | undefined;
    let chose: string | undefined;
    for (const row of rows) {
      const full = await this.asks.show(row.id);
      if (full === undefined) throw new Error('a move approval could not be read');
      const proposal = proposalOfKey(full.raiseKey);
      if (proposal === undefined || proposal.sessionId !== sessionId || proposal.from !== from) {
        if (askId !== undefined) throw new Error('the recorded move approval has a different identity');
        continue;
      }
      const raised = Date.parse(full.at);
      if (!Number.isFinite(raised)) throw new Error('the move approval has no readable raise time');
      if (raised < sinceMs) continue;
      chose = undefined;
      let rejected = false;
      let rejectedAt: string | undefined;
      let yes = false;
      if (full.state !== 'open') {
        // Clear has a distinct act in Asks, including its actual actor; closeReason alone cannot distinguish a lead.
        const answers = await this.asks.answers({ ask: row.id });
        if (answers.next !== null || answers.rows.length > 1) throw new Error('the move approval answer is ambiguous');
        const answer = answers.rows[0];
        if (answer !== undefined) {
          const picked = answer.answer.effect === 'choose' ? answer.answer.choice : undefined;
          rejected =
            isOwner(answer.by) &&
            (answer.answer.effect === 'reject' || answer.answer.effect === 'dismiss' || picked === LEAVE_HERE);
          if (rejected) rejectedAt = answer.at;
          yes =
            isOwner(answer.by) &&
            (answer.answer.effect === 'approve' || (picked !== undefined && picked !== LEAVE_HERE));
          if (yes && picked !== undefined) chose = pickOf(picked).login;
        } else if (full.answeredBy !== undefined && full.answer !== undefined) {
          const stored = full.answer as { readonly effect?: unknown; readonly choice?: unknown };
          const effect = stored.effect;
          const picked = effect === 'choose' && typeof stored.choice === 'string' ? stored.choice : undefined;
          if (effect !== 'approve' && effect !== 'reject' && effect !== 'dismiss' && picked === undefined)
            throw new Error('the stored move approval answer is ambiguous');
          rejected = isOwner(full.answeredBy) && (effect === 'reject' || effect === 'dismiss' || picked === LEAVE_HERE);
          if (rejected) rejectedAt = full.closedAt;
          yes = isOwner(full.answeredBy) && (effect === 'approve' || (picked !== undefined && picked !== LEAVE_HERE));
          if (yes && picked !== undefined) chose = pickOf(picked).login;
        } else if (
          full.closeReason !== 'source-gone' &&
          full.closeReason !== 'withdrawn' &&
          full.closeReason !== 'superseded' &&
          full.closeReason !== 'expired'
        ) {
          throw new Error('the move approval answer actor could not be read');
        }
      }
      if (rejected && (rejectedAt === undefined || !Number.isFinite(Date.parse(rejectedAt))))
        throw new Error('the owner rejection time could not be read');
      if (full.state === 'open') open += 1;
      if (yes && askId !== undefined && full.raiseKey !== undefined)
        answeredYes = {
          askId: full.id,
          raiseKey: full.raiseKey,
          at: full.at,
          ...(chose === undefined ? {} : { chose }),
        };
      if (
        (full.state === 'open' || rejected) &&
        (approval === undefined ||
          (rejected &&
            (!approval.rejected || Date.parse(rejectedAt ?? '') >= Date.parse(approval.rejectedAt ?? approval.at))))
      )
        approval = {
          askId: full.id,
          raiseKey: full.raiseKey,
          ...(full.context === undefined ? {} : { because: full.context.split('\n', 1)[0] ?? full.context }),
          at: full.at,
          from,
          trigger: proposal.trigger,
          ...(rejected ? { rejected: true, rejectedAt } : {}),
        };
    }
    return {
      open,
      rejected: approval?.rejected === true,
      ...(approval === undefined ? {} : { approval }),
      ...(answeredYes === undefined ? {} : { answeredYes }),
    };
  }

  /** A plain notice on one ferret's board that no flag stands behind (the auto-revive breaker's). */
  async notice(sessionId: string, notice: WardenNotice): Promise<WardenAgendaWrite> {
    return (await this.noticeOutcome(sessionId, notice)).write;
  }

  /** {@link notice}, and WHY when it was refused (the Asks port's own sentence, such as a full board). */
  async noticeOutcome(
    sessionId: string,
    notice: WardenNotice,
  ): Promise<{ readonly write: WardenAgendaWrite; readonly reason?: string }> {
    try {
      const key = this.entries.entryOf(notice.sourceRef, sessionId);
      if ((await this.openByKey(key)).length > 0) return { write: 'unchanged' };
      await this.raiseStanding(key, this.noticeInput({ kind: 'ferret', ref: sessionId }, notice, notice.ping === true));
      return { write: 'created' };
    } catch (error) {
      return { write: 'rejected', reason: error instanceof Error ? oneLine(error.message, 240) : 'it was refused' };
    }
  }

  /**
   * The ONE item on the machine board that lists every orphaned card nobody can be messaged about (a standing raise
   * keyed `warden.orphans`): the same item while the list changes, nothing written when it is the same. It never pings:
   * a card whose lead can be told is told there (`orphans.ts`), so what is listed is only what has no lead above it, and the
   * design buzzes the phone for owner-only things alone. `undefined` closes it. An item that is not open (the owner tapped "Got it") is raised again only for `announce`: a card joined
   * the list. A refusal throws: the sweep says why and tries again next time.
   */
  async standingOrphans(item: OrphanItem | undefined, announce: boolean): Promise<void> {
    const key = RaiseKeySchema.parse(ORPHANS_ENTRY);
    if (item === undefined) return await this.close(await this.openByKey(key));
    if (!announce && (await this.openByKey(key)).length === 0) return;
    await this.raiseStanding(key, this.noticeInput({ kind: 'machine' }, { ...item }, false));
  }

  /**
   * The ONE item on the machine board that lists every stuck task and agenda item (a standing raise keyed `warden.stuck-work`),
   * kept as `standingOrphans` keeps its list: the same item while the rows change, nothing written when it is the same, closed
   * when `undefined`, raised again after the owner closed it only for `announce` (a row joined). Quiet: it never pings. A refusal throws.
   */
  async standingStuck(item: StuckItem | undefined, announce: boolean): Promise<void> {
    const key = RaiseKeySchema.parse(STUCK_WORK_ENTRY);
    if (item === undefined) return await this.close(await this.openByKey(key));
    if (!announce && (await this.openByKey(key)).length === 0) return;
    await this.raiseStanding(key, this.noticeInput({ kind: 'machine' }, { ...item }, false));
  }

  /**
   * The open agenda items that rest on their ferret, as the way up reads them: a question or request a ferret raised (never a
   * notice or a topic) that the owner answered and the ferret has not closed, and that is not snoozed: the selection Agenda's rest
   * nudge makes. An `agenda` that waits on its ferret was answered and already holds what came of it: it sleeps, nothing is stuck.
   * THROWS when Asks cannot be read.
   */
  async restingItems(): Promise<readonly RestingItem[]> {
    const rows = await findAll(this.asks, { in: 'machine', state: ['open'] });
    return rows.flatMap(row =>
      row.waiting === 'ferret' &&
      row.raisedBy === 'agent' &&
      row.type !== 'notice' &&
      row.type !== 'topic' &&
      row.type !== 'agenda' &&
      row.from !== undefined
        ? [{ id: row.id as string, ref: row.ref, title: row.title, ferret: row.from }]
        : [],
    );
  }

  /**
   * The machine notices the Warden keeps ONE of per cause (`machine-notices.ts`): "these ferrets are stuck on an unsent
   * message", "these ferrets have stuck inboxes". Each is one standing notice on the machine, keyed by its ref: the
   * same item while the list changes, nothing written when it is the same, raised again after the owner closed it only
   * when a member JOINED (one not listed before, across restarts: `listed` is kept on disk), and closed when the cause clears. A refusal throws.
   */
  machineNotices(listed: ListedNoticesStore): MachineAgendaPort & MachineEpisodePort & MachineEpisodeCloser {
    return {
      raiseOrUpdate: async (ref: string, request: MachineRaise, members: readonly string[] = []) => {
        const key = RaiseKeySchema.parse(ref);
        const before = await listed.read(ref);
        // NOT migrated, on purpose: the per-ferret dismissals of the old build. The worst case is ONE quiet notice, once, after the update.
        // A member is news only when its ferret was not listed before in ANY spelling: a bare id (an older build) turning into
        // `id#episode` is the same matter, and so is the other way round; a NEW episode of the same ferret is news.
        const ferretOf = (member: string): string => member.split('#')[0] ?? member;
        const listedBefore = (member: string): boolean =>
          before.has(member) ||
          before.has(ferretOf(member)) ||
          (!member.includes('#') && [...before].some(held => ferretOf(held) === member));
        const announce = members.some(member => !listedBefore(member));
        if (!announce && (await this.openByKey(key)).length === 0) {
          // Nothing to raise (the owner closed it for these members), but the members as they are now are recorded, so the NEXT
          // real episode of any of them is told.
          await listed.write(ref, members);
          return;
        }
        await this.raiseStanding(key, this.machineInput(request));
        await listed.write(ref, members);
      },
      resolve: async (ref: string) => {
        await this.close(await this.openByKey(RaiseKeySchema.parse(ref)));
        await listed.forget(ref);
      },
      raiseOnce: async (ref: string, request: MachineRaise, episode: string) => {
        // A PLAIN key (not a standing one) names its ask for life: the second raise of an episode is answered with the ask it
        // already holds, closed or not, so a dismissal is final for its episode and Asks, not a read, decides it.
        const key = RaiseKeySchema.parse(`${ref}:${episode}`);
        await this.asks.raise(
          this.noticeInput(
            { kind: 'machine' },
            {
              subject: request.title ?? request.subject,
              why: request.why,
              howToResolve: request.howToResolve,
              context: detailsOf(request),
            },
            request.ping === true,
          ),
          { requestId: requestIdOf('raise-once', key, JSON.stringify(request)), raiseKey: key },
        );
      },
      resolveEpisodes: async (ref: string) => {
        // Every OPEN notice of every episode under the ref, read from Asks now: nothing here remembers what was raised.
        await this.close(await findAll(this.asks, { keyPrefix: RaiseKeySchema.parse(`${ref}:`), state: ['open'] }));
      },
      standing: async (ref: string) => {
        const rows = await findAll(this.asks, {
          keyPrefix: RaiseKeySchema.parse(`${ref}:`),
          state: [...ASK_STATES],
        });
        if (rows.length === 0) return { raised: false, open: false };
        if (rows.some(row => row.state === 'open')) return { raised: true, open: true };
        // A close time that cannot be read is no time: the caller treats the notice as closed just now.
        const closed: number[] = [];
        for (const row of rows) {
          const closedAt = (await this.asks.show(row.id))?.closedAt;
          const ms = closedAt === undefined ? Number.NaN : Date.parse(closedAt);
          if (!Number.isFinite(ms)) return { raised: true, open: false };
          closed.push(ms);
        }
        return { raised: true, open: false, closedAtMs: Math.max(...closed) };
      },
    };
  }

  /**
   * Whether CONVERSATION's own ask for THIS prompt (`promptId`: the dialog's or the permission request's own id, a card of `kind`)
   * is OPEN: then the owner already has the one Inbox item for the wait. Which asks are a harness wait's, which card and which prompt
   * is Asks' one rule, on the row (`harnessPrompt`, `harnessPromptKind`, `harnessPromptId`); the search lists only OPEN asks, and the
   * Warden's own notice for the same dialog carries the same flags, so the raiser is read as well. An ask that names another prompt
   * (or none) is not it. `false` is a definite "no ask"; anything unreadable THROWS, so a caller never takes a failed read for an answer.
   */
  async conversationAskOpen(sessionId: string, kind: HarnessPromptKind, promptId: string): Promise<boolean> {
    return (await this.openOn(sessionId)).some(
      ask => ask.raiser === CONVERSATION_RAISER && ask.harnessPromptKind === kind && ask.harnessPromptId === promptId,
    );
  }

  /**
   * What the latest notice under `sourceRef` on a ferret's board is: `open`; `dismissed` (closed by anyone but the Warden: the owner's
   * own decision); or `none` (never raised, or closed by the Warden itself, whose close reason is `source-gone`). THROWS when unreadable.
   */
  async noticeStanding(sessionId: string, sourceRef: string): Promise<'open' | 'dismissed' | 'none'> {
    const {
      rows: [latest],
    } = await this.asks.find({ key: this.entries.entryOf(sourceRef, sessionId), state: [...ASK_STATES], limit: 1 });
    if (latest === undefined) return 'none';
    if (latest.state === 'open') return 'open';
    const full = await this.asks.show(latest.id);
    if (full === undefined) throw new Error('a notice could not be read back');
    return full.closeReason === WARDEN_CLOSE_REASON ? 'none' : 'dismissed';
  }

  /**
   * Every OPEN Warden dialog notice on the machine (key `f.<ferret>.warden-dialog:<dialog id>`), read from Asks by the key prefix and
   * never from memory. The row's `harnessPrompt` flag (Asks' one rule) picks those out of the Warden's per-ferret notices, so only they
   * are read back. THROWS when it cannot be read.
   */
  async openDialogNotices(): Promise<readonly { readonly sessionId: string; readonly dialogId: string }[]> {
    const rows = (await findAll(this.asks, { keyPrefix: RaiseKeySchema.parse('f.'), state: ['open'] })).filter(
      row => row.harnessPrompt !== undefined,
    );
    const found: { sessionId: string; dialogId: string }[] = [];
    for (const row of rows) {
      const full = await this.asks.show(row.id);
      if (full === undefined) throw new Error('an open notice could not be read back');
      const parsed = DIALOG_NOTICE_KEY.exec(full.raiseKey ?? '');
      if (parsed?.[1] !== undefined && parsed[2] !== undefined)
        found.push({ sessionId: parsed[1], dialogId: parsed[2] });
    }
    return found;
  }

  /** Closes the notice standing under `sourceRef` on a ferret's board (none standing is fine). Unlike {@link resolveSource} it THROWS when it cannot. */
  async closeNotice(sessionId: string, sourceRef: string): Promise<void> {
    await this.close(await this.openByKey(this.entries.entryOf(sourceRef, sessionId)));
  }

  /** The words of a machine notice, from what a feature says. */
  private machineInput(request: MachineRaise): RaiseInput {
    return this.noticeInput(
      { kind: 'machine' },
      {
        subject: request.title ?? request.subject,
        why: request.why,
        howToResolve: request.howToResolve,
        context: detailsOf(request),
      },
      request.ping === true,
      // Something the owner must DO is an ask waiting on them (the Agenda's "Needs an answer"), not an update.
      request.needsOwner === true ? 'task' : 'notice',
    );
  }

  /**
   * Every OPEN notice (type `notice`, never a permission or an ask that needs an answer) the Warden raised, about a ferret or about
   * the machine, as the clean-up of old notices reads them (`old-notices.ts`). THROWS when Asks cannot be read: nothing is closed then.
   */
  async openOldNotices(): Promise<readonly OldNotice[]> {
    const rows = [
      ...(await findAll(this.asks, { keyPrefix: RaiseKeySchema.parse('f.'), type: ['notice'], state: ['open'] })),
      // A long or odd key was hashed (`w-…`, see `NoticeEntries`): it starts with neither `f.` nor `warden`.
      ...(await findAll(this.asks, { keyPrefix: RaiseKeySchema.parse('w-'), type: ['notice'], state: ['open'] })),
      ...(await findAll(this.asks, {
        in: 'machine-own',
        keyPrefix: RaiseKeySchema.parse('warden'),
        type: ['notice'],
        state: ['open'],
      })),
    ];
    const seen = new Set<string>();
    const found: OldNotice[] = [];
    for (const row of rows) {
      if (seen.has(row.id) || row.type !== 'notice' || row.raisedBy !== 'daemon') continue;
      seen.add(row.id);
      const full = await this.asks.show(row.id);
      if (full === undefined) throw new Error('an open notice could not be read back');
      const at = Date.parse(row.at);
      found.push({
        id: row.id,
        key: full.raiseKey ?? '',
        title: row.title,
        ...(row.about.kind === 'ferret' ? { ferret: row.about.ref } : {}),
        atMs: Number.isFinite(at) ? at : 0,
      });
    }
    return found;
  }

  /** Closes notices the clean-up found over, with the Warden's own reason: they stay findable. */
  async closeOldNotices(ids: readonly string[]): Promise<void> {
    await this.close(ids.map(id => ({ id: id as AskId })));
  }

  /**
   * The Warden's OWN open machine notices (disk or memory pressure, stuck inboxes, a silent sweep ...), read from Asks now:
   * the one list the Warden page and the Home strip say, so neither can disagree with the Inbox. A ferret's own notice
   * (about a ferret) is not here. THROWS when Asks cannot be read: a caller never takes a failed read for "none".
   */
  async openMachineNotices(): Promise<readonly OpenMachineNotice[]> {
    const rows = await findAll(this.asks, {
      in: 'machine-own',
      state: ['open'],
      keyPrefix: RaiseKeySchema.parse('warden'),
    });
    return await Promise.all(
      rows
        .filter(row => row.type === 'notice' || row.type === 'task')
        .map(async row => {
          const full = await this.asks.show(row.id);
          if (full === undefined) throw new Error('an open notice could not be read back');
          return {
            id: row.id,
            title: row.title,
            why: full.why,
            howToResolve: full.howToResolve ?? '',
            since: InstantSchema.parse(row.at),
            needsOwner: row.type === 'task',
          };
        }),
    );
  }

  /**
   * The Warden's own open notices that sit on a ferret, read from Asks now, newest first ({@link FERRET_NOTICES_MAX}). EVERY one, an
   * escalation too: a flag in the status is no proof that a page says it (one that is queued or left alone is not drawn), and a sweep closes
   * an escalation by itself once its flag is cleared, left alone or looked into, so an open one is the owner's. The page leaves out a notice
   * about a ferret it already has a line for. THROWS when Asks cannot be read, as {@link openMachineNotices} does.
   */
  async openFerretNotices(): Promise<readonly OpenFerretNotice[]> {
    const rows = (
      await Promise.all(FERRET_KEYS.map(async keyPrefix => await findAll(this.asks, { keyPrefix, state: ['open'] })))
    )
      .flat()
      // One he snoozed is quiet because he said so, until it comes back; any other open one is said.
      .filter(row => row.type === 'notice' && row.waiting !== 'snoozed')
      .flatMap(row => (row.about.kind === 'ferret' ? [{ ...row, ferret: row.about.ref }] : []))
      .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
      .slice(0, FERRET_NOTICES_MAX);
    return await Promise.all(
      rows.map(async (row): Promise<OpenFerretNotice> => {
        const full = await this.asks.show(row.id);
        if (full === undefined) throw new Error('an open notice could not be read back');
        return {
          id: row.id,
          ferret: FerretIdSchema.parse(row.ferret),
          title: row.title,
          why: full.why,
          since: InstantSchema.parse(row.at),
        };
      }),
    );
  }

  /** Whether the card under this raise key is open right now (the owner's stops item, or a plugin's own card for a stop). Throws when it cannot be read. */
  async raiseKeyOpen(ref: string): Promise<boolean> {
    return (await this.openByKey(RaiseKeySchema.parse(ref))).length > 0;
  }

  /**
   * The ONE notice for `ref`, for life (a raise key without `mode: 'standing'`): the key keeps naming the first ask, even after the
   * owner closed it, so a retry or a restart says nothing a second time. The request id is the key's AND the words', so a retry of the
   * same words is a replay and a changed wording is never mistaken for one.
   */
  async raiseOnce(ref: string, request: MachineRaise): Promise<void> {
    const key = RaiseKeySchema.parse(ref);
    await this.asks.raise(this.machineInput(request), {
      requestId: requestIdOf('raise-once', key, JSON.stringify(request)),
      raiseKey: key,
    });
  }

  async resolveSource(sessionId: string, source: AgendaSource, sourceRef: string, _note: string): Promise<boolean> {
    if (source !== 'agent-raised') return false;
    try {
      const standing = await this.openByKey(this.entries.entryOf(sourceRef, sessionId));
      await this.close(standing);
      return standing.length > 0;
    } catch {
      return false;
    }
  }
}
