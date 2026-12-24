/**
 * "A NEW DEVICE WAS PAIRED WITH THIS MACHINE" — a line in "Needs you" on a computer's first page (`home.needs`).
 *
 * Pairing is the one act that changes who can reach a machine, and the person most likely to notice a
 * pairing they did not make is the owner of a device that was already there. So each paired machine's
 * device list is read in the background, and any device added since THIS browser last looked is named
 * ("Pixel 8a was added", "Paired over the relay 20 days ago."), with "That was me" and a one-tap "Remove it".
 *
 * ## WHAT "NOT YET SEEN" MEANS
 *
 * A SET OF DEVICE IDS per machine, kept by `devices-looked.ts` — never an instant, because comparing a
 * browser instant with the daemon's `createdAt` lets a skewed clock hide exactly the device that matters.
 * The FIRST read on a browser that has never looked seeds the set with every device paired more than a
 * day before the newest one on the list, measured on the DAEMON's clock: a wall of long-standing devices
 * would teach people to dismiss the notice unread, but a pairing from this morning is still news. The
 * browser's own device is never news.
 *
 * ## A READ THAT IS REFUSED SAYS NOTHING; A READ THAT FAILS SAYS SO
 *
 * A machine that does not let this device read its device list has nothing to announce here (it answers the page with
 * none). A machine that could not be asked is NOT "nothing": the page is told it could not check devices, so it never
 * says "Nothing needs you" over a pairing nobody looked at. Settings › Devices explains the reasons.
 *
 * ## IT IS A LINE, NOT A BANNER
 *
 * On the first page it claims no turn in the shell's banner queue: it is a line among the others, and what puts it
 * away is the same as before — "That was me" remembers the device as seen, "Remove it" removes it.
 */

import { answeredNow, NeedLine, staleAfterGap, useComputerBack, useNeeds } from '@ferretry/app';
import { Button, whenBackOnScreen } from '@ferretry/app/ui';
import { ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type PairedDevice, type PairedDevicesView, PairedDevicesViewSchema } from '../../../contract/index.ts';
import { type DaemonConnectionRecord, type DaemonConnection, whileVisible } from '../../shell-pairing.ts';
import { allSeen, devicesNotSeen, firstLookSeen, newDeviceTitle, newDeviceWhy } from '../../lib/security-log.ts';
import { isRefusedRead } from '../../lib/read-refusal.ts';
import {
  type PairingClient,
  pairingFailure,
  readPairedDevices,
  revokePairedDevice,
} from '../settings/add-device-api.ts';
import {
  browserDevicesLookedStorage,
  DEVICES_LOOKED_EVENT,
  type DevicesLookedDetail,
  type DevicesLookedStorage,
  readDevicesSeen,
  rememberDevicesSeen,
} from './devices-looked.ts';

/** The one client capability the notice needs: the app's pool, so every read rides the measured carrier. */
export interface NewDeviceNoticeClients {
  readonly client: (connection: DaemonConnection) => Promise<PairingClient>;
}

/** How often each machine's device list is read again while the app is open. */
export const NEW_DEVICE_REFRESH_MS = 5 * 60_000;

/**
 * Runs `read` again on the refresh cadence, answering how to stop. Injected so a test fires a re-read
 * by hand instead of waiting on a real timer.
 */
export type NewDeviceSchedule = (read: () => void) => () => void;

/** A hidden app skips its turn: nobody is there to be told, and the next visible turn reads. */
const everyRefresh: NewDeviceSchedule = read => {
  const timer = setInterval(whileVisible(read), NEW_DEVICE_REFRESH_MS);
  return () => clearInterval(timer);
};

interface Failure {
  readonly deviceId: string;
  readonly message: string;
}

