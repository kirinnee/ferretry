/**
 * THE PURE RULES OF THE SPEC SERVICE (Work wiring E3'): whose idea a task was and what a spec's text touches. No store, no
 * clock. The approval itself is `whoApproves` (contract/work/approval.ts) over an input `approvalInputOf` derives from the
 * spec text; this file only answers the two questions that input needs from the TASK and its TOPIC.
 */
import type { Idea, Task, WorkApprovalAnswer } from '../../../contract/index.ts';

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
 * Whose idea a task was. The owner's own idea is a top-level task a person asked for; a ferret's task that touches a pinned
 * suggestion is a `mix` (the intent goes to him first); anything else is the agent's.
 */
export const ideaOf = (
  task: Pick<Task, 'parent' | 'askedBy'>,
  markdown: string,
  fields: TopicFields | undefined,
): Idea => {
  if (task.parent === null && task.askedBy === 'person') return 'owner';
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
