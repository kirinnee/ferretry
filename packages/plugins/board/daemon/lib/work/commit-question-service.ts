/** WHERE "COMMIT IT OR LEAVE IT" STANDS, and when it is over (`one-commit-question.ts` is the rule): one for each ferret, and none about a change that is committed. */
import type { ItemFact, ItemFactChange } from '@ferretry/core-asks/contract/v2';
import type { Task, TaskId } from '../../../contract/index.ts';
import { effectiveAssignee } from '../board/index.ts';
import type { OwnItem } from './job-result.ts';
import { commitOffer, isAllCommitted, LEFT_THERE, missingFact, NOT_COMMITTED } from './not-committed.ts';
import {
  anotherChangeWord,
  askedOn,
  askedOnLine,
  asksCommit,
  MAX_NEED,
  nameOfChange,
  needCovering,
  questionOn,
  type ShownItem,
} from './one-commit-question.ts';
import type { RealChange } from './real-change.ts';

export interface CommitQuestionPorts {
  /** The open items this ferret raised, the oldest first. */
  readonly open: (ferret: string) => Promise<readonly ShownItem[]>;
  /** What he pressed on the commit question of an item, when that was the last thing asked on it. */
  readonly pressed: (item: string) => Promise<'commit' | 'left' | undefined>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly change: (task: Task) => Promise<RealChange>;
  readonly above: (ferret: string) => Promise<readonly string[]>;
  readonly addFact: (ferret: string, item: string, fact: ItemFact, key: string) => Promise<boolean>;
  readonly changeFact: (ferret: string, item: string, change: ItemFactChange, key: string) => Promise<boolean>;
  readonly working: (ferret: string) => Promise<boolean>;
  readonly now: () => number;
  readonly warn: (message: string) => void;
}

/** A press that came while the ferret was at work is done in its NEXT turn: before that nothing is over. */
const QUIET_MS = 30_000;

export class CommitQuestions {
  /** When the last turn of a ferret ended: what it committed, or was told to leave, is looked at once it is quiet. */
  private readonly ended = new Map<string, number>();
  /** The question each ferret was told of: once is enough, it stands in its session then. */
  private readonly told = new Map<string, string>();

  constructor(private readonly ports: CommitQuestionPorts) {}

  turnEnded(ferret: string): void {
    this.ended.set(ferret, this.ports.now());
  }

  /**
   * Whether the question about this item's change stands on an older open item now, with this one named there. `false`: there is none about the same ferret's
   * folder, it was answered in that moment, or it covers enough: then this item asks for itself. A question in the ferret's own words stays as it is.
   */
  async shared(item: OwnItem, holder: string, key: string): Promise<boolean> {
    const raiser = item.by ?? holder;
    if (item.tasks.length === 0) return false;
    const open = await this.ports.open(raiser);
    for (const first of open) {
      if (first.id === item.id || !(await this.waitsWith(first, holder))) continue;
      const question = questionOn(first);
      const name = nameOfChange(item.words.split('\n')[0] ?? '');
      if (question !== undefined && !question.names.includes(name)) {
        const need = needCovering([...question.names, name]);
        if (need.length > MAX_NEED) return false;
        const to = { offer: commitOffer(need) };
        if (
          !(await this.ports.changeFact(raiser, first.id, { from: { need: question.need }, to }, `${key}:${first.id}`))
        )
          return false;
      }
      const line = askedOnLine(first.id);
      const own = open.find(each => each.id === item.id);
      const said = own === undefined ? undefined : askedOn(own);
      if (said === undefined) await this.ports.addFact(raiser, item.id, { line }, `${key}:${item.id}`);
      else if (said.line !== line)
        await this.ports.changeFact(raiser, item.id, { from: { line: said.line }, to: { line } }, `${key}:${item.id}`);
      return true;
    }
    return false;
  }

