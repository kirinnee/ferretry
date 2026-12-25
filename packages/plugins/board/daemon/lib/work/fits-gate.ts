/**
 * THE FITS GATE: reads the project's open tasks and judges a plan's `## Fits with the open work` against them.
 *
 * Three jobs, all over the board's own store and nothing else:
 *  - {@link FitsGate.list}: the open-work list a ferret is handed (`fy task open-work`, and the answer of `fy task triage`);
 *  - {@link FitsGate.check}: refuse a make plan whose section is missing, ill formed or names a task it may not (ALL faults at
 *    once, with lines to copy); on an EMPTY project the Board writes `nothing fits` itself, marked as written by Ferretry;
 *  - {@link FitsGate.lookAgain}: at the owner's yes, read what each named task is NOW.
 *
 * It owns no rule: the form is `contract/work/fits.ts`, the ranking `contract/work/open-work.ts`, the judgement `fits-judge.ts`.
 * Who a plan is exempt for is ONE function ({@link fitsAsked}): a quick task and a tiny one are never asked and never slowed.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import {
  type FitsLine,
  fitsCopyBlock,
  fitsTasks,
  hasFitsSection,
  readFits,
  withEmptyProjectLine,
} from '../../../contract/work/fits.ts';
import {
  ALIKE_AT,
  OPEN_WORK_LIMITS,
  type OpenWorkList,
  type OpenWorkTask,
  alikeScores,
  openWorkList,
} from '../../../contract/work/open-work.ts';
import { BoardIndex } from '../board/graph.ts';
import type { BoardStore } from '../board/ports.ts';
import { type CycleCheck, cycleCheck } from './blocks-service.ts';
import { type FitsStill, isFinished, judgeFits, lookAgain, stateWords } from './fits-judge.ts';

/** Every part under each of these tasks, at any depth (to four levels): what a `replaces` would close over, by root id. */
export const partsUnder = async (
  store: Pick<BoardStore, 'childrenOf'>,
  roots: readonly TaskId[],
): Promise<ReadonlyMap<string, readonly Task[]>> => {
  const rootOf = new Map<string, string>(roots.map(id => [id, id] as const));
  const parts = new Map<string, Task[]>(roots.map(id => [id, []] as const));
  let level: readonly TaskId[] = roots;
  for (let depth = 0; depth < 4 && level.length > 0; depth += 1) {
    const kids = await store.childrenOf(level);
    const next: TaskId[] = [];
    for (const kid of kids) {
      const root = kid.parent === null ? undefined : rootOf.get(kid.parent.id);
      if (root === undefined || rootOf.has(kid.id)) continue;
      rootOf.set(kid.id, root);
      parts.get(root)?.push(kid);
      next.push(kid.id);
    }
    level = next;
  }
  return parts;
};

/** Whether a task's plan is asked for its fit: a make task that is not quick and not tiny. Specs written before this stay valid. */
export const fitsAsked = (task: Pick<Task, 'work'>): boolean => {
  const work = task.work;
  return work !== undefined && work.kind === 'make' && work.triage?.quick !== true && work.triage?.size !== 'tiny';
};

/** The task's number, so a bigger one reads as newer. */
const orderOf = (id: string): number => Number(id.slice(1)) || 0;

/** A stored task as the ranking reads it. */
const openWorkTaskOf = (task: Task): OpenWorkTask => ({
  id: task.id,
  title: task.title,
  summary: task.summary,
  ask: task.ask.text,
  byOwner: task.askedBy === 'person',
  state: stateWords(task),
  files: task.files,
  waits: task.dependsOn.map(dependency => dependency.task.id),
  order: orderOf(task.id),
});

export interface FitsChecked {
  /** The spec as it is to be stored: the same words, or with the Board's own `nothing fits` line when the project is empty. */
  readonly markdown: string;
  /** The lines of the section; empty when the plan is not asked. */
  readonly lines: readonly FitsLine[];
  /** Every fault, one plain sentence each, with the lines to copy last; empty means the plan fits the rule. */
  readonly faults: readonly string[];
}

export class FitsGate {
  constructor(
    private readonly store: Pick<BoardStore, 'read' | 'many' | 'childrenOf'>,
    private readonly machineId: () => string | undefined = () => undefined,
  ) {}

  /** The open tasks of the subject's project, the subject itself left out. */
  private async openOf(subject: Pick<Task, 'id' | 'projectId'>): Promise<readonly Task[]> {
    const snapshot = await this.store.read('open');
    return snapshot.cards.filter(
      task =>
        task.projectId === subject.projectId && task.id !== subject.id && task.work !== undefined && !isFinished(task),
    );
  }

