/** "Sort quickly": opens the card deck over this place. Hidden when nothing is open. */

import { Button } from '../../shell.ts';

export function SortButton({ rows, onSort }: { readonly rows: number; readonly onSort: () => void }) {
  if (rows === 0) return null;
  return (
    <div className="fy-places__sort">
      <Button data-sort-quickly="" onClick={onSort} type="button" variant="secondary">
        Sort quickly
      </Button>
    </div>
  );
}
