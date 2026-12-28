/**
 * THE COMMENTS ON A DESIGN (`contract/work/design-comments.ts`), kept beside its versions. The rules of each act are in `design-comment-rules.ts`; here is
 * who may do it, where it is kept, what the task's story says, and the one message to its ferret.
 *
 * Every act but a draft writes a line into the task's story: that moves the task, and a page that shows it reads the comments again.
 */
import { createHash } from 'node:crypto';
import { clipAtWord } from '@ferretry/core-asks/contract/v2';
import {
  type DesignComment,
  type DesignCommentRequest,
  type DesignCommentsSent,
  type DesignCommentWriteRequest,
  type DesignCommentWritten,
  type DesignUnsent,
  formatTaskRef,
  MAX_DESIGN_COMMENTS,
  type Task,
  type TaskId,
} from '../../../contract/index.ts';
import type { BoardCaller } from '../board/authority.ts';
import { BoardError } from '../board/errors.ts';
import { requireStanding, withEvent } from '../board/task-actions.ts';
import { writeStamp } from '../board/working-index.ts';
import * as rules from './design-comment-rules.ts';
import type { DesignHeard, DesignStore, DesignTold } from './design-ports.ts';
import { designStanding } from './design-rules.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';

export interface DesignCommentsPorts {
  readonly work: Pick<WorkPorts, 'store' | 'clock' | 'serial' | 'actorOf'>;
  readonly host: Pick<WorkHost, 'write' | 'standing' | 'afterWrite'>;
  readonly designs: Pick<DesignStore, 'rows' | 'record' | 'comments' | 'putComments' | 'madeBy'>;
  readonly told: (event: DesignTold) => Promise<DesignHeard>;
  readonly mint: () => string;
}

const NOTE_LENGTH = 2000;
const count = (many: number): string => `${String(many)} comment${many === 1 ? '' : 's'}`;

export class DesignComments {
  constructor(private readonly ports: DesignCommentsPorts) {}

  async list(id: TaskId, caller: BoardCaller): Promise<{ readonly comments: readonly DesignComment[] }> {
    return await this.inTurn(id, async task => {
      const comments = await this.ports.designs.comments(task.id);
      return { comments: caller.kind === 'owner' ? comments : comments.flatMap(each => rules.forFerret(each) ?? []) };
    });
  }

  async add(
    id: TaskId,
    request: DesignCommentRequest,
    caller: BoardCaller,
    requestId?: string,
  ): Promise<{ readonly comment: DesignComment }> {
    return await this.inTurn(id, async task => {
      this.requireOwner(caller);
      const asked = { designComment: id, ...request };
      const { caller: by, requestId: name } = writeStamp(caller, requestId ?? this.ports.mint(), asked);
      const stamp = { caller: by, id: name, asked };
      const all = await this.ports.designs.comments(id);
      const made = await this.ports.designs.madeBy(stamp);
      const before = all.find(each => each.number === made);
      if (before !== undefined) return { comment: before };
      if (all.length >= MAX_DESIGN_COMMENTS)
        throw new BoardError(
          'invalid',
          `the design of ${formatTaskRef(task)} has ${count(all.length)}, and that is the most it can have`,
        );
      const version = await this.versionWith(task, request.page, request.sha);
      const number = Math.max(0, ...all.map(each => each.number)) + 1;
      const comment = this.fitting(all, rules.newComment(number, version, request, this.now()));
      await this.ports.designs.putComments(id, [{ number, comment }], this.now(), stamp);
      return { comment };
    });
  }

  /** Writes back, or changes what waits unsent: only what the writer's window shows, so no window wipes out the words of another. */
  async write(
    id: TaskId,
    number: number,
    request: DesignCommentWriteRequest,
    caller: BoardCaller,
  ): Promise<DesignCommentWritten> {
    return await this.inTurn(id, async task => {
      this.requireOwner(caller);
      const all = await this.ports.designs.comments(id);
      const held = this.among(all, task, number);
      const may = rules.mayWrite(held, request);
      if (may === 'done') return { comment: held };
      if (may !== 'go') return { comment: held, ...may };
      const comment = this.fitting(all, rules.writeBack(held, { words: request.words, at: this.now() }));
      await this.ports.designs.putComments(id, [{ number, comment }], this.now());
      return { comment };
    });
  }

