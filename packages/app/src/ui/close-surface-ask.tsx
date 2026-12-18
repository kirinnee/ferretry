/**
 * CLOSING A TAB IN USE: the ONE ask every surface shares (owner ruling, 18 Dec 2026).
 *
 * Closing asks ONCE, and only when a ferret or a job is using the thing; a tab nobody is using closes at once. The ask is
 * the shared `Dialog` with two answers: **Keep it** (the default, so a stray Enter changes nothing) and **Close**.
 *
 * `useCloseSurfaceAsk()` hands a surface two things: `ask(request)`, which settles `true` to close and `false` to keep
 * (so it fits a close handler that may decline), and `element`, which the surface draws once. A surface calls `ask`
 * ONLY when the thing is in use — "in use" is the surface's own fact, never guessed here. Two more rules live here so no
 * surface repeats them:
 *   - the device setting (`ask-before-closing`, off) turns the ask into an immediate `true`;
 *   - a second close of the same tab while its ask is open joins that ask: one dialog, one answer, one close.
 */
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readAskBeforeClosing } from './ask-before-closing.ts';
import { Dialog } from './dialog.tsx';
import { Button } from './primitives.tsx';

export interface CloseAskRequest {
  /** Names the tab: asks about the same key share one dialog. */
  readonly key: string;
  /** The dialog's title: "Close terminal?". */
  readonly title: string;
  /** What is happening and what closing does: "Kit is using this terminal. Closing stops its command." */
  readonly message: string;
  /** The word on the second button, when "Close" is not the act: a job is "Stop"ped. Absent: "Close". */
  readonly confirmLabel?: string;
}

export interface CloseSurfaceAskProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly onKeep: () => void;
  readonly onClose: () => void;
}

/** The dialog alone: Keep it (default) and Close. Escape, the scrim and Keep it all keep. */
export function CloseSurfaceAsk({
  open,
  title,
  message,
  confirmLabel = 'Close',
  onKeep,
  onClose,
}: CloseSurfaceAskProps) {
  const keepRef = useRef<HTMLButtonElement | null>(null);
  // The Dialog rests focus on its own container; the safe answer is the one the keyboard lands on, so a stray Enter keeps.
  // A passive effect, so it runs after the Dialog's layout effect has taken (and remembered) the opener's focus.
  useEffect(() => {
    if (open) keepRef.current?.focus();
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onKeep}
      title={title}
      width="26rem"
      footer={
        <>
          <Button
            type="button"
            variant="primary"
            ref={keepRef}
            data-close-ask-keep=""
            className="min-h-[44px]"
            onClick={onKeep}
          >
            Keep it
          </Button>
          <Button
            type="button"
            variant="destructive"
            data-close-ask-close=""
            className="min-h-[44px]"
            onClick={onClose}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="m-0 text-ui text-fg" data-close-ask-words="">
        {message}
      </p>
    </Dialog>
  );
}

interface Waiting {
  readonly request: CloseAskRequest;
  readonly answer: Promise<boolean>;
  readonly settle: (close: boolean) => void;
}

export interface CloseSurfaceAskHandle {
  /** `true`: close it. `false`: keep it. Immediate `true` when the device setting is off. */
  readonly ask: (request: CloseAskRequest) => Promise<boolean>;
  /** The dialog; the surface draws it once, anywhere in its tree. */
  readonly element: ReactNode;
}

export function useCloseSurfaceAsk(): CloseSurfaceAskHandle {
  const waiting = useRef(new Map<string, Waiting>());
  const [shown, setShown] = useState<Waiting | null>(null);
  // The dialog on screen, read by `answer` without making a state updater do the work (an updater must stay pure).
  const shownRef = useRef<Waiting | null>(null);
  shownRef.current = shown;
  const ask = useCallback((request: CloseAskRequest): Promise<boolean> => {
    // Read at the moment of the close, not at render: the setting may have changed in another tab since.
    if (readAskBeforeClosing() === 'off') return Promise.resolve(true);
    const joined = waiting.current.get(request.key);
    if (joined !== undefined) return joined.answer;
    let settle: (close: boolean) => void = () => {};
    const answer = new Promise<boolean>(resolve => {
      settle = resolve;
    });
    const entry: Waiting = { request, answer, settle };
    waiting.current.set(request.key, entry);
    if (shownRef.current === null) {
      shownRef.current = entry;
      setShown(entry);
    }
    return answer;
  }, []);
  const answer = useCallback((close: boolean): void => {
    const current = shownRef.current;
    if (current === null) return;
    waiting.current.delete(current.request.key);
    current.settle(close);
    // The next tab still waiting (two different tabs asked back to back) is shown after this one.
    const next = waiting.current.values().next().value ?? null;
    shownRef.current = next;
    setShown(next);
  }, []);
  const element = useMemo(
    () => (
      <CloseSurfaceAsk
        message={shown?.request.message ?? ''}
        {...(shown?.request.confirmLabel === undefined ? {} : { confirmLabel: shown.request.confirmLabel })}
        onClose={() => answer(true)}
        onKeep={() => answer(false)}
        open={shown !== null}
        title={shown?.request.title ?? ''}
      />
    ),
    [answer, shown],
  );
  return useMemo(() => ({ ask, element }), [ask, element]);
}
