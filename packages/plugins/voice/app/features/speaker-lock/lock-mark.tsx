/**
 * THE SPEAKER LOCK'S MARK (owner 2026-12-21: "should just not take up vertical space"): one small icon in the composer's row
 * beside the call's buttons, with the sentence as its name and tooltip. The panel that reads the machine's snapshots says
 * the state here; the button row draws it. Nothing but the state and our own sentence is held.
 */
import { Fingerprint, Lock, ShieldQuestion } from 'lucide-react';
import { useSyncExternalStore } from 'react';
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
  if (mark === undefined) return null;
  const Icon = ICONS[mark.kind];
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a sighted keyboard user reaches the icon to read what it says
    <span className="fy-speaker-mark" data-speaker-mark={mark.kind} tabIndex={0} title={mark.sentence}>
      <Icon aria-hidden="true" size={16} />
      <span className="sr-only" data-speaker-status="" role="status">
        {mark.sentence}
      </span>
      {/* The hover tooltip is the browser's own; this is the same sentence for the keyboard. */}
      <span aria-hidden="true" className="fy-speaker-mark__tip">
        {mark.sentence}
      </span>
    </span>
  );
}
