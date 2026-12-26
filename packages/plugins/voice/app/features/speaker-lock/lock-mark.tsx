/**
 * THE SPEAKER LOCK'S MARK (owner 2026-12-21: "should just not take up vertical space"): one small icon in the composer's row
 * beside the call's buttons, with the sentence as its name and tooltip. The panel that reads the machine's snapshots says
 * the state here; the button row draws it. Nothing but the state and our own sentence is held.
 *
 * HOW STRICT (owner 2026-12-26): once locked, the mark carries the word of the level (Loose, Normal, Strict) beside the icon, on a phone
 * too; learning and asking are the icon alone. A press on any of them opens a small menu of the three, upward over the chat, with a
 * mark at the chosen one. It sets the same choice Settings does and moves nothing. Only its parent decides where it stands.
 */
import { Fingerprint, Lock, ShieldQuestion } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SpeakerLevel } from '../../../contract/index.ts';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { LEVEL_COUNTS_FROM, LOCK_LEVELS, lockLevelLabel } from './lock-level.ts';
import './speaker-lock.css';

export interface LockMarkState {
  readonly kind: 'learning' | 'locked' | 'asking';
  readonly sentence: string;
}

const marks = new Map<string, LockMarkState>();
const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Says (or with `null` takes away) this ferret's mark. */
export function setLockMark(ferretId: string, mark: LockMarkState | null): void {
  const before = marks.get(ferretId);
  if (mark === null ? before === undefined : before?.kind === mark.kind && before.sentence === mark.sentence) return;
  if (mark === null) marks.delete(ferretId);
  else marks.set(ferretId, mark);
  for (const listener of [...listeners]) listener();
}

export function useLockMark(ferretId: string): LockMarkState | undefined {
  const read = (): LockMarkState | undefined => marks.get(ferretId);
  return useSyncExternalStore(subscribe, read, read);
}

const ICONS = { learning: Fingerprint, locked: Lock, asking: ShieldQuestion } as const;

/** The three levels as a menu: a press on the mark opens it upward; Escape, a press elsewhere or a choice closes it. */
function LevelMenu({
  level,
  onPick,
  onClose,
}: {
  readonly level: SpeakerLevel;
  readonly onPick: (level: SpeakerLevel) => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // On a narrow screen the menu opens from where the lock stands; it slides along to stay whole inside the window.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (menu === null) return;
    const box = menu.getBoundingClientRect();
    const room = 8;
    const shift =
      box.right > window.innerWidth - room
        ? window.innerWidth - room - box.right
        : box.left < room
          ? room - box.left
          : 0;
    if (shift !== 0) menu.style.transform = `translateX(${shift}px)`;
  }, []);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (event: PointerEvent): void => {
      if (!(event.target instanceof Node) || ref.current?.parentElement?.contains(event.target) !== true) onClose();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [onClose]);
  const move = (event: KeyboardEvent): void => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowUp') items[(at + items.length - 1) % items.length]?.focus();
    else if (event.key === 'ArrowDown') items[(at + 1) % items.length]?.focus();
    else return;
    event.preventDefault();
  };
  return (
    <div className="fy-speaker-menu" data-speaker-menu="" ref={ref}>
      <p className="fy-speaker-menu__title">How strict</p>
      <div aria-label="How strict" className="fy-speaker-menu__list" onKeyDown={move} role="menu">
        {LOCK_LEVELS.map(choice => (
          <button
            aria-checked={choice.level === level}
            className="fy-speaker-menu__item"
            data-lock-level={choice.level}
            key={choice.level}
            onClick={() => onPick(choice.level)}
            role="menuitemradio"
            tabIndex={choice.level === level ? 0 : -1}
            type="button"
          >
            <span className="fy-speaker-menu__label">{choice.label}</span>
            <span className="fy-speaker-menu__line">{choice.line}</span>
          </button>
        ))}
      </div>
      <p className="fy-speaker-menu__note">{LEVEL_COUNTS_FROM}</p>
    </div>
  );
}

export function LockMark({ ferretId }: { readonly ferretId: string }) {
  const mark = useLockMark(ferretId);
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const [open, setOpen] = useState(false);
  const menuId = useId();
  if (mark === undefined) return null;
  const Icon = ICONS[mark.kind];
  const word = lockLevelLabel(settings.lockLevel);
  // Its name is the same for the eye on hover and for the screen reader; while it is still learning or asking it says what it always said.
  const name = mark.kind === 'locked' ? `Voice lock: ${word}` : mark.sentence;
  return (
    <span className="fy-speaker-mark" data-speaker-mark={mark.kind}>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={name}
        className="fy-speaker-mark__button"
        data-speaker-level={settings.lockLevel}
        onClick={() => setOpen(previous => !previous)}
        title={name}
        type="button"
      >
        <Icon aria-hidden="true" size={16} />
        {mark.kind === 'locked' ? <span className="fy-speaker-mark__word">{word}</span> : null}
      </button>
      <span className="sr-only" data-speaker-status="" role="status">
        {mark.sentence}
      </span>
      {/* The hover tooltip is the browser's own; this is the same sentence for the keyboard. */}
      <span aria-hidden="true" className="fy-speaker-mark__tip">
        {mark.sentence}
      </span>
      {open ? (
        <div id={menuId}>
          <LevelMenu
            level={settings.lockLevel}
            onClose={() => setOpen(false)}
            onPick={lockLevel => {
              update({ lockLevel });
              setOpen(false);
            }}
          />
        </div>
      ) : null}
    </span>
  );
}
