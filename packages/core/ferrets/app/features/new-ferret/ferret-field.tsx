import type { ReactNode } from 'react';
import { cn } from '../../ui.ts';

export interface FerretFieldProps {
  readonly label: string;
  readonly inputId: string;
  /** One quiet line under the control: only where the choice is unclear without it. */
  readonly note?: string | undefined;
  /** Set when something other than the input names itself by this label (the runtime picker). */
  readonly labelId?: string;
  readonly className?: string;
  readonly children: ReactNode;
}

/** One field of the grid: its label, its control (every one the shared control height) and at most one quiet line under it. */
export function FerretField({ label, inputId, note, labelId, className, children }: FerretFieldProps) {
  return (
    <div className={cn('min-w-0', className)}>
      <label className="mb-1.5 block w-fit text-ui font-semibold text-fg" htmlFor={inputId} id={labelId}>
        {label}
      </label>
      {children}
      {note === undefined ? null : <p className="m-0 mt-1.5 text-meta leading-base text-muted">{note}</p>}
    </div>
  );
}
