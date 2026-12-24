/**
 * "Could not read this machine's setup": the one quiet line the steps opener says when it could not find out what is left to set up
 * (an error, an answer of the wrong shape, or no answer in time). It claims nothing about the machine: it does not know whether it
 * is set up. It blocks nothing (a status line, not a dialog), offers Try again, and can be let go of (Dismiss ends a Try again that
 * is still reading). While a Try again is reading it says so ("Trying again…", the button `busy`, so the focus stays on it, pressed
 * once), and when the machine cannot be reached now (offline, locked) it says that, instead of doing nothing.
 *
 * The other notice (`waiting`): a Try again answered after the person had gone to another page and setup is not finished, so setup did
 * not open by itself over what they were doing; the line says so and offers "Open setup".
 *
 * The third (`unsaved`): the first setup went to the ferret while the machine had not said it saved these steps (not-saved.ts). It names
 * them and offers "Open setup".
 *
 * When the notice goes while the focus is inside it, the focus goes to the page's main area, never to the body.
 */
import { Button } from '@ferretry/app/ui';
import { type MouseEvent, type ReactNode, useCallback, useLayoutEffect, useRef } from 'react';
import './unread-notice.css';

/** Why a Try again could not even start: the machine is offline, or locked to this device. */
export type UnreadBlock = 'offline' | 'locked';

const BLOCKED_WORDS: Readonly<Record<UnreadBlock, string>> = {
  offline: 'is offline right now, so it cannot be read. Try again when it is back.',
  locked: 'is locked to this device right now, so it cannot be read. Unlock it, then try again.',
};

/** At most this many names are said; the rest is a number. */
const NAMED = 3;
const inWords = (names: readonly string[]): string =>
  names.length > NAMED ? `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more` : names.join(', ');

/** How long a notice that has just come must have been on screen before a pointer press on it counts (the notice of the next machine takes the place of the one just closed). */
const SETTLE_MS = 500;

/** The page's main area takes the focus a notice had when it goes (the shell marks it `.fy-main`); nothing else is moved. */
const focusMain = (): void => {
  const main = document.querySelector<HTMLElement>('.fy-main');
  if (main === null) return;
  if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
  main.focus({ preventScroll: true });
};

export function UnreadNotice({
  machine,
  kind = 'unread',
  unsaved = [],
  trying = false,
  blocked,
  onRetry,
  onOpen,
  onDismiss,
}: {
  readonly machine: string;
  /** `unread`: the setup could not be read. `waiting`: it was read, late, and is not finished. `unsaved`: it was left with steps not saved. */
  readonly kind?: 'unread' | 'waiting' | 'unsaved';
  /** `unsaved` only: the names of the steps. */
  readonly unsaved?: readonly string[];
  /** A Try again is reading now. */
  readonly trying?: boolean;
  /** The last Try again found the machine unreachable. */
  readonly blocked?: UnreadBlock;
  readonly onRetry?: () => void;
  /** `waiting` and `unsaved`: open the machine's setup. */
  readonly onOpen?: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const root = useRef<HTMLDivElement | null>(null);
  // A notice of another machine comes in the place of the one just closed (the opener gives each its own key): a quick second tap meant for the first must not close it too.
  // Keyboard and screen-reader presses (detail 0) are never held.
  const shownAt = useRef(performance.now());
  const guarded = useCallback(
    (action: () => void | undefined) => (event: MouseEvent<HTMLButtonElement>) => {
      if (event.detail > 0 && performance.now() - shownAt.current < SETTLE_MS) return;
      action();
    },
    [],
  );
  useLayoutEffect(
    () => () => {
      const here = root.current;
      if (here?.contains(document.activeElement)) focusMain();
    },
    [],
  );
  return (
    <div className="fy-ob-unread" role="status" data-setup-unread={kind} ref={root}>
      <p className="fy-ob-unread__text">
        {kind === 'waiting' ? (
          <>
            Setup is not finished on <strong>{machine}</strong>.
          </>
        ) : kind === 'unsaved' ? (
          <>
            Setup steps not saved on <strong>{machine}</strong>: {inWords(unsaved)}.{' '}
            {unsaved.length === 1 ? 'It keeps its current setting.' : 'They keep their current settings.'}
          </>
        ) : trying ? (
          <span data-setup-unread-trying="">Trying again…</span>
        ) : (
          <>
            Could not read the setup of <strong>{machine}</strong>, so we do not know whether it needs setting up.
            {blocked === undefined ? null : (
              <span data-setup-unread-blocked={blocked}>
                {' '}
                <strong>{machine}</strong> {BLOCKED_WORDS[blocked]}
              </span>
            )}
          </>
        )}
      </p>
      <div className="fy-ob-unread__actions">
        {kind !== 'unread' ? (
          <Button size="sm" onClick={guarded(() => onOpen?.())} data-setup-unread-open="">
            Open setup
          </Button>
        ) : (
          <Button size="sm" busy={trying} onClick={guarded(() => onRetry?.())} data-setup-unread-retry="">
            {trying ? 'Trying again…' : 'Try again'}
          </Button>
        )}
        <Button size="sm" variant="quiet" onClick={guarded(onDismiss)} data-setup-unread-dismiss="">
          Dismiss
        </Button>
      </div>
    </div>
  );
}
