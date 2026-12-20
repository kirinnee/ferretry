import { ActionRow, Button, RadioChoices, SetupNote } from '@ferretry/app/ui';
import { readConfigText } from '@ferretry/std/yaml';
import { useState } from 'react';
import { ProxiesFileSchema, workerApprovalMatches } from '../../contract/index.ts';
import type { ProxiesChange, ProxiesDocument } from '../lib/proxies-config.ts';
import { reasonOf } from '../lib/proxies-config.ts';
import { OutcomeNotes, type Outcome } from './outcome.tsx';

/** A per-device placement decision. Save through the normal held-edit route; approval is effective only after its passkey act. */
export function ProxyWorkerApprovals({
  document,
  mayChange,
  save,
}: {
  readonly document: ProxiesDocument;
  readonly mayChange: boolean;
  readonly save: (change: ProxiesChange) => Promise<Outcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const machine = document.status.machine;
  const approved = machine.workerApprovals ?? [];
  const [proxy, setProxy] = useState(machine.via === 'off' ? '' : machine.via);
  const read = readConfigText(document.text);
  const file = ProxiesFileSchema.safeParse(read.ok ? read.read.value : undefined);
  const signIn = file.success ? file.data.pool[proxy] : undefined;
  const workers = document.status.workers ?? [];
  const choices = [
    ...workers,
    ...[...new Set(approved.map(one => one.worker))]
      .filter(id => !workers.some(worker => worker.id === id))
      .map(id => ({ id, name: 'Removed worker' })),
  ];
  const change = async (id: string, remove: boolean): Promise<void> => {
    setBusy(true);
    try {
      setOutcome(
        await save(
          remove
            ? { removeWorker: id }
            : {
                machine: {
                  via: machine.via,
                  onDown: machine.onDown,
                  workerApprovals: [
                    ...approved.filter(one => !(one.worker === id && one.proxy === proxy)),
                    { worker: id, workerName: choices.find(one => one.id === id)!.name, proxy, signIn: signIn! },
                  ],
                },
              },
        ),
      );
    } catch (error) {
      setOutcome({ kind: 'refused', sentence: reasonOf(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-3" data-proxy-workers="">
      <h3 className="m-0 text-ui font-semibold text-fg">Approved workers</h3>
      <p className="m-0 max-w-xl text-meta leading-base text-muted">
        Choose a proxy, then let a worker hold that sign-in in memory for its browsers. Confirm each worker and sign-in
        pair with your passkey. Changing the proxy address or sign-in references requires a new approval.
      </p>
      <RadioChoices
        legend="Sign-in to share"
        name="worker-proxy-sign-in"
        value={proxy}
        onChoose={setProxy}
        options={document.status.pool.map(one => ({ id: one.name, title: one.name, detail: one.url }))}
      />
      {choices.length === 0 ? (
        <p className="m-0 text-meta text-muted">
          No workers are registered. New workers always start without approval.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {choices.map(worker => {
            const allowed = approved.some(one => workerApprovalMatches(one, worker.id, proxy, signIn));
            const hasApproval = approved.some(one => one.worker === worker.id);
            return (
              <li
                key={worker.id}
                className="flex min-w-0 flex-col gap-2 rounded-panel border border-border p-3"
                data-proxy-worker={worker.id}
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <strong className="text-cell text-fg">{worker.name}</strong>
                  <span className="break-all text-meta text-muted">{worker.id}</span>
                  <span className="text-meta text-muted">
                    {allowed
                      ? `Approved for ${proxy}`
                      : proxy === ''
                        ? 'Choose a proxy to approve'
                        : `Not approved for ${proxy}`}
                  </span>
                </div>
                <ActionRow
                  secondary={
                    !allowed && hasApproval ? (
                      <Button
                        variant="destructive-quiet"
                        disabled={!mayChange || busy}
                        onClick={() => void change(worker.id, true)}
                      >
                        Remove approvals
                      </Button>
                    ) : null
                  }
                  primary={
                    <Button
                      variant={allowed ? 'destructive-quiet' : 'secondary'}
                      disabled={
                        !mayChange || busy || (!allowed && (signIn === undefined || document.waiting.length > 0))
                      }
                      reason={
                        !allowed && document.waiting.length > 0
                          ? 'Confirm or discard the pending proxy edit in Config first.'
                          : undefined
                      }
                      onClick={() => void change(worker.id, allowed)}
                      aria-label={
                        allowed
                          ? `Remove approval for ${worker.name}`
                          : `Let ${worker.name} use the sign-in of ${proxy || 'a chosen proxy'}`
                      }
                    >
                      {allowed ? 'Remove approval' : `Let ${worker.name} use ${proxy || 'a chosen proxy'}`}
                    </Button>
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
      <OutcomeNotes outcome={outcome} name="proxy-worker" />
      {outcome?.kind === 'pending' ? (
        <SetupNote tone="warn" name="proxy-worker-pending">
          Approval is waiting for your passkey confirmation in Config. This worker is still not approved.
        </SetupNote>
      ) : null}
    </div>
  );
}
