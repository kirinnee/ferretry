import {
  Badge,
  Button,
  cn,
  localQr,
  PanelSlot,
  SettingGroup,
  SettingRow,
  useSlotHasUsablePanels,
  viewerTime,
} from '@ferretry/app';
import { browserClipboardWriter, CopyButton, Dialog } from '@ferretry/app/ui';
import {
  invitationRedeemableByAnotherDevice,
  type PairingCodeMintResponse,
  pairingMintOutcome,
} from '@ferretry/plugin-access/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import {
  ADD_MACHINE_SLOT,
  type AddMachineSlotProps,
  CAPABILITY_LABELS,
  installLine,
  type Machine,
  MACHINE_ROW_SLOT,
} from '../contract/index.ts';
import { KeepConnected } from './keep-connected.tsx';
import { usePairingScreenMarker } from './pairing-screen-marker.ts';

/** The render-only Machines panel: it takes the list and reports intent. It fetches nothing and keeps no code of its own. */

/** The dot says online by shape as well as colour: a circle is live, a square is not. Named for a screen reader. */
function OnlineDot({ online }: { readonly online: boolean }) {
  return (
    <span
      role="img"
      aria-label={online ? 'Online' : 'Offline'}
      className="mt-px inline-flex h-3 w-3 shrink-0 items-center justify-center"
    >
      <span
        aria-hidden="true"
        className={cn(
          'block h-2 w-2 border',
          online ? 'rounded-full border-ok-border bg-ok' : 'rounded-[1px] border-pend-border bg-pend',
        )}
      />
    </span>
  );
}

/** What the owner does to bring a stopped machine back. Ferretry never starts one: a paid machine is the owner's to start. */
function StartIt() {
  return (
    <details data-machine-start="">
      <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-muted">Start it</summary>
      <ol className="m-0 list-decimal pl-5 text-ui text-muted">
        <li>Start the machine yourself: Ferretry never starts one, so it never spends for you.</li>
        <li>
          For an AWS machine: the console, or <code>aws ec2 start-instances --instance-ids &lt;id&gt;</code>.
        </li>
        <li>Wait for it to boot. Its worker reconnects by itself and this row turns online.</li>
      </ol>
    </details>
  );
}

