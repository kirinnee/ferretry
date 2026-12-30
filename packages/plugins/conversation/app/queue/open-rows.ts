/**
 * A ROW IN SOMEBODY'S HANDS STAYS. A queue page lists only what still waits, so a message the ferret takes leaves the list — and took
 * its open editor along, with the words in it, and the line that said where refused words went. A row is therefore held, in its place,
 * for as long as its editor is open or it still has something to say.
 */
import { useCallback, useState } from 'react';
import type { QueueRow } from './queue-view.ts';

export interface OpenRows {
  /** The held rows by id, each as it stood when it was taken into the hands. */
  readonly rows: ReadonlyMap<string, QueueRow>;
  readonly hold: (row: QueueRow, open: boolean) => void;
}

export const useOpenRows = (): OpenRows => {
  const [rows, setRows] = useState<ReadonlyMap<string, QueueRow>>(new Map());
  const hold = useCallback((row: QueueRow, open: boolean): void => {
    setRows(current => {
      if (open === current.has(row.id)) return current;
      const next = new Map(current);
      if (open) next.set(row.id, row);
      else next.delete(row.id);
      return next;
    });
  }, []);
  return { rows, hold };
};
