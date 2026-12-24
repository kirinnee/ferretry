/** The wait before the first ferret opens, with the way to go there now. The button comes with the loader, so a short wait shows neither. */
import { Button, Loading } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { ONBOARDING_WAIT_MS } from './page-frame.tsx';
import './flow.css';

/** The longest the first setup stands here: then it goes to the ferret, and what is not saved is said there (not-saved.ts). */
export const OPENING_WAIT_MS = 10_000;

export function Opening({ onOpen }: { readonly onOpen: () => void }): ReactNode {
  const [due, setDue] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDue(true), ONBOARDING_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="fy-sf-cover" data-flow-opening="">
      <Loading delayMs={ONBOARDING_WAIT_MS} kind="page" label="Opening your ferret…" />
      {due ? (
        <Button onClick={onOpen} data-flow-open-now="">
          Open the ferret
        </Button>
      ) : null}
    </div>
  );
}