  /** The list a ferret is handed for this task. `all` lifts the cut (still one line each). */
  async list(subject: Task, options: { readonly all?: boolean } = {}): Promise<OpenWorkList> {
    const open = await this.openOf(subject);
    return openWorkList(
      { title: subject.title, summary: subject.summary, ask: subject.ask.text, files: subject.files },
      open.map(openWorkTaskOf),
      options.all === true
        ? { maxLines: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER }
        : OPEN_WORK_LIMITS,
    );
  }

  /** Judge a plan before it is stored. `ownerSaysYes`: the plan will go to the owner, so it may join or replace. */
  async check(subject: Task, markdown: string, ownerSaysYes: boolean): Promise<FitsChecked> {
    if (!fitsAsked(subject)) return { markdown, lines: [], faults: [] };
    const open = await this.openOf(subject);
    // What the program can find by itself it writes itself: no other open task, so there is nothing to judge.
    const stored = open.length === 0 && !hasFitsSection(markdown) ? withEmptyProjectLine(markdown) : markdown;
    const read = readFits(stored);
    const faults = [...read.faults, ...(await this.namedFaults(subject, read.lines, open, ownerSaysYes))];
    if (faults.length === 0) return { markdown: stored, lines: read.lines, faults };
    const nearest = await this.nearest(subject, open);
    return {
      markdown: stored,
      lines: read.lines,
      faults: [...faults, `lines to copy:\n${fitsCopyBlock(nearest)}`],
    };
  }

  /**
   * The task a plan could honestly wait for, offered as a line to copy: only one that is ALIKE (a task with one shared word is no reason
   * to wait) and whose wait closes no loop (a copied line the Board then refuses would only send the ferret round again).
   */
  private async nearest(subject: Task, open: readonly Task[]): Promise<string | undefined> {
    const scores = alikeScores(
      { title: subject.title, summary: subject.summary, ask: subject.ask.text, files: subject.files },
      open.map(openWorkTaskOf),
    );
    const best = [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (best === undefined || best[1] < ALIKE_AT) return undefined;
    const cycle = await this.cycleRule();
    return cycle?.(subject.id, { id: best[0] as TaskId }) == null ? best[0] : undefined;
  }

  private async namedFaults(
    subject: Task,
    lines: readonly FitsLine[],
    open: readonly Task[],
    ownerSaysYes: boolean,
  ): Promise<readonly string[]> {
    const cycle = lines.some(line => line.kind === 'waits') ? await this.cycleRule() : undefined;
    const found = await this.found(lines, open);
    const closing = [
      ...new Set(lines.flatMap(line => (line.kind === 'replaces' && line.task !== undefined ? [line.task] : []))),
    ];
    const parts =
      closing.length === 0 ? new Map<string, readonly Task[]>() : await partsUnder(this.store, closing as TaskId[]);
    return judgeFits(lines, {
      subject,
      found,
      ownerSaysYes,
      parts: id => parts.get(id) ?? [],
      ...(cycle === undefined ? {} : { cycle: id => cycle(subject.id, { id: id as TaskId }) }),
    });
  }

  /** The Board's own cycle rule over the open board: the loop a wait of the subject on a task would close. */
  private async cycleRule(): Promise<CycleCheck | undefined> {
    const machine = this.machineId();
    if (machine === undefined) return undefined;
    return cycleCheck(new BoardIndex((await this.store.read('open')).cards, machine));
  }

  /** The task behind each id a line names: from the open set, else read by id (a finished one is still a task, so it is told so). */
  private async found(
    lines: readonly FitsLine[],
    open: readonly Task[],
  ): Promise<ReadonlyMap<string, Task | undefined>> {
    const byId = new Map<string, Task | undefined>(open.map(task => [task.id, task] as const));
    const missing = fitsTasks(lines).filter(id => !byId.has(id));
    const read = missing.length === 0 ? [] : await this.store.many(missing as TaskId[]);
    for (const id of missing)
      byId.set(
        id,
        read.find(task => task.id === id),
      );
    return byId;
  }

  /** At the owner's yes: each line of a stored plan read again against the tasks as they stand now. */
  async lookAgain(subject: Task, lines: readonly FitsLine[]): Promise<readonly FitsStill[]> {
    const ids = fitsTasks(lines);
    const read = ids.length === 0 ? [] : await this.store.many(ids as TaskId[]);
    const closing = [
      ...new Set(lines.flatMap(line => (line.kind === 'replaces' && line.task !== undefined ? [line.task] : []))),
    ];
    const parts =
      closing.length === 0 ? new Map<string, readonly Task[]>() : await partsUnder(this.store, closing as TaskId[]);
    return lookAgain(
      lines,
      subject,
      new Map(ids.map(id => [id, read.find(task => task.id === id)] as const)),
      id => parts.get(id) ?? [],
    );
  }
}
