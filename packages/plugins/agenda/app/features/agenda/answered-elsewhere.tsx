/**
 * "ALREADY ANSWERED ON ANOTHER DEVICE": the line an open page says when what it shows turns out to be answered or closed somewhere else (the
 * device was away, or the answer came while the page was open). Plain words, no ids; what was answered when it is known, and the words typed
 * here that were not sent, as text he can select and copy.
 */

import { useRef } from 'react';
import { Button } from '@ferretry/app';
import type { AgendaRound } from '../../lib/agenda-round.ts';

/** What the machine says was answered, by its words ("Oak"), when the last round carries a pick; nothing otherwise. */
export const answeredLabel = (round: AgendaRound | undefined): string | undefined => {
  if (round === undefined) return undefined;
  const last = round.agenda.rounds.at(-1) as
    | { readonly action?: unknown; readonly reply?: { readonly answer?: { readonly choice?: unknown } } }
    | undefined;
  const choice = last?.reply?.answer?.choice;
  if (typeof choice !== 'string' || choice === '') return undefined;
  const action = last?.action as
    | { readonly options?: readonly { readonly id?: string; readonly label?: string }[] }
    | undefined;
  const found = action?.options?.find(option => option.id === choice || option.label === choice);
  return found?.label ?? choice;
};

export function AnsweredElsewhere({
  open,
  own,
  closed,
  label,
  typed,
}: {
  /** The ask is open now. */
  readonly open: boolean;
  /** This device sent the answer that closed it (or is sending it): then nothing is "elsewhere". */
  readonly own: boolean;
  /** The ask was answered (`false`) or closed some other way (`true`). */
  readonly closed: boolean;
  readonly label: string | undefined;
  /** Words typed on this device that were not sent. */
  readonly typed: string;
}) {
  // Only a page that WAS open (this device saw it open) says it: a page opened on an answered item is just an answered item.
  const wasOpen = useRef(false);
  if (open) wasOpen.current = true;
  if (open || own || !wasOpen.current) return null;
  const what = closed ? 'closed' : 'answered';
  return (
    <div className="fy-ask-page__line" data-answered-elsewhere="" role="status">
      <p>
        {label === undefined ? `Already ${what} on another device.` : `Already ${what} on another device: ${label}.`}
      </p>
      {typed.trim() === '' ? null : (
        <>
          <p>What you had typed here was not sent:</p>
          <p className="fy-ask-page__typed" data-answered-elsewhere-words="">
            {typed}
          </p>
          <Button
            onClick={() => void globalThis.navigator?.clipboard?.writeText(typed).catch(() => undefined)}
            size="sm"
            type="button"
            variant="quiet"
          >
            Copy
          </Button>
        </>
      )}
    </div>
  );
}
