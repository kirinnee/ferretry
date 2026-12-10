/**
 * What a helper (a sub-ferret) may write on the board, as pure rules over a request: judged by the service, where the
 * task is in hand. Authority still decides WHICH task.
 */
import { type BoardEditableField, BoardEditableFieldSchema, type TaskActionRequest } from '../../../contract/index.ts';

/**
 * What a helper may still write: a note on its own task, a PR or branch link, so the PR's facts move the
 * task on their own, and an external trigger it saw happen (a deploy) on the task it is doing, so the task
 * moves as a fact would move it. Authority still decides WHICH task; everything else is its lead's to do.
 */
export const subFerretMay = (request: TaskActionRequest): boolean =>
  request.action === 'note' ||
  request.action === 'claim' ||
  request.action === 'trigger' ||
  (request.action === 'link' && (request.pr !== undefined || request.branch !== undefined));

/** The fields a helper may write on a task it holds: where the work stands and how the owner checks it. */
const HOLDER_FIELDS: readonly BoardEditableField[] = ['progress', 'howToTest'];

/**
 * An edit that names only the task's status and/or How to test (and at least one of them): the one edit a helper
 * may make, on a task it holds. Any other field, or a visibility, in the same edit makes it the lead's alone.
 */
const isHolderFieldEdit = (request: TaskActionRequest): boolean =>
  request.action === 'edit' &&
  request.visibility === undefined &&
  BoardEditableFieldSchema.options.every(field => HOLDER_FIELDS.includes(field) || request[field] === undefined) &&
  HOLDER_FIELDS.some(field => request[field] !== undefined);

/**
 * What a helper may do on a task it HOLDS (its assignee, else its owner) and no other: move it, change its focus to
 * it, claim or release the files it will touch (docs/design/clash-queue.md), link a commit or doc to it, set its status and How to test (an edit that names ONLY those: any other field is refused whole). Judged in {@link BoardService.decide}, where the task is in hand; claiming a task its
 * lead holds is what makes it the holder, so these are also the only refusals that point at `claim`.
 */
export const holderOnly = (request: TaskActionRequest): boolean =>
  request.action === 'move' ||
  request.action === 'file' ||
  request.action === 'focus' ||
  isHolderFieldEdit(request) ||
  (request.action === 'link' && request.pr === undefined && request.branch === undefined);

const SUB_FERRET_DOING: Readonly<Record<TaskActionRequest['action'], string>> = {
  move: 'move tasks',
  focus: 'change which task they work on',
  block: 'block tasks',
  unblock: 'unblock tasks',
  depend: 'add dependencies to tasks',
  undepend: 'remove dependencies from tasks',
  drop: 'drop a task outside your own subtree',
  reopen: 'reopen tasks',
  clarify: 'clarify tasks',
  link: 'link a commit or doc to tasks',
  assign: 'reassign a task outside your own subtree',
  claim: 'claim tasks',
  adopt: 'adopt tasks',
  note: 'note on tasks',
  edit: 'edit tasks',
  file: 'claim files on tasks',
  order: 'reorder tasks',
  reparent: 'move tasks under another task',
  refile: 'refile tasks',
  snooze: 'snooze tasks',
  visibility: 'make tasks public or private',
  trigger: 'report events on tasks',
};

export const subFerretDoing = (request: TaskActionRequest): string => SUB_FERRET_DOING[request.action];
