/**
 * KEPT WORDS (V-5): words the machine could not send because this device went silent at the pause are held on the machine for
 * ten minutes and offered back here — "Not sent: “…” · Send · Drop". Never sent for the person: Send is a tap.
 *
 * The machine offers them in the stream's snapshots, a piece at a time (the way a turn's words come); this puts the pieces
 * together. Send reuses the turn's own send id on the machine, so a double tap, or a tap the answer to which was lost, is ONE
 * message. A refusal says why and leaves the words kept, so the person can try again or Drop them.
 *
 * It fills V-0's `belowStatus` slot of the voice-mode panel: registering is all it does to the panel.
 */
import { useEffect, useRef, useState } from 'react';
import { KeptAssembler } from '../../contract/index.ts';
import { voiceModeSlots, type PanelSlotProps } from '../lib/voice-mode/slots.tsx';
import { Button, useOptionalVoiceClient } from '../shell-voice.ts';

/** How much of the words the line shows; Send always sends all of them. */
const SHOWN_CHARS = 160;

interface Held {
  readonly streamId: string;
  readonly turn: number;
  readonly words: string;
}

const SEND_ROUTE = 'POST /v1/voice/kept/:turn/send';
const DROP_ROUTE = 'POST /v1/voice/kept/:turn/drop';

const sentenceOf = (error: unknown): string => {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message !== '' ? message : 'The machine did not answer.';
};

/** The words as the line shows them: cut at a space, never mid-word, with an ellipsis. */
export const shownWords = (words: string): string => {
  if (words.length <= SHOWN_CHARS) return words;
  const cut = words.slice(0, SHOWN_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > SHOWN_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

export function KeptWords({ ferretId, stream }: PanelSlotProps) {
  const client = useOptionalVoiceClient();
  const [held, setHeld] = useState<Held | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The pieces of kept words that arrive in this stream's snapshots, put together as they come.
  useEffect(() => {
    if (stream === null) return undefined;
    const assembler = new KeptAssembler();
    return stream.onSnapshot(snapshot => {
      if (snapshot.kept === undefined) return;
      try {
        const whole = assembler.accept(snapshot.kept);
        if (whole === undefined) return;
        setHeld({ streamId: whole.streamId, turn: whole.turn, words: whole.words });
        setProblem(null);
      } catch {
        // A piece that does not follow its predecessor is dropped: the next entry starts again at the first piece.
      }
    });
  }, [stream]);

  if (held === null || client === null) return null;

  const act = async (route: typeof SEND_ROUTE | typeof DROP_ROUTE): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await client.call(route, { params: { turn: String(held.turn) }, body: { ferretId, streamId: held.streamId } });
      if (alive.current) setHeld(null);
    } catch (error) {
      // A 404 says the machine no longer has them (ten minutes, or a restart); a `kept_changed` 409 says what it holds now is
      // another stream's or turn's words. Either way these are not on offer any more (a newer offer arrives in its own stream).
      if (alive.current) {
        const refusal = error as { status?: unknown; code?: unknown } | null;
        if (refusal?.status === 404 || refusal?.code === 'kept_changed') setHeld(null);
        else setProblem(sentenceOf(error));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <p aria-live="polite" className="fy-voice-mode-notice" data-voice-mode-kept="" role="status">
      <span>Not sent: “{shownWords(held.words)}”</span>
      <Button disabled={busy} onClick={() => void act(SEND_ROUTE)} size="sm" type="button">
        Send
      </Button>
      <Button disabled={busy} onClick={() => void act(DROP_ROUTE)} size="sm" type="button" variant="ghost">
        Drop
      </Button>
      {problem === null ? null : <span data-voice-mode-kept-problem="">{problem}</span>}
    </p>
  );
}

/** Puts the line in the panel's `belowStatus` slot; idempotent (a second call replaces the first, by id). */
const registerKeptWords = (): (() => void) =>
  voiceModeSlots.belowStatus.register('kept-words', props => <KeptWords {...props} />, 10);

registerKeptWords();
