import { Button, SelectBox } from '@ferretry/app/ui';
import { Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FerretChoicesAnswer } from '../../../contract/index.ts';
import { pullParams, pullsApi } from '../../lib/client.ts';
import { useCompose } from './context.tsx';
import { chosenFerret, ferretNote, MAX_FERRET_MESSAGE } from './ferret-message.ts';
import { mintRequestId } from './use-post.ts';
import './ferret-quote.css';

/** The name the kept selection is drawn under (`::highlight(fy-pull-quote)` in `ferret-quote.css`). */
const KEPT = 'fy-pull-quote';

/**
 * Keeps the text the person selected in view while the message is open: focusing the box would otherwise drop the browser's
 * selection and leave them unsure what they are quoting. A browser without the Highlight API simply loses the selection,
 * as it always did; the quote is in the message either way.
 */
function useKeptSelection(range: Range | undefined): void {
  useEffect(() => {
    const registry = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights;
    const Highlight = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (range === undefined || registry === undefined || Highlight === undefined) return;
    registry.set(KEPT, new Highlight(range));
    return () => {
      registry.delete(KEPT);
    };
  }, [range]);
}

type Choices =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly answer: FerretChoicesAnswer }
  | { readonly status: 'failed'; readonly message: string };

type Sending =
  | { readonly status: 'idle' }
  | { readonly status: 'sending' }
  | { readonly status: 'sent'; readonly to: string }
  | { readonly status: 'refused'; readonly message: string };

/**
 * A message to a ferret that starts with what the person selected: the quote with where it is from, then their note.
 * It goes to the ferret working on this pull request's branch when there is exactly one, else the person picks. The machine
 * keeps it safe on this device until it is delivered, exactly as a message typed in the chat is (Conversation's own door).
 */
export function FerretComposer({
  value,
  onChange,
  onClose,
  kept,
}: {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly onClose: () => void;
  /** The selection the quote came from, held in view while this is open. */
  readonly kept: Range | undefined;
}) {
  const { client, address, enqueueSend } = useCompose();
  const [choices, setChoices] = useState<Choices>({ status: 'loading' });
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState<Sending>({ status: 'idle' });
  const busy = useRef(false);
  const held = useRef<{ readonly key: string; readonly id: string } | undefined>(undefined);
  useKeptSelection(kept);

  useEffect(() => {
    let live = true;
    pullsApi(client)
      .ferrets({ params: pullParams(address) })
      .then(
        answer => live && setChoices({ status: 'ready', answer }),
        (cause: unknown) =>
          live &&
          setChoices({
            status: 'failed',
            message: cause instanceof Error ? cause.message : 'The ferrets could not be read.',
          }),
      );
    return () => {
      live = false;
    };
  }, [client, address]);

  const answer = choices.status === 'ready' ? choices.answer : undefined;
  const target = answer === undefined ? undefined : chosenFerret(answer, picked);
  const name = answer?.ferrets.find(ferret => ferret.id === target)?.name;
  const over = value.length > MAX_FERRET_MESSAGE;
  const ready =
    enqueueSend !== undefined &&
    target !== undefined &&
    value.trim() !== '' &&
    !over &&
    sending.status !== 'sending' &&
    sending.status !== 'sent';

  const send = async (): Promise<void> => {
    if (busy.current || enqueueSend === undefined || target === undefined || name === undefined) return;
    busy.current = true;
    setSending({ status: 'sending' });
    // The same words to the same ferret keep one id, so a second tap after a lost answer is a repeat, not a second message.
    // Once it is queued the send is over: Send stays off until the person edits or picks again, so a second tap cannot queue it twice.
    const key = JSON.stringify([target, value]);
    if (held.current?.key !== key) held.current = { key, id: mintRequestId() };
    try {
      const result = await enqueueSend(target, value, held.current.id);
      if ('queued' in result) {
        held.current = undefined;
        setSending({ status: 'sent', to: name });
      } else setSending({ status: 'refused', message: result.refused });
    } catch (cause) {
      setSending({
        status: 'refused',
        message: cause instanceof Error && cause.message !== '' ? cause.message : 'The message could not be sent.',
      });
    } finally {
      busy.current = false;
    }
  };

  return (
    <section aria-label="Send to a ferret" className="kt-panel grid gap-xs p-panel font-ui" data-ferret-composer="">
      <header className="flex flex-wrap items-center justify-between gap-sm">
        <h3 className="m-0 text-ui font-semibold text-fg">Send to a ferret</h3>
        <Button onClick={onClose} size="sm" type="button" variant="ghost">
          {sending.status === 'sent' ? 'Close' : 'Discard'}
        </Button>
      </header>
      {choices.status === 'loading' && (
        <p className="m-0 text-meta text-muted">Looking for the ferret on this branch…</p>
      )}
      {choices.status === 'failed' && (
        <p className="m-0 text-meta text-err" data-ferret-failed="" role="alert">
          {choices.message}
        </p>
      )}
      {answer !== undefined &&
        (answer.ferrets.length === 0 ? (
          <p className="m-0 text-meta text-warn" data-ferret-none="" role="status">
            No ferret of this project is running. Start one, or post this as a comment instead.
          </p>
        ) : (
          <div className="grid gap-xs text-meta text-muted" data-ferret-target={target ?? ''}>
            <label htmlFor="ferret-target">To</label>
            <SelectBox
              id="ferret-target"
              label="To"
              onChange={next => {
                if (sending.status === 'sent') setSending({ status: 'idle' });
                setPicked(next === '' ? undefined : next);
              }}
              options={answer.ferrets.map(ferret => ({
                value: ferret.id,
                label: ferretNote(ferret) === '' ? ferret.name : `${ferret.name} (${ferretNote(ferret)})`,
              }))}
              placeholder="Pick a ferret…"
              value={target ?? ''}
            />
            {answer.preferred === undefined && answer.ferrets.some(ferret => ferret.onBranch) && (
              <span className="text-warn">More than one ferret is on this branch. Pick one.</span>
            )}
            {answer.preferred === undefined && !answer.ferrets.some(ferret => ferret.onBranch) && (
              <span>No ferret is working on this branch. Pick one.</span>
            )}
          </div>
        ))}
      <textarea
        aria-label="Message to the ferret"
        className="kt-input min-h-[7.5rem] resize-y"
        data-ferret-box=""
        dir="auto"
        onChange={event => {
          if (sending.status === 'sent' || sending.status === 'refused') setSending({ status: 'idle' });
          onChange(event.target.value);
        }}
        rows={7}
        value={value}
      />
      <div aria-live="polite" className="min-h-5 text-meta">
        {sending.status === 'refused' && (
          <p className="m-0 text-err" data-ferret-refused="" role="alert">
            {sending.message}
          </p>
        )}
        {sending.status === 'sent' && (
          <p className="m-0 font-semibold text-ok" data-ferret-sent="">
            Sent to {sending.to}.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-sm">
        <Button
          busy={sending.status === 'sending'}
          data-ferret-send=""
          disabled={!ready}
          icon={<Send aria-hidden="true" size={16} />}
          onClick={() => void send()}
          size="sm"
          type="button"
          variant="primary"
        >
          {name === undefined ? 'Send' : `Send to ${name}`}
        </Button>
      </div>
    </section>
  );
}