function MachineRow({
  daemon,
  machine,
  busy,
  onRevoke,
}: {
  readonly daemon: string | undefined;
  readonly machine: Machine;
  readonly busy: boolean;
  readonly onRevoke: () => void;
}) {
  return (
    <SettingRow
      name={machine.name}
      hint={
        <span className="inline-flex items-start gap-2" data-machine-state={machine.online ? 'online' : 'offline'}>
          <OnlineDot online={machine.online} />
          {machine.online
            ? 'Online'
            : `Offline · last seen ${viewerTime(instantFromEpochMs(Date.parse(machine.lastSeenAt)))}`}
        </span>
      }
      dataAttributes={{ 'data-machine': machine.id }}
      control={() => (
        <Button variant="destructive-quiet" disabled={busy} onClick={onRevoke} aria-label={`Revoke ${machine.name}`}>
          Revoke
        </Button>
      )}
    >
      <div className="px-panel pb-3">
        {machine.online ? (
          <ul className="m-0 flex list-none flex-wrap gap-1 p-0" aria-label={`${machine.name} can run`}>
            {machine.capabilities.map(name => (
              <li key={name}>
                <Badge tone="accent">{CAPABILITY_LABELS[name]}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <StartIt />
        )}
      </div>
      {daemon === undefined ? null : (
        <PanelSlot daemon={daemon} slot={MACHINE_ROW_SLOT} subject={machine.id} quietWhenOff />
      )}
    </SettingRow>
  );
}

/** The ONE ask before a revoke: it names the machine and says what ends. */
function RevokeAsk({
  machine,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly machine: Machine | null;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <Dialog
      open={machine !== null}
      onClose={onCancel}
      title={`Revoke ${machine?.name ?? ''}?`}
      footer={
        <>
          <Button variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" busy={busy} onClick={onConfirm}>
            Revoke
          </Button>
        </>
      }
    >
      <p className="m-0 text-ui text-muted" data-machine-revoke-ask="">
        {machine?.name} will disconnect now and its tabs will close. Its key stops working, so it has to be registered
        again to come back.
      </p>
    </Dialog>
  );
}

/** m:ss, floored: never shows 0:00 while the code still works. */
const clock = (secondsLeft: number): string =>
  `${String(Math.floor(secondsLeft / 60))}:${String(secondsLeft % 60).padStart(2, '0')}`;

/** The QR, drawn here from the link. Its name says what it IS, never what it encodes (a reader aloud would speak a credential). */
function LocalQr({ link }: { readonly link: string }) {
  const matrix = useMemo(() => localQr(link), [link]);
  const span = matrix.size + 8;
  const path = matrix.modules
    .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${String(x + 4)} ${String(y + 4)}h1v1h-1z`] : [])))
    .join('');
  return (
    // theme-literal-ok: a QR must stay dark on a white plate to scan, in every theme
    <svg
      viewBox={`0 0 ${String(span)} ${String(span)}`}
      role="img"
      aria-label="Code for the new machine"
      shapeRendering="crispEdges"
      className="h-auto w-full max-w-[160px] rounded-control border border-border"
      data-machine-qr=""
    >
      <rect width={span} height={span} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

interface AddMachineDialogProps {
  readonly daemon: string | undefined;
  readonly invite: PairingCodeMintResponse | null;
  readonly nowMs: number;
  readonly onDone: () => void;
}

/**
 * THE CODE ON SCREEN, for two minutes. The link and its install line are `aria-hidden` (a credential never enters the accessibility
 * tree) and are copied with a button whose name says what it copies; the countdown is a `timer` that never speaks. The page holds the
 * pairing-screen marker for exactly as long as the code is shown.
 */
function AddMachineDialog({ daemon, invite, nowMs, onDone }: AddMachineDialogProps) {
  const [yesFrom, setYesFrom] = useState<string | undefined>(undefined);
  const asked = useSlotHasUsablePanels(daemon ?? '', ADD_MACHINE_SLOT);
  // Each new code begins with its plain line.
  const pairing = invite?.pairingId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another code is the whole reason to begin anew
  useEffect(() => setYesFrom(undefined), [pairing]);
  const secondsLeft =
    invite === null ? 0 : Math.max(0, Math.floor((Date.parse(invite.expiresAt) - nowMs) / 1_000)) || 0;
  const live = invite !== null && secondsLeft > 0;
  usePairingScreenMarker(live);
  const outcome = invite === null ? null : pairingMintOutcome(invite);
  const link =
    outcome?.kind === 'invitation' && invitationRedeemableByAnotherDevice(outcome) ? outcome.pairUrl : undefined;
  let body: ReactNode;
  if (invite === null) body = null;
  else if (secondsLeft === 0)
    body = (
      <p className="m-0 text-ui text-muted">This code has run out. Close this and choose Add machine for a new one.</p>
    );
  else if (link === undefined)
    body = (
      <p className="m-0 text-ui text-muted" data-machine-no-link="">
        A worker can only dial this machine through a relay, and none is available, so there is no link to hand out yet.
        Check Settings › Connection, then try again.
      </p>
    );
  else
    body = (
      <div className="grid gap-3">
        <p className="m-0 text-ui text-muted">On the new machine, run this once. It works for two minutes, one time.</p>
        <div className="flex items-start gap-2">
          <code
            aria-hidden="true"
            data-machine-install=""
            className="block min-w-0 flex-1 select-all break-all rounded-control border border-border bg-surface p-2 font-mono text-meta"
          >
            {installLine(link, yesFrom)}
          </code>
          <CopyButton
            text={installLine(link, yesFrom)}
            label="Copy the install line"
            write={browserClipboardWriter()}
            touch
          />
        </div>
        <KeepConnected commands={yesFrom !== undefined ? 'yes' : asked ? 'asked' : 'not-here'} />
        {daemon === undefined ? null : (
          <PanelSlot
            daemon={daemon}
            slot={ADD_MACHINE_SLOT}
            props={{ onYesFrom: setYesFrom } satisfies AddMachineSlotProps}
            quietWhenOff
          />
        )}
        <LocalQr link={link} />
      </div>
    );
  return (
    <Dialog
      open={invite !== null}
      onClose={onDone}
      title="Add a machine"
      footer={
        <>
          {live ? (
            <span
              role="timer"
              aria-live="off"
              data-machine-countdown="live"
              className="mr-auto self-center font-mono text-meta text-muted"
            >
              {clock(secondsLeft)}
            </span>
          ) : null}
          <Button variant="primary" onClick={onDone}>
            Done
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}

export interface MachinesCardProps {
  /** The machine this page is of, for what other plugins draw here; without it only the remotes plugin's own parts are drawn. */
  readonly daemon?: string;
  readonly machines: readonly Machine[];
  readonly nowMs: number;
  readonly busy: boolean;
  readonly failure: string | null;
  /** The machine the revoke ask is open for, if any. */
  readonly asking: Machine | null;
  readonly invite: PairingCodeMintResponse | null;
  readonly onAdd: () => void;
  readonly onAskRevoke: (machine: Machine) => void;
  readonly onCancelRevoke: () => void;
  readonly onRevoke: (machine: Machine) => void;
  readonly onDoneInvite: () => void;
}

export function MachinesCard({
  daemon,
  machines,
  nowMs,
  busy,
  failure,
  asking,
  invite,
  onAdd,
  onAskRevoke,
  onCancelRevoke,
  onRevoke,
  onDoneInvite,
}: MachinesCardProps) {
  return (
    <div data-machines-tab="">
      <SettingGroup
        label={
          machines.length === 0
            ? 'Remote machines'
            : `${String(machines.length)} remote machine${machines.length === 1 ? '' : 's'}`
        }
      >
        {machines.length === 0 ? (
          <SettingRow
            name="No remote machines yet"
            hint="A remote machine is a Mac, a phone VM or a browser box that dials in and runs things for your ferrets."
          />
        ) : (
          machines.map(machine => (
            <MachineRow
              key={machine.id}
              daemon={daemon}
              machine={machine}
              busy={busy}
              onRevoke={() => onAskRevoke(machine)}
            />
          ))
        )}
        <SettingRow
          name="Add machine"
          hint="Needs your passkey. The code works once, for two minutes."
          control={() => (
            <Button variant="secondary" disabled={busy} onClick={onAdd}>
              Add machine
            </Button>
          )}
        />
      </SettingGroup>
      {failure === null ? null : (
        <p role="alert" data-machines-failure="" className="m-0 text-ui text-err">
          {failure}
        </p>
      )}
      <RevokeAsk
        machine={asking}
        busy={busy}
        onCancel={onCancelRevoke}
        onConfirm={() => asking !== null && onRevoke(asking)}
      />
      <AddMachineDialog daemon={daemon} invite={invite} nowMs={nowMs} onDone={onDoneInvite} />
    </div>
  );
}
