/**
 * THE LINE OF AN ITEM THAT WAS JOINED WITH ANOTHER, on its own page (docs/agenda.md, "Joining items"). An item that went into another says where, with
 * a press to it and the Undo; it stays whole under its number, and what is written here goes to the other. An item that still waits stands beside the
 * one it was joined with, and each names the other. The computer decides whether an Undo may still be done; a refusal is said here.
 */
import { type AskId, askReference } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import { failureWords } from '../../hooks/use-give-answer.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import { agendaCall, requestIdHeaders } from '../../lib/agenda-call.ts';
import type { AgendaRound } from '../../lib/agenda-round.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { AGENDA_UNMERGE } from '../../lib/agenda-wire.ts';
import { itemPageOf } from '../../lib/item-page.ts';
import { Button } from '../../shell.ts';

/** The items that closed into this one and have no tab here: there was no room, so the page names them. */
const withoutTab = (round: AgendaRound): readonly AskId[] => {
  const tabs = new Set(itemPageOf(round)?.tabs.map(tab => tab.id) ?? []);
  return tabs.size === 0 ? [] : (round.joinedHere ?? []).filter(id => !tabs.has(`from-${id.toLowerCase()}`));
};

export function AskJoined({
  runtime,
  id,
  round,
  disabled,
  onOpen,
  onBack,
}: {
  readonly runtime: AgendaRuntime;
  readonly id: string;
  readonly round: AgendaRound;
  /** Another act of this page is on its way. */
  readonly disabled: boolean;
  /** Opens another item; none where the page stands in a pile. */
  readonly onOpen: ((id: AskId) => void) | undefined;
  /** It stands on its own again: the page reads it anew. */
  readonly onBack: () => void;
}) {
  const mayAnswer = useMayAnswer();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { joinedInto } = round;
  const named = joinedInto === undefined ? [...(round.beside ?? []), ...withoutTab(round)] : [joinedInto];
  if (named.length === 0) return null;
  const undo = async (): Promise<void> => {
    setBusy(true);
    setNote(null);
    try {
      await agendaCall(runtime.client, AGENDA_UNMERGE, { params: { id }, body: {}, headers: requestIdHeaders() });
      onBack();
    } catch (failure) {
      setNote(failureWords(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fy-ask-own" data-ask-joined={joinedInto ?? ''}>
      <p className="fy-ask-page__meta">
        {joinedInto === undefined
          ? `Goes together with ${named.map(askReference).join(', ')}`
          : `Joined into ${askReference(joinedInto)}. What you write here goes there.`}
      </p>
      {onOpen === undefined
        ? null
        : named.map(other => (
            <Button
              data-ask-joined-open={other}
              key={other}
              onClick={() => onOpen(other)}
              size="sm"
              type="button"
              variant="secondary"
            >
              Open {askReference(other)}
            </Button>
          ))}
      {joinedInto === undefined || !mayAnswer ? null : (
        <Button
          busy={busy}
          busyLabel="Undoing…"
          data-ask-joined-undo=""
          disabled={disabled}
          onClick={() => void undo()}
          size="sm"
          type="button"
          variant="quiet"
        >
          Undo
        </Button>
      )}
      {note === null ? null : (
        <p className="fy-ask-page__line" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