  /** What `ferret` reads beside a message that goes in now, once for each question: a second change does not belong on the item that asks about the first. */
  async beside(ferret: string): Promise<string | undefined> {
    for (const item of await this.ports.open(ferret)) {
      if (!(await this.waitsWith(item, ferret))) continue;
      if (this.told.get(ferret) === item.id) return undefined;
      this.told.set(ferret, item.id);
      return anotherChangeWord(item);
    }
    return undefined;
  }

  /** Whether an item asks about a commit in this ferret's folder, and he has not pressed on it. */
  private async waitsWith(item: ShownItem, ferret: string): Promise<boolean> {
    return (
      asksCommit(item) &&
      (await this.heldTask(item, ferret)) !== undefined &&
      (await this.ports.pressed(item.id)) === undefined
    );
  }

  /** On the Board's clock. Never rejects. */
  async tidy(): Promise<void> {
    for (const [ferret, at] of [...this.ended])
      try {
        if (this.ports.now() - at < QUIET_MS || (await this.ports.working(ferret))) continue;
        if (await this.settle(ferret)) this.ended.delete(ferret);
      } catch (error) {
        // It stays on the list: the clock tries again.
        this.ports.warn(`whether the commit question of ${ferret} is over was not looked at: ${String(error)}`);
      }
  }

  /** Whether all was looked at; `false`: git had no time. */
  private async settle(ferret: string): Promise<boolean> {
    let through = true;
    for (const raiser of new Set([ferret, ...(await this.ports.above(ferret))])) {
      const open = await this.ports.open(raiser);
      for (const item of open) {
        const question = questionOn(item);
        const elsewhere = askedOn(item);
        if (question === undefined && elsewhere === undefined) continue;
        const task = await this.heldTask(item, ferret);
        if (task === undefined) continue;
        const change = await this.ports.change(task);
        if (change.kind === 'later') through = false;
        const committed = isAllCommitted(change);
        if (committed === undefined) continue;
        const key = `over:${String(this.ports.now())}:${item.id}`;
        if (question !== undefined) {
          if (committed) await this.takeOff(item, question.need, key);
        } else if (elsewhere !== undefined) {
          const first = open.find(each => each.id === elsewhere.item);
          if (committed) await this.changeLine(item, elsewhere.line, undefined, key);
          else if (first === undefined || !asksCommit(first)) await this.askedNoMore(item, elsewhere, key);
        }
      }
    }
    return through;
  }

  private async takeOff(item: ShownItem, need: string, key: string): Promise<void> {
    const line = item.now.startsWith(`${NOT_COMMITTED}\n\n`) ? { line: NOT_COMMITTED } : {};
    await this.ports.changeFact(item.by, item.id, { from: { ...line, need }, to: {} }, key);
  }

  private async changeLine(item: ShownItem, line: string, to: string | undefined, key: string): Promise<boolean> {
    return await this.ports.changeFact(
      item.by,
      item.id,
      { from: { line }, to: to === undefined ? {} : { line: to } },
      key,
    );
  }

  /** The item that asked for it too asks no more, and the change still lies there: what he left stays, and anything else is asked about here. */
  private async askedNoMore(
    item: ShownItem,
    elsewhere: { readonly line: string; readonly item: string },
    key: string,
  ): Promise<void> {
    if ((await this.ports.pressed(elsewhere.item)) === 'left') {
      await this.changeLine(item, elsewhere.line, LEFT_THERE, key);
      return;
    }
    if (!(await this.changeLine(item, elsewhere.line, undefined, key))) return;
    const words = [item.title, item.now.slice(elsewhere.line.length)].join('\n');
    const fact = missingFact({ words, gotIt: item.action?.type === 'got-it', offersCommit: false });
    if (fact !== undefined) await this.ports.addFact(item.by, item.id, fact, `${key}:asked`);
  }

  /** The first task the item names that this ferret holds: only then is the change in its folder. */
  private async heldTask(item: ShownItem, ferret: string): Promise<Task | undefined> {
    for (const id of item.tasks) {
      const task = await this.ports.get(id as TaskId);
      if (task !== undefined && effectiveAssignee(task) === ferret) return task;
    }
    return undefined;
  }
}
