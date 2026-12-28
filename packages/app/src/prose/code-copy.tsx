/**
 * COPY, ON EVERY BLOCK OF CODE THE APP DRAWS (Kirin, 27 December 2026: "code blocks should come with copy, no?"): one quiet button at the
 * upper right of the block. On a phone it always shows; with a mouse it shows while the block is pointed at or the button has the focus.
 *
 * A chat holds hundreds of blocks, so this is ONE element: the icon is a mask in CSS, nothing listens and nothing is measured. The
 * block around it is `position: relative`. It copies the text as the block was given it, never what a selection of the drawing would hold.
 */

import { useEffect, useState } from 'react';
import { browserClipboardWriter, type ClipboardWriter } from '../ui/copy-button.tsx';
import './code-copy.css';

/** How long the tick (or the refusal) stands before the button is itself again. */
const SAID_MS = 2_000;

const LABEL = { idle: 'Copy code', copied: 'Copied', failed: 'Copy was blocked: select the text instead' } as const;

export function CodeCopy({
  text,
  write = browserClipboardWriter(),
}: {
  readonly text: string;
  readonly write?: ClipboardWriter;
}) {
  const [state, setState] = useState<keyof typeof LABEL>('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), SAID_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      aria-label={LABEL[state]}
      // The name changes in place on a press: said out loud, since nothing else on the page tells a listener.
      aria-live="polite"
      className="fy-code-copy"
      data-code-copy={state}
      onClick={() => {
        void write(text).then(
          () => setState('copied'),
          () => setState('failed'),
        );
      }}
      title={LABEL[state]}
      type="button"
    />
  );
}
