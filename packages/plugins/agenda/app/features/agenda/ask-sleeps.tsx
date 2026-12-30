/**
 * THE LINE OF AN ITEM THAT SLEEPS, on its own page: when it comes back, and the way to have it back now. The same act as "Bring back now" in the
 * menu of its row, offered for the same items (`row-acts.ts`). A refusal is said here; the item then sleeps on.
 */

import { viewerMoment } from '@ferretry/app';
import { useState } from 'react';
import type { AskRow } from '../../../contract/index.ts';
import { failureWords } from '../../hooks/use-give-answer.ts';
import { useMayAnswer } from '../../hooks/use-may-answer.ts';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { NOT_SURE } from '../../lib/answer-words.ts';
import { snoozeBody } from '../../lib/ask-answer.ts';
import { laterRequest } from '../../lib/request-acts.ts';
import { rowActs } from '../../lib/row-acts.ts';
import { Button } from '../../shell.ts';

export function AskSleeps({
  runtime,
  item,
  until,
  waitsFor,
  disabled,
  onBack,
}: {
  readonly runtime: AgendaRuntime;
  readonly item: AskRow;
  readonly until: string;
  /** What it waits for beside its last time, in words. */
  readonly waitsFor?: string | undefined;
  /** Another act of this page is on its way. */
  readonly disabled: boolean;
  /** It is back: the page reads it again. */
  readonly onBack: () => void;
}) {
  const mayAnswer = useMayAnswer();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const back = async (): Promise<void> => {
    setBusy(true);
    setNote(null);
    try {
      if (item.request !== undefined) await laterRequest(runtime, item, null);
      else {
        const daemon = runtime.connection.daemonId;
        // On an agenda object the ferret's own route refuses it: it goes by the machine's (`later-act.ts`).
        const outcome = await runtime.answers.give(daemon, item, snoozeBody(item, null), item.type === 'agenda');
        if (outcome === 'maybe') setNote(NOT_SURE);
      }
      onBack();
    } catch (failure) {
      setNote(failureWords(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="fy-ask-own" data-ask-sleeps="">
      <p className="fy-ask-page__meta">
        {waitsFor === undefined
          ? `snoozed until ${viewerMoment(until)}`
          : `Waits until ${waitsFor}, at the latest ${viewerMoment(until)}`}
      </p>
      {rowActs(item, mayAnswer).back ? (
        <Button
          busy={busy}
          busyLabel="Sending…"
          data-ask-bring-back=""
          disabled={disabled}
          onClick={() => void back()}
          size="sm"
          type="button"
          variant="secondary"
        >
          Bring back now
        </Button>
      ) : null}
      {note === null ? null : (
        <p className="fy-ask-page__line" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
