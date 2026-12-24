/** THE HEAD OF AN OPEN ASK: its topic (always whole, never cut), an X that closes it, and under it, small, a state that matters. */

import { X } from 'lucide-react';
import type { ReactNode } from 'react';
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
  return (
    <header className="fy-ask-head">
      <div className="fy-ask-head__row">
        <h1 className="fy-ask-page__title">
          <span className="fy-ask-head__title">{title}</span>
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
