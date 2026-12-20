import type { ReactNode } from 'react';

/** One tool: its name and state, a few short lines, and at most one action. Stacked on a phone, side by side when there is room. */
export function Row({
  title,
  note,
  badge,
  lines,
  action,
  mark = 'row',
}: {
  /** Which group drew it, so a tool that is in two groups is two different rows. */
  readonly mark?: 'row' | 'update';
  readonly title: string;
  readonly note?: string | undefined;
  readonly badge?: ReactNode;
  readonly lines: readonly ReactNode[];
  readonly action?: ReactNode;
}) {
  return (
    <li
      className="flex min-w-0 flex-col items-start gap-2 py-3 pl-panel pr-1 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
      {...{ [`data-tool-${mark}`]: title }}
    >
      <div className="flex min-w-0 max-w-full flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <strong className="min-w-0 break-words text-ui">{title}</strong>
          {note === undefined ? null : <span className="text-meta text-fg-soft">{note}</span>}
          {badge}
        </div>
        {lines.map((line, index) =>
          line === undefined ? null : (
            // The lines of one row never reorder, so their place is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed order
            <p key={index} className="m-0 min-w-0 break-words text-meta leading-base text-fg-soft">
              {line}
            </p>
          ),
        )}
      </div>
      {action === undefined || action === null ? null : (
        <div className="min-w-0 max-w-full sm:max-w-[45%] sm:shrink-0">{action}</div>
      )}
    </li>
  );
}
