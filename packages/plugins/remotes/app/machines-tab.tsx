import {
  PairingCodeMintResponseSchema,
  type PairingCodeMintResponse,
  PairedDevicesViewSchema,
} from '@ferretry/plugin-access/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import { joinMachines, MACHINE_ROUTES, type Machine, RemotesAnswerSchema } from '../contract/index.ts';
import { MachinesCard } from './machines-card.tsx';

export type MachinesClient = Pick<PluginClient, 'call'>;

/** How often the list re-reads, so an online dot is not a screenshot of a minute ago. */
export const MACHINES_REFRESH_MS = 10_000;

/** The list, joined from the two reads. A call is by route key: the carrier asks for the passkey itself when a route wants one. */
export async function readMachines(client: MachinesClient, quiet: boolean): Promise<readonly Machine[]> {
  const init = quiet ? { quiet: true } : undefined;
  const registered = PairedDevicesViewSchema.parse(await client.call(MACHINE_ROUTES.registered, init));
  const linked = RemotesAnswerSchema.parse(await client.call(MACHINE_ROUTES.linked, init));
  return joinMachines(registered.devices, linked.workers);
}

/** A worker code: only from the app, behind a passkey step-up the carrier raises on its own. The answer is returned and never kept here. */
export async function mintWorkerCode(client: MachinesClient): Promise<PairingCodeMintResponse> {
  return PairingCodeMintResponseSchema.parse(await client.call(MACHINE_ROUTES.mint, { body: { kind: 'worker' } }));
}

export async function revokeMachine(client: MachinesClient, id: string): Promise<void> {
  await client.call(MACHINE_ROUTES.revoke, { params: { deviceId: id } });
}

const sentence = (cause: unknown): string => (cause instanceof Error ? cause.message : 'The machine did not answer.');

export interface MachinesTabProps {
  readonly client: MachinesClient;
  /** Now, supplied so a test moves the countdown. */
  readonly now?: () => number;
}

/**
 * Settings › Machines: the live panel. A failed read is a stated reason, never an empty list (a person told "no machines" over a
 * daemon the browser could not read would think their Mac was gone). The code lives in this component's state and nowhere else.
 */
export function MachinesTab({ client, now = Date.now }: MachinesTabProps) {
  const [machines, setMachines] = useState<readonly Machine[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Machine | null>(null);
  const [invite, setInvite] = useState<PairingCodeMintResponse | null>(null);
  const [nowMs, setNowMs] = useState(() => now());

  const refresh = useCallback(
    async (quiet: boolean) => {
      try {
        setMachines(await readMachines(client, quiet));
        setFailure(null);
      } catch (cause) {
        setFailure(sentence(cause));
      }
    },
    [client],
  );

  useEffect(() => {
    void refresh(true);
    const timer = setInterval(() => void refresh(true), MACHINES_REFRESH_MS);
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
    setFailure(null);
    try {
      await run();
    } catch (cause) {
      setFailure(sentence(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  if (machines === null)
    return failure === null ? (
      <Loading kind="page" label="Reading the remote machines…" />
    ) : (
      <p role="alert" data-machines-failure="" className="m-0 text-ui text-err">
        {failure}
      </p>
    );
  return (
    <MachinesCard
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
          await refresh(false);
        })
      }
      onDoneInvite={() => {
        setInvite(null);
        void refresh(false);
      }}
    />
  );
}
