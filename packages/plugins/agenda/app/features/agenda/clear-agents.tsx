/**
 * "Clear all from agent ferrets": the agenda's bulk dismiss for the asks that non-interactive ferrets
 * raised (docs/agenda.md § Clearing the agent ferrets' backlog). A button under the Agents filter opens a
 * confirm that says how many open agenda items it would dismiss — counted per machine with a dry run — and,
 * once confirmed, a result that says how many it dismissed and which machines it could not reach.
 *
 * It decides nothing: `lib/agenda-clear-agents.ts` talks to each machine's daemon.
 */

import { MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useDialogFocus } from '../../shell.ts';
import {
  type ClearOutcome,
  type ClearPort,
  type ClearPreview,
  type ClearTarget,
  type Refused,
  clearAgentsEverywhere,
  previewClearAgents,
} from '../../lib/agenda-clear-agents.ts';

type ClearPhase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'reading' }
  | { readonly kind: 'confirm'; readonly preview: ClearPreview }
  | { readonly kind: 'clearing'; readonly preview: ClearPreview }
  | { readonly kind: 'done'; readonly outcome: ClearOutcome };

const items = (count: number): string => `${count} ${count === 1 ? 'ask' : 'asks'}`;

/** One line per machine that could not take part, with why. */
function MachineNotes({ names, why }: { readonly names: readonly string[]; readonly why: string }) {
  if (names.length === 0) return null;
  return (
    <ul aria-label={why} className="my-2 text-cell text-muted" data-clear-notes="">
      {names.map(name => (
        <li key={name}>
          {name} {why}
        </li>
      ))}
    </ul>
  );
}

/** One line per machine that refused this device, in the machine's own sentence. */
function RefusedNotes({ rows }: { readonly rows: readonly Refused[] }) {
  if (rows.length === 0) return null;
  return (
    <ul aria-label="refused" className="my-2 text-cell text-muted" data-clear-refused="">
      {rows.map(row => (
        <li key={row.name}>
          {row.name}: {row.said}
        </li>
      ))}
    </ul>
  );
}

function namesOf(preview: ClearPreview, kind: 'unreachable'): readonly string[] {
  return preview.rows.filter(row => row.kind === kind).map(row => row.name);
}

function ConfirmBody({ preview }: { readonly preview: ClearPreview }) {
  const refused = preview.rows.filter(row => row.kind === 'refused');
  // Nothing is said of how many there are when no machine let this device count them.
  const counted = preview.rows.some(row => row.kind === 'ready') || refused.length === 0;
  const lead =
    preview.total === 0
      ? 'No open asks from agent ferrets.'
      : `Dismiss ${items(preview.total)} from agent ferrets? Each is closed as "cleared: agent-ferret backlog".`;
  return (
    <div data-clear-confirm="">
      {counted ? <p className="mt-1 text-cell text-muted">{lead}</p> : null}
      <RefusedNotes rows={refused} />
      <MachineNotes names={namesOf(preview, 'unreachable')} why="could not be reached" />
    </div>
  );
}

function ResultBody({ outcome }: { readonly outcome: ClearOutcome }) {
  return (
    <div data-clear-result="">
      <p className="mt-1 text-cell text-muted">
        Dismissed {items(outcome.cleared)} from {outcome.ferrets} {outcome.ferrets === 1 ? 'ferret' : 'ferrets'}.
      </p>
      <RefusedNotes rows={outcome.refused ?? []} />
      <MachineNotes names={outcome.unreachable} why="could not be reached" />
    </div>
  );
}

function DialogBody({ phase }: { readonly phase: ClearPhase }) {
  if (phase.kind === 'confirm' || phase.kind === 'clearing') return <ConfirmBody preview={phase.preview} />;
  if (phase.kind === 'done') return <ResultBody outcome={phase.outcome} />;
  return (
    <p className="mt-1 text-cell text-muted" role="status">
      Counting…
    </p>
  );
}

function ConfirmButton({
  phase,
  onConfirm,
}: {
  readonly phase: ClearPhase;
  readonly onConfirm: (preview: ClearPreview) => void;
}) {
  if (phase.kind === 'clearing')
    return (
      <button className="kt-btn min-h-[44px] flex-1 justify-center" data-variant="danger" disabled type="button">
        Clearing…
      </button>
    );
  if (phase.kind !== 'confirm' || phase.preview.total === 0) return null;
  const { preview } = phase;
  return (
    <button
      className="kt-btn min-h-[44px] flex-[2] justify-center"
      data-clear-confirm-button=""
      data-variant="danger"
      onClick={() => onConfirm(preview)}
      type="button"
    >
      Clear {items(preview.total)}
    </button>
  );
}

