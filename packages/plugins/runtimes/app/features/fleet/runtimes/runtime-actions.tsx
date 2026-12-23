/**
 * Rename and Remove for one runtime (docs/account-model.md "Renaming a runtime"): the two buttons a
 * runtime's row and page carry, and the dialog each opens.
 *
 * Rename is one reviewed change. Nothing restarts: the daemon moves the runtime's id to the new name,
 * re-points every session on it, and keeps the old name starting it.
 *
 * Remove shows its impact FIRST, from the daemon's dry run: the ferrets still running on the runtime,
 * by name. They keep running, but restarting one later needs another runtime, so the dialog offers to
 * move them before removing — each restarted on the chosen runtime with its conversation, resumed on
 * the same CLI or converted across. The machine's default runtime is refused until another is picked,
 * and the picker is right there.
 *
 * Both are `fleet.configure` acts (docs/grants.md): a browser that may not make them sees the buttons
 * disabled with the reason, and the daemon refuses an apply it may not make whatever the screen says.
 */

import { Loading } from '@ferretry/app/ui';
import {
  type AccountChange,
  type AccountChangeView,
  type MachineView,
  type RunningSession,
  type RuntimeAccounts,
  type RuntimeView,
  runtimeDisplayName,
} from '../../../../contract/index.ts';
import { MoreHorizontal, Pencil, Star, Trash2 } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

import { Button, ContextMenu, type MenuAnchor, SelectBox, useDialogFocus } from '../../../ui.ts';
import { machineSettings } from '../machine/machine-settings.ts';
import { type AccountChanges, ChangeApplyPanel } from '../shell/apply-change-panel.tsx';
import { changeRefusalSentence } from '../shell/apply-change.ts';
import type { MoveFerret } from '../../../lib/move-ferret.ts';
import {
  blocksAsDefault,
  defaultCandidates,
  moveConversation,
  movePlanSentence,
  moveTargets,
  RENAME_KEEPS_RUNNING,
  removeLabel,
  renameProblem,
  runningOnRuntime,
} from './runtime-actions-model.ts';
import { harnessName } from '../../../../contract/harness-words.ts';

// ── The buttons ──────────────────────────────────────────────────────────────────────────────────

export interface RuntimeActionButtonsProps {
  readonly runtime: RuntimeView;
  /** Why this browser may not change runtimes here, or `null` when it may. */
  readonly refusal: string | null;
  readonly onRename: () => void;
  readonly onRemove: () => void;
  /** Present only on an agent runtime that is not the default yet. */
  readonly onMakeDefault?: () => void;
}

/**
 * Rename and Remove in the destructive style, always on ONE line: icons alone below `sm`, named
 * by `aria-label`, so a row never grows taller for its actions. Disabled, with the reason, when the caller may not.
 */
export function RuntimeActionButtons({
  runtime,
  refusal,
  onRename,
  onRemove,
}: Omit<RuntimeActionButtonsProps, 'onMakeDefault'>) {
  const reason = refusal ?? undefined;
  return (
    <span className="flex gap-2" data-runtime-actions={runtime.name}>
      <Button
        type="button"
        size="sm"
        disabled={refusal !== null}
        title={reason}
        aria-label={`Rename ${runtime.name}`}
        data-runtime-rename={runtime.name}
        onClick={onRename}
      >
        <Pencil size={14} aria-hidden="true" />
        <span className="fy-wide-inline">Rename</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="danger"
        disabled={refusal !== null}
        title={reason}
        aria-label={`Remove ${runtime.name}`}
        data-runtime-remove={runtime.name}
        onClick={onRemove}
      >
        <Trash2 size={14} aria-hidden="true" />
        <span className="fy-wide-inline">Remove</span>
      </Button>
    </span>
  );
}

/** The shared menu's min-width: its right edge lines up with the ⋯ button's. */
const MENU_MIN_WIDTH = 196;

/**
 * The same three acts behind one ⋯ button, for a list row that keeps to two lines: a menu button with the
 * shared menu's keyboard and screen-reader behaviour (arrows, Escape, focus back on the button). Remove only
 * opens its confirm dialog, so choosing it here asks nothing yet. Disabled, with the reason, when the caller may not.
 */
