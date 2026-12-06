/**
 * THE SMALL PIECES OF THE CONFIRM PAGE'S LAYOUT: the device-name line and the "line with a small Details link". Each is
 * presentation over what the screen passes in; what pressing a button DOES stays in `pairing-screen.tsx`.
 */
import { type ReactNode, useId, useState } from 'react';

import { PAIRING_DEVICE_NAME_MAX_LENGTH } from '../../../contract/index.ts';

/** The device name as typed; only a wrap is steered: the "·" stays with the suffix after it (same text, so nothing reads or copies differently). */
function DeviceNameText({ name }: { readonly name: string }) {
  const at = name.indexOf(' · ');
  if (at < 0) return <>{name}</>;
  return (
    <>
      {name.slice(0, at)} <span className="whitespace-nowrap">{name.slice(at + 1)}</span>
    </>
  );
}

export interface DeviceNameLineProps {
  readonly name: string;
  readonly renaming: boolean;
  readonly busy: boolean;
  readonly onName: (name: string) => void;
  readonly onRename: () => void;
}

/**
 * WHAT THE MACHINE WILL CALL THIS DEVICE, said before it is sent, and changeable. Every browser used to pair as
 * "Ferretry PWA", and a second one made every name at the machine ambiguous; the default is now this browser and system
 * plus a short suffix. A sentence with a quiet Rename rather than a field, because this screen is still one decision for
 * somebody who scanned a QR.
 */
export function DeviceNameLine({ name, renaming, busy, onName, onRename }: DeviceNameLineProps) {
  if (renaming) {
    return (
      <label className="flex min-w-0 flex-col gap-1 text-ui text-muted">
        Name this device
        <input
          type="text"
          className="kt-input min-h-[44px] min-w-0"
          data-pair-device-name=""
          value={name}
          maxLength={PAIRING_DEVICE_NAME_MAX_LENGTH}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          onChange={event => onName(event.target.value)}
        />
      </label>
    );
  }
  return (
    <p className="m-0 min-w-0 break-words text-ui leading-base text-muted" data-pair-device-label="">
      <span>
        This device will be called{' '}
        {/* A wrap never strands the "·" at the end of a line: the dot stays with what follows it. */}
        <span className="font-semibold text-fg">
          <DeviceNameText name={name} />
        </span>
        .
      </span>{' '}
      <button type="button" className="fy-inline-action" data-pair-device-rename="" onClick={onRename} disabled={busy}>
        Rename
      </button>
    </p>
  );
}

export interface LineWithDetailsProps {
  /** The one friendly line (a sentence, ending in its full stop). */
  readonly children: ReactNode;
  /** What sits behind the small "Details" link (a fingerprint, the path it travelled): read by anyone who asks, never in the way. */
  readonly details: ReactNode;
  /** The line's own `data-*` marker, for a harness that reads it. */
  readonly lineProps?: Readonly<Record<`data-${string}`, string>>;
  /** The details block's own `data-*` marker (it carries `hidden` until opened). */
  readonly detailsProps?: Readonly<Record<`data-${string}`, string>>;
  /**
   * For a sentence that is not plain text: the piece at its END (a full stop after a name) that must stay on one line with the link.
   * A plain-text sentence needs none: its own last word is used.
   */
  readonly tail?: string;
  readonly className?: string;
  readonly detailsClassName?: string;
}

/**
 * ONE LINE AND A SMALL LINK (C59 O8-1, O8-3). The line says the thing; "Details" is a quiet link on the end of the SAME line
 * (`.fy-inline-action`: its 44px touch target is an invisible layer over the text), so no row, card or disclosure triangle of
 * its own is drawn under the sentence. Opened, what it holds shows one small step below.
 */
export function LineWithDetails({
  children,
  details,
  lineProps,
  detailsProps,
  tail: tailOf,
  className = 'm-0 text-ui leading-base text-fg',
  detailsClassName = 'm-0 break-all text-meta text-muted',
}: LineWithDetailsProps) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  // A plain-text sentence gives its own last word; a sentence with markup in it names the piece that must stay with the link.
  const split = typeof children === 'string' ? children.lastIndexOf(' ') + 1 : 0;
  const head = typeof children === 'string' ? children.slice(0, split) : children;
  const tail = typeof children === 'string' ? children.slice(split) : (tailOf ?? '');
  return (
    <div className="min-w-0" data-pair-details={open ? 'open' : 'closed'}>
      <p className={className} {...lineProps}>
        {head}
        {/* The last word, a no-break space and the link are ONE unbreakable piece, so "Details" wraps WITH the sentence's last word
            and is never alone on a line under it (a button is an atomic inline: the space alone would not hold it). */}
        <span className="whitespace-nowrap">
          {tail}
          {' '}
          <button
            type="button"
            className="fy-inline-action"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => setOpen(value => !value)}
          >
            Details
          </button>
        </span>
      </p>
      <p id={panel} hidden={!open} className={`mt-1 ${detailsClassName}`} {...detailsProps}>
        {details}
      </p>
    </div>
  );
}
