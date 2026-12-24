/**
 * THE CORNER BUTTON (piece 7, 1b, item 3): ours, 44 px, drawn by the app above the frame, the first stop for Tab. It opens
 * Normal look, Settings, Find, and what needs you with its number. No bar across the top (the owner's wish of Nov 18).
 *
 * While the person is somewhere else in the app (Settings, a place the face sent them to) the first row says "Back to <face>".
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { quotedTitle } from './look-notice.tsx';

export interface CornerMenuProps {
  readonly title: string;
  readonly away: boolean;
  readonly needsYou: number;
  readonly onBack: () => void;
  readonly onNormal: () => void;
  /** Deletes everything this device keeps of the face. */
  readonly onRemove: () => void;
  readonly onSettings: (() => void) | undefined;
  readonly onFind: (() => void) | undefined;
  readonly onNeeds: (() => void) | undefined;
}

function needsWords(count: number): string {
  if (count <= 0) return 'Nothing needs you';
  return count === 1 ? '1 needs you' : `${count} need you`;
}

export function CornerMenu(props: CornerMenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const id = useId();
  const close = useCallback((): void => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    };
    const onPointer = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (target !== null && !menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointer, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointer, true);
    };
  }, [open, close]);
  const choose = (run: (() => void) | undefined) => () => {
    setOpen(false);
    run?.();
  };
  return (
    <div className="fy-face__corner" data-open={open ? '' : undefined}>
      <button
        ref={button}
        type="button"
        className="fy-face__corner-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={props.needsYou > 0 ? `Look menu, ${needsWords(props.needsYou)}` : 'Look menu'}
        onClick={() => setOpen(current => !current)}
      >
        <span aria-hidden="true">{props.needsYou > 99 ? '99+' : props.needsYou > 0 ? props.needsYou : '⋯'}</span>
      </button>
      {open ? (
        <div ref={menu} id={id} className="fy-face__menu" role="menu" aria-label="Look">
          <p role="none" className="fy-face__menu-line">
            {`Look: ${quotedTitle(props.title)}`}
          </p>
          {props.away ? (
            <button type="button" role="menuitem" onClick={choose(props.onBack)}>
              {`Back to ${quotedTitle(props.title)}`}
            </button>
          ) : null}
          <button type="button" role="menuitem" onClick={choose(props.onNormal)}>
            Normal look
          </button>
          <button type="button" role="menuitem" onClick={choose(props.onRemove)}>
            Remove this look
          </button>
          {props.onSettings === undefined ? null : (
            <button type="button" role="menuitem" onClick={choose(props.onSettings)}>
              Settings
            </button>
          )}
          {props.onFind === undefined ? null : (
            <button type="button" role="menuitem" onClick={choose(props.onFind)}>
              Find
            </button>
          )}
          {props.needsYou > 0 && props.onNeeds !== undefined ? (
            <button type="button" role="menuitem" onClick={choose(props.onNeeds)}>
              {needsWords(props.needsYou)}
            </button>
          ) : (
            <p role="none" className="fy-face__menu-line">
              {needsWords(props.needsYou)}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
