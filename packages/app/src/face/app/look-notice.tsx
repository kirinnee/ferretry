/**
 * THE LINE THAT SAYS WHY THE APP IS IN THE NORMAL LOOK although a face is kept (piece 7, 1b, item 10): the face ended, the last
 * start did not end well, or the app was opened three times in a minute. It offers **Try again** and **Dismiss**, and it is
 * ours: the words a face wrote are shown as a quotation, never as ours, and never run.
 */
import { lookStore, setNotice, useKeptFace, useLookNotice } from './look.ts';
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

/** A face's own title is a ferret's free words: in our sentences it is a quotation, cut short, so "Sign in again to continue" cannot read as ours. */
const TITLE_MAX = 24;
export function quotedTitle(title: string): string {
  const cut = title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title;
  return `“${cut}”`;
}

/** The sentence for a notice. Plain words; `name` is the face's title from its file, shown as text. */
function noticeWords(notice: LookNotice, name: string): string {
  if (notice.kind === 'ended') {
    return `${name} ${ENDED[notice.why] ?? 'stopped'}. This is the Normal look.`;
  }
  if (notice.note === 'did-not-end-well') return `${name} did not end well last time. Try it again?`;
  if (notice.note === 'opened-three-times')
    return `You opened the app three times in a minute. This is the Normal look. Try ${name} again?`;
  return 'This is the Normal look.';
}

export function LookNoticeBar() {
  const notice = useLookNotice();
  const kept = useKeptFace();
  if (notice === undefined) return null;
  const parsed = kept === undefined ? undefined : readFaceFile(kept);
  const name = parsed?.ok === true ? quotedTitle(parsed.title) : 'The look';
  const quote = notice.kind === 'ended' && notice.words !== undefined ? notice.words.slice(0, QUOTE_MAX) : undefined;
  return (
    <div className="fy-face__notice" role="status">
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
            Try again
          </button>
        )}
        <button type="button" onClick={() => setNotice(undefined)}>
          Dismiss
        </button>
        {kept === undefined ? null : (
          <button
            type="button"
            onClick={() => {
              lookStore.clear();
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
