/**
 * THE LINE THAT SAYS WHY THE APP IS IN THE NORMAL LOOK although a face is kept (piece 7, 1b, item 10): the face ended, the last
 * start did not end well, or the app was opened three times in a minute. It offers **Try again** and **Dismiss**, and it is
 * ours: the words a face wrote are shown as a quotation, never as ours, and never run.
 */
import { useEffect, useRef } from 'react';
import { forgetLook, lookStore, setNotice, useKeptFace, useLookNotice } from './look.ts';
import { readFaceFile } from '../../fy-render/bounds.ts';
import type { LookNotice } from './look.ts';

const QUOTE_MAX = 160;

const ENDED: Readonly<Record<string, string>> = {
  failed: 'did not start',
  silent: 'stopped answering',
  flood: 'sent too much',
  left: 'tried to leave the app',
  closed: 'stopped',
  slow: 'made the app slow',
};

/** Our own names: a title that is one of them is not taken over (a face calling itself "Settings" or "Normal look"). */
const OWN_NAMES = new Set([
  'normal look',
  'settings',
  'find',
  'back',
  'try again',
  'dismiss',
  'remove this look',
  'look menu',
  'allow',
  'deny',
  'sign in',
  'approve',
]);

/**
 * One line of a face's words: every control, format, direction, private and unassigned character (`\p{C}`) and line break becomes a
 * blank, blanks are joined, and a curved or low quotation mark becomes a plain one, so the words can never close OUR quotation and go
 * on in our voice. Cut short.
 */
export function oneLine(words: string, max: number): string {
  const clean = words
    .replace(/[\p{C}\u2028\u2029]/gu, ' ')
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/gu, '"')
    .replace(/\s+/gu, ' ')
    .trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** A face's own title is a ferret's free words: in our sentences it is a quotation, one clean line cut short, so "Sign in again to continue" cannot read as ours. */
const TITLE_MAX = 24;
export function quotedTitle(title: string): string {
  const line = oneLine(title, TITLE_MAX);
  return `“${line === '' || OWN_NAMES.has(line.toLowerCase()) ? 'Your look' : line}”`;
}

/** The sentence for a notice. Plain words; `name` is the face's title from its file, shown as text. */
function noticeWords(notice: LookNotice, name: string): string {
  if (notice.kind === 'ended') {
    return `${name} ${ENDED[notice.why] ?? 'stopped'}. This is the Normal look.`;
  }
  if (notice.kind === 'left') return 'You are in the Normal look.';
  if (notice.kind === 'gone')
    return 'The computer this look came from is not paired with this device any more, so the look was removed. This is the Normal look.';
  if (notice.note === 'did-not-end-well') return `${name} did not end well last time. Try it again?`;
  if (notice.note === 'opened-three-times')
    return `You opened the app three times in a minute. This is the Normal look. Try ${name} again?`;
  return 'You are in the Normal look.';
}

/**
 * The look is on and could not draw what is new: ONE sentence of ours, never a word of the look's own. Drawn by the stage only while the
 * look is on the screen and no chat of ours is open, so it never lies over Send or Allow.
 */
export function ProblemBar({ onNormal, onDismiss }: { readonly onNormal: () => void; readonly onDismiss: () => void }) {
  return (
    <div className="fy-face__problem" role="status">
      <p>The look could not draw what is new. You may see an old picture.</p>
      <div>
        <button type="button" onClick={onNormal}>
          Normal look
        </button>
        <button type="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}

/** The page's own lines (drawn in the body from 56 px down) read this to stand BELOW our line; it is gone with the line. */
const NOTICE_HEIGHT_VAR = '--fy-face-notice-h';

export function LookNoticeBar({ onAct }: { readonly onAct: () => void }) {
  const notice = useLookNotice();
  const box = useRef<HTMLDivElement>(null);
  const shown = notice !== undefined;
  useEffect(() => {
    const element = box.current;
    if (!shown || element === null) return;
    const root = document.documentElement;
    const tell = (): void =>
      root.style.setProperty(NOTICE_HEIGHT_VAR, `${Math.ceil(element.getBoundingClientRect().height)}px`);
    tell();
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(tell) : undefined;
    watch?.observe(element);
    return () => {
      watch?.disconnect();
      root.style.removeProperty(NOTICE_HEIGHT_VAR);
    };
  }, [shown]);
  const kept = useKeptFace();
  if (notice === undefined) return null;
  const parsed = kept === undefined ? undefined : readFaceFile(kept);
  const name = parsed?.ok === true ? quotedTitle(parsed.title) : 'The look';
  const quote = notice.kind === 'ended' && notice.words !== undefined ? oneLine(notice.words, QUOTE_MAX) : undefined;
  const again =
    notice.kind === 'left' || (notice.kind === 'start' && notice.note === 'address') ? 'Back to my look' : 'Try again';
  return (
    <div
      ref={box}
      className="fy-face__notice"
      role="status"
      // Every press on the line, which leaves it or brings the look back, starts the wait of the layer: the next press lands on nothing real.
      onClickCapture={onAct}
    >
      <p>{noticeWords(notice, name)}</p>
      {quote === undefined || quote === '' ? null : <p className="fy-face__notice-quote">{`It said: “${quote}”`}</p>}
      <div className="fy-face__notice-actions">
        {kept === undefined ? null : (
          <button
            type="button"
            onClick={() => {
              lookStore.turnOn();
              setNotice(undefined);
            }}
          >
            {again}
          </button>
        )}
        <button type="button" onClick={() => setNotice(undefined)}>
          Dismiss
        </button>
        {kept === undefined ? null : (
          <button
            type="button"
            onClick={() => {
              forgetLook();
              setNotice(undefined);
            }}
          >
            Remove this look
          </button>
        )}
      </div>
    </div>
  );
}
