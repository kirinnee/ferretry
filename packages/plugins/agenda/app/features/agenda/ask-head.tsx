/** THE HEAD OF AN OPEN ASK: its topic (three lines at most), an X that closes it, and under it, small, a state that matters. */

import { X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../shell.ts';

/** A title longer than this is cut at the last space before it, with an ellipsis. */
const TITLE_WORD_CUT = 140;

export const titleCutAtWord = (title: string): string => {
  if (title.length <= TITLE_WORD_CUT) return title;
  const head = title.slice(0, TITLE_WORD_CUT);
  const space = head.lastIndexOf(' ');
  return `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`;
};

export function AskHead({
  title,
  closeLabel,
  onClose,
  tools,
  children,
}: {
  readonly title: string;
  /** What the X is called to a screen reader: where it goes. */
  readonly closeLabel: string;
  readonly onClose: () => void;
  /** The clock and "…", before the X. */
  readonly tools?: ReactNode;
  readonly children?: ReactNode;
}) {
  // Shown whole up to three lines; a longer one is cut at a WORD (never inside one), a tap shows the rest (a phone has no hover),
  // and the whole title is always what is read aloud.
  const [whole, setWhole] = useState(false);
  const shown = whole ? title : titleCutAtWord(title);
  return (
    <header className="fy-ask-head">
      <div className="fy-ask-head__row">
        <h1 className="fy-ask-page__title" data-whole={whole ? '' : undefined}>
          <button
            aria-expanded={whole}
            className="fy-ask-head__title"
            onClick={() => setWhole(!whole)}
            title={title}
            type="button"
          >
            {shown}
          </button>
        </h1>
        {tools}
        <Button
          aria-label={closeLabel}
          className="fy-ask-head__close"
          data-ask-close=""
          onClick={onClose}
          type="button"
          variant="quiet"
        >
          <X aria-hidden="true" size={20} />
        </Button>
      </div>
      {children}
    </header>
  );
}
