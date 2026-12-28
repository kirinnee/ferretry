/**
 * THE UNSAVED-CHANGES GUARD: leaving a settings page with something typed that no Save bar has saved asks first.
 *
 * Done ONCE, in the shared kit, so every settings form (Security, Warden, Budgets, and the next page) is covered without a line of its own:
 *   - `SettingSaveBar` reports its form's `dirty` here (`useReportUnsaved`), so a page never wires it;
 *   - the frame wraps the WHOLE shell in `UnsavedChangesGuard`, and every way out (the shell's `Link`, the page's back link and bottom tabs, the command bar) goes through `useAskBeforeLeaving`;
 *   - the browser's OWN Back and Forward (the phone's Back key, a swipe) are held by the router and ask here too (`router/step-gate.ts`);
 *   - leaving with a dirty form opens "Leave without saving?" (Stay / Leave); leaving a clean page never asks;
 *   - a reload or a closed tab gets the browser's own prompt (`beforeunload`), only while a form is dirty;
 *   - a form that has no Save bar (a draft behind a "Save …" button of its own) opts in with `<UnsavedHint dirty={…} />`: it says
 *     "Unsaved changes" beside that button and reports the same dirty state.
 * Outside a guard (a form drawn in a test, or in a dialog) every hook is a plain pass-through.
 */

import { createContext, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/primitives.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { type StepGate, useStepGate } from '../router/step-gate.ts';

interface UnsavedGuard {
  /** A form says whether it holds unsaved changes, and whether they are kept when the page is left. */
  readonly report: (id: string, dirty: boolean, keptElsewhere: boolean) => void;
  /** Runs `proceed` now when nothing is unsaved; otherwise asks first and runs it only on Discard. */
  readonly ask: (proceed: () => void) => void;
}

const GuardContext = createContext<UnsavedGuard | null>(null);

export function UnsavedChangesGuard({
  children,
  overlayOpen = false,
}: {
  readonly children: ReactNode;
  /** An overlay is drawn over the page: a step out of it goes back to that page, which is still mounted with its forms, so nothing is lost. */
  readonly overlayOpen?: boolean;
}) {
  const overlay = useRef(overlayOpen);
  overlay.current = overlayOpen;
  /** Each dirty form, and whether leaving keeps its words all the same. */
  const dirtyForms = useRef(new Map<string, boolean>());
  const [waiting, setWaiting] = useState<(() => void) | null>(null);
  const guard = useMemo<UnsavedGuard>(
    () => ({
      report: (id, dirty, keptElsewhere) => {
        if (dirty) dirtyForms.current.set(id, keptElsewhere);
        else dirtyForms.current.delete(id);
      },
      ask: proceed => {
        if (dirtyForms.current.size === 0) proceed();
        else setWaiting(() => proceed);
      },
    }),
    [],
  );
  // Back while the question is open means Stay: the person is asking for the page behind it, not for another question.
  const asking = useRef(false);
  asking.current = waiting !== null;
  const gate = useMemo<StepGate>(() => {
    const loses = (): boolean =>
      !overlay.current && [...dirtyForms.current.values()].some(keptElsewhere => !keptElsewhere);
    return {
      holds: loses,
      ask: proceed => {
        if (asking.current) setWaiting(null);
        else if (loses()) setWaiting(() => proceed);
        else proceed();
      },
    };
  }, []);
  useStepGate(gate);
  // A reload or a closed tab: the browser's own prompt, only while something is unsaved (read when it fires, so no state).
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent): void => {
      if (dirtyForms.current.size === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  const close = (): void => setWaiting(null);
  return (
    <GuardContext.Provider value={guard}>
      {children}
      <Dialog
        open={waiting !== null}
        onClose={close}
        title="Leave without saving?"
        width="28rem"
        // Over a form that is a dialog itself (z-[60], Add MCP server): behind it, the page would only look frozen.
        zIndexClass="z-[70]"
        footer={
          <>
            <Button type="button" variant="primary" data-unsaved-keep="" className="min-h-[44px]" onClick={close}>
              Stay
            </Button>
            <Button
              type="button"
              variant="danger"
              data-unsaved-discard=""
              className="min-h-[44px]"
              onClick={() => {
                const leave = waiting;
                close();
                leave?.();
              }}
            >
              Leave
            </Button>
          </>
        }
      >
        <p className="m-0 text-ui text-fg" data-unsaved-words="">
          What you changed on this page is not saved yet. If you leave now it is lost.
        </p>
      </Dialog>
    </GuardContext.Provider>
  );
}

/**
 * A form tells the guard whether it holds unsaved changes (`SettingSaveBar` does this itself). `keptElsewhere`: the words outlive the
 * page (the Files editor's drafts), so the browser's own Back loses nothing and is not asked about; the app's links ask as before.
 */
export function useReportUnsaved(dirty: boolean, keptElsewhere = false): void {
  const guard = useContext(GuardContext);
  const id = useId();
  useEffect(() => {
    guard?.report(id, dirty, keptElsewhere);
    return () => guard?.report(id, false, keptElsewhere);
  }, [guard, id, dirty, keptElsewhere]);
}

/**
 * The plain "Unsaved changes" words beside a Save button, drawn only while `dirty`, and the dirty report to the guard: ONE opt-in for a
 * form that holds a draft until its own Save (a form on `SettingSaveBar` already says and reports both).
 */
export function UnsavedHint({ dirty }: { readonly dirty: boolean }) {
  useReportUnsaved(dirty);
  return dirty ? (
    <span role="status" data-unsaved-hint="" className="self-center text-meta font-semibold leading-tight text-fg">
      Unsaved changes
    </span>
  ) : null;
}

/** `leave(proceed)`: run `proceed` (a navigation) now, or after "Discard" when a form on this page holds unsaved changes. */
export function useAskBeforeLeaving(): (proceed: () => void) => void {
  const guard = useContext(GuardContext);
  return guard === null ? proceed => proceed() : guard.ask;
}
