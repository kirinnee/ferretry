/**
 * THE ITEMS THAT WERE JOINED INTO ANOTHER, under Done: a joined item is put away, so the closed list does not hold it. One row says how many, shut until
 * a tap opens it; opened, each line says what went where, who did it and why, with a press to the item and the Undo while there is one (30 days,
 * `GET /v1/tidy`). A read that fails is no line: the list stands without it.
 */

import { plainWords } from '@ferretry/std';
import { AsksChangedV2, askReference, type TidyLineView, TidyLinesSchema } from '@ferretry/core-asks/contract/v2';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { failureWords } from '../../hooks/use-give-answer.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import { type AgendaCall, agendaCall, requestIdHeaders } from '../../lib/agenda-call.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { AGENDA_UNMERGE, TIDY_LINES } from '../../lib/agenda-wire.ts';
import { readAsk } from '../../lib/ask-find.ts';
import { Button, useLiveRead } from '../../shell.ts';

/** `on`: Done is shown; anything else asks the machine nothing. */
const readJoined = async (client: AgendaCall, on: string): Promise<readonly TidyLineView[]> => {
  if (on === '') return [];
  try {
    const read = TidyLinesSchema.parse(await agendaCall(client, TIDY_LINES, { query: { limit: '200' } }));
    return read.lines.filter(line => line.what === 'item' && line.kind === 'joined' && line.live);
  } catch {
    return [];
  }
};

export function useJoinedItems(runtime: AgendaRuntime, shown: boolean) {
  const { state, reload } = useLiveRead(runtime.client, shown ? 'done' : '', readJoined, AsksChangedV2);
  return { lines: state.kind === 'ready' ? state.value : [], reload };
}

const day = (at: string): string =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });

function JoinedLine({
  runtime,
  line,
  onOpen,
  onBack,
}: {
  readonly runtime: AgendaRuntime;
  readonly line: TidyLineView;
  readonly onOpen: (row: AskRow) => void;
  readonly onBack: () => void;
}) {
  const mayAnswer = useMayAnswer();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const act = async (press: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setNote(null);
    try {
      await press();
    } catch (failure) {
      setNote(failureWords(failure));
    } finally {
      setBusy(false);
    }
  };
  const into = line.into === undefined ? 'another item' : askReference(line.into);
  return (
    <li className="fy-asks__status" data-joined-item={line.ask}>
      {askReference(line.ask)} {plainWords(line.title)}: joined into {into} by {line.byName}
      {line.why === undefined ? '' : ` (${line.why})`}. Undo until {day(line.until)}.{' '}
      <Button
        disabled={busy}
        onClick={() => void act(async () => onOpen(await readAsk(runtime.client, line.ask)))}
        size="sm"
        type="button"
        variant="secondary"
      >
        Open {askReference(line.ask)}
      </Button>{' '}
      {mayAnswer ? (
        <Button
          busy={busy}
          busyLabel="Undoing…"
          data-joined-undo=""
          onClick={() =>
            void act(async () => {
              await agendaCall(runtime.client, AGENDA_UNMERGE, {
                params: { id: line.ask },
                body: {},
                headers: requestIdHeaders(),
              });
              onBack();
            })
          }
          size="sm"
          type="button"
          variant="quiet"
        >
          Undo
        </Button>
      ) : null}
      {note === null ? null : <span role="alert"> {note}</span>}
    </li>
  );
}

export function JoinedItems({
  runtime,
  lines,
  onOpen,
  onBack,
}: {
  readonly runtime: AgendaRuntime;
  readonly lines: readonly TidyLineView[];
  readonly onOpen: (row: AskRow) => void;
  /** One stands on its own again: the lines are read anew. */
  readonly onBack: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (lines.length === 0) return null;
  const title = `Joined into another item (${String(lines.length)})`;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section aria-label={title} className="fy-notice-pile" data-joined-items="">
      <div className="fy-ask-row fy-inbox-row fy-notice-pile__row">
        <div className="fy-inbox-row__main">
          <button aria-expanded={open} className="fy-ask-row__open" onClick={() => setOpen(!open)} type="button">
            <span className="fy-ask-row__title">{title}</span>
          </button>
        </div>
        <Chevron aria-hidden="true" className="fy-notice-pile__chevron" size={18} />
      </div>
      {open ? (
        <ul className="fy-asks__rows">
          {lines.map(line => (
            <JoinedLine key={line.ask} line={line} onBack={onBack} onOpen={onOpen} runtime={runtime} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
