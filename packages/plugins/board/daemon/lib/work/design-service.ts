/**
 * A DESIGN'S VERSIONS AND ITS YES (`contract/work/design.ts`). A Discovery CAN end with a design; nothing here ever asks for one.
 *
 * What is true stands in the design's own store, written first. The task then follows: its story, its block "waits for the owner", its move to
 * the spec. Each of those can be done again: after a crash the same answer finds the version approved already and only brings the task after it.
 */
import { createHash } from 'node:crypto';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  type DesignApproveRequest,
  type DesignMissingAnswer,
  type DesignPage,
  type DesignPart,
  type DesignPartAnswer,
  type DesignPartRequest,
  type DesignReadAnswer,
  type DesignReadRequest,
  type DesignView,
  type DesignWithdrawRequest,
  type DesignWriteAnswer,
  type DesignWriteRequest,
  DESIGN_LIMITS,
  discoveryDone,
  formatTaskRef,
  newDecisionsIn,
  PICTURE_ALONE,
  pictureFault,
  picturesOfPage,
  pictureTypeOf,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import { MAX_DESIGN_DECISIONS, type StoredDesign } from '../../../contract/designs-db.ts';
import type { BoardCaller } from '../board/authority.ts';
import { isHelper, NO_HELPERS } from '../board/helper-limits.ts';
import { BoardError, BoardUnavailableError } from '../board/errors.ts';
import { requireStanding, withEvent } from '../board/task-actions.ts';
import { writeStamp } from '../board/working-index.ts';
import type { DesignComments } from './design-comments.ts';
import type {
  DesignApprovals,
  DesignAsks,
  DesignChange,
  DesignJudgement,
  DesignRecord,
  DesignRow,
  DesignStore,
  DesignTold,
  HeldPart,
} from './design-ports.ts';
import {
  type CountedDesign,
  designHolds,
  designRefusal,
  type DesignStanding,
  everHandedOver,
  HANDED_OVER,
  designStanding,
  freeDesignBlock,
  isOwners,
  namePages,
  notTiny,
  shownVersion,
  withDesignBlock,
  specOnOlder,
} from './design-rules.ts';
import { withOwnerNote } from './owner-note.ts';
import { seenSentence, yoursToSay } from './seen-words.ts';
import { LEAD_SAID_YES } from './spec-rules.ts';
import { wentBack } from './stage-correction.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';
import { isPhase, rank, standsAt } from './step-back.ts';

export interface DesignServicePorts {
  readonly work: Pick<WorkPorts, 'store' | 'clock' | 'serial' | 'valid' | 'actorOf' | 'helpers'>;
  readonly host: Pick<WorkHost, 'write' | 'standing' | 'afterWrite'>;
  readonly designs: DesignStore;
  readonly approvals: DesignApprovals;
  readonly asks: DesignAsks;
  /** Moves the task by the stage service's own checks: after the yes to its spec (a find-out: to done), after "Not now" aside. */
  readonly move: (task: Task, to: 'spec' | 'done' | 'parked', caller: BoardCaller, requestId: string) => Promise<void>;
  /** Why the task could not leave its Discovery now, a yes given or not; `undefined`: it could. */
  readonly holds: (task: Task) => Promise<string | undefined>;
  /** Tells the task's ferret what the owner decided. It rejects when that has to be tried again. */
  readonly told: (event: DesignTold) => Promise<unknown>;
  readonly comments: Pick<DesignComments, 'waiting' | 'openBeside' | 'markSent' | 'settleAnswered' | 'settleGone'>;
  readonly warn: (message: string) => void;
  readonly mint: () => string;
}

const DAY_MS = 86_400_000;
const NOTE_LENGTH = 2000;

const shaOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class DesignService {
  constructor(private readonly ports: DesignServicePorts) {}

  // ── reading ───────────────────────────────────────────────────────────────────────────────────────────────────────

  async view(id: TaskId, caller: BoardCaller, version?: number): Promise<DesignView | null> {
    const task = await this.requireTask(id);
    const standing = designStanding(await this.ports.designs.rows(id));
    if (standing === undefined) {
      if (version !== undefined) throw this.noVersion(task, version);
      return null;
    }
    return await this.viewOf(task, standing, version ?? shownVersion(standing), caller);
  }

  /** A page or a picture that a version of THIS task names; anything else is not found, also when another task has it. */
  async part(id: TaskId, sha: string): Promise<DesignPart> {
    const task = await this.requireTask(id);
    const found = await this.ports.designs.part(id, sha);
    if (found === undefined)
      throw new BoardError(
        'not-found',
        `no version of the design of ${formatTaskRef(task)} holds this page or picture`,
      );
    const { type } = found.part;
    return type === undefined
      ? { kind: 'page', text: new TextDecoder().decode(found.bytes) }
      : { kind: 'picture', type, base64: Buffer.from(found.bytes).toString('base64') };
  }

  /** The owner read a page to its end. Kept beside the design: it moves nothing, so no other page is told. */
  async read(id: TaskId, request: DesignReadRequest, caller: BoardCaller): Promise<DesignReadAnswer> {
    const task = await this.requireTask(id);
    if (caller.kind !== 'owner') throw new BoardError('forbidden', 'only the owner’s own reading of a design is kept');
    for (const { version } of await this.ports.designs.rows(id)) {
      const pages = (await this.ports.designs.record(id, version))?.body.content.pages ?? [];
      if (!pages.some(page => page.id === request.page && page.sha === request.sha)) continue;
      await this.ports.designs.noteRead(id, { ...request, at: this.ports.work.clock.now() });
      return { ok: true };
    }
    throw new BoardError('not-found', `the design of ${formatTaskRef(task)} never had this page like that`);
  }

  // ── writing a version ─────────────────────────────────────────────────────────────────────────────────────────────

  async missing(id: TaskId, shas: readonly string[], caller: BoardCaller): Promise<DesignMissingAnswer> {
    await this.requireMayWrite(id, caller);
    const held = new Set((await this.ports.designs.held(id, shas)).map(part => part.sha));
    return { missing: [...new Set(shas)].filter(sha => !held.has(sha)) };
  }

  async keepPart(id: TaskId, sha: string, request: DesignPartRequest, caller: BoardCaller): Promise<DesignPartAnswer> {
    await this.requireMayWrite(id, caller);
    const bytes =
      request.kind === 'page'
        ? new TextEncoder().encode(request.text)
        : new Uint8Array(Buffer.from(request.base64, 'base64'));
    const limit = request.kind === 'page' ? DESIGN_LIMITS.pageBytes : DESIGN_LIMITS.pictureBytes;
    if (bytes.byteLength > limit)
      throw new BoardError(
        'invalid',
        `this ${request.kind} is ${String(bytes.byteLength)} bytes, more than ${String(limit)}`,
      );
    if (shaOf(bytes) !== sha)
      throw new BoardError('invalid', `this ${request.kind} is not what its sha-256 says: send it again`);
    const type = request.kind === 'picture' ? pictureTypeOf(bytes) : undefined;
    const fault = request.kind === 'picture' ? pictureFault(bytes) : undefined;
    if (fault !== undefined) throw new BoardError('invalid', fault);
    if (request.kind === 'page' && request.text.includes('\u0000'))
      throw new BoardError('invalid', 'this page holds a character no text has: save it as plain Markdown');
    const part: HeldPart = {
      sha,
      bytes: bytes.byteLength,
      kind: request.kind,
      ...(type === undefined ? {} : { type }),
    };
    await this.ports.designs.keep(id, part, bytes, this.ports.work.clock.now());
    return { sha, bytes: bytes.byteLength };
  }

  /** `fy task design <id> --from <folder>`: the next version, whole. A draft is shown and asks nobody. */
  async hand(
    id: TaskId,
    request: DesignWriteRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<DesignWriteAnswer> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const stamp = {
        ...pickStamp(caller, requestId ?? this.ports.mint(), { design: id, ...request }),
        asked: { design: id, ...request },
      };
      const made = await this.ports.designs.madeBy(stamp);
      if (made !== undefined) return await this.handed(await this.requireTask(id), made, caller);
      const task = await this.requireMayWrite(id, caller);
      const standing = await this.standingNow(id);
      const refused = designRefusal(task, standing);
      if (refused !== undefined) throw new BoardError('invalid', refused);
      const { content } = request;
      await this.requireParts(task, request);
      await this.requireSeenPictures(id, content);
      const draft = request.draft === true;
      if (!draft && standing?.inForce === undefined) await this.requireSettled(task);
      const text = async (page: DesignPage): Promise<string> => await this.textOf(id, page.sha);
      const decisions = await this.decisionsOf(id, content.pages);
      const judged = draft
        ? undefined
        : standing?.unsettled === undefined
          ? await this.ports.approvals.judge(task, content.pages, text, decisions.length > 0)
          : {
              approver: 'owner' as const,
              reasons: [
                {
                  code: 'design-unsettled',
                  text: `the owner did not say yes to version ${String(standing.unsettled.version)}`,
                },
              ],
            };
      const body: StoredDesign = {
        content,
        reasons: [...(judged?.reasons ?? [])],
        decisions: decisions.slice(0, MAX_DESIGN_DECISIONS),
      };
      const version = (standing?.newest ?? 0) + 1;
      const replaced: DesignChange[] = draft ? [] : replacedBy(standing, judged?.approver === 'none');
      let written = version;
      const after = await this.ports.host.write(id, async current => {
        const held = this.requireRow(current, id);
        requireStanding('move', await this.ports.host.standing(caller, held), held);
        const late = designRefusal(held, standing);
        if (late !== undefined) throw new BoardError('invalid', late);
        const now = this.ports.work.clock.now();
        const record: DesignRecord = {
          version,
          state: draft ? 'draft' : judged?.approver === 'none' ? 'approved' : 'waits',
          approver: judged === undefined || judged.approver === 'lead' ? null : judged.approver,
          at: now,
          body: judged?.approver === 'none' ? { ...body, since: now } : body,
        };
        written = await this.ports.designs.add(id, record, replaced, stamp);
        const story = withEvent(
          held,
          { type: 'note', text: handedNote(record, content.pages.length, judged?.approver === 'lead') },
          { now, actor: await this.ports.work.actorOf(caller) },
        );
        const waits =
          record.state === 'waits' && record.approver === 'owner'
            ? withDesignBlock(story, version, now)
            : draft
              ? story
              : freeDesignBlock(story, now);
        const next = this.ports.work.valid(draft ? waits : notTiny(waits));
        return { task: next, result: next };
      });
      await this.ports.host.afterWrite(caller, after, [after.projectId]);
      for (const change of replaced)
        if (change.from === 'waits') await this.closeItem(id, change.version, 'superseded');
      await this.ports.designs
        .clearLoose(new Date(Date.parse(this.ports.work.clock.now()) - DAY_MS).toISOString())
        .catch((error: unknown) => this.ports.warn(`old pages nobody uses were not cleared: ${messageOf(error)}`));
      if (!draft)
        await this.ports.comments
          .settleGone(id, new Set(content.pages.map(page => page.id)))
          .catch((error: unknown) =>
            this.ports.warn(`the comments on pages that are gone were not settled: ${messageOf(error)}`),
          );
      return await this.handed(after, written, caller);
    });
  }

  /** Whose yes a version waits for, and what its ferret does about it. */
  private async waitsFor(record: DesignRecord, id: TaskId, caller: BoardCaller): Promise<string> {
    const seen = await this.ports.asks.seen(id, record.version).catch(() => undefined);
    const waits = `Version ${String(record.version)} waits for`;
    if (record.approver === 'owner') return `${waits} the owner’s yes. ${seenSentence(id, seen)}`;
    const helper = caller.kind === 'ferret' && (await isHelper(this.ports.work.helpers ?? NO_HELPERS, caller.ferret));
    return `${waits} a yes. ${yoursToSay('design', id, seen, helper)}`;
  }

  /** What follows a version that stands: its question is up, or the task goes on. Safe to do again. */
  private async handed(task: Task, version: number, caller: BoardCaller): Promise<DesignWriteAnswer> {
    const id = task.id;
    const record = await this.requireRecord(task, version);
    const name = `Version ${String(version)}`;
    let next: string;
    if (record.state === 'draft') next = `${name} is a draft: nobody is asked about it.`;
    else if (record.state === 'waits')
      next = (await this.ask(task, record, caller)) ?? (await this.waitsFor(record, id, caller));
    else if (record.state === 'approved') {
      const held = await this.goOn(task, version, caller, `board.design-on.${id}.v${String(version)}`);
      next = isPastSpec(task)
        ? `${name} counts now and needs no yes: look at what the spec of ${formatTaskRef(task)} says about the changed pages.`
        : task.work.kind === 'find-out'
          ? `${name} needs no yes: it is the result. Finish the task when nothing else is open.`
          : `${name} needs no yes${held === undefined ? '' : `, but ${formatTaskRef(task)} stays where it is (${held})`}: ${writeSpec(task)}`;
    } else next = `${name} is not the one that counts any more: read the design again.`;
    const standing = designStanding(await this.ports.designs.rows(id));
    if (standing === undefined) throw new BoardUnavailableError(`the design of ${id} is gone after it was written`);
    return { design: await this.viewOf(await this.requireTask(id), standing, version, caller), next };
  }

  /** Raises the question. One that cannot be raised never takes the design with it: the answer says so. */
  private async ask(task: Task, record: DesignRecord, caller: BoardCaller, again = false): Promise<string | undefined> {
    const by = `the owner can still say yes on the page of ${formatTaskRef(task)}`;
    try {
      const standing = designStanding(await this.ports.designs.rows(task.id));
      await this.ports.asks.raise({
        task,
        topic: await this.ports.approvals.topicOf(task),
        version: record.version,
        body: record.body,
        ...(standing?.inForce === undefined ? {} : { inForce: standing.inForce.version }),
        ...(again ? { again } : {}),
      });
      return undefined;
    } catch (error) {
      const why = `the owner’s question about design version ${String(record.version)} could not be raised: ${messageOf(error)}`;
      await this.note(task.id, caller, why).catch(() => undefined);
      return `The design waits for a yes, but ${why}. ${by[0]?.toUpperCase() ?? ''}${by.slice(1)}.`;
    }
  }

  // ── the owner's answer ────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether the version the owner answered is still the one that waits. */
  async waitingFor(id: TaskId, version: number): Promise<boolean> {
    const task = await this.ports.work.store.get(id);
    if (task === undefined || task.dropped !== null) return false;
    return designStanding(await this.ports.designs.rows(id))?.waits?.version === version;
  }

  /** The task was dropped, which took its question back, and stands again: a version that still waits is asked about once more. What went wrong, if anything did. */
  async back(id: TaskId, caller: BoardCaller): Promise<string | undefined> {
    const task = await this.requireTask(id);
    const waits = designStanding(await this.ports.designs.rows(id))?.waits;
    return waits === undefined
      ? undefined
      : await this.ask(task, await this.requireRecord(task, waits.version), caller);
  }

  /** What the owner read is what is stored: every page and picture of the version is read again and compared with its sha-256 before a yes. */
  async requireWhole(id: TaskId, version: number): Promise<void> {
    const task = await this.requireTask(id);
    const { content } = (await this.requireRecord(task, version)).body;
    const named = [
      ...content.pages.map(page => ({ sha: page.sha, name: page.id })),
      ...content.pictures.map(picture => ({ sha: picture.sha, name: picture.path })),
    ];
    for (const { sha, name } of named)
      await this.ports.designs.bytes(id, sha).catch((error: unknown) => {
        this.ports.warn(`design ${id} v${String(version)}, ${name}: ${messageOf(error)}`);
        throw new BoardError(
          'invalid',
          `${name} of design version ${String(version)} is not as it was handed over, so no yes was taken: its ferret hands the design over again`,
        );
      });
  }

  /** The yes: the owner's, or the lead's where nothing makes it the owner's. A version that needs none never waits. */
  async approve(
    id: TaskId,
    request: DesignApproveRequest & { readonly note?: string },
    caller: BoardCaller,
    requestId?: string,
    /** When an answer on the agenda was given. */
    answeredAt?: string,
  ): Promise<DesignWriteAnswer> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const { version, note } = request;
      const back =
        caller.kind === 'owner' ? undefined : await this.beforeLeadsYes(await this.requireTask(id), version, caller);
      if (await this.waitingFor(id, version)) await this.requireWhole(id, version);
      // Read before anything is written: a comment that cannot be read refuses the press, and never leaves a yes its ferret does not hear of.
      const comments = await this.ports.comments.waiting(id);
      const open = await this.ports.comments.openBeside(id, comments);
      const settled = await this.settle(
        id,
        caller,
        version,
        'approved',
        undefined,
        async standing =>
          standing.inForce === undefined ? [] : [{ version: standing.inForce.version, from: 'approved', to: 'older' }],
        note,
      ).catch(async (error: unknown) => {
        await back?.();
        throw error;
      });
      const later = settled.standing.inForce !== undefined && settled.standing.inForce.version !== version;
      await this.closeItem(id, version, 'approved');
      const holds = later
        ? undefined
        : await this.goOn(
            settled.task,
            version,
            caller,
            requestId ?? `board.design-on.${id}.v${String(version)}`,
            true,
          );
      // A lead's own yes is no word of the owner's: the comments they wrote still wait for an answer.
      if (caller.kind !== 'owner')
        return await this.answered(id, version, caller, holds, this.afterLeadsYes(settled.task, holds, later));
      await this.ports.told({
        verb: 'approve',
        task: settled.task,
        version,
        comments,
        open,
        ...(note === undefined ? {} : { note }),
        ...(later || isPastSpec(settled.task) ? { later: true as const } : {}),
        ...(holds === undefined ? {} : { holds }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(answeredAt === undefined ? {} : { answeredAt }),
      });
      await this.ports.comments.markSent(id, comments, caller);
      await this.ports.comments.settleAnswered(id);
      return await this.answered(id, version, caller, holds);
    });
  }

  /**
   * Before a ferret's yes: that this one may say it to these pages, and that the owner is not answering the same question just now. The question is taken
   * back with that. Answers how it is put up again when the yes was not written after all.
   */
  private async beforeLeadsYes(task: Task, version: number, caller: BoardCaller): Promise<() => Promise<void>> {
    const standing = await this.standingNow(task.id);
    const none = async (): Promise<void> => undefined;
    if (standing?.waits?.version !== version) {
      await this.ports.approvals.requireMaySay(task, { approver: 'lead', reasons: [] }, caller);
      return none;
    }
    const record = await this.requireRecord(task, version);
    await this.ports.approvals.requireMaySay(task, await this.judgeAgain(task, record), caller);
    const taken = await this.ports.asks.takeBack(task.id, version, LEAD_SAID_YES);
    if (taken === 'busy')
      throw new BoardError(
        'blocked-by',
        `the owner is just answering the design of ${formatTaskRef(task)}: their answer comes first, look at it before you say yes`,
      );
    return async () => {
      if (taken === 'taken') await this.ask(task, record, caller, true);
    };
  }

  /** What a lead does after its own yes. */
  private afterLeadsYes(task: Task, holds: string | undefined, later: boolean): string {
    const ref = formatTaskRef(task);
    if (holds !== undefined) return `The yes stands. ${ref} stays where it is: ${holds}`;
    if (later || isPastSpec(task))
      return `It counts now: look at what the spec of ${ref} says about the changed pages.`;
    return task.work.kind === 'find-out' ? 'It counts now, and it is the result.' : `It counts now: ${writeSpec(task)}`;
  }

  /** "Change it": the task stays in its Discovery, and its ferret gets the words. */
  async change(
    id: TaskId,
    version: number,
    words: string,
    caller: BoardCaller,
    requestId: string,
    answeredAt?: string,
  ): Promise<void> {
    await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const comments = await this.ports.comments.waiting(id);
      const open = await this.ports.comments.openBeside(id, comments);
      const { task } = await this.settle(id, caller, version, 'changes', words);
      await this.closeItem(id, version, 'changes-asked');
      await this.ports.told({
        verb: 'change',
        task,
        version,
        words,
        comments,
        open,
        requestId,
        ...(answeredAt === undefined ? {} : { answeredAt }),
      });
      await this.ports.comments.markSent(id, comments, caller);
    });
  }

  /**
   * The owner's yes came after the lead's own: it moves nothing. What they wrote with it stands on the task and its ferret hears it (`applied`). A version
   * that waits again by now has its question up: the press goes there. `undefined`: the version counts no more.
   */
  async approvedLate(
    id: TaskId,
    request: { readonly version: number; readonly words?: string },
    caller: BoardCaller,
    requestId: string,
    answeredAt?: string,
  ): Promise<{ readonly ask: string } | 'applied' | undefined> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const { version, words } = request;
      const { dropped } = await this.requireTask(id);
      const state = dropped === null ? (await this.ports.designs.record(id, version))?.state : undefined;
      if (state === 'waits') {
        const ask = await this.ports.asks.open(id, version);
        return ask === undefined ? undefined : { ask };
      }
      if (state !== 'approved') return undefined;
      if (words === undefined) return 'applied';
      const beside = `the yes to design version ${String(version)}, after its lead’s yes`;
      const actor = await this.ports.work.actorOf(caller);
      const task = await this.ports.host.write(id, async current => {
        const held = this.requireRow(current, id);
        // The same press again is one note.
        if (held.clarifications.some(said => said.text === words && said.source === `written with ${beside}`))
          return { task: null, result: held };
        const next = this.ports.work.valid(
          withOwnerNote(held, words, beside, { now: this.ports.work.clock.now(), actor }),
        );
        return { task: next, result: next };
      });
      await this.ports.host.afterWrite(caller, task, [task.projectId]);
      await this.ports.told({
        ...({ verb: 'approve', task, version, note: words, late: true, requestId } as const),
        ...(answeredAt === undefined ? {} : { answeredAt }),
      });
      return 'applied';
    });
  }

  /**
   * The owner pressed something other than yes in the moment the lead said yes: their word wins. The version waits again, for them, and its question is up
   * once more for that very press. Answers that question; `undefined`: the version does not stand on a lead's yes.
   */
  async pressedLate(id: TaskId, version: number, caller: BoardCaller): Promise<string | undefined> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const task = await this.requireTask(id);
      const record = await this.ports.designs.record(id, version);
      if (task.dropped !== null || (record?.state !== 'approved' && record?.state !== 'waits')) return undefined;
      const open = await this.ports.asks.open(id, version);
      if (record.state === 'waits' && open !== undefined) return open;
      if (record.state === 'approved') {
        const { reasons: before } = record.body;
        const reasons = withHis(HE_ANSWERED, before);
        const change = { version, from: 'approved', to: 'waits', judged: { approver: 'owner', reasons } } as const;
        if (!(await this.ports.designs.change(id, [change], this.ports.work.clock.now()))) return undefined;
        const reason = `the owner answered design version ${String(version)} in the moment its lead said yes: that yes counts no more`;
        const findOut = task.work.kind === 'find-out';
        const to = findOut ? 'work' : 'discovery';
        const { stage } = task.work;
        // One that was put aside, or is done by more than that yes, stays there and hears the way out with the owner's words.
        if (stage === to || !isPhase(stage) || (stage === 'done' && !findOut)) await this.note(id, caller, reason);
        else {
          const actor = await this.ports.work.actorOf(caller);
          const after = await this.ports.host.write(id, async current => {
            const next = this.ports.work.valid(
              wentBack(this.requireRow(current, id), to, reason, { now: this.ports.work.clock.now(), actor }),
            );
            return { task: next, result: next };
          });
          await this.ports.host.afterWrite(caller, after, [after.projectId]);
        }
      }
      await this.ask(await this.requireTask(id), await this.requireRecord(task, version), caller, true);
      return await this.ports.asks.open(id, version);
    });
  }

  /** "Not now": nothing is decided. The version waits on, and a task that has no approved design yet is put aside; one that is done stays done. */
  async park(id: TaskId, version: number, caller: BoardCaller, requestId: string): Promise<void> {
    await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const task = await this.requireTask(id);
      this.requireOwner(task, caller);
      const standing = designStanding(await this.ports.designs.rows(id));
      // A dropped task is not put aside: that would bring it back.
      if (standing?.waits?.version !== version || task.dropped !== null) throw this.notWaiting(task, version);
      // The owner answered with something other than yes: from now on the yes is theirs.
      const {
        approver,
        body: { reasons },
      } = await this.requireRecord(task, version);
      if (approver !== 'owner' || !isOwners(reasons))
        await this.ports.designs.change(
          id,
          [
            {
              version,
              from: 'waits',
              to: 'waits',
              judged: { approver: 'owner', reasons: withHis(HE_SAID_NOT_NOW, reasons) },
            },
          ],
          standing.waits.at,
        );
      if (standing.inForce === undefined && !['parked', 'done'].includes(task.work.stage))
        await this.ports.move(task, 'parked', caller, requestId);
      // Done stays done: nothing waits on it any more, and the version may still get its yes on the task's page.
      if (task.work.stage === 'done') await this.freed(id, version, caller);
      await this.closeItem(id, version, 'not-now');
      await this.ports.told({
        verb: 'park',
        task,
        version,
        ...(standing.inForce === undefined ? {} : { later: true as const }),
        requestId,
      });
    });
  }

  /** The task no longer waits for the yes to this version, though nothing was decided about it. */
  private async freed(id: TaskId, version: number, caller: BoardCaller): Promise<void> {
    const after = await this.ports.host.write(id, async current => {
      const held = this.requireRow(current, id);
      const now = this.ports.work.clock.now();
      const free = freeDesignBlock(held, now, version);
      if (free === held) return { task: null, result: held };
      const text = `the owner does not decide on design version ${String(version)} now`;
      const next = this.ports.work.valid(
        withEvent(free, { type: 'note', text }, { now, actor: await this.ports.work.actorOf(caller) }),
      );
      return { task: next, result: next };
    });
    await this.ports.host.afterWrite(caller, after, [after.projectId]);
  }

  /** `--withdraw`: its ferret takes back the version that waits or was sent back. What the owner never said yes to stays known: the spec asks. */
  async withdraw(id: TaskId, request: DesignWithdrawRequest, caller: BoardCaller): Promise<DesignWriteAnswer> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const task = await this.requireMayWrite(id, caller);
      const standing = designStanding(await this.ports.designs.rows(id));
      // One its lead decides about can be taken back like one that waits for the owner.
      const row = standing?.unsettled ?? standing?.waits;
      if (row === undefined || (row.state !== 'waits' && row.state !== 'changes')) {
        if (row?.state === 'withdrawn')
          return await this.answered(id, row.version, caller, undefined, 'It was taken back before.');
        throw new BoardError(
          'invalid',
          `${formatTaskRef(task)} has no design that waits for a yes: there is nothing to take back`,
        );
      }
      const { version } = row;
      const his = row.approver === 'owner' && isOwners((await this.requireRecord(task, version)).body.reasons);
      if (row.state === 'waits') {
        const taken = await this.ports.asks.takeBack(id, version, `Its ferret took the design back: ${request.reason}`);
        if (taken === 'busy')
          throw new BoardError(
            'blocked-by',
            `the owner is just answering the design of ${formatTaskRef(task)}, so it was not taken back: look at the answer first`,
          );
      }
      const after = await this.ports.host.write(id, async current => {
        const held = this.requireRow(current, id);
        requireStanding('move', await this.ports.host.standing(caller, held), held);
        const now = this.ports.work.clock.now();
        if (
          !(await this.ports.designs.change(
            id,
            [{ version, from: row.state, to: 'withdrawn', words: request.reason }],
            now,
          ))
        )
          throw new BoardError(
            'version-conflict',
            `the design of ${formatTaskRef(held)} was answered a moment ago: read it again`,
          );
        const next = this.ports.work.valid(
          withEvent(
            freeDesignBlock(held, now),
            {
              type: 'note',
              text: `took design version ${String(version)} back before a yes: ${request.reason}`.slice(0, NOTE_LENGTH),
            },
            { now, actor: await this.ports.work.actorOf(caller) },
          ),
        );
        return { task: next, result: next };
      });
      await this.ports.host.afterWrite(caller, after, [after.projectId]);
      const next = !his
        ? 'Go on without it, or hand over another one.'
        : after.work.kind === 'find-out'
          ? 'It is not done without the owner: hand over another design, or leave its end to them.'
          : 'Its spec asks the owner, and says that the design was taken back and why.';
      return await this.answered(id, version, caller, undefined, next);
    });
  }

  // ── what the rest of the Board asks ───────────────────────────────────────────────────────────────────────────────

  /** Refuses a ferret's move past a design that is not settled. `said`: the owner's own words let the task begin without a plan. */
  async requireGo(task: Task, to: Task['work']['stage'], said: boolean): Promise<void> {
    const holds = designHolds(task, to, await this.standingOf(task), said);
    if (holds !== undefined) throw new BoardError('blocked-by', holds);
  }

  /** Whose yes the version that waits needs, by the rules of now. One marked as the owner's by a rule of before is the lead's from here on (`changed`). */
  async whoseYes(task: Task): Promise<{ readonly yes: 'owner' | 'lead'; readonly changed?: true }> {
    const waits = (await this.standingNow(task.id))?.waits;
    if (waits === undefined) return { yes: 'owner' };
    const { approver } = await this.judgeAgain(task, await this.requireRecord(task, waits.version));
    if (approver === 'owner') return { yes: 'owner' };
    if (waits.approver !== 'owner') return { yes: 'lead' };
    const judged = { approver: null, reasons: (await this.requireRecord(task, waits.version)).body.reasons };
    await this.ports.designs.change(
      task.id,
      [{ version: waits.version, from: 'waits', to: 'waits', judged }],
      waits.at,
    );
    await this.ports.host.write(task.id, async current => {
      const held = this.requireRow(current, task.id);
      const free = freeDesignBlock(held, this.ports.work.clock.now(), waits.version);
      return { task: free === held ? null : this.ports.work.valid(free), result: undefined };
    });
    return { yes: 'lead', changed: true };
  }

  /** Who says yes to a stored version now: what the owner answered stands, and everything else is read anew. */
  private async judgeAgain(task: Task, record: DesignRecord): Promise<DesignJudgement> {
    const { reasons, content, decisions } = record.body;
    if (record.approver === 'owner' && isOwners(reasons)) return { approver: 'owner', reasons };
    const read = async (page: DesignPage): Promise<string> => await this.textOf(task.id, page.sha);
    return await this.ports.approvals.judge(task, content.pages, read, decisions.length > 0);
  }

  /** Why the spec of a task has to ask the owner whatever else is true: a design they were asked about and never said yes to. */
  async specAsks(id: TaskId): Promise<{ readonly version: number; readonly words?: string } | undefined> {
    const standing = await this.standingOf(await this.requireTask(id));
    if (standing?.unsettled === undefined || standing.inForce !== undefined) return undefined;
    const { version, state } = standing.unsettled;
    const words = state === 'withdrawn' ? (await this.ports.designs.record(id, version))?.body.words : undefined;
    return { version, ...(words === undefined ? {} : { words }) };
  }

  /** Designs that cannot be read hold the tasks that have one. A task whose story knows of none goes on as if there were no designs at all. */
  private async standingOf(task: Task): Promise<DesignStanding | undefined> {
    try {
      return await this.standingNow(task.id);
    } catch (error) {
      if (everHandedOver(task)) throw error;
      this.ports.warn(`the designs cannot be read; ${formatTaskRef(task)} has none and goes on: ${messageOf(error)}`);
      return undefined;
    }
  }

  /**
   * How the design stands by the rules of now: a version the owner was asked about only by a rule of before (whose idea it was, a new decision) is not
   * theirs to say yes to any more, unless they answered it with something else.
   */
  private async standingNow(id: TaskId): Promise<DesignStanding | undefined> {
    const standing = designStanding(await this.ports.designs.rows(id));
    const row = standing?.unsettled;
    if (standing === undefined || row === undefined || row.state === 'changes') return standing;
    const reasons = (await this.ports.designs.record(id, row.version))?.body.reasons ?? [];
    return isOwners(reasons) ? standing : { ...standing, unsettled: undefined };
  }

  // ── the steps they share ──────────────────────────────────────────────────────────────────────────────────────────

  /**
   * The answer to the version that waits, written once. The same answer again (its line could not be sent, the daemon stopped) finds the
   * version in that state already, writes nothing to it and only brings the task after it.
   */
  private async settle(
    id: TaskId,
    caller: BoardCaller,
    version: number,
    to: 'approved' | 'changes',
    words: string | undefined,
    also: (standing: DesignStanding) => Promise<readonly DesignChange[]> = async () => [],
    note?: string,
  ): Promise<{ readonly task: Task; readonly standing: DesignStanding }> {
    if (to === 'changes') this.requireOwner(await this.requireTask(id), caller);
    const standing = designStanding(await this.ports.designs.rows(id));
    if (standing === undefined) throw this.noVersion(await this.requireTask(id), version);
    const task = await this.ports.host.write(id, async current => {
      const held = this.requireRow(current, id);
      if (held.dropped !== null)
        throw new BoardError('invalid', `${formatTaskRef(held)} was dropped: its design is not decided any more`);
      const now = this.ports.work.clock.now();
      const row = await this.ports.designs.record(id, version);
      if (row === undefined) throw this.noVersion(held, version);
      const again = row.state === to;
      if (!again) {
        // What they answered with something other than yes stays theirs, also once it is taken back.
        const theirs = to === 'changes' && (row.approver !== 'owner' || !isOwners(row.body.reasons));
        const change: DesignChange = {
          version,
          from: 'waits',
          to,
          ...(words === undefined ? {} : { words }),
          ...(theirs ? { judged: { approver: 'owner', reasons: withHis(HE_ANSWERED, row.body.reasons) } } : {}),
        };
        if (!(await this.ports.designs.change(id, [...(await also(standing)), change], now)))
          throw this.notWaiting(held, version);
      }
      const freed = freeDesignBlock(held, now, version);
      if (again && freed === held) return { task: null, result: held };
      const said = to === 'approved' ? 'approved design version' : 'asked for changes to design version';
      const text = `${caller.kind === 'owner' ? 'the owner' : 'its lead'} ${said} ${String(version)}${words === undefined || words === '' ? '' : `: ${words}`}`;
      const context = { now, actor: await this.ports.work.actorOf(caller) };
      const next = this.ports.work.valid(
        withOwnerNote(
          withEvent(freed, { type: 'note', text: clipAtWord(text, NOTE_LENGTH) }, context),
          note,
          `the yes to design version ${String(version)}`,
          context,
        ),
      );
      return { task: next, result: next };
    });
    await this.ports.host.afterWrite(caller, task, [task.projectId]);
    return { task, standing };
  }

  /** After the yes: the Discovery ends clear and the task goes to its spec; a find-out is done. Answers what holds it: the yes stands all the same. */
  private async goOn(
    task: Task,
    version: number,
    caller: BoardCaller,
    requestId: string,
    /** Somebody said yes to it: a find-out ends with that. */
    yes = false,
  ): Promise<string | undefined> {
    const standing = designStanding(await this.ports.designs.rows(task.id));
    if (standing?.inForce?.version !== version) return undefined;
    const { stage, kind } = task.work;
    const to = stage === 'discovery' ? 'spec' : kind === 'find-out' && stage === 'work' && yes ? 'done' : undefined;
    if (to === undefined) return undefined;
    try {
      await this.ports.move(task, to, caller, requestId);
      return undefined;
    } catch (error) {
      if (error instanceof BoardError) return error.message;
      throw error;
    }
  }

  private async answered(
    id: TaskId,
    version: number,
    caller: BoardCaller,
    holds: string | undefined,
    said?: string,
  ): Promise<DesignWriteAnswer> {
    const task = await this.requireTask(id);
    const standing = designStanding(await this.ports.designs.rows(id));
    if (standing === undefined) throw this.noVersion(task, version);
    const next =
      said ?? (holds === undefined ? undefined : `The yes stands. ${formatTaskRef(task)} stays where it is: ${holds}`);
    return { design: await this.viewOf(task, standing, version, caller), ...(next === undefined ? {} : { next }) };
  }

  private async viewOf(
    task: Task,
    standing: DesignStanding,
    version: number,
    caller: BoardCaller,
  ): Promise<DesignView> {
    const record = await this.requireRecord(task, version);
    const { content, reasons, words } = record.body;
    const waits = record.state === 'waits';
    const reads = caller.kind === 'owner' ? await this.ports.designs.reads(task.id) : [];
    const agenda = waits ? await this.ports.asks.open(task.id, version).catch(() => undefined) : undefined;
    const older = await this.specStandsOn(task);
    return {
      task: task.id,
      version,
      state: record.state,
      at: record.at,
      pages: content.pages,
      pictures: content.pictures,
      newest: standing.newest,
      inForce: standing.inForce?.version ?? null,
      approver: record.approver,
      canApprove: waits && task.dropped === null && (await this.ports.host.standing(caller, task)) === 'owner-human',
      reasons,
      reads: reads.filter(read => content.pages.some(page => page.id === read.page)),
      ...(agenda === undefined ? {} : { agenda }),
      ...(words === undefined ? {} : { words }),
      ...(older === undefined ? {} : { specOnOlder: older }),
    };
  }

  /** The spec was written on a version that does not count any more, and names a page that changed since. */
  private async specStandsOn(task: Task): Promise<ReturnType<typeof specOnOlder>> {
    const { spec } = task.work;
    if (spec?.markdown === undefined) return undefined;
    const rows = (await this.ports.designs.rows(task.id)).filter(
      row => row.state === 'approved' || row.state === 'older',
    );
    const writtenAt = task.history.findLast(
      event => event.type === 'spec-written' && event.version === spec.version,
    )?.at;
    if (writtenAt === undefined || rows.length < 2) return undefined;
    const counted: CountedDesign[] = [];
    for (const { version } of rows) {
      const body = (await this.ports.designs.record(task.id, version))?.body;
      if (body?.since === undefined) continue;
      counted.push({ version, since: body.since, pages: body.content.pages });
      if (Date.parse(body.since) <= Date.parse(writtenAt)) break;
    }
    return specOnOlder(task.id, { markdown: spec.markdown, writtenAt }, counted);
  }

  /** The yes is to what the person sees: a picture that would stay words, or that no page shows, is no part of it. */
  private async requireSeenPictures(id: TaskId, { pages, pictures }: DesignWriteRequest['content']): Promise<void> {
    const places: string[] = [];
    const shown = new Set<string>();
    for (const page of pages) {
      const { unseen, drawn } = picturesOfPage(await this.textOf(id, page.sha), pictures);
      for (const path of drawn) shown.add(path);
      for (const line of unseen) places.push(`${page.id}, line ${String(line)}`);
    }
    for (const { path } of pictures) if (!shown.has(path)) places.push(`no page shows ${path}`);
    if (places.length === 0) return;
    const more = places.length > 10 ? ` and ${String(places.length - 10)} more` : '';
    throw new BoardError('invalid', `${PICTURE_ALONE} Not so here: ${places.slice(0, 10).join('; ')}${more}`);
  }

  /** Every part of the version was sent, and is what the list says. */
  private async requireParts(task: Task, { content }: DesignWriteRequest): Promise<void> {
    const named = [
      ...content.pages.map(page => ({ ...page, name: page.id, kind: 'page' as const, type: undefined })),
      ...content.pictures.map(picture => ({ ...picture, name: picture.path, kind: 'picture' as const })),
    ];
    const held = new Map(
      (
        await this.ports.designs.held(
          task.id,
          named.map(each => each.sha),
        )
      ).map(part => [part.sha, part]),
    );
    const wrong = named.filter(each => {
      const part = held.get(each.sha);
      return part === undefined || part.kind !== each.kind || part.bytes !== each.bytes || part.type !== each.type;
    });
    if (wrong.length > 0)
      throw new BoardError(
        'invalid',
        `these are not here, or are not what the list says: ${wrong
          .slice(0, 5)
          .map(each => each.name)
          .join(
            ', ',
          )}${wrong.length > 5 ? ` and ${String(wrong.length - 5)} more` : ''}. Send them, then the list again`,
      );
  }

  /** The yes ends the Discovery, so it is asked only when nothing else keeps the Discovery open. */
  private async requireSettled(task: Task): Promise<void> {
    const open = (task.work.discovery?.assumptions ?? []).filter(each => each.blocking && each.status === 'open');
    const holds = discoveryDone(open)
      ? await this.ports.holds(task)
      : `open: ${open
          .slice(0, 3)
          .map(each => each.text)
          .join('; ')}`;
    if (holds !== undefined)
      throw new BoardError(
        'blocked-by',
        `the Discovery of ${formatTaskRef(task)} is not over, so the owner is not asked about its design yet (${holds}). Settle that first, or show it as a draft (--draft)`,
      );
  }

  private async decisionsOf(id: TaskId, pages: readonly DesignPage[]): Promise<StoredDesign['decisions']> {
    const found: StoredDesign['decisions'] = [];
    for (const page of pages)
      for (const words of newDecisionsIn(await this.textOf(id, page.sha)))
        found.push({ page: page.id, words: clipAtWord(words, 400) });
    return found;
  }

  /** The words of a page this task sent, a version naming it or not yet. */
  private async textOf(id: TaskId, sha: string): Promise<string> {
    return new TextDecoder().decode(await this.ports.designs.bytes(id, sha));
  }

  private async closeItem(id: TaskId, version: number, reason: Parameters<DesignAsks['close']>[2]): Promise<void> {
    // The version's own state decides whether a yes counts: an item left open is refused when it is answered.
    await this.ports.asks
      .close(id, version, reason)
      .catch((error: unknown) =>
        this.ports.warn(`the item about design ${id} v${String(version)} was not closed: ${messageOf(error)}`),
      );
  }

  private async note(id: TaskId, caller: BoardCaller, text: string): Promise<void> {
    const actor = await this.ports.work.actorOf(caller);
    await this.ports.host.write(id, async current => ({
      task: withEvent(
        this.requireRow(current, id),
        { type: 'note', text: clipAtWord(text, NOTE_LENGTH) },
        { now: this.ports.work.clock.now(), actor },
      ),
      result: undefined,
    }));
  }

  private async requireMayWrite(id: TaskId, caller: BoardCaller): Promise<Task> {
    const task = await this.requireTask(id);
    requireStanding('move', await this.ports.host.standing(caller, task), task);
    return task;
  }

  private requireOwner(task: Task, caller: BoardCaller): void {
    if (caller.kind !== 'owner')
      throw new BoardError('forbidden', `only the owner approves the design of ${formatTaskRef(task)}`);
  }

  private requireRow(task: Task | undefined, id: TaskId): Task {
    if (task === undefined) throw new BoardError('not-found', `there is no task &${id} on this board`);
    return task;
  }

  private async requireTask(id: TaskId): Promise<Task> {
    return this.requireRow(await this.ports.work.store.get(id), id);
  }

  private async requireRecord(task: Task, version: number): Promise<DesignRecord> {
    const record = await this.ports.designs.record(task.id, version);
    if (record === undefined) throw this.noVersion(task, version);
    return record;
  }

  private noVersion(task: Task, version: number): BoardError {
    return new BoardError('not-found', `${formatTaskRef(task)} has no design version ${String(version)}`);
  }

  private notWaiting(task: Task, version: number): BoardError {
    return new BoardError(
      'version-conflict',
      `design version ${String(version)} of ${formatTaskRef(task)} does not wait for a yes any more: read it again`,
    );
  }
}

