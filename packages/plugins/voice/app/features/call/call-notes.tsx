/**
 * WHAT DID NOT GO, SAID IN THE CALL BAR (owner 2026-12-22: after a move, no refused turn was visible at all).
 *
 * The chat draws three things about a turn that did not reach the ferret: a sentence for how it ended, a greyed chip with "That was
 * me" for words the machine refused, and the machine's kept "Not sent" words with Send and Drop. After a move that chat is off the
 * page, so the call bar says the same, in the same words, with the same one press, for the same call's ferret (never the ferret on
 * screen). It is drawn only where the bar is; the chat keeps its own.
 *
 * The chip's 6 s begin when it is really on screen (the bar is drawn and the page is visible) and are held while it is hovered or
 * has the focus. A chip whose time has run out is never drawn again.
 */
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CLAIM_EXPIRED_SENTENCE, CLAIM_FAILED_SENTENCE, CLAIM_LABEL, sendClaim } from '../speaker-lock/claim.ts';
import { notSentLabel } from '../speaker-lock/speaker-view.ts';
import { shownWords } from '../../components/kept-words.tsx';
import type { LiveDraft } from '../../lib/voice-mode/draft.ts';
import { actOnKept, KEPT_DROP_ROUTE, KEPT_SEND_ROUTE } from '../../lib/voice-mode/kept-act.ts';
import { useVoiceMode } from '../../lib/voice-mode/voice-mode-store.ts';
import { Button } from '../../shell-voice.ts';
import type { CallBoard, LiveCall } from './call-board.ts';

/** How long the bar keeps a refused turn once it is on screen. */
export const BAR_CHIP_MS = 6_000;

/** The chips whose time ran out while the bar showed them: never drawn again. */
const over = new WeakSet<LiveDraft>();

/** Whether the page is on screen: a hidden page does not spend the chip's time. */
const usePageVisible = (): boolean => {
  const [visible, setVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    const look = (): void => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, []);
  return visible;
};

function RefusedNote({ draft, ferretId }: { readonly draft: LiveDraft; readonly ferretId: string }) {
  const visible = usePageVisible();
  const [held, setHeld] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [, again] = useState(0);
  useEffect(() => {
    if (!visible || held) return undefined;
    const timer = setTimeout(() => {
      over.add(draft);
      again(count => count + 1);
    }, BAR_CHIP_MS);
    return () => clearTimeout(timer);
  }, [visible, held, draft]);
  if (over.has(draft) || draft.notSent === undefined) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover and focus only hold the note on screen; its one action is the button inside
    <p
      className="fy-call-bar__note fy-call-bar__note--refused"
      data-call-bar-note="refused"
      data-call-bar-refused={draft.notSent}
      onBlur={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      role="status"
    >
      <span className="fy-call-bar__words" title={draft.text}>
        {draft.text}
      </span>
      {draft.unclaimed === undefined ? (
        <span>· {notSentLabel(draft.notSent)}</span>
      ) : (
        <span data-call-bar-unclaimed={draft.unclaimed}>
          {draft.unclaimed === 'expired' ? CLAIM_EXPIRED_SENTENCE : CLAIM_FAILED_SENTENCE}
        </span>
      )}
      {draft.unclaimed === undefined && !tapped ? (
        <button
          className="fy-call-bar__claim"
          data-call-bar-claim={draft.turn}
          onClick={() => {
            setTapped(true);
            sendClaim(ferretId, draft.turn);
          }}
          type="button"
        >
          {CLAIM_LABEL}
        </button>
      ) : null}
    </p>
  );
}

function KeptNote({ board, call }: { readonly board: CallBoard; readonly call: LiveCall }) {
  const { ferretId, client } = call;
  const { kept } = useVoiceMode(board.voiceMode, ferretId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (kept === undefined) return null;
  const act = async (route: typeof KEPT_SEND_ROUTE | typeof KEPT_DROP_ROUTE): Promise<void> => {
    if (busy || client.call === undefined) return;
    setBusy(true);
    setProblem(null);
    const result = await actOnKept({ call: client.call }, ferretId, kept, route);
    setBusy(false);
    if (result.settled) board.voiceMode.setKept(ferretId, null);
    else setProblem(result.problem);
  };
  return (
    <p
      aria-live="polite"
      className="fy-call-bar__note fy-call-bar__note--kept"
      data-call-bar-kept=""
      data-call-bar-note="kept"
      role="status"
    >
      <span>Not sent: “{shownWords(kept.words)}”</span>
      {client.call === undefined ? null : (
        <>
          <Button
            data-call-bar-kept-send=""
            disabled={busy}
            onClick={() => void act(KEPT_SEND_ROUTE)}
            size="sm"
            type="button"
          >
            Send
          </Button>
          <Button
            data-call-bar-kept-drop=""
            disabled={busy}
            onClick={() => void act(KEPT_DROP_ROUTE)}
            size="sm"
            type="button"
            variant="ghost"
          >
            Drop
          </Button>
        </>
      )}
      {problem === null ? null : <span data-call-bar-kept-problem="">{problem}</span>}
    </p>
  );
}

export function CallNotes({ board, call }: { readonly board: CallBoard; readonly call: LiveCall }) {
  const { ferretId } = call;
  const { status, drafts } = useVoiceMode(board.voiceMode, ferretId);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const refused = [...(drafts ?? [])]
    .reverse()
    .find(draft => draft.notSent !== undefined && draft.text !== '' && draft.sendId === undefined && !over.has(draft));
  const outcome = status.outcome ?? null;
  const key = outcome === null ? null : `${outcome.turn}:${outcome.sentence}`;
  // A dismissal belongs to the outcome it was made on: when the outcome goes, a new stream may fail the same way (its turns count from 0 again).
  useEffect(() => {
    if (outcome === null) setDismissed(null);
  }, [outcome]);
  // The chip of a turn says more than "No words that time." about the same turn.
  const sentence =
    outcome === null || key === dismissed || (refused !== undefined && refused.turn >= outcome.turn)
      ? null
      : outcome.sentence;
  return (
    <div className="fy-call-bar__notes">
      {sentence === null ? null : (
        <p className="fy-call-bar__note" data-call-bar-note="outcome" role="status">
          <span>{sentence}</span>
          <button
            aria-label="Dismiss"
            className="fy-call-bar__claim"
            data-call-bar-note-dismiss=""
            onClick={() => setDismissed(key)}
            type="button"
          >
            <X aria-hidden="true" size={14} />
          </button>
        </p>
      )}
      {refused === undefined ? null : <RefusedNote draft={refused} ferretId={ferretId} key={refused.turn} />}
      <KeptNote board={board} call={call} />
    </div>
  );
}