  async drop(id: TaskId, number: number, shown: DesignUnsent, caller: BoardCaller): Promise<DesignCommentWritten> {
    return await this.inTurn(id, async task => {
      this.requireOwner(caller);
      const held = await this.one(task, number);
      const may = rules.mayDrop(held, shown);
      if (may === 'done') return { comment: held };
      if (may !== 'go') return { comment: held, ...may };
      const comment = rules.dropUnsent(held);
      await this.ports.designs.putComments(id, [{ number, comment }], this.now());
      return { comment: comment ?? null };
    });
  }

  async settle(id: TaskId, number: number, caller: BoardCaller): Promise<{ comment: DesignComment }> {
    return await this.inTurn(id, async task => {
      this.requireOwner(caller);
      const held = await this.one(task, number);
      if (held.state === 'settled') return { comment: held };
      if (rules.waitsToBeSent(held))
        throw new BoardError(
          'invalid',
          `comment ${String(number)} has words that were not sent yet: send them, or take them away first`,
        );
      const comment = rules.settle(held);
      await this.ports.designs.putComments(id, [{ number, comment }], this.now());
      await this.say(id, caller, `the owner settled comment ${String(number)} on the design`);
      return { comment };
    });
  }

  /** "Send 3 comments": one message to the task's ferret. It is told first: a stop in between tells it again under the same name, which is one message. */
  async send(id: TaskId, caller: BoardCaller): Promise<DesignCommentsSent> {
    return await this.inTurn(id, async task => {
      this.requireOwner(caller);
      const waiting = await this.waiting(id);
      if (waiting.length === 0) return { sent: 0 };
      const version = designStanding(await this.ports.designs.rows(id))?.newest ?? 1;
      const words = waiting.map(each => [each.number, each.says.length, each.says.at(-1)?.words]);
      const name = createHash('sha256').update(JSON.stringify(words)).digest('hex').slice(0, 24);
      const heard = await this.ports.told({ verb: 'comments', task, version, comments: waiting, requestId: name });
      await this.markSent(id, waiting, caller);
      const next =
        heard === 'waits'
          ? 'Its ferret does not run just now: it gets them when it runs again.'
          : heard === 'noted'
            ? 'Nobody holds this task just now: the comments wait here for the ferret that takes it.'
            : undefined;
      return { sent: waiting.length, ...(next === undefined ? {} : { next }) };
    });
  }

  async answer(id: TaskId, number: number, words: string, caller: BoardCaller): Promise<{ comment: DesignComment }> {
    return await this.inTurn(id, async task => {
      requireStanding('move', await this.ports.host.standing(caller, task), task);
      const all = await this.ports.designs.comments(id);
      const held = this.among(all, task, number);
      if (caller.kind === 'owner')
        throw new BoardError('forbidden', 'the task’s ferret answers a comment: the owner writes back to it');
      if (rules.forFerret(held) === undefined) throw this.none(task, number);
      if (held.state === 'settled')
        throw new BoardError('invalid', `comment ${String(number)} is settled: there is nothing to answer`);
      const last = rules.sentSays(held).at(-1);
      // The same words again are a command that was sent twice.
      if (last?.by === 'ferret' && last.words === words) return { comment: rules.forFerret(held) ?? held };
      const version = designStanding(await this.ports.designs.rows(id))?.newest ?? held.version;
      const comment = this.fitting(all, rules.answer(held, { words, at: this.now() }, version));
      await this.ports.designs.putComments(id, [{ number, comment }], this.now());
      await this.say(id, caller, `answered comment ${String(number)} on the design: ${words}`);
      return { comment: rules.forFerret(comment) ?? comment };
    });
  }

  // ── what goes along with an answer of the owner's and with a new version (the caller has the turn) ────────────────

  /** What the owner wrote and did not send yet: Approve and "Change it" take it along in their own message. */
  async waiting(id: TaskId): Promise<readonly DesignComment[]> {
    return (await this.ports.designs.comments(id)).filter(rules.waitsToBeSent);
  }

