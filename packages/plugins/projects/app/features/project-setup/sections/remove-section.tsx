/**
 * THE REMOVE BODY (settings only): forgets the project. It is the one destructive act on the screen, so it asks once, in
 * words, before it does anything, and says what stays: the folder and its files are never touched. The act itself is the
 * screen's (`onRemove`); this body is the ask and the wait.
 */
import { Button, useHeldLoading } from '@ferretry/app/ui';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import type { SaveState } from '../section-panel.tsx';

export interface RemoveSectionProps {
  readonly name: string;
  readonly state: SaveState;
  readonly onRemove: () => void;
}

export function RemoveSection({ name, state, onRemove }: RemoveSectionProps) {
  const [asking, setAsking] = useState(false);
  const removing = state.phase === 'saving';
  const shown = useHeldLoading(removing);
  return (
    <div className="grid min-w-0 gap-sm" data-settings-remove="">
      <p className="m-0 text-ui text-muted">
        Ferretry forgets {name} and its settings. The folder and everything in it stay exactly where they are.
      </p>
      {asking || removing ? (
        <div className="flex flex-wrap items-center gap-sm">
          <Button
            variant="destructive"
            className="min-h-control"
            busy={removing}
            onClick={onRemove}
            aria-label={`Remove ${name}`}
            data-remove-confirm=""
          >
            {shown ? 'Removing…' : `Remove ${name}`}
          </Button>
          <Button variant="quiet" className="min-h-control" disabled={removing} onClick={() => setAsking(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <Button
          variant="destructive-quiet"
          className="min-h-control justify-self-start"
          onClick={() => setAsking(true)}
          data-remove-ask=""
        >
          Remove project…
        </Button>
      )}
      {state.phase === 'failed' ? (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-remove-error="">
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          This daemon refused it: {state.message}
        </p>
      ) : null}
    </div>
  );
}
