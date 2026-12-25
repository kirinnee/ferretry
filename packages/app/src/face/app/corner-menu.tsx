/**
 * THE CORNER BUTTON (piece 7, 1b, item 3): ours, 44 px, drawn by the app above the frame, the last stop for Tab (it stands at the end of the body). It opens
 * Normal look, Settings, Find, and what needs you with its number. No bar across the top (the owner's wish of Nov 18).
 *
 * While the person is somewhere else in the app (Settings, a place the face sent them to) the first row says "Back to <face>".
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { quotedTitle } from './look-notice.tsx';

export interface CornerMenuProps {
  readonly title: string;
  readonly away: boolean;
  /** Only the round "⋯" is drawn (the app's own page or one of its windows is the screen): its menu has Back and Normal look. */
  readonly compact: boolean;
  /** How many things wait on the person on the computer in front; `undefined` = not known yet (never "nothing"). */
  readonly needsYou: number | undefined;
  /** A ferret just asked something and has no line yet (its first minute): said in the first page's own words, never "nothing". */
  readonly asked: boolean;
  /** A narrow window (a phone): the button says "? need you" for the first minute; the whole sentence stands in the label and the menu. */
  readonly narrow: boolean;
  readonly onBack: () => void;
  readonly onNormal: () => void;
  /** Deletes everything this device keeps of the face. */
  readonly onRemove: () => void;
  readonly onSettings: (() => void) | undefined;
  readonly onFind: (() => void) | undefined;
  readonly onNeeds: (() => void) | undefined;
}

/** The first page's own words for a question that has no line yet. */
const JUST_ASKED_WORDS = 'A ferret just asked something';

function needsWords(count: number | undefined, asked = false): string {
  if (asked) return JUST_ASKED_WORDS;
  if (count === undefined) return 'Not known yet';
  if (count <= 0) return 'Nothing needs you';
  return count === 1 ? '1 needs you' : `${count} need you`;
}

/** The words on the corner: the number, or "?" while the answer of Asks is not here. */
const cornerWords = (count: number | undefined, asked: boolean): string =>
  asked ? JUST_ASKED_WORDS : count === undefined ? '? need you' : needsWords(count);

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
  // Not known is said as not known ("? need you"), never as nothing waiting: the page on security tells a person to trust this number.
  const waiting = props.asked || props.needsYou === undefined || props.needsYou > 0;
  // In the document body, above every cover of ours: the corner and **Normal look** take every press and key, always, whatever the face
  // does. Nothing in it approves anything.
  return createPortal(
    <div className="fy-face__corner" data-open={open ? '' : undefined}>
      {/* The way out is one press and says what it is. */}
      {props.compact ? null : (
        <button type="button" className="fy-face__normal" onClick={props.onNormal}>
          Normal look
        </button>
      )}
      {/* The others who need the person: a second, small thing; it opens that list. Nothing is drawn only while the answer is "nothing waits". */}
      {props.compact ? null : waiting && props.onNeeds !== undefined ? (
        <button type="button" className="fy-face__needs" onClick={props.onNeeds}>
          {cornerWords(props.needsYou, props.asked && !props.narrow)}
        </button>
      ) : waiting ? (
        <span className="fy-face__needs" role="status">
          {cornerWords(props.needsYou, props.asked && !props.narrow)}
        </span>
      ) : null}
      <button
        ref={button}
        type="button"
        className="fy-face__corner-button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`Look menu, ${needsWords(props.needsYou, props.asked)}`}
        onClick={() => setOpen(current => !current)}
      >
        <span aria-hidden="true">⋯</span>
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
          {waiting && props.onNeeds !== undefined ? (
            <button type="button" role="menuitem" onClick={choose(props.onNeeds)}>
              {props.asked ? JUST_ASKED_WORDS : `${needsWords(props.needsYou)} on this computer`}
            </button>
          ) : (
            <p role="none" className="fy-face__menu-line">
              {props.asked ? JUST_ASKED_WORDS : `${needsWords(props.needsYou)} on this computer`}
            </p>
          )}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}
