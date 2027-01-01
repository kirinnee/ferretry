/**
 * THE PURE RULES OF THE SPEC SERVICE (Work wiring E3'): whose idea a task was and what a spec's text touches. No store, no
 * clock. The approval itself is `whoApproves` (contract/work/approval.ts) over an input `approvalInputOf` derives from the
 * spec text; this file only answers the two questions that input needs from the TASK and its TOPIC.
 */
import type { ApprovalResult, Idea, NonCardBlock, Task, WorkApprovalAnswer } from '../../../contract/index.ts';
import { taskAskedBy } from '../board/origin.ts';

/** What the board knows of a task's topic: the owner's word and the suggestions he pinned. */
export interface TopicFields {
  readonly title?: string | undefined;
  readonly autonomy: 'own' | 'ask' | undefined;
  /** The owner SAID "ask me first" on this topic, and it is open: read from what is stored, never from the "ask" a closed switch makes of it. */
  readonly saidAsk?: boolean;
  /** The topic is there and could not be read: whether the owner said it is not known. */
  readonly unread?: true;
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

/** What the closed question about a plan says when its ferret went on without the yes. */
export const WENT_ON = 'Its ferret went on without your yes to this plan: nothing to answer here.';
/** What it says when the ferret that leads the task said yes itself. */
export const LEAD_SAID_YES =
  'Its ferret said yes to this itself: nothing to answer here. To change it, write its ferret a line.';

/** The judgement with what of the owner's could not be read: a plan that needed no yes needs one then, so that nothing goes on past words nobody read. */
export const withUnread = (
  judged: ApprovalResult,
  unread: string | undefined,
): ApprovalResult & { readonly unread?: string } =>
  unread === undefined
    ? judged
    : {
        ...(judged.approver === 'none'
          ? {
              approver: 'lead' as const,
              reasons: [{ code: 'unread' as const, text: `${unread} cannot be read right now` }],
            }
          : judged),
        unread,
      };

/**
 * Whose idea a task was. The owner's own idea is a task a person asked for, a child of one included (read as the board reads it
 * everywhere else: the stored `askedBy`, else what its ask says, so a task no boot has stamped yet is never read as the agent's,
 * which could run on with no yes at all); a ferret's task that touches a pinned suggestion is a `mix`; anything else is the agent's.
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

/** `spec:<task id>:v<version>`: the entry of the owner's yes to one version of one spec (the raise key is `board.<entry>`). */
export const specEntry = (id: Task['id'], version: number): string => `spec:${id}:v${String(version)}`;
