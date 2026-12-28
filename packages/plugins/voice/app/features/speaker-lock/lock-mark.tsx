/**
 * THE SPEAKER LOCK'S MARK (owner 2026-12-21: "should just not take up vertical space"): one small icon in the composer's row
 * beside the call's buttons, with the sentence as its name and tooltip. The panel that reads the machine's snapshots says
 * the state here; the button row draws it. Nothing but the state and our own sentence is held.
 *
 * HOW STRICT (owner 2026-12-26): once locked, the mark carries the word of the level (Loose, Normal, Strict) beside the icon, on a phone
 * too; learning and asking are the icon alone. A press on any of them opens the app's own menu of the three, upward over the chat (it
 * is drawn in the browser's top layer, so nothing the page draws can cover it), with a mark at the chosen one. It sets the same
 * choice Settings does and moves nothing. Only its parent decides where it stands.
 */
import { Fingerprint, Lock, ShieldQuestion } from 'lucide-react';
import { useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { useDeviceVoiceSettingsStore, useLiveVoiceSettings } from '../../hooks/use-live-voice-settings.ts';
import { ContextMenu, type ContextMenuItem, type MenuAnchor, useInputModality } from '../../shell-voice.ts';
import { LEVEL_COUNTS_NOW, LOCK_LEVELS, lockLevelLabel } from './lock-level.ts';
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

export function LockMark({ ferretId }: { readonly ferretId: string }) {
  const mark = useLockMark(ferretId);
  const { settings, update } = useLiveVoiceSettings(useDeviceVoiceSettingsStore());
  const modality = useInputModality();
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  if (mark === undefined) return null;
  const Icon = ICONS[mark.kind];
  const word = lockLevelLabel(settings.lockLevel);
  // Its name is the same for the eye on hover and for the screen reader; while it is still learning or asking it says what it always said.
  const name = mark.kind === 'locked' ? `Voice lock: ${word}` : mark.sentence;
  const items: ContextMenuItem[] = LOCK_LEVELS.map((choice, index) => ({
    key: choice.level,
    label: choice.label,
    hint: choice.line,
    checked: choice.level === settings.lockLevel,
    onSelect: () => update({ lockLevel: choice.level }),
    ...(index === 0 ? { heading: `How strict. ${LEVEL_COUNTS_NOW}` } : {}),
  }));
  // Opens from the top of the lock, so near the foot of the screen the menu flips up and stands over the chat, not over the lock.
  const open = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor({ x: rect?.left ?? 0, y: rect?.top ?? 0, end: rect?.right ?? 0 });
  };
  // The menu is drawn OUTSIDE the composer, in the page's body: inside the composer's row a finger pointer makes every button there (its
  // rows and its backdrop too) a 44 px square, and the words lie over each other.
  const menu = (
    <ContextMenu
      anchor={anchor ?? { x: 0, y: 0 }}
      ariaLabel="How strict"
      items={items}
      onClose={() => setAnchor(null)}
      open={anchor !== null}
      touch={modality.touchAffected}
      triggerRef={triggerRef}
    />
  );
  return (
    <span className="fy-speaker-mark" data-speaker-mark={mark.kind}>
      <button
        aria-expanded={anchor !== null}
        aria-haspopup="menu"
        aria-label={name}
        className="fy-speaker-mark__button"
        data-speaker-level={settings.lockLevel}
        onClick={open}
        ref={triggerRef}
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
      {typeof document === 'undefined' ? menu : createPortal(menu, document.body)}
    </span>
  );
}
