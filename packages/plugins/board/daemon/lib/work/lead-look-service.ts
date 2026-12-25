/**
 * A LEAD LOOKS AT ITS HELPER'S WORK (docs/board.md "A lead looks at its helper's work"). On a machine with one runtime no review can run.
 * The owner is asked about a task of his own (`no-review-service.ts`); a task UNDER another one is its lead's to look at, and it is kept
 * as "looked at by its lead, not reviewed", never as a review.
 *
 * The owner is asked all the same when its triage or its plan speaks of sign-in, money, stored data or going live (`forTheOwner`), when its
 * lead passes it on, or when nobody above it is there. Whether a review can run and who is above are read at that moment, at the question
 * and again at the lead's word: a ferret's words decide neither.
 *
 * NOTHING NEW IS STORED: who was asked stands in the task's history, and the look is the reason of its move to built.
 */
import { formatTaskRef, type Task, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
import type { WorkMoveResponse, WorkStageRequest } from '../../../contract/index.ts';
import { WorkMoveResponseSchema } from '../../../contract/index.ts';
import { type BoardCaller, BoardError, effectiveAssignee, withEvent } from '../board/index.ts';
import { queueMoved } from '../board/queue-view.ts';
import { type AbovePorts, firstAbove, leadsAbove, tasksAbove } from './above.ts';
import {
  askedNote,
  askedOf,
  forTheOwner,
  leadLooksWords,
  lookedReason,
  lookWords,
  newerWords,
  newestOf,
  nobodyAbove,
  passedOn,
  wasLookedAt,
} from './lead-look.ts';
import type { RealChange } from './real-change.ts';
import type { NoRoundsWhy } from './review-gate.ts';
import { stagedWork } from './stage-rules.ts';
import type { WorkHost, WorkPorts } from './stage-service.ts';

/** Whom the question about a task no review can run for goes to. */
export type Asked =
  /** The owner. For a helper's task: the task he knows it by, and why it comes to him. */
  | { readonly kind: 'owner'; readonly part?: { readonly top: Task; readonly because: string } }
  /** Its lead was asked; `words`: what its ferret reads. */
  | { readonly kind: 'lead'; readonly words: string }
  /** Something cannot be read right now: nobody is asked yet. */
  | { readonly kind: 'wait'; readonly why: string };

export interface LeadLookPorts extends AbovePorts {
  readonly work: Pick<WorkPorts, 'valid' | 'actorOf' | 'clock' | 'names'> & {
    readonly store: Pick<WorkPorts['store'], 'workAt' | 'childrenOf'>;
  };
  readonly host: Pick<WorkHost, 'write' | 'settleAfterWrite' | 'afterWrite' | 'view'>;
  /** Why the owner would be asked about the task as it stands, for the first time; `undefined` when a review can run or he was asked already. */
  readonly unasked: (task: Task) => Promise<{ readonly why: NoRoundsWhy; readonly change: RealChange } | undefined>;
  readonly otherwiseRefused: (task: Task) => Promise<Error | undefined>;
  /** The question again from the start: its ferret's last word stands. Rejects with what that ferret would read. */
  readonly again: (id: TaskId) => Promise<unknown>;
  /** Whether the owner has, or had, an item about the task: from then on it is his. */
  readonly his: (id: TaskId) => Promise<boolean>;
  readonly note: (id: TaskId, text: string, requestId: string) => Promise<void>;
  /** One message to THIS ferret, once per key. Answers why it was not taken: whoever was not told was not asked. */
  readonly tell: (ferret: string, text: string, key: string) => Promise<string | undefined>;
  readonly warn: (message: string) => void;
}

const MAX_UNDER = 256;
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class LeadLookService {
  /** The tasks whose lead was asked, with its name; read from the Board once after a start. */
  private asked: Map<TaskId, string> | undefined;
  /** What a lead passed on to the owner, until the item about it is raised. */
  private readonly passed = new Map<TaskId, string>();

  constructor(private readonly ports: LeadLookPorts) {}

  /**
   * Asks who is to look at `task`. `entry` names the case (its plan's version, the reason, the newest commit): the same one is asked once.
   * `asked`: the owner was asked about the task before, and he was promised that he is asked again.
   */
  async ask(task: Task, why: NoRoundsWhy, change: RealChange, entry: string, asked: boolean): Promise<Asked> {
    const above = await tasksAbove(task, this.ports.get);
    const top = above.at(-1);
    if (top === undefined) return { kind: 'owner' };
    const his = (because: string): Asked => ({ kind: 'owner', part: { top, because } });
    const because = this.passed.get(task.id) ?? forTheOwner(task, why, change);
    if (because !== undefined) return his(because);
    if (asked) return his('You were asked about it before.');
    const found = await firstAbove(leadsAbove(task, above), this.ports.reach);
    if (found.kind === 'wait') return { kind: 'wait', why: 'whether its lead still runs cannot be read' };
    if (found.kind === 'nobody') return his(nobodyAbove(await Promise.all(found.ended.map(each => this.nameOf(each)))));
    const { ferret } = found;
    const name = await this.nameOf(ferret);
    const key = `${entry.replaceAll(':', '-')}-look-${ferret}`;
    const not = await this.ports.tell(ferret, lookWords(task, change, why), key);
    // No note either: it would say that somebody was asked who was not, and the question would stand still.
    if (not !== undefined) return { kind: 'wait', why: `its lead ${name} could not be told: ${not}` };
    await this.ports.note(task.id, askedNote(name, newestOf(change)), `board.${key}`);
    this.asked?.set(task.id, name);
    return { kind: 'lead', words: leadLooksWords(task, name) };
  }

  /**
   * A ferret says built. A lead above the task that may answer for it: its look stands in for the review no one can run. `undefined`: not
   * such a case, so the ordinary move decides (the owner is asked, or it is refused), and nothing was written.
   */
  async built(id: TaskId, request: WorkStageRequest, caller: BoardCaller): Promise<WorkMoveResponse | undefined> {
    if (caller.kind !== 'ferret' || request.stage !== 'built') return undefined;
    const task = await this.ports.get(id);
    if (task === undefined || task.parent === null) return undefined;
    if (!leadsAbove(task, await tasksAbove(task, this.ports.get)).includes(caller.ferret)) return undefined;
    const found = await this.ports.unasked(task);
    if (found === undefined || forTheOwner(task, found.why, found.change) !== undefined) return undefined;
    const words = passedOn(request.reason);
    if (words !== undefined) {
      // The ordinary move raises the owner's item and tells the lead so.
      this.passed.set(
        id,
        `${await this.nameOf(caller.ferret)} looked at it and passes it on to you${words === '' ? '.' : `: ${words}`}`,
      );
      return undefined;
    }
    await this.asItWasShown(task, caller.ferret, found.change);
    const written = await this.write(task, caller, found.change, found.why, request.reason);
    this.asked?.delete(id);
    this.passed.delete(id);
    return WorkMoveResponseSchema.parse({ ...(await this.ports.host.view(id, [written])), made: [] });
  }

  /** A lead's word is for the commit it was asked about, as the owner's yes is: newer work is shown first, and the word is said again. */
  private async asItWasShown(task: Task, lead: string, change: RealChange): Promise<void> {
    const asked = askedOf(task);
    const now = newestOf(change);
    if (asked === undefined || asked.at === now) return;
    const key = `board.${task.id}-newer-${asked.at ?? 'none'}-${now ?? 'none'}-look-${lead}`;
    const name = await this.nameOf(lead);
    await this.ports.note(task.id, askedNote(name, now), key);
    this.asked?.set(task.id, name);
    throw new BoardError('blocked-by', newerWords(task, now));
  }

  /** The move, judged again on the row the write holds: what the lead looked at must still be what stands there. */
  private async write(
    task: Task,
    caller: BoardCaller & { readonly kind: 'ferret' },
    change: RealChange,
    why: NoRoundsWhy,
    words: string | undefined,
  ): Promise<Task> {
    const { work: ports, host } = this.ports;
    const reason = lookedReason(await this.nameOf(caller.ferret), change, why, words);
    let before: Task | undefined;
    const stored = await host.write(task.id, async current => {
      if (
        current === undefined ||
        current.work.spec?.version !== task.work.spec?.version ||
        effectiveAssignee(current) !== effectiveAssignee(task) ||
        current.links.commits.join() !== task.links.commits.join()
      )
        throw new BoardError('version-conflict', `${formatTaskRef(task)} changed meanwhile: look at it again`);
      const other = await this.ports.otherwiseRefused(current);
      if (other !== undefined) throw other;
      before = current;
      const now = ports.clock.now();
      const decided = stagedWork(current, { stage: 'built', reason }, now);
      if (!decided.ok) throw new BoardError(decided.error.code, decided.error.message);
      const { work, from, to } = decided.value;
      const lane = workLaneOfTask({ work, assignee: current.assignee });
      const next = ports.valid(
        withEvent(
          { ...current, work, laneId: lane },
          { type: 'staged', from, to, reason, lane },
          { now, actor: await ports.actorOf(caller) },
        ),
      );
      return { task: next, result: next };
    });
    if (queueMoved(before, stored)) await host.settleAfterWrite();
    await host.afterWrite(caller, stored, [stored.projectId]);
    return stored;
  }

  /** On the Board's clock: a lead that was asked and is gone does not answer any more, so the question goes on upwards. Never rejects. */
  async tidy(): Promise<void> {
    try {
      this.asked ??= await this.found();
      for (const [id, name] of [...this.asked]) {
        const task = await this.ports.get(id);
        if (task === undefined || task.dropped !== null || task.work.stage !== 'work' || askedOf(task)?.name !== name) {
          this.asked.delete(id);
          continue;
        }
        const next = await firstAbove(leadsAbove(task, await tasksAbove(task, this.ports.get)), this.ports.reach);
        if (next.kind === 'wait' || (next.kind === 'lead' && (await this.nameOf(next.ferret)) === name)) continue;
        const his = await this.ports.his(id);
        // Taken off first: whoever is asked next is put on again by the question itself.
        this.asked.delete(id);
        if (his) continue;
        await this.ports.again(id).catch((error: unknown) => {
          if (this.asked?.has(id) === true) return;
          // Nobody was asked: something else is in its way now, or cannot be read. The question is tried again when that is over.
          this.asked?.set(id, name);
          if (error instanceof BoardError && error.code === 'blocked-by') return;
          this.ports.warn(`the question about ${formatTaskRef(task)} did not go on: ${said(error)}`);
        });
      }
    } catch (error) {
      this.ports.warn(`the tasks a lead was asked to look at were not looked at: ${said(error)}`);
    }
  }

  private async found(): Promise<Map<TaskId, string>> {
    const asked = new Map<TaskId, string>();
    for (const row of await this.ports.work.store.workAt(['work'])) {
      if (row.parent === null) continue;
      const task = await this.ports.get(row.id);
      const name = task === undefined ? undefined : askedOf(task)?.name;
      if (name !== undefined) asked.set(row.id, name);
    }
    return asked;
  }

  /** How many tasks under `top` were built on a lead's look alone. */
  async lookedUnder(top: Task): Promise<number> {
    let count = 0;
    let seen = 0;
    for (let level: readonly TaskId[] = [top.id]; level.length > 0 && seen < MAX_UNDER; ) {
      const next = await this.ports.work.store.childrenOf(level);
      count += next.filter(wasLookedAt).length;
      seen += next.length;
      level = next.map(each => each.id);
    }
    return count;
  }

  private async nameOf(ferret: string): Promise<string> {
    return await this.ports.work.names.nameOf(ferret);
  }
}
