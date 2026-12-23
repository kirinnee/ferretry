/**
 * A MESSAGE SHOWN AS THE PLAIN TEXT IT IS (r12 H11a): the one fallback for a message that is not handed to the parser, and
 * the one the off-thread parser (r12 H11) reuses when its worker does not answer. The text is an ordinary text child of a
 * `<pre>`, never HTML and never read as Markdown. With `noted`, a small line above it says so, so the reader knows why the
 * message is not dressed. A message over the size cap (`limits.ts`) is shown the same way without the line, as before.
 */

/**
 * On a message whose reading is still awaited: its plain text is drawn now and the read document, usually shorter, replaces
 * it. The transcript holds an older page back while any of its rows carries it (`chat/transcript-staging.ts`).
 */
export const PENDING_READING_ATTRIBUTE = 'data-fy-hm-pending';

/** What the note says. One string, so the worker and the belt say the same thing. */
export const PLAIN_TEXT_NOTE = 'shown as plain text';

/** What the note says for a FILE over the author's cap: the one line that says why it is not formatted. */
export const TOO_LARGE_NOTE = 'Too large to format. Shown as text.';

export function PlainFallback({
  text,
  noted,
  reason = '',
  words = PLAIN_TEXT_NOTE,
  awaited = false,
}: {
  readonly text: string;
  readonly noted: boolean;
  /** Why it was not read (`durian-reader.ts`): a data attribute, for a test and for a reader of the page's source. */
  readonly reason?: string;
  /** The note's words: the default, or {@link TOO_LARGE_NOTE}. */
  readonly words?: string;
  /**
   * The document is on its way and takes this text's place in a frame or two: drawn in the document's own type
   * (`hypermedia.css`), so the words do not change face, wrap or height when it comes.
   */
  readonly awaited?: boolean;
}) {
  return (
    <>
      {noted ? (
        <p
          className="fy-hm-plain-note"
          data-fy-plain-note={reason}
          style={{ fontSize: '0.75rem', opacity: 0.7, margin: 0 }}
        >
          {words}
        </p>
      ) : null}
      <pre
        className={awaited ? 'fy-hm-plain fy-hm-awaited' : 'fy-hm-plain'}
        style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}
      >
        {text}
      </pre>
    </>
  );
}
