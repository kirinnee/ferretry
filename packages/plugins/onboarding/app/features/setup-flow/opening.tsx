/** The wait before the first ferret opens, with the way to go there now. The button comes with the loader, so a short wait shows neither. */
import { Button, Loading } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { ONBOARDING_WAIT_MS } from './page-frame.tsx';
import './flow.css';

/**
 * The longest the first setup stands here: then it goes on, and what is not saved is said there (not-saved.ts). It is under a page's own
 * silence limit (STEP_SILENCE_MS, 10 s), which would record the defaults that never ran as left for later: they stay pending instead, so
 * Settings › Setup counts them and the setup opened again runs them.
 */
export const OPENING_WAIT_MS = 9_500;

/** `to`: where it goes. Express's last page may also lead to a Settings page, and the words name that. */
export function Opening({
  to,
  onOpen,
}: {
  readonly to: 'ferret' | 'settings';
  readonly onOpen: () => void;
}): ReactNode {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), ONBOARDING_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="fy-sf-cover" data-flow-opening="">
      <Loading
        delayMs={ONBOARDING_WAIT_MS}
        kind="page"
        label={to === 'ferret' ? 'Opening your ferret…' : 'Opening Settings…'}
      />
      {due ? (
        <Button onClick={onOpen} data-flow-open-now="">
          {to === 'ferret' ? 'Open the ferret' : 'Open Settings'}
        </Button>
      ) : null}
    </div>
  );
}
