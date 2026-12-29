/**
 * Settings › Voice › Voice mode › "Remove speech from <machine>". It takes away ALL of the machine's speech, not only the model a line
 * above it may speak of, so the button says "speech" and the first press only asks. Focus lands on "Keep it": a slip on the keyboard is
 * one more Enter away from harmless.
 */
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export function RemoveSpeech({
  machine,
  size,
  busy,
  onRemove,
}: {
  readonly machine: string;
  /** What installing it again downloads, as the page writes sizes. */
  readonly size: string;
  readonly busy: boolean;
  readonly onRemove: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const keep = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (asked.current) first.current?.focus();
    asked.current = asking;
  }, [asking]);

  const label = `Remove speech from ${machine}`;
  if (!asking)
    return (
      <button
        type="button"
        ref={first}
        className="kt-btn"
        disabled={busy}
        onClick={() => setAsking(true)}
        data-voice-remove=""
      >
        <Trash2 size={14} aria-hidden="true" /> {label}
      </button>
    );
  return (
    <div
      role="alertdialog"
      aria-label={`${label}?`}
      className="flex basis-full flex-col gap-2"
      data-voice-remove-ask=""
    >
      <p className="fy-vs-note" data-tone="warn">
        {label}? It cannot turn what you say into words until you install it again ({size}).
      </p>
      <div className="fy-vs-field">
        <button
          type="button"
          className="kt-btn"
          data-variant="danger"
          disabled={busy}
          onClick={() => {
            setAsking(false);
            onRemove();
          }}
          data-voice-remove-yes=""
        >
          Remove speech
        </button>
        <button type="button" ref={keep} className="kt-btn" onClick={() => setAsking(false)} data-voice-remove-no="">
          Keep it
        </button>
      </div>
    </div>
  );
}