/** Past its spec, so an approved design changes under the work: nothing is moved, the spec is looked at again. */
const isPastSpec = (task: Task): boolean => {
  const stands = standsAt(task);
  return task.work.kind !== 'find-out' && rank(stands) > rank('spec');
};

/** What a new version takes the place of: the one that waits, and the one in force when it needs no yes itself. */
const replacedBy = (standing: DesignStanding | undefined, takesForce: boolean): DesignChange[] =>
  [
    [standing?.waits, 'waits' as const] as const,
    [takesForce ? standing?.inForce : undefined, 'approved' as const] as const,
  ].flatMap(([row, from]): DesignChange[] =>
    row === undefined ? [] : [{ version: (row as DesignRow).version, from, to: 'older' }],
  );

const pickStamp = (caller: BoardCaller, requestId: string, asked: unknown): { caller: string; id: string } => {
  const stamp = writeStamp(caller, requestId, asked);
  return { caller: stamp.caller, id: stamp.requestId };
};

const HE_ANSWERED = { code: 'he-said-no', text: 'the owner answered it with something other than yes' } as const;
const HE_SAID_NOT_NOW = { code: 'he-said-no', text: 'the owner answered it with "Not now"' } as const;
/** The reasons of a design with what the owner said first, no more than a design holds. */
const withHis = (his: StoredDesign['reasons'][number], before: StoredDesign['reasons']): StoredDesign['reasons'] =>
  [his, ...before].slice(0, 8);

const handedNote = (record: DesignRecord, pages: number, leads: boolean): string => {
  const what = `${String(record.version)} (${String(pages)} page${pages === 1 ? '' : 's'})`;
  if (record.state === 'draft') return `wrote design version ${what} as a draft`;
  const why = record.body.reasons.map(reason => reason.text).join('; ');
  return record.state === 'waits'
    ? `${HANDED_OVER}${what}: it waits for ${leads ? 'a yes, and its lead decides who says it' : `the owner’s yes (${why})`}`
    : `${HANDED_OVER}${what}: it needs no yes (${why})`;
};

const writeSpec = (task: Task): string =>
  `write its spec from it (fy task spec ${task.id} --file <file>). ${namePages(task.id)}`;
