import {
  PairingCodeMintResponseSchema,
  type PairingCodeMintResponse,
  PairedDevicesViewSchema,
} from '@ferretry/plugin-access/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { ConfirmToLookAgain, ConfirmToSee, isStepUpRefusal, Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { joinMachines, MACHINE_ROUTES, type Machine, RemotesAnswerSchema } from '../contract/index.ts';
import { MachinesCard } from './machines-card.tsx';

export type MachinesClient = Pick<PluginClient, 'call'>;

/** How often the list re-reads, so an online dot is not a screenshot of a minute ago. */
const MACHINES_REFRESH_MS = 10_000;

/** The list, joined from the two reads. A call is by route key: the carrier asks for the passkey itself when a route wants one. */
async function readMachines(client: MachinesClient, init?: { readonly quiet: boolean }): Promise<readonly Machine[]> {
  const registered = PairedDevicesViewSchema.parse(await client.call(MACHINE_ROUTES.registered, init));
  const linked = RemotesAnswerSchema.parse(await client.call(MACHINE_ROUTES.linked, init));
  return joinMachines(registered.devices, linked.workers);
}

/** A worker code: only from the app, behind a passkey step-up the carrier raises on its own. The answer is returned and never kept here. */
async function mintWorkerCode(client: MachinesClient): Promise<PairingCodeMintResponse> {
  return PairingCodeMintResponseSchema.parse(await client.call(MACHINE_ROUTES.mint, { body: { kind: 'worker' } }));
}

/** Turns a minted code off, so one nobody used stops working now rather than at its two minutes. Safe on a code already used. */
async function revokeCode(client: MachinesClient, pairingId: string): Promise<void> {
  await client.call(MACHINE_ROUTES.revokeCode, { params: { pairingId } });
}

const UNUSED_CODE_STAYS = 'The code could not be turned off, so it works until its two minutes run out.';

async function revokeMachine(client: MachinesClient, id: string): Promise<void> {
  await client.call(MACHINE_ROUTES.revoke, { params: { deviceId: id } });
}

const sentence = (cause: unknown): string => (cause instanceof Error ? cause.message : 'The machine did not answer.');

export interface MachinesTabProps {
  readonly daemon?: string;
  readonly client: MachinesClient;
  /** Now, supplied so a test moves the countdown. */
  readonly now?: () => number;
}

/**
 * Settings › Machines: the live panel. A failed read is a stated reason, never an empty list (a person told "no machines" over a
 * daemon the browser could not read would think their Mac was gone). The code lives in this component's state and nowhere else.
 */
export function MachinesTab({ daemon, client, now = Date.now }: MachinesTabProps) {
  const [machines, setMachines] = useState<readonly Machine[] | null>(null);
  // Two failures, two lifetimes: a failed READ is gone when the next read works; a failed ACT stays until the owner's next act, so
  // the 10 s refresh never wipes a sentence before it is read.
  const [readFailure, setReadFailure] = useState<string | null>(null);
  const [actFailure, setActFailure] = useState<string | null>(null);
  const failure = actFailure ?? readFailure;
  /** The list waits for the passkey: that is not a failure. A list that stands already stays, and says that it may be old. */
  const [toConfirm, setToConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Machine | null>(null);
  const [invite, setInvite] = useState<PairingCodeMintResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => now());
  // The code on screen, kept where an unmount can reach it: leaving the tab with a code open turns it off too.
  const open = useRef<{ readonly client: MachinesClient; readonly pairingId: string } | null>(null);
  open.current = invite === null ? null : { client, pairingId: invite.pairingId };
  useEffect(
    () => () => {
      if (open.current !== null) void revokeCode(open.current.client, open.current.pairingId).catch(() => undefined);
    },
    [],
  );

  const refresh = useCallback(
    async (call?: { readonly quiet: boolean }) => {
      try {
        setMachines(await readMachines(client, call));
        setReadFailure(null);
        setToConfirm(false);
      } catch (cause) {
        const refused = isStepUpRefusal(cause);
        setToConfirm(refused);
        setReadFailure(refused ? null : sentence(cause));
      }
    },
    [client],
  );

  useEffect(() => {
    void refresh({ quiet: true });
    const timer = setInterval(() => void refresh({ quiet: true }), MACHINES_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // The countdown's clock runs only while a code is on screen.
  useEffect(() => {
    if (invite === null) return;
    setNowMs(now());
    const timer = setInterval(() => setNowMs(now()), 1_000);
    return () => clearInterval(timer);
  }, [invite, now]);

  const act = useCallback(async (run: () => Promise<void>) => {
    setBusy(true);
    setActFailure(null);
    try {
      await run();
    } catch (cause) {
      setActFailure(sentence(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  const confirm = () => void refresh({ quiet: false });
  if (machines === null && toConfirm)
    return (
      <ConfirmToSee line="This machine wants your passkey before it shows its remote machines." onConfirm={confirm} />
    );
  if (machines === null)
    return failure === null ? (
      <Loading kind="page" label="Reading the remote machines…" />
    ) : (
      <p role="alert" data-machines-failure="" className="m-0 text-ui text-err">
        {failure}
      </p>
    );
  return (
    <>
      {toConfirm ? <ConfirmToLookAgain onConfirm={confirm} /> : null}
      <MachinesCard
        {...(daemon === undefined ? {} : { daemon })}
        machines={machines}
        nowMs={nowMs}
        busy={busy}
        failure={failure}
        asking={asking}
        invite={invite}
        onAdd={() => void act(async () => setInvite(await mintWorkerCode(client)))}
        onAskRevoke={setAsking}
        onCancelRevoke={() => setAsking(null)}
        onRevoke={machine =>
          void act(async () => {
            await revokeMachine(client, machine.id);
            setAsking(null);
            await refresh();
          })
        }
        onDoneInvite={() => {
          const unused = invite;
          setInvite(null);
          // A code nobody used is turned off at once. A failure is said and stays said; the list refresh does not clear it.
          if (unused !== null) void revokeCode(client, unused.pairingId).catch(() => setActFailure(UNUSED_CODE_STAYS));
          void refresh();
        }}
      />
    </>
  );
}
