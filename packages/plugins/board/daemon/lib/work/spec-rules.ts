/**
 * THE PURE RULES OF THE SPEC SERVICE (Work wiring E3'): whose idea a task was and what a spec's text touches. No store, no
 * clock. The approval itself is `whoApproves` (contract/work/approval.ts) over an input `approvalInputOf` derives from the
 * spec text; this file only answers the two questions that input needs from the TASK and its TOPIC.
 */
import type { Idea, NonCardBlock, Task, WorkApprovalAnswer } from '../../../contract/index.ts';
import { taskAskedBy } from '../board/origin.ts';

/** What the board knows of a task's topic: the owner's word and the suggestions he pinned. */
export interface TopicFields {
  readonly autonomy: 'own' | 'ask' | undefined;
  readonly pinned: readonly { readonly id: string; readonly text: string }[];
}

/** Whether the spec names a suggestion the owner pinned (its words, case and spacing aside, or its id as `pin:<id>`). */
const touchesPinned = (markdown: string, fields: TopicFields | undefined): boolean => {
  if (fields === undefined || fields.pinned.length === 0) return false;
  const text = markdown.toLowerCase().replace(/\s+/gu, ' ');
  return fields.pinned.some(
    pin => text.includes(pin.text.toLowerCase().replace(/\s+/gu, ' ')) || text.includes(`pin:${pin.id}`),
  );
};

/**
 * Whose idea a task was. The owner's own idea is a task a person asked for, a child of one included (read as the board reads it
 * everywhere else: the stored `askedBy`, else what its ask says, so a task no boot has stamped yet is never read as the agent's,
 * which is the direction that does not ask him); a ferret's task that touches a pinned suggestion is a `mix` (the intent goes
 * to him first); anything else is the agent's.
 */
export const ideaOf = (
  task: Pick<Task, 'ask' | 'askedBy'>,
  markdown: string,
  fields: TopicFields | undefined,
): Idea => {
  if ((task.askedBy ?? taskAskedBy(task)) === 'person') return 'owner';
  return touchesPinned(markdown, fields) ? 'mix' : 'agent';
};

/** The answer a write gives about approval: where it stands and the rules that said so. */
export const approvalAnswer = (
  approver: WorkApprovalAnswer['approver'],
  approved: boolean,
  reasons: readonly { readonly code: string; readonly text: string }[],
): WorkApprovalAnswer => ({
  state: approved ? 'approved' : approver === 'owner' ? 'waiting-owner' : 'waiting-lead',
  approver,
  reasons: reasons.map(reason => ({ code: reason.code, text: reason.text })),
});

/** The kind and the event of the block that says "the owner's yes to a spec is awaited": the card's `decision` block. */
const DECISION_KIND = 'decision';
const DECISION_FREED_BY = 'spec-approval';

const isSpecDecision = (block: NonCardBlock): boolean =>
  block.kind === DECISION_KIND && block.freedBy === DECISION_FREED_BY;

/**
 * The task with the owner's yes to spec version `version` recorded as an open `decision` block, from the same versioned record the
 * ask is raised for (`spec:<id>:v<version>`). An earlier version's block is freed (the owner is asked about the spec that stands,
 * and one freed block stays as history; older freed ones go, since each version is kept whole in its own snapshot).
 */
export const withSpecDecision = (task: Task, version: number, now: string): Task => {
  const freed = freeSpecDecision(task, now);
  const blocks = (freed.worldBlocks ?? []).filter(block => !isSpecDecision(block) || block.freedAt === now);
  const open: NonCardBlock = {
    kind: DECISION_KIND,
    on: null,
    freedBy: DECISION_FREED_BY,
    since: now,
    note: `the owner’s yes to spec version ${String(version)} (${specEntry(task.id, version)})`,
  };
  return { ...freed, worldBlocks: [...blocks, open] };
};

/** The task with every open spec `decision` block freed now: the yes came, or the owner said not now, or the spec was replaced. */
export const freeSpecDecision = (task: Task, now: string): Task =>
  task.worldBlocks === undefined ||
  !task.worldBlocks.some(block => isSpecDecision(block) && block.freedAt === undefined)
    ? task
    : {
        ...task,
        worldBlocks: task.worldBlocks.map(block =>
          isSpecDecision(block) && block.freedAt === undefined ? { ...block, freedAt: now } : block,
        ),
      };

/** The note the owner's "Change" on spec version `version` leaves on the task. */
export const changesAskedNote = (version: number): string =>
  `the owner asked for changes to spec version ${String(version)}`;

/**
 * Whether a plan of the task was put before the owner: a `decision` block, open or freed (a later version that needs no yes does not take back what
 * the owner approved), or the owner's yes with no block (a press on the ferret's own item). False before a plan is written, for one that never needed
 * the owner, and after the owner's "Change" on the version that stands, until the next one is raised.
 */
export const planBeforeOwner = (task: Pick<Task, 'work' | 'worldBlocks' | 'history'>): boolean => {
  const spec = task.work?.spec;
  if (spec === undefined) return false;
  if (spec.approved?.via === 'owner') return true;
  if (!(task.worldBlocks ?? []).some(isSpecDecision)) return false;
  if (spec.approved !== undefined) return true;
  const note = changesAskedNote(spec.version);
  // Only the owner's own act counts: a ferret can write a note with the same words.
  return !task.history.some(
    event =>
      event.type === 'note' &&
      event.actor.kind === 'owner' &&
      (event.text === note || event.text.startsWith(`${note}: `)),
  );
};

/** `spec:<task id>:v<version>`: the entry of the owner's yes to one version of one spec (the raise key is `board.<entry>`). */
export const specEntry = (id: Task['id'], version: number): string => `spec:${id}:v${String(version)}`;
