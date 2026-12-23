/** THE HEAD OF AN OPEN ASK: its topic (two lines at most), an X that closes it, and under it, small, a state that matters. */

import { X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../shell.ts';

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
  // Cut only past two lines: a tap shows the rest (a phone has no hover), and the whole title is always what is read aloud.
  const [whole, setWhole] = useState(false);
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
            {title}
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
