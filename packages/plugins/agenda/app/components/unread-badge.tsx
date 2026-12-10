/**
 * THE UNREAD COUNT: a filled accent pill with a white number, the way a chat app marks a conversation you have not answered. It
 * is the one place a list says "a ferret filed something for you", so every Agenda place that carries the count draws it
 * with this. The number is capped at "99+" so it never widens a row; the pill itself is decoration, and what a screen reader
 * hears is "3 open Inbox items". A host whose link already names the count passes `announce={false}`.
 */

import { cn } from '../shell.ts';

/** The number as the pill says it: capped at 99+. */
export const badgeText = (count: number): string => (count > 99 ? '99+' : String(count));

/** What a screen reader hears for the count. */
export const agendaWords = (count: number): string => `${count} open Inbox ${count === 1 ? 'item' : 'items'}`;

export function UnreadBadge({
  count,
  className,
  announce = true,
}: {
  readonly count: number;
  readonly className?: string;
  /** Say "N open Inbox items" to a screen reader. Off where the surrounding link's label already does. */
  readonly announce?: boolean;
}) {
  return (
    <span className={cn('fy-unread-badge', className)} data-unread-badge="" data-count={count}>
      <span aria-hidden="true">{badgeText(count)}</span>
      {announce ? <span className="sr-only">{agendaWords(count)}</span> : null}
    </span>
  );
}
