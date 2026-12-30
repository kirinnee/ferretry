/**
 * THE WAY OUT OF A CARRIER THIS DEVICE CANNOT REACH A MACHINE OVER.
 *
 * A device that chose one carrier ("Tunnel only", "WebRTC only", "Relay only") and gets no answer over it has nowhere to
 * go: every screen of the machine is replaced by "this device cannot reach this daemon", and the preference that caused
 * it lives on a screen of the very machine it hides. The preference is this browser's own, so clearing it needs no
 * machine. This view is mounted once at the frame root (a device view), whatever screen is open, and says so for each
 * machine in an outage on a way its person narrowed to: one button ("Back to Relay", "Use the default"), which changes
 * the choice and sends nothing to the machine.
 *
 * WHAT IS TRUE is decided once, by the {@link WayShutBook} the shell's own lines read too: over a narrowed way no answer
 * does not say the machine is off, so the line says what this device can say and that the machine may be on. While a line
 * of the shell says the same for the same machine this one stands down, so the press is never offered twice; after the
 * press it shows "Trying…" and then nothing when that way gets no answer either.
 */

import type { DaemonList, PairedDaemon, WayShut } from '@ferretry/app';
import { wayShutWords } from '@ferretry/app';
import { createElement, useSyncExternalStore } from 'react';
import type { CarrierPreferenceStore } from '../../lib/carrier-preference.ts';
import { Button } from '../../shell/primitives.tsx';
import type { WayShutBook } from './way-shut-book.ts';

/** What the escape reads: this device's choices (only to know when any exist), and the one fact of each machine's way. */
export interface CarrierEscapePorts {
  readonly preferences: Pick<CarrierPreferenceStore, 'snapshot' | 'subscribe'>;
  readonly wayShut: Pick<WayShutBook, 'of' | 'subscribe' | 'claimed' | 'subscribeClaims'>;
}

function EscapeFor({ daemon, ports }: { readonly daemon: PairedDaemon; readonly ports: CarrierEscapePorts }) {
  const way: WayShut | undefined = useSyncExternalStore(
    listener => ports.wayShut.subscribe(daemon.daemon, listener),
    () => ports.wayShut.of(daemon.daemon),
    () => undefined,
  );
  const claimed = useSyncExternalStore(
    listener => ports.wayShut.subscribeClaims(listener),
    () => ports.wayShut.claimed(daemon.daemon),
    () => false,
  );
  if (way === undefined || claimed) return null;
  return (
    <div
      role="status"
      data-carrier-escape={daemon.daemon}
      className="fy-shell-line m-0 flex min-w-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-fg"
    >
      <span className="min-w-0">{wayShutWords(daemon.machine, way)}</span>
      {way.act === undefined ? null : (
        <Button
          type="button"
          variant="primary"
          className="min-h-[44px]"
          data-carrier-escape-action=""
          onClick={way.act.run}
        >
          {way.act.label}
        </Button>
      )}
    </div>
  );
}

/** One line per machine that is stuck, and nothing at all when none is. */
function CarrierEscapeLines({
  daemons,
  ports,
}: {
  readonly daemons: readonly PairedDaemon[];
  readonly ports: CarrierEscapePorts;
}) {
  const list = useSyncExternalStore(
    listener => ports.preferences.subscribe(() => listener()),
    ports.preferences.snapshot,
    ports.preferences.snapshot,
  );
  if (Object.keys(list).length === 0) return null;
  return createElement(
    'div',
    { className: 'flex min-w-0 flex-col gap-1' },
    daemons.map(daemon => createElement(EscapeFor, { key: daemon.daemon, daemon, ports })),
  );
}

/**
 * The document's own list of paired machines. A device view is drawn under `WithoutShell`, where `usePairedDaemons`
 * answers nothing, so the view reads the list Connections already holds (`connect.daemons`), never the shell's.
 */
export type PairedMachines = Pick<DaemonList, 'snapshot' | 'subscribe'>;

/** The device view the frame mounts once, over the machines this device is paired with. */
export function carrierEscapeView(
  ports: () => (CarrierEscapePorts & { readonly daemons: PairedMachines }) | undefined,
) {
  return function CarrierEscape() {
    const held = ports();
    return held === undefined ? null : createElement(PairedEscape, { held });
  };
}

function PairedEscape({ held }: { readonly held: CarrierEscapePorts & { readonly daemons: PairedMachines } }) {
  const snapshot = useSyncExternalStore(
    listener => held.daemons.subscribe(listener),
    () => held.daemons.snapshot(),
    () => held.daemons.snapshot(),
  );
  return createElement(CarrierEscapeLines, { daemons: snapshot.daemons, ports: held });
}