function MachineNewDevices({
  connection,
  clients,
  storage,
  now,
  schedule,
}: {
  readonly connection: DaemonConnectionRecord;
  readonly clients: NewDeviceNoticeClients;
  readonly storage: DevicesLookedStorage | undefined;
  readonly now: () => number;
  readonly schedule: NewDeviceSchedule;
}) {
  const daemonId = connection.daemonId;
  const [view, setView] = useState<PairedDevicesView | null>(null);
  const [client, setClient] = useState<PairingClient | null>(null);
  /** The first read did not work: `refused` (this device may not read it) says nothing; `failed` says it could not check. */
  const [unread, setUnread] = useState<'refused' | 'failed' | null>(null);
  /** The list is from before the tab was hidden, and its fresh read is still out: its lines stand, but it is not sure to be all. */
  const [checking, setChecking] = useState(false);
  /** This page's own copy of the set, so the notice works with no storage at all. */
  const [seen, setSeen] = useState<ReadonlySet<string> | null>(() => readDevicesSeen(storage, daemonId));
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  /** The latest list, for a look announced by a panel that never read it. */
  const latest = useRef<PairedDevicesView | null>(null);
  /** The set as last remembered, so a look can add to it without waiting for a render. */
  const seenNow = useRef(seen);
  seenNow.current = seen;
  /** When a read of this machine last answered (a refusal is an answer), and the read itself, for the computer coming back. */
  const lastOkAt = useRef<number | undefined>(undefined);
  const readAgain = useRef<() => void>(() => undefined);
  // A device paired during a gap is missed until the next five minutes: the computer coming back reads now, once.
  useComputerBack(before => {
    if (!staleAfterGap(lastOkAt.current, before)) return;
    // The list is from before the link came back: its lines may stand, "nothing" may not, until the new read is in.
    if (latest.current !== null) setChecking(true);
    readAgain.current();
  });

  const remember = useCallback(
    (next: ReadonlySet<string>) => {
      setSeen(next);
      rememberDevicesSeen(storage, daemonId, next);
    },
    [daemonId, storage],
  );

  useEffect(() => {
    let current = true;
    /** Only the newest read counts: one that hung through an outage must not overwrite the answer of the read made after the return. */
    let newest = 0;
    const read = (): void => {
      newest += 1;
      const mine = newest;
      void clients
        .client(connection)
        .then(async next => {
          // Parsed again HERE because a malformed answer from any one machine must leave the notice silent.
          // QUIET: this notice reads on its own, so a step-up the machine wants is not asked for here.
          const answer = PairedDevicesViewSchema.parse(await readPairedDevices(next, 'quiet'));
          if (!current || mine !== newest) return;
          lastOkAt.current = Date.now();
          latest.current = answer;
          setClient(next);
          setView(answer);
          setUnread(null);
          setChecking(false);
          // First look on this browser: everything but the recently paired is already seen. Held here
          // as well as stored, so this machine's own notice never depends on storage working.
          setSeen(previous => {
            if (previous !== null) return previous;
            const seeded = firstLookSeen(answer);
            rememberDevicesSeen(storage, daemonId, seeded);
            return seeded;
          });
        })
        .catch(cause => {
          if (!current || mine !== newest) return;
          const refused = isRefusedRead(cause);
          if (refused) lastOkAt.current = Date.now();
          setUnread(refused ? 'refused' : 'failed');
          setChecking(false);
        });
    };
    readAgain.current = read;
    read();
    const stop = schedule(read);
    // No read is made while the tab is hidden, so the moment it is shown again is when the next one is due.
    const offShown = whenBackOnScreen(document)(() => {
      if (answeredNow(lastOkAt.current, Date.now())) return;
      setChecking(true);
      read();
    });
    return () => {
      current = false;
      offShown();
      stop();
    };
  }, [clients, connection, daemonId, schedule, storage]);

  useEffect(() => {
    const onLooked = (event: Event): void => {
      const detail = (event as CustomEvent<DevicesLookedDetail>).detail;
      if (detail.daemonId !== daemonId) return;
      // Only what the panel actually SHOWED is marked, and only devices this notice has read: a device
      // whose pairing was not on screen, or paired after the last read, is still unseen.
      if (latest.current === null) return;
      const listed = allSeen(latest.current);
      const shown = detail.deviceIds.filter(id => listed.has(id));
      if (shown.length > 0) remember(new Set([...(seenNow.current ?? []), ...shown]));
    };
    window.addEventListener(DEVICES_LOOKED_EVENT, onLooked);
    return () => window.removeEventListener(DEVICES_LOOKED_EVENT, onLooked);
  }, [daemonId, remember]);

  const fresh = view === null || seen === null ? [] : devicesNotSeen(view, seen);
  // Still reading until the list answers; never a number before. A refused read is none, a failed one is "could not check".
  useNeeds(
    'access.new-devices',
    unread === 'refused'
      ? fresh.length
      : unread === 'failed'
        ? { failed: 'devices', drawn: view === null ? 0 : fresh.length }
        : view === null
          ? undefined
          : checking
            ? { reading: true, drawn: fresh.length }
            : fresh.length,
  );

  const thatWasMe = (device: PairedDevice): void => {
    setFailure(null);
    remember(new Set([...(seen ?? []), device.id]));
  };

  const removeIt = async (device: PairedDevice): Promise<void> => {
    if (client === null) return;
    setBusy(true);
    setFailure(null);
    try {
      const remaining = PairedDevicesViewSchema.parse(await revokePairedDevice(client, device.id));
      latest.current = remaining;
      setView(remaining);
      // A removed id is gone from the list, so it needs no entry: dropping ids the list no longer has
      // keeps the stored set bounded by the devices that exist.
      remember(new Set([...(seen ?? [])].filter(id => remaining.devices.some(entry => entry.id === id))));
    } catch (cause) {
      setFailure({ deviceId: device.id, message: pairingFailure(cause).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {fresh.map(device => (
        <NeedLine
          icon={<ShieldAlert size={17} />}
          keep
          key={device.id}
          title={<span data-new-device={device.id}>{newDeviceTitle(device)}</span>}
          tone="warn"
          why={
            failure?.deviceId === device.id ? (
              <span data-new-device-failure="" role="alert">
                {device.name} could not be removed: {failure.message}
              </span>
            ) : (
              newDeviceWhy(device, now())
            )
          }
        >
          <Button data-new-device-mine={device.id} disabled={busy} onClick={() => thatWasMe(device)}>
            That was me
          </Button>
          <Button
            busy={busy}
            busyLabel="Removing…"
            data-new-device-remove={device.id}
            disabled={client === null}
            onClick={() => void removeIt(device)}
            variant="destructive-quiet"
          >
            Remove it
          </Button>
        </NeedLine>
      ))}
    </>
  );
}

/**
 * Every paired machine's new-device lines. Each machine is its own child keyed by daemon id, so a removal on one machine
 * can never be sent to another and unpairing a machine drops its lines with it.
 */
export function NewDeviceNotices({
  connections,
  clients,
  storage = browserDevicesLookedStorage(),
  now = Date.now,
  schedule = everyRefresh,
}: {
  readonly connections: readonly DaemonConnectionRecord[];
  readonly clients: NewDeviceNoticeClients;
  readonly storage?: DevicesLookedStorage | undefined;
  readonly now?: () => number;
  readonly schedule?: NewDeviceSchedule;
}) {
  return (
    <>
      {connections.map(connection => (
        <MachineNewDevices
          key={String(connection.daemonId)}
          connection={connection}
          clients={clients}
          storage={storage}
          now={now}
          schedule={schedule}
        />
      ))}
    </>
  );
}
