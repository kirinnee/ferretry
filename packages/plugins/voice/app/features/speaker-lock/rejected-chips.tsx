/**
 * A TURN THE SPEAKER LOCK DID NOT SEND (another voice, or too short to tell), as one small chip ON the composer's top edge
 * (owner 2026-12-21: "the option is too big ... should just not take up vertical space"): the words struck through, why, and
 * "That was me", which sends them as the person's own message. It takes no height in the page, leaves by itself after a few
 * seconds (never while it is hovered or holds the focus), and is announced once by the live region it appears in.
 */
import { useEffect, useState } from 'react';
import type { LiveDraft } from '../../lib/voice-mode/draft.ts';
import { usePageVisible } from '../../lib/voice-mode/wake.ts';
import { CLAIM_EXPIRED_SENTENCE, CLAIM_FAILED_SENTENCE, CLAIM_LABEL, sendClaim } from './claim.ts';
import { notSentLabel } from './speaker-view.ts';
import './speaker-lock.css';

export const CHIP_MS = 6_000;

/**
 * When each rejected turn's chip began its time, kept by the draft itself, on the page's monotonic clock: leaving the chat
 * does not stop it, so coming back after it neither shows the chip nor announces it again, and setting the device's clock
 * (either way) changes nothing. `Infinity` while it is held, `-Infinity` once it is over.
 */
const began = new WeakMap<LiveDraft, number>();

/** What is left of a chip's time, always between none and the whole of it. The time starts when the chip can be SEEN: not while the page is hidden. */
const leftOf = (draft: LiveDraft): number => {
  const now = performance.now();
  if (!began.has(draft) && document.visibilityState === 'hidden') return CHIP_MS;
  const from = began.get(draft) ?? now;
  if (!began.has(draft)) began.set(draft, from);
  return Math.min(CHIP_MS, Math.max(0, CHIP_MS - (now - from)));
};

/** Starts the time of each turn just rejected, whether or not its chat is on screen to draw it. */
export function noteRejected(drafts: readonly LiveDraft[]): void {
  for (const draft of drafts) if (draft.notSent !== undefined) leftOf(draft);
}

function Chip({
  draft,
  ferretId,
  onGone,
}: {
  readonly draft: LiveDraft;
  readonly ferretId: string;
  readonly onGone: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const seen = usePageVisible();
  const held = hovered || focused;
  useEffect(() => {
    if (!seen) return undefined; // nobody can see it: its time has not begun, or is paused
    if (held) {
      began.set(draft, Number.POSITIVE_INFINITY);
      // Let go, or left with the chat while held: it counts again from now.
      return () => void began.set(draft, performance.now());
    }
    const timer = setTimeout(() => {
      began.set(draft, Number.NEGATIVE_INFINITY);
      onGone();
    }, leftOf(draft));
    return () => clearTimeout(timer);
  }, [held, seen, draft, onGone]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover and focus only hold the chip on screen; its one action is the button inside
    <div
      className="fy-voice-chip"
      data-live-draft={draft.turn}
      data-live-draft-not-sent={draft.notSent}
      onBlur={() => setFocused(false)}
      onFocus={() => setFocused(true)}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <span className="fy-voice-chip__words" title={draft.text}>
        {draft.text}
      </span>
      {draft.unclaimed === undefined ? (
        <span className="fy-voice-chip__why">· {draft.notSent === undefined ? '' : notSentLabel(draft.notSent)}</span>
      ) : (
        <span className="fy-voice-chip__late" data-live-draft-unclaimed={draft.unclaimed}>
          {draft.unclaimed === 'expired' ? CLAIM_EXPIRED_SENTENCE : CLAIM_FAILED_SENTENCE}
        </span>
      )}
      {draft.unclaimed === undefined && !tapped ? (
        <button
          className="fy-voice-chip__claim"
          data-live-draft-claim={draft.turn}
          onClick={() => {
            setTapped(true);
            sendClaim(ferretId, draft.turn);
          }}
          type="button"
        >
          {CLAIM_LABEL}
        </button>
      ) : null}
    </div>
  );
}

export function RejectedChips({
  drafts,
  ferretId,
}: {
  readonly drafts: readonly LiveDraft[];
  readonly ferretId: string;
}) {
  const [, setTick] = useState(0);
  const [gone] = useState(() => () => setTick(tick => tick + 1));
  const shown = drafts.filter(
    draft => draft.notSent !== undefined && draft.text !== '' && draft.sendId === undefined && leftOf(draft) > 0,
  );
  // The region stays while the composer does, so what appears in it is announced; it has no height either way.
  return (
    <div aria-live="polite" className="fy-voice-chips" data-voice-chips="">
      {shown.length === 0 ? null : (
        <div className="fy-voice-chips__stack">
          {shown.map(draft => (
            <Chip draft={draft} ferretId={ferretId} key={draft.turn} onGone={gone} />
          ))}
        </div>
      )}
    </div>
  );
}
