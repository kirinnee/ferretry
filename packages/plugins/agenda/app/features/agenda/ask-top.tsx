/**
 * THE TWO SMALL TOOLS ON TOP OF AN OPEN ITEM, before the X: a clock (one press = Later, at the default time, sent at once) and "…"
 * (Skip, Later at…, What changed, Copy link, Not needed). Each is 44 px to touch. `AskLaterBar` is the line a Later leaves: when it comes back,
 * Change and Undo. The times are `lib/later-times.ts`, which the deck shares.
 */

import { Clock, Ellipsis } from 'lucide-react';
import { useRef, useState } from 'react';
import { backAt, LATER_CHOICES, ownTime } from '../../lib/later-times.ts';
import { Button, ContextMenu } from '../../shell.ts';

interface AskToolsProps {
  /** Puts the item off until `at`; absent where the machine cannot take a Later (a notice, an agenda round, a plugin's own card). */
  readonly onLater?: ((at: Date) => void) | undefined;
  /** When a press of the clock comes back. */
  readonly laterAt: (now: Date) => Date;
  /** What the clock says on hover, where it is more than "Later" (Answer quickly names the arrow key). */
  readonly laterTitle?: string | undefined;
  /** Absent for a notice: it asks nothing, and the X does what Skip would. */
  readonly onSkip?: (() => void) | undefined;
  /** "Later: my own time…": the page draws the field under its head. */
  readonly onOwnTime: () => void;
  /** "Ask about this": names the item in the message box, so what is typed is a question and never its answer. */
  readonly onAskAbout?: (() => void) | undefined;
  readonly onCopyLink: () => void;
  /** "What changed": only on an item that was rewritten. */
  readonly onChanges?: (() => void) | undefined;
  readonly onNotNeeded?: (() => void) | undefined;
  /** The answer is on its way: nothing else is pressed. */
  readonly disabled: boolean;
}

export function AskTools({
  onLater,
  laterAt,
  laterTitle = 'Later',
  onSkip,
  onOwnTime,
  onAskAbout,
  onCopyLink,
  onChanges,
  onNotNeeded,
  disabled,
}: AskToolsProps) {
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [at, setAt] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const items = [
    ...(onSkip === undefined ? [] : [{ key: 'skip', label: 'Skip', onSelect: onSkip }]),
    ...(onLater === undefined
      ? []
      : [
          ...LATER_CHOICES.map(choice => ({
            key: choice.key,
            label: `Later: ${choice.label}`,
            onSelect: () => onLater(choice.at(new Date())),
          })),
          { key: 'own', label: 'Later: my own time…', onSelect: onOwnTime },
        ]),
    ...(onAskAbout === undefined ? [] : [{ key: 'ask', label: 'Ask about this', onSelect: onAskAbout }]),
    ...(onChanges === undefined ? [] : [{ key: 'changes', label: 'What changed', onSelect: onChanges }]),
    { key: 'link', label: 'Copy link', onSelect: onCopyLink },
    ...(onNotNeeded === undefined
      ? []
      : [
          {
            key: 'not-needed',
            label: 'Not needed',
            separatorBefore: true,
            onSelect: onNotNeeded,
          },
        ]),
  ];
  return (
    <>
      {onLater === undefined ? null : (
        <Button
          aria-label="Later"
          className="fy-ask-head__tool"
          data-ask-later=""
          disabled={disabled}
          onClick={() => onLater(laterAt(new Date()))}
          title={laterTitle}
          type="button"
          variant="quiet"
        >
          <Clock aria-hidden="true" size={20} />
        </Button>
      )}
      <Button
        aria-expanded={at !== null}
        aria-haspopup="menu"
        aria-label="More"
        className="fy-ask-head__tool"
        data-ask-more=""
        onClick={() => {
          const box = trigger.current?.getBoundingClientRect();
          setAt(at === null ? { x: box?.left ?? 0, y: (box?.bottom ?? 0) + 4 } : null);
        }}
        ref={trigger}
        title="More"
        type="button"
        variant="quiet"
      >
        <Ellipsis aria-hidden="true" size={20} />
      </Button>
      <ContextMenu
        anchor={at ?? { x: 0, y: 0 }}
        ariaLabel="Skip, Later and more"
        items={items}
        onClose={() => setAt(null)}
        open={at !== null}
        triggerRef={trigger}
      />
    </>
  );
}

/** The device's own date and time, for a Later or a Change that is none of the three. */
export function OwnTime({
  onPick,
  onCancel,
}: {
  readonly onPick: (at: Date) => void;
  readonly onCancel?: (() => void) | undefined;
}) {
  const [field, setField] = useState('');
  const [wrong, setWrong] = useState(false);
  return (
    <div className="fy-ask-own" data-ask-own-time="">
      <label>
        <span>Back at</span>
        <input
          aria-label="Back at"
          onChange={event => {
            setField(event.target.value);
            setWrong(false);
          }}
          type="datetime-local"
          value={field}
        />
      </label>
      <Button
        onClick={() => {
          const time = ownTime(field, new Date());
          if (time === undefined) setWrong(true);
          else onPick(time);
        }}
        size="sm"
        type="button"
      >
        Set
      </Button>
      {onCancel === undefined ? null : (
        <Button onClick={onCancel} size="sm" type="button" variant="quiet">
          Cancel
        </Button>
      )}
      {wrong ? (
        <p className="fy-ask-page__error" role="alert">
          Pick a time that is still ahead.
        </p>
      ) : null}
    </div>
  );
}

/** What a Later says: when it comes back, and the two ways to change your mind. */
export function AskLaterBar({
  back,
  busy,
  onChange,
  onUndo,
}: {
  readonly back: Date;
  readonly busy: boolean;
  readonly onChange: (at: Date) => void;
  readonly onUndo: () => void;
}) {
  const [changing, setChanging] = useState(false);
  return (
    <div data-ask-later-bar="" role="status">
      <p className="fy-ask-page__line">
        {/* A time is said only once the machine has it. */}
        <span>{busy ? 'Sending…' : `Back at ${backAt(back, new Date())}`}</span>
        {' · '}
        <Button
          data-ask-change=""
          disabled={busy}
          onClick={() => setChanging(!changing)}
          size="sm"
          type="button"
          variant="quiet"
        >
          Change
        </Button>
        {' · '}
        <Button data-ask-undo="" disabled={busy} onClick={onUndo} size="sm" type="button" variant="quiet">
          Undo
        </Button>
      </p>
      {changing ? (
        <div className="fy-ask-own" data-ask-change-row="">
          {LATER_CHOICES.map(choice => (
            <Button
              disabled={busy}
              key={choice.key}
              onClick={() => {
                setChanging(false);
                onChange(choice.at(new Date()));
              }}
              size="sm"
              type="button"
              variant="secondary"
            >
              {choice.label}
            </Button>
          ))}
          <OwnTime
            onPick={time => {
              setChanging(false);
              onChange(time);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