function DialogActions({
  phase,
  onClose,
  onConfirm,
}: {
  readonly phase: ClearPhase;
  readonly onClose: () => void;
  readonly onConfirm: (preview: ClearPreview) => void;
}) {
  const busy = phase.kind === 'reading' || phase.kind === 'clearing';
  return (
    <div className="mt-3 flex shrink-0 gap-sm">
      <button
        className="kt-btn min-h-[44px] flex-1 justify-center"
        data-clear-close=""
        disabled={busy}
        onClick={onClose}
        type="button"
      >
        {phase.kind === 'done' ? 'Close' : 'Cancel'}
      </button>
      <ConfirmButton onConfirm={onConfirm} phase={phase} />
    </div>
  );
}

function ClearDialog({
  phase,
  onClose,
  onConfirm,
}: {
  readonly phase: ClearPhase;
  readonly onClose: () => void;
  readonly onConfirm: (preview: ClearPreview) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const open = phase.kind !== 'idle';
  const busy = phase.kind === 'reading' || phase.kind === 'clearing';
  const { onKeyDown } = useDialogFocus(open, ref, () => {
    if (!busy) onClose();
  });
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[60] flex items-end bg-scrim p-2 sm:items-center sm:justify-center"
      role="presentation"
    >
      <button
        aria-label="Close clear confirmation"
        className="absolute inset-0"
        disabled={busy}
        onClick={onClose}
        type="button"
      />
      <div
        aria-labelledby="clear-agents-title"
        aria-modal="true"
        className="kt-panel relative flex w-full max-w-md flex-col px-cell-x py-3 shadow-popover focus:outline-none"
        data-clear-dialog=""
        onKeyDown={onKeyDown}
        ref={ref}
        role="dialog"
        tabIndex={-1}
      >
        <h2 className="text-ui font-semibold" id="clear-agents-title">
          {phase.kind === 'done' ? 'Agent ferrets cleared' : 'Close what background ferrets asked'}
        </h2>
        <DialogBody phase={phase} />
        <DialogActions onClose={onClose} onConfirm={onConfirm} phase={phase} />
      </div>
    </div>
  );
}

export interface ClearAgentsControlProps {
  /** "Sort quickly": offered in the same menu while there are rows to sort. */
  readonly sort?: { readonly rows: number; readonly onSort: () => void } | undefined;
  /** The machines the clear may reach: every one the Inbox shows rows from. */
  readonly targets: readonly ClearTarget[];
  readonly port: ClearPort;
}

/** The "…" menu at the head of the Inbox with its one entry, and the confirm and result it opens. */
export function ClearAgentsControl({ targets, port, sort }: ClearAgentsControlProps) {
  const [phase, setPhase] = useState<ClearPhase>({ kind: 'idle' });
  const menu = useRef<HTMLDetailsElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // A press BESIDE the open menu closes it (the press goes on to what it lands on, as it would anyway).
  useEffect(() => {
    if (!menuOpen) return;
    const away = (event: PointerEvent): void => {
      if (menu.current !== null && !menu.current.contains(event.target as Node)) menu.current.removeAttribute('open');
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [menuOpen]);
  const begin = (): void => {
    setPhase({ kind: 'reading' });
    void previewClearAgents(targets, port).then(preview => setPhase({ kind: 'confirm', preview }));
  };
  const confirm = (preview: ClearPreview): void => {
    setPhase({ kind: 'clearing', preview });
    void clearAgentsEverywhere(preview, port).then(outcome => setPhase({ kind: 'done', outcome }));
  };
  return (
    <div className="fy-attn-inbox__bulk" data-agenda-clear-agents="">
      <details
        className="fy-more-menu"
        onKeyDown={event => {
          // ESCAPE CLOSES ONLY THE MENU: the sheet it stands in keeps the page (it leaves a key a control inside it already used).
          if (event.key !== 'Escape' || menu.current === null || !menu.current.open) return;
          event.preventDefault();
          menu.current.removeAttribute('open');
          menu.current.querySelector<HTMLElement>('summary')?.focus();
        }}
        onToggle={event => {
          const open = event.currentTarget.open;
          setMenuOpen(open);
          // Focus is in the menu when it opens (a press may leave it elsewhere), so that Escape reaches it first.
          if (open && !event.currentTarget.contains(document.activeElement))
            event.currentTarget.querySelector<HTMLElement>('summary')?.focus();
        }}
        ref={menu}
      >
        <summary aria-label="More" data-agenda-more="">
          <MoreHorizontal aria-hidden="true" size={20} />
        </summary>
        <div className="fy-more-menu__list" role="menu">
          {sort === undefined || sort.rows === 0 ? null : (
            <button
              className="kt-btn"
              data-sort-quickly=""
              onClick={() => {
                menu.current?.removeAttribute('open');
                sort.onSort();
              }}
              role="menuitem"
              type="button"
            >
              Sort quickly
            </button>
          )}
          <button
            className="kt-btn"
            data-agenda-clear-agents-button=""
            onClick={() => {
              menu.current?.removeAttribute('open');
              begin();
            }}
            role="menuitem"
            type="button"
          >
            Close what background ferrets asked
          </button>
        </div>
      </details>
      <ClearDialog onClose={() => setPhase({ kind: 'idle' })} onConfirm={confirm} phase={phase} />
    </div>
  );
}
