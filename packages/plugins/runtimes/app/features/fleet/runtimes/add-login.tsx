/**
 * Add a login from the page of what ferrets run on: Logins' own add panel, drawn here through the slot this page offers, and back to
 * the list with the new login on it. Nothing is asked about a tool: Ferretry picks one and the card says so.
 */

import { ChevronLeft } from 'lucide-react';
import { RUNTIMES_PAGE } from '../../../../contract/index.ts';
import { Button } from '../../../ui.ts';
import { AddLoginSlot } from './add-runtime-login-slots.tsx';

export interface AddLoginProps {
  readonly machineName: string;
  readonly onBack: () => void;
  /** The new login's id. */
  readonly onAdded: (id: string) => void;
}

export function AddLogin({ machineName, onBack, onAdded }: AddLoginProps) {
  return (
    <section className="flex min-w-0 flex-col gap-4" data-add-login-page="">
      <div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="kt-btn--flush-start"
          data-page-back=""
          onClick={onBack}
        >
          <ChevronLeft size={16} aria-hidden="true" />
          {RUNTIMES_PAGE}
        </Button>
        <h3 className="m-0 mt-2 text-title font-semibold text-fg">Add a login</h3>
        <p className="m-0 mt-1 text-cell leading-base text-muted">A plan you sign in to, or an API key.</p>
      </div>
      <AddLoginSlot machineName={machineName} always onAdded={onAdded} />
    </section>
  );
}
