/**
 * THE SETTINGS SCREEN'S SHELL (B5-19 S11): one panel per section, the way a section saves, and how a phone folds them.
 *
 * `useSave` is the one write a section makes: it cannot start twice, it says whether it is saving, and a failure keeps the
 * daemon's own sentence (the section's edit stays where it is, so the person can send it again). `SaveBar` is its button and
 * its line, which follow the wait rules (the busy button keeps focus; the label says what is happening). `SectionPanel`
 * is the panel itself: on a desktop it is just a heading over its body; on a phone it is a one-line summary with an Edit
 * button that opens the body, and the screen keeps one open at a time.
 */
import { Button, useHeldLoading } from '@ferretry/app/ui';
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { ChevronDown, Check, TriangleAlert } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { reasonOf } from '../../lib/client.ts';

export type SaveState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'saving' }
  | { readonly phase: 'saved' }
  /** The daemon wrote it and HOLDS it for the owner: never shown as saved. */
  | { readonly phase: 'held' }
  | { readonly phase: 'failed'; readonly message: string };

/** One write at a time. `run` is ignored while one is going; a leaving page never hears the answer. */
export function useSave(): {
  readonly state: SaveState;
  readonly run: (write: () => Promise<unknown>) => void;
  readonly reset: () => void;
} {
  const [state, setState] = useState<SaveState>({ phase: 'idle' });
  const going = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = useCallback((write: () => Promise<unknown>): void => {
    if (going.current) return;
    going.current = true;
    setState({ phase: 'saving' });
    write().then(
      answer => {
        going.current = false;
        // A write the daemon holds for the owner is not in effect: it is said so, never ticked as "Saved".
        if (mounted.current) setState({ phase: answer === 'held' ? 'held' : 'saved' });
      },
      (cause: unknown) => {
        going.current = false;
        if (mounted.current) setState({ phase: 'failed', message: reasonOf(cause) });
      },
    );
  }, []);
  const reset = useCallback(() => setState({ phase: 'idle' }), []);
  return { state, run, reset };
}

export interface SaveBarProps {
  readonly state: SaveState;
  /** There is something to save; without it the button waits, and says so. */
  readonly changed: boolean;
  readonly onSave: () => void;
  /** The button's words at rest, and while it works. */
  readonly label?: string;
  readonly busyLabel?: string;
  /** Names the section so a screen reader tells the buttons apart. */
  readonly section: string;
  /** Some other act in the same section is running: Save waits for it. */
  readonly blocked?: boolean;
  /** What a HELD save says in place of the shared words (a section with something more to say keeps them first). */
  readonly heldNote?: string;
}

export function SaveBar({
  state,
  changed,
  onSave,
  label = 'Save',
  busyLabel = 'Saving…',
  section,
  blocked = false,
  heldNote,
}: SaveBarProps) {
  const saving = state.phase === 'saving';
  // The label says "Saving…" only once the wait is long enough to show (the same hold as every other wait).
  const shown = useHeldLoading(saving);
  return (
    <div className="grid gap-xs" data-save-bar={section}>
      <div className="flex flex-wrap items-center gap-sm">
        <Button
          variant="primary"
          className="min-h-control"
          busy={saving}
          disabled={!changed || blocked}
          aria-label={`${label} ${section}`}
          onClick={onSave}
          data-save={section}
        >
          {shown ? busyLabel : label}
        </Button>
        {state.phase === 'saved' && !changed ? (
          <span className="flex items-center gap-xs text-meta text-ok" role="status" data-saved={section}>
            <Check size={14} aria-hidden="true" />
            Saved
          </span>
        ) : changed || saving ? null : (
          <span className="text-meta text-muted">No changes</span>
        )}
      </div>
      {state.phase === 'held' ? (
        <p className="m-0 text-meta text-warn" role="status" data-save-held={section}>
          {heldNote ?? HELD_SAVE_WORDS}
        </p>
      ) : null}
      {state.phase === 'failed' ? (
        <p className="m-0 flex items-start gap-xs text-meta text-err" role="alert" data-save-error={section}>
          <TriangleAlert className="mt-0.5 shrink-0" size={14} aria-hidden="true" />
          This daemon refused it: {state.message}
        </p>
      ) : null}
    </div>
  );
}

export interface SectionPanelProps {
  readonly id: string;
  readonly title: string;
  /** What the section says about itself in one line when a phone folds it. */
  readonly summary: string;
  /** A phone: the body is behind the summary until it is opened. */
  readonly folded: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}

export function SectionPanel({ id, title, summary, folded, open, onToggle, children }: SectionPanelProps) {
  const bodyId = `settings-body-${id}`;
  const showing = !folded || open;
  return (
    <section className="kt-panel grid min-w-0 gap-sm p-panel" aria-label={title} data-settings-section={id}>
      {folded ? (
        <button
          type="button"
          className="flex min-h-control w-full min-w-0 items-center justify-between gap-sm text-left"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          data-settings-toggle={id}
        >
          <span className="grid min-w-0 gap-0.5">
            <span className="text-title font-semibold text-fg">{title}</span>
            {open ? null : (
              <span className="truncate text-meta text-muted" data-settings-summary={id}>
                {summary}
              </span>
            )}
          </span>
          <span className="flex shrink-0 items-center gap-xs text-meta text-accent">
            {open ? 'Close' : 'Edit'}
            <ChevronDown className={open ? 'rotate-180' : ''} size={14} aria-hidden="true" />
          </span>
        </button>
      ) : (
        <h2 className="m-0 text-title font-semibold text-fg">{title}</h2>
      )}
      {showing ? (
        <div className="grid min-w-0 gap-sm" id={bodyId}>
          {children}
        </div>
      ) : null}
    </section>
  );
}