export function RuntimeActionsMenu({ runtime, refusal, onRename, onRemove, onMakeDefault }: RuntimeActionButtonsProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor({ x: (rect?.right ?? MENU_MIN_WIDTH) - MENU_MIN_WIDTH, y: (rect?.bottom ?? 0) + 4 });
  };
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={refusal !== null}
        title={refusal ?? undefined}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label={`Actions for ${runtime.name}`}
        data-runtime-actions={runtime.name}
        onClick={openMenu}
        className="relative z-10 -my-3 inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-control border-0 bg-transparent px-1 text-meta text-muted hover:text-fg disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span>More</span>
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      <ContextMenu
        open={anchor !== null}
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel={`Actions for ${runtime.name}`}
        triggerRef={triggerRef}
        onClose={() => setAnchor(null)}
        items={[
          ...(onMakeDefault === undefined
            ? []
            : [
                {
                  key: 'make-default',
                  label: 'Make default',
                  icon: <Star size={16} aria-hidden="true" />,
                  onSelect: onMakeDefault,
                },
              ]),
          { key: 'rename', label: 'Rename', icon: <Pencil size={16} aria-hidden="true" />, onSelect: onRename },
          {
            key: 'remove',
            label: 'Remove',
            danger: true,
            separatorBefore: true,
            icon: <Trash2 size={16} aria-hidden="true" />,
            onSelect: onRemove,
          },
        ]}
      />
    </>
  );
}

/** "Move 2 ferrets to claude-agent and remove codex-default" says exactly what it does, so it wraps rather than clips. */
const WRAPPING_SUBMIT = '!h-auto min-h-control !whitespace-normal py-2 text-center';

// ── The dialog frame ─────────────────────────────────────────────────────────────────────────────

interface RuntimeDialogProps {
  readonly title: string;
  readonly name: string;
  /** While a change or a move is in flight the dialog stays: closing it would hide its outcome. */
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}