  /** How many wait for an answer of the ferret's, `without` those that are just sent. */
  async openBeside(id: TaskId, without: readonly DesignComment[]): Promise<number> {
    const sent = new Set(without.map(each => each.number));
    return (await this.ports.designs.comments(id)).filter(each => each.state === 'open' && !sent.has(each.number))
      .length;
  }

  async markSent(id: TaskId, comments: readonly DesignComment[], caller: BoardCaller): Promise<void> {
    if (comments.length === 0) return;
    const at = this.now();
    const changes = comments.map(each => ({ number: each.number, comment: rules.send(each, at) }));
    await this.ports.designs.putComments(id, changes, at);
    await this.say(id, caller, `the owner sent ${count(comments.length)} on the design`);
  }

  /** After a yes: every comment the ferret answered and the owner wrote nothing more to. */
  async settleAnswered(id: TaskId): Promise<void> {
    await this.settleAll(id, rules.settledByYes);
  }

  /** After a new version: the comments on a page it does not have any more. What was not sent stays the owner's. */
  async settleGone(id: TaskId, pages: ReadonlySet<string>): Promise<void> {
    await this.settleAll(
      id,
      each =>
        !pages.has(each.page) && !rules.waitsToBeSent(each) && (each.state === 'open' || each.state === 'answered'),
    );
  }

  private async settleAll(id: TaskId, which: (comment: DesignComment) => boolean): Promise<void> {
    const changes = (await this.ports.designs.comments(id))
      .filter(which)
      .map(each => ({ number: each.number, comment: rules.settle(each) }));
    if (changes.length > 0) await this.ports.designs.putComments(id, changes, this.now());
  }

  // ── the steps they share ──────────────────────────────────────────────────────────────────────────────────────────

  /** One act after the other on one design, with its versions and its yes. */
  private async inTurn<V>(id: TaskId, act: (task: Task) => Promise<V>): Promise<V> {
    return await this.ports.work.serial.run(`board:design:${id}`, async () => {
      const task = await this.ports.work.store.get(id);
      if (task === undefined) throw new BoardError('not-found', `there is no task &${id} on this board`);
      return await act(task);
    });
  }

  private async one(task: Task, number: number): Promise<DesignComment> {
    return this.among(await this.ports.designs.comments(task.id), task, number);
  }

  private among(all: readonly DesignComment[], task: Task, number: number): DesignComment {
    const found = all.find(each => each.number === number);
    if (found === undefined) throw this.none(task, number);
    return found;
  }

  private fitting(all: readonly DesignComment[], comment: DesignComment): DesignComment {
    const refused = rules.tooMuch(all, comment);
    if (refused !== undefined) throw new BoardError('invalid', refused);
    return comment;
  }

  private none(task: Task, number: number): BoardError {
    return new BoardError('not-found', `the design of ${formatTaskRef(task)} has no comment ${String(number)}`);
  }

  private async versionWith(task: Task, page: string, sha: string): Promise<number> {
    for (const { version } of await this.ports.designs.rows(task.id)) {
      const pages = (await this.ports.designs.record(task.id, version))?.body.content.pages ?? [];
      if (pages.some(each => each.id === page && each.sha === sha)) return version;
    }
    throw new BoardError('not-found', `the design of ${formatTaskRef(task)} never had this page like that`);
  }

  private requireOwner(caller: BoardCaller): void {
    if (caller.kind !== 'owner')
      throw new BoardError('forbidden', 'only the owner writes, sends and settles comments: a ferret answers them');
  }

  private async say(id: TaskId, caller: BoardCaller, text: string): Promise<void> {
    const actor = await this.ports.work.actorOf(caller);
    const task = await this.ports.host.write(id, async current => {
      if (current === undefined) throw new BoardError('not-found', `there is no task &${id} on this board`);
      const next = withEvent(
        current,
        { type: 'note', text: clipAtWord(text, NOTE_LENGTH) },
        { now: this.now(), actor },
      );
      return { task: next, result: next };
    });
    await this.ports.host.afterWrite(caller, task, [task.projectId]);
  }

  private now(): string {
    return this.ports.work.clock.now();
  }
}
