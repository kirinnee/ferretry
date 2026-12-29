/**
 * The Remove button of a voice part on Settings › Voice. Hundreds of megabytes go with it, so the first press only asks, and the button
 * says WHAT goes: a bare "Remove from <machine>" under a line about one small model read as if it removed that model. Focus lands on
 * "Keep it": a slip on the keyboard is one more Enter away from harmless.
 */
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

export function AskBeforeRemove({
  part,
  what,
  machine,
  loss,
  busy,
  onRemove,
}: {
  readonly part: 'speech' | 'reply';
  /** The part as a person calls it: "speech", "the reply voice". */
  readonly what: string;
  readonly machine: string;
  /** What is different until it is installed again, one sentence with its size. */
  readonly loss: string;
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

  const label = `Remove ${what} from ${machine}`;
  if (!asking)
    return (
      <button
        type="button"
        ref={first}
        className="kt-btn"
        disabled={busy}
        onClick={() => setAsking(true)}
        data-voice-remove={part}
      >
        <Trash2 size={14} aria-hidden="true" /> {label}
      </button>
    );
  return (
    <div
      role="alertdialog"
      aria-label={`${label}?`}
      className="flex basis-full flex-col gap-2"
      data-voice-remove-ask={part}
    >
      <p className="fy-vs-note" data-tone="warn">
        {label}? {loss}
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
          data-voice-remove-yes={part}
        >
          Remove {what}
        </button>
        <button
          type="button"
          ref={keep}
          className="kt-btn"
          onClick={() => setAsking(false)}
          data-voice-remove-no={part}
        >
          Keep it
        </button>
      </div>
    </div>
  );
}
