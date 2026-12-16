/**
 * The one size a Work task's row may be (Work wiring E1). A page read (a lane, a child page, a ferret's tasks, a find) asks
 * the worker for up to 51 rows at once and the worker answers a read of at most 1 MiB, so a page of full rows must still
 * fit it. The budget is one encoded-byte maximum for the whole row (everything but the spec text, which has its own table):
 * `MAX_TASK_ROW_BYTES`, with `51 * MAX_TASK_ROW_BYTES` kept under the read limit with room to spare. A write over it is
 * refused with a sentence that names the largest part, so no valid-looking record can make a page unreadable.
 *
 * It applies to a task that carries a `work` block: those are the rows this wiring adds, and a task stored before the block
 * existed keeps the sizes it was written under.
 */
import { DB_LIMITS } from '@ferretry/kernel/worker-db';
import { formatTaskRef, MAX_FIND_PAGE, type Task } from '../../../contract/index.ts';
import { BoardError } from '../../lib/board/index.ts';
import type { CardRow } from './card-rows.ts';

/** Bytes one Work task row may encode to (the row as a page read carries it: every column, the body included). */
export const MAX_TASK_ROW_BYTES = 16 * 1024;

/** Rows the largest page asks for: one more than the page size, to learn whether another page follows. */
export const LARGEST_PAGE_ROWS = MAX_FIND_PAGE + 1;

/** The room a full page leaves under the worker's read limit, in bytes: the budget is sized to keep this positive. */
export const PAGE_HEADROOM_BYTES = DB_LIMITS.pointCapBytes - LARGEST_PAGE_ROWS * MAX_TASK_ROW_BYTES;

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
