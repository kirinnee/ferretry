/**
 * The one size a Work task's row may be (Work wiring E1). The budget guards a SINGLE row's point read: the worker answers a
 * read of at most 1 MiB, and a task is read one row at a time (a point read adds its spec text and history window), so one
 * row must stay well under it. `MAX_TASK_ROW_BYTES` is 256 KiB, encoded, which always holds a full triage (48 assumptions) and
 * its tracked list (up to 64), whatever characters they use. It is NOT what keeps a page readable: a page of rows is read
 * in as many statements as the worker's cap needs (`gatherRows`, halving on `too-large`), so legacy rows and Work rows can
 * share a page whatever they weigh. A write over the budget is refused with a sentence that names the largest part.
 *
 * It applies to a task that carries a `work` block: those are the rows this wiring adds, and a task stored before the block
 * existed keeps the sizes it was written under.
 */
import { formatTaskRef, type Task } from '../../../contract/index.ts';
import { BoardError } from '../../lib/board/index.ts';
import type { CardRow } from './card-rows.ts';

/** Bytes one Work task row may encode to (the row as a point read carries it: every column, the body included). */
export const MAX_TASK_ROW_BYTES = 256 * 1024;

const bytesOf = (text: string): number => Buffer.byteLength(text, 'utf8');

/** The name of the biggest part of the stored body: a top-level field, or a field of the `work` block. */
const largestPart = (body: string): string => {
  const parts: [string, number][] = [];
  try {
    for (const [key, value] of Object.entries(JSON.parse(body) as Record<string, unknown>)) {
      if (key === 'work' && typeof value === 'object' && value !== null)
        for (const [inner, part] of Object.entries(value)) parts.push([`work.${inner}`, bytesOf(JSON.stringify(part))]);
      else parts.push([key, bytesOf(JSON.stringify(value))]);
    }
  } catch {
    return 'its body';
  }
  return parts.sort((left, right) => right[1] - left[1])[0]?.[0] ?? 'its body';
};

/** Refuses the write of a Work task whose row is over the budget. A task with no `work` block is not measured. */
export const requireRowBudget = (task: Task, row: CardRow): void => {
  if (task.work === undefined) return;
  const size = bytesOf(JSON.stringify(row));
  if (size > MAX_TASK_ROW_BYTES)
    throw new BoardError(
      'invalid',
      `${formatTaskRef(task)} is ${size} bytes stored, over the ${MAX_TASK_ROW_BYTES} bytes one task may take (the largest part is ${largestPart(row.body)}): shorten it`,
    );
};
