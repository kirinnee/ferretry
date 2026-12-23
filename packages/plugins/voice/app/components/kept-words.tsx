/**
 * KEPT WORDS (V-5): words the machine could not send because this device went silent at the pause are held on the machine for
 * ten minutes and offered back here — "Not sent: “…” · Send · Drop". Never sent for the person: Send is a tap.
 *
 * The machine offers them in the stream's snapshots, a piece at a time (the way a turn's words come); this puts the pieces
 * together. Send reuses the turn's own send id on the machine, so a double tap, or a tap the answer to which was lost, is ONE
 * message. A refusal says why and leaves the words kept, so the person can try again or Drop them.
 *
 * The words are also put in the voice-mode store (`kept`), where the call bar reads them when the chat is off screen: whichever of
 * the two settles them, the other stops offering them.
 *
 * It fills V-0's `notices` slot beside the composer: registering is all it does to the runner.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KeptAssembler } from '../../contract/index.ts';
import { actOnKept, KEPT_DROP_ROUTE, KEPT_SEND_ROUTE } from '../lib/voice-mode/kept-act.ts';
import { voiceModeSlots, type PanelSlotProps } from '../lib/voice-mode/slots.tsx';
import { Button, useOptionalVoiceClient } from '../shell-voice.ts';

/** How much of the words the line shows; Send always sends all of them. */
const SHOWN_CHARS = 160;

interface Held {
  readonly streamId: string;
  readonly turn: number;
  readonly words: string;
}

/** The words as the line shows them: cut at a space, never mid-word, with an ellipsis. */
export const shownWords = (words: string): string => {
  if (words.length <= SHOWN_CHARS) return words;
  const cut = words.slice(0, SHOWN_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > SHOWN_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

const never = (): (() => void) => () => undefined;

export function KeptWords({ ferretId, stream, store }: PanelSlotProps) {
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
        const next = { streamId: whole.streamId, turn: whole.turn, words: whole.words };
        setHeld(next);
        store?.setKept(ferretId, next);
        setProblem(null);
      } catch {
        // A piece that does not follow its predecessor is dropped: the next entry starts again at the first piece.
      }
    });
  }, [stream, store, ferretId]);

  // The call bar settled them while the chat was off screen: they are not on offer here any more.
  const shared = useSyncExternalStore(
    store?.subscribe ?? never,
    () => store?.get(ferretId).kept,
    () => undefined,
  );
  useEffect(() => {
    if (store !== undefined && shared === undefined) setHeld(null);
  }, [store, shared]);

  if (held === null || client === null) return null;

  const act = async (route: typeof KEPT_SEND_ROUTE | typeof KEPT_DROP_ROUTE): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await actOnKept(client, ferretId, held, route);
      if (!alive.current) return;
      if (result.settled) {
        setHeld(null);
        store?.setKept(ferretId, null);
      } else setProblem(result.problem);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <p aria-live="polite" className="fy-voice-mode-notice" data-voice-mode-kept="" role="status">
      <span>Not sent: “{shownWords(held.words)}”</span>
      <Button disabled={busy} onClick={() => void act(KEPT_SEND_ROUTE)} size="sm" type="button">
        Send
      </Button>
      <Button disabled={busy} onClick={() => void act(KEPT_DROP_ROUTE)} size="sm" type="button" variant="ghost">
        Drop
      </Button>
      {problem === null ? null : <span data-voice-mode-kept-problem="">{problem}</span>}
    </p>
  );
}

/** Puts the line in the `notices` slot; idempotent (a second call replaces the first, by id). */
const registerKeptWords = (): (() => void) =>
  voiceModeSlots.notices.register('kept-words', props => <KeptWords {...props} />, 10);

registerKeptWords();
