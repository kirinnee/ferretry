/**
 * THE ONE QUESTION for closing several tabs at once: it names the tabs that are still in use and offers to close them too, to
 * close only the quiet ones, or to stop. The plugins' own asks are skipped for exactly the tabs named here (`asked`), so a person
 * answers once, never once per tab. Cancel is the default focus, so a stray Enter closes nothing.
 */
import { useEffect, useRef } from 'react';
import { Dialog } from '../ui/dialog.tsx';
import { Button } from '../ui/primitives.tsx';
import type { PhoneTab } from './ferret-workspace-model.ts';

const NAMED_SHOWN = 5;

export interface CloseManyAskProps {
  readonly named: readonly PhoneTab[];
  readonly quiet: readonly PhoneTab[];
  readonly onAnswer: (answer: 'all' | 'quiet' | 'cancel') => void;
}

/** "dev, build and 2 more": the named tabs as one short phrase. */
const namedTabs = (tabs: readonly PhoneTab[]): string => {
  const shown = tabs.slice(0, NAMED_SHOWN).map(tab => tab.label);
  const more = tabs.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${String(more)} more` : shown.join(', ');
};

export function CloseManyAsk({ named, quiet, onAnswer }: CloseManyAskProps) {
  const total = named.length + quiet.length;
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  return (
    <Dialog
      open
      onClose={() => onAnswer('cancel')}
      title={`Close ${String(total)} tabs?`}
      width="28rem"
      footer={
        <div className="flex w-full flex-col gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="primary"
            ref={cancelRef}
            data-close-many="cancel"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={() => onAnswer('cancel')}
          >
            Cancel
          </Button>
          {quiet.length === 0 ? null : (
            <Button
              type="button"
              variant="secondary"
              data-close-many="quiet"
              className="min-h-[44px] w-full sm:w-auto"
              onClick={() => onAnswer('quiet')}
            >
              Close only the idle ones ({quiet.length})
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            data-close-many="all"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={() => onAnswer('all')}
          >
            Close all {total}
          </Button>
        </div>
      }
    >
      <p className="m-0 text-ui text-fg" data-close-many-words="">
        {named.length === total ? `All ${String(total)}` : `${String(named.length)} of these ${String(total)}`} tabs{' '}
        {named.length === 1 ? 'is' : 'are'} still working: {namedTabs(named)}. Close{' '}
        {named.length === 1 ? 'it' : 'them'} too?
      </p>
    </Dialog>
  );
}