/** A sheet at the bottom on a phone, in thumb reach, and a centred dialog from `sm` up. */
function RuntimeDialog({ title, name, busy, onClose, children }: RuntimeDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const titleId = useId();
  const dismiss = useCallback(() => {
    if (!busy) onClose();
  }, [busy, onClose]);
  const { onKeyDown } = useDialogFocus(true, dialogRef, dismiss);
  return (
    <div
      className="fixed inset-0 z-[60] flex items-end bg-scrim p-2 sm:items-center sm:justify-center"
      role="presentation"
    >
      <button
        type="button"
        aria-label={name === 'rename' ? 'Close without renaming' : 'Close without removing'}
        disabled={busy}
        onClick={dismiss}
        className="absolute inset-0"
        data-runtime-dialog-scrim=""
      />
      <div
        ref={dialogRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="kt-panel relative flex max-h-[min(86dvh,640px)] w-full max-w-md flex-col gap-3 overflow-y-auto p-panel shadow-popover focus:outline-none"
        data-runtime-dialog={name}
      >
        <h2 id={titleId} className="m-0 break-words text-ui font-semibold text-fg">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

// ── Rename ───────────────────────────────────────────────────────────────────────────────────────

export interface RenameRuntimeDialogProps {
  readonly runtime: RuntimeView;
  readonly runtimes: readonly RuntimeView[];
  /** Who each login is: what tells two runtimes of one kind apart in the words a person reads. */
  readonly accounts: RuntimeAccounts;
  readonly machineName: string;
  readonly changes: AccountChanges;
  readonly onClose: () => void;
  /** The rename applied; the runtime is now called `name`. */
  readonly onRenamed: (name: string) => void;
}

export function RenameRuntimeDialog({
  runtime,
  runtimes,
  accounts,
  machineName,
  changes,
  onClose,
  onRenamed,
}: RenameRuntimeDialogProps) {
  const [name, setName] = useState(runtime.name);
  const inputId = useId();
  const hintId = useId();
  const problem = renameProblem(name, runtime, runtimes, machineName);
  const unchanged = name === runtime.name;

  const rename = async (): Promise<void> => {
    const result = await changes.apply({ kind: 'runtime.rename', name: runtime.name, to: name });
    if (result.kind !== 'applied') return;
    onRenamed(name);
  };

  return (
    <RuntimeDialog
      title={`Rename ${runtimeDisplayName(runtime, runtimes, accounts)}`}
      name="rename"
      busy={changes.busy}
      onClose={onClose}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="text-cell font-semibold text-fg">
          New name
        </label>
        <input
          id={inputId}
          className="kt-input font-mono"
          autoComplete="off"
          spellCheck={false}
          value={name}
          aria-invalid={problem !== null && !unchanged}
          aria-describedby={hintId}
          data-runtime-rename-input=""
          onChange={event => {
            setName(event.target.value.trim());
            changes.clear();
          }}
        />
        <span id={hintId} className="text-meta leading-base" aria-live="polite">
          {problem === null || unchanged ? (
            <span className="text-muted">Letters, digits and dashes. You type this to launch it.</span>
          ) : (
            <span className="text-err" data-runtime-rename-problem="">
              {problem.message}{' '}
              {problem.suggestion === undefined ? null : (
                <button
                  type="button"
                  className="font-semibold text-accent underline"
                  data-runtime-rename-suggestion=""
                  onClick={() => setName(problem.suggestion ?? name)}
                >
                  Use {problem.suggestion}
                </button>
              )}
            </span>
          )}
        </span>
      </div>
      <ul
        className="m-0 flex list-disc flex-col gap-1 pl-5 text-cell leading-base text-muted"
        data-runtime-rename-notes=""
      >
        <li className="font-semibold text-fg">{RENAME_KEEPS_RUNNING}</li>
        <li>
          The old name keeps starting it, so <span className="font-mono">--agent {runtime.name}</span> still works.
        </li>
      </ul>
      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={changes.busy}
        refusal={changes.refusal}
        submitLabel={unchanged ? 'Rename' : `Rename to ${name}`}
        busyLabel="Renaming…"
        disabled={problem !== null}
        onSubmit={() => void rename()}
      >
        <Button type="button" variant="ghost" disabled={changes.busy} onClick={onClose} data-runtime-dialog-cancel="">
          Cancel
        </Button>
      </ChangeApplyPanel>
    </RuntimeDialog>
  );
}

// ── Remove ───────────────────────────────────────────────────────────────────────────────────────

export interface RemoveRuntimeDialogProps {
  readonly runtime: RuntimeView;
  readonly runtimes: readonly RuntimeView[];
  /** Who each login is: what tells two runtimes of one kind apart in the words a person reads. */
  readonly accounts: RuntimeAccounts;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly changes: AccountChanges;
  /**
   * Moves one ferret onto another runtime, restarting it there with its conversation: Ferrets' declared move route
   * (R-0355), through `moveFerretWith`. Without it the dialog offers no move and a ferret simply keeps running until
   * it ends.
   */
  readonly moveFerret?: MoveFerret;
  readonly onClose: () => void;
  readonly onRemoved: () => void;
  /** The machine's settings changed here (a new default runtime): read the machine again. */
  readonly onMachineChanged: () => void;
}

/** A ferret that could not be moved, and why. */
interface MoveFailure {
  readonly session: RunningSession;
  readonly sentence: string;
}

type RemovePhase =
  | { readonly kind: 'reading' }
  | { readonly kind: 'refused'; readonly sentence: string }
  | { readonly kind: 'staged'; readonly staged: AccountChangeView };

export function RemoveRuntimeDialog({
  runtime,
  runtimes,
  accounts,
  machine,
  machineName,
  changes,
  moveFerret,
  onClose,
  onRemoved,
  onMachineChanged,
}: RemoveRuntimeDialogProps) {
  const [defaultMoved, setDefaultMoved] = useState(false);
  const shown = runtimeDisplayName(runtime, runtimes, accounts);
  const blocked = blocksAsDefault(runtime, machine) && !defaultMoved;
  const [phase, setPhase] = useState<RemovePhase>({ kind: 'reading' });
  const [target, setTarget] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [failures, setFailures] = useState<readonly MoveFailure[]>([]);
  // The change state's functions are made afresh on every render; the dry run reads them through a ref
  // so it runs once per runtime rather than once per render.
  const latest = useRef(changes);
  latest.current = changes;
  const tried = useRef(false);
  const change: AccountChange = { kind: 'runtime.remove', name: runtime.name };

  // The dry run: what removing it would do, and who is running on it — read before anything is asked.
  useEffect(() => {
    if (blocked) return;
    let live = true;
    latest.current.clear();
    void latest.current.stage({ kind: 'runtime.remove', name: runtime.name }).then(result => {
      if (!live) return;
      setPhase(result.kind === 'staged' ? result : { kind: 'refused', sentence: result.sentence });
    });
    return () => {
      live = false;
    };
  }, [blocked, runtime.name]);

  const running = phase.kind === 'staged' ? runningOnRuntime(phase.staged) : [];
  const targets = moveTargets(runtime, runtimes);
  const chosen = targets.find(candidate => candidate.name === target) ?? null;
  const chosenWords = chosen === null ? null : runtimeDisplayName(chosen, runtimes, accounts);
  const busy = changes.busy || moving;

  /** Move every ferret on it to `destination`, one at a time. Answers the ones that did not move. */
  const moveAll = async (destination: RuntimeView): Promise<readonly MoveFailure[]> => {
    const missed: MoveFailure[] = [];
    for (const session of running) {
      try {
        await moveFerret?.(session.id, destination.name, moveConversation(session, destination));
      } catch (error) {
        missed.push({ session, sentence: changeRefusalSentence(error) });
      }
    }
    return missed;
  };

  const remove = async (): Promise<void> => {
    if (phase.kind !== 'staged') return;
    if (chosen !== null && running.length > 0) {
      setMoving(true);
      const missed = await moveAll(chosen).finally(() => setMoving(false));
      setFailures(missed);
      if (missed.length > 0) {
        // Nothing is removed while a ferret it was asked to move is still on it: the person decides again.
        setTarget(null);
        return;
      }
      // The moves took a while, so the removal is staged afresh rather than applying a preview that may
      // have expired; nothing runs on it any more.
      const result = await changes.apply(change);
      if (result.kind === 'applied') onRemoved();
      return;
    }
    // A preview that was already tried and did not finish is spent (a rolled-back apply keeps it consumed), so a
    // retry stages the removal afresh instead of re-sending that proposal.
    if (tried.current) {
      const retried = await changes.apply(change);
      if (retried.kind === 'applied') onRemoved();
      return;
    }
    tried.current = true;
    const result = await changes.applyStaged(phase.staged);
    if (result.kind === 'applied') onRemoved();
  };

  return (
    <RuntimeDialog title={`Remove ${shown}?`} name="remove" busy={busy} onClose={onClose}>
      {blocked ? (
        <DefaultPicker
          runtime={runtime}
          runtimes={runtimes}
          accounts={accounts}
          machine={machine}
          machineName={machineName}
          changes={changes}
          onClose={onClose}
          onPicked={() => {
            setDefaultMoved(true);
            onMachineChanged();
          }}
        />
      ) : phase.kind === 'reading' ? (
        <Loading compact kind="page" label={`Checking what runs on ${shown}…`} />
      ) : phase.kind === 'refused' ? (
        <>
          <p role="alert" className="m-0 text-cell leading-base text-err" data-runtime-remove-refused="">
            {phase.sentence}
          </p>
          <span>
            <Button type="button" variant="ghost" onClick={onClose} data-runtime-dialog-cancel="">
              Close
            </Button>
          </span>
        </>
      ) : (
        <>
          <ul
            className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-fg"
            data-runtime-remove-impact=""
          >
            {phase.staged.consequences.map(sentence => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
          {running.length === 0 ? null : (
            <RunningFerrets
              running={running}
              targets={moveFerret === undefined ? [] : targets}
              runtimes={runtimes}
              accounts={accounts}
              target={target}
              disabled={busy}
              onTarget={value => {
                setTarget(value);
                setFailures([]);
              }}
            />
          )}
          {failures.length === 0 ? null : (
            <div
              role="alert"
              className="flex flex-col gap-1 text-cell leading-base text-err"
              data-runtime-move-failed=""
            >
              <p className="m-0 font-semibold">
                {failures.length === 1 ? 'One ferret' : `${String(failures.length)} ferrets`} could not be moved, so{' '}
                {shown} was not removed.
              </p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {failures.map(failure => (
                  <li key={failure.session.id}>
                    <span className="font-semibold">{failure.session.name}</span>: {failure.sentence}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {moving ? (
            <p role="status" className="m-0 text-cell text-muted" data-runtime-moving="">
              Moving {running.length === 1 ? 'the ferret' : `${String(running.length)} ferrets`} to {chosenWords}…
            </p>
          ) : null}
          <ChangeApplyPanel
            machineName={machineName}
            authority={changes.authority}
            busy={busy}
            refusal={changes.refusal}
            submitLabel={removeLabel(shown, running.length, chosenWords)}
            busyLabel={moving ? 'Moving…' : 'Removing…'}
            variant="danger"
            submitClassName={WRAPPING_SUBMIT}
            onSubmit={() => void remove()}
          >
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose} data-runtime-dialog-cancel="">
              Cancel
            </Button>
          </ChangeApplyPanel>
        </>
      )}
    </RuntimeDialog>
  );
}

function RunningFerrets({
  running,
  targets,
  runtimes,
  accounts,
  target,
  disabled,
  onTarget,
}: {
  readonly running: readonly RunningSession[];
  readonly targets: readonly RuntimeView[];
  /** The machine's runtimes and who each login is: they name a target in the words a person reads. */
  readonly runtimes: readonly RuntimeView[];
  readonly accounts: RuntimeAccounts;
  readonly target: string | null;
  readonly disabled: boolean;
  readonly onTarget: (target: string | null) => void;
}) {
  const selectId = useId();
  const targetRuntime = targets.find(candidate => candidate.name === target);
  const targetWords =
    target === null
      ? null
      : targetRuntime === undefined
        ? target
        : runtimeDisplayName(targetRuntime, runtimes, accounts);
  return (
    <div className="flex flex-col gap-2">
      <ul
        aria-label="Ferrets running on it"
        className="m-0 flex max-h-[30dvh] list-none flex-col divide-y divide-border-soft overflow-y-auto rounded-panel border border-border-soft p-0"
        data-runtime-running=""
      >
        {running.map(session => (
          <li key={session.id} className="flex min-h-[44px] min-w-0 items-center gap-2 px-3 py-2 text-cell">
            <span className="min-w-0 flex-1 truncate font-semibold text-fg">{session.name}</span>
            <span className="shrink-0 text-meta text-muted">{harnessName(session.harness)}</span>
          </li>
        ))}
      </ul>
      {targets.length === 0 ? null : (
        <div className="flex flex-col gap-1">
          <label htmlFor={selectId} className="text-cell font-semibold text-fg">
            Move them to…
          </label>
          <span className="contents" data-runtime-move-target="">
            <SelectBox
              id={selectId}
              label="Move them to…"
              value={target ?? ''}
              disabled={disabled}
              onChange={next => onTarget(next === '' ? null : next)}
              options={[
                { value: '', label: 'Leave them running here' },
                ...targets.map(candidate => ({
                  value: candidate.name,
                  label: runtimeDisplayName(candidate, runtimes, accounts),
                })),
              ]}
            />
          </span>
        </div>
      )}
      <p className="m-0 text-meta leading-base text-muted" data-runtime-move-plan="">
        {movePlanSentence(running.length, targetWords)}
      </p>
    </div>
  );
}

function DefaultPicker({
  runtime,
  runtimes,
  accounts,
  machine,
  machineName,
  changes,
  onClose,
  onPicked,
}: {
  readonly runtime: RuntimeView;
  readonly runtimes: readonly RuntimeView[];
  readonly accounts: RuntimeAccounts;
  readonly machine: MachineView | null;
  readonly machineName: string;
  readonly changes: AccountChanges;
  readonly onClose: () => void;
  readonly onPicked: () => void;
}) {
  const candidates = defaultCandidates(runtime, runtimes);
  const [picked, setPicked] = useState(candidates[0]?.name ?? '');
  const pickedRuntime = candidates.find(candidate => candidate.name === picked);
  const pickedWords = pickedRuntime === undefined ? picked : runtimeDisplayName(pickedRuntime, runtimes, accounts);
  const selectId = useId();
  const pick = async (): Promise<void> => {
    if (machine === null || picked === '') return;
    const result = await changes.apply(machineSettings(machine, { defaultRuntime: picked }));
    if (result.kind === 'applied') onPicked();
  };
  return (
    <>
      <p className="m-0 text-cell leading-base text-fg" data-runtime-remove-default="">
        {runtimeDisplayName(runtime, runtimes, accounts)} is {machineName}’s default runtime for new agents. Pick
        another default first.
      </p>
      {candidates.length === 0 ? (
        <>
          <p className="m-0 text-cell leading-base text-muted" data-runtime-remove-no-default="">
            There is no other agent runtime to make the default. Add one first.
          </p>
          <span>
            <Button type="button" variant="ghost" onClick={onClose} data-runtime-dialog-cancel="">
              Close
            </Button>
          </span>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="text-cell font-semibold text-fg">
              New default runtime
            </label>
            <span className="contents" data-runtime-default-picker="">
              <SelectBox
                id={selectId}
                label="New default runtime"
                value={picked}
                onChange={next => {
                  setPicked(next);
                  changes.clear();
                }}
                options={candidates.map(candidate => ({
                  value: candidate.name,
                  label: runtimeDisplayName(candidate, runtimes, accounts),
                }))}
              />
            </span>
          </div>
          <ChangeApplyPanel
            machineName={machineName}
            authority={changes.authority}
            busy={changes.busy}
            refusal={changes.refusal}
            submitLabel={`Make ${pickedWords} the default`}
            disabled={machine === null}
            onSubmit={() => void pick()}
          >
            <Button
              type="button"
              variant="ghost"
              disabled={changes.busy}
              onClick={onClose}
              data-runtime-dialog-cancel=""
            >
              Cancel
            </Button>
          </ChangeApplyPanel>
        </>
      )}
    </>
  );
}
