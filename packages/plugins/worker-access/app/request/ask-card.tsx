/**
 * THE CARD OF "MAY I RUN COMMANDS ON THIS COMPUTER?". Everything on it that is signed is on it to be read: the computer, the user there, what
 * it reaches, the ferret, the time, and the ferret's own sentence, marked as its own.
 *
 * ONE PROMPT, AFTER THE PRESS. The worker draws a number, this page signs what it shows, and the worker itself says whether it holds. A worker
 * that is away can not, so there is no Allow then, and it is said.
 */
import { RequestButtons, type RequestCardHooks } from '@ferretry/app';
import { ActionRow, Button, SegmentedChoice } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import { type Answered, calledOf, clockTime, OFFERED_MINUTES, type OpenAsk, spanWords } from '../../contract/index.ts';
import type { Pressed } from '../lib/yes.ts';

export interface AskCardProps {
  readonly ask: OpenAsk;
  /** Signs and sends. Rejects with why, in words. */
  readonly onYes: (minutes: number) => Promise<Pressed>;
  readonly onNo: () => Promise<Answered>;
  readonly hooks: Pick<RequestCardHooks, 'onDone' | 'onRefresh' | 'onTaken'>;
}

const NO_WORDS = 'You have not written what it reaches. You can, in Settings › Machines.';

function Fact({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-meta text-faint">{name}</dt>
      <dd className="m-0 min-w-0 break-words text-ui text-fg">{children}</dd>
    </div>
  );
}

export function AskCard({ ask, onYes, onNo, hooks }: AskCardProps) {
  const { worker, ferretName } = ask;
  const offered = [...new Set([...OFFERED_MINUTES, ask.minutes])].sort((a, b) => a - b);
  const [minutes, setMinutes] = useState(ask.minutes);
  const [sending, setSending] = useState<'yes' | 'no' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);

  const over = (words: string, his: boolean): void => {
    setTaken(words);
    if (his) hooks.onTaken?.();
    hooks.onDone();
  };
  const act = async (which: 'yes' | 'no', run: () => Promise<void>): Promise<void> => {
    if (sending !== null || taken !== null) return;
    setSending(which);
    setNotice(null);
    try {
      await run();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSending(null);
    }
  };
  const yes = () =>
    act('yes', async () => {
      const pressed = await onYes(minutes);
      if (pressed.kind === 'done') over(`Allowed until ${clockTime(pressed.until ?? 0)}.`, true);
      else if (pressed.kind === 'gone') over('This was answered already.', false);
      else {
        setNotice(pressed.sentence);
        if (pressed.kind === 'moved') hooks.onRefresh();
      }
    });
  const no = () =>
    act('no', async () => {
      const answered = await onNo();
      if (answered.kind === 'no') over('You said no.', true);
      else if (answered.kind === 'gone') over('This was answered already.', false);
      else if (answered.kind === 'refused') setNotice(answered.sentence);
    });

  return (
    <div className="flex min-w-0 flex-col gap-3" data-worker-ask={ask.ask}>
      <dl className="m-0 flex min-w-0 flex-col gap-3">
        <Fact name="Computer">{calledOf(worker)}</Fact>
        <Fact name="What it reaches, in your words">{worker.reaches === '' ? NO_WORDS : worker.reaches}</Fact>
        <Fact name={`${ferretName} writes`}>“{ask.why}”</Fact>
      </dl>
      {taken === null ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="text-meta text-faint">For how long</span>
          <SegmentedChoice
            label="For how long"
            layout="fit"
            className="flex-wrap"
            options={offered.map(each => ({ value: String(each), label: spanWords(each) }))}
            value={String(minutes)}
            onChange={value => setMinutes(Number(value))}
          />
        </div>
      ) : null}
      <ul className="m-0 flex min-w-0 list-disc flex-col gap-1 pl-5 text-cell text-muted">
        <li>
          Commands run there as the user <span className="font-semibold text-fg">{worker.user}</span>, with all that
          user may do, and with sudo where that user has it.
        </li>
        <li>What one does there can stay after the time is over.</li>
        <li>Only {ferretName} and the ferrets it starts. Each command is written down.</li>
      </ul>
      {ask.connected || taken !== null ? null : (
        <p className="m-0 text-cell text-warn" data-worker-ask-away="">
          {worker.name} is not connected, so it can not take a yes now.
        </p>
      )}
      {taken === null ? (
        <RequestButtons
          says={
            notice === null ? null : (
              <p role="alert" className="m-0 min-w-0 break-words text-cell text-err" data-worker-ask-notice="">
                {notice}
              </p>
            )
          }
        >
          <ActionRow
            secondary={
              <Button
                busy={sending === 'no'}
                busyLabel="Sending…"
                data-worker-ask-no=""
                disabled={sending === 'yes'}
                onClick={() => void no()}
                type="button"
              >
                No
              </Button>
            }
            primary={
              ask.connected ? (
                <Button
                  busy={sending === 'yes'}
                  busyLabel="Confirming…"
                  data-worker-ask-yes=""
                  disabled={sending === 'no'}
                  onClick={() => void yes()}
                  type="button"
                  variant="primary"
                >
                  Allow with passkey
                </Button>
              ) : undefined
            }
          />
        </RequestButtons>
      ) : (
        <p role="status" className="m-0 text-ui text-fg" data-worker-ask-taken="">
          {taken}
        </p>
      )}
    </div>
  );
}
