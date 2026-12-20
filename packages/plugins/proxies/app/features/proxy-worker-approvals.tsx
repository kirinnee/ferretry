import { ActionRow, Button, SetupNote } from '@ferretry/app/ui';
import { useState } from 'react';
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
  const approved = machine.approvedWorkers ?? [];
  const workers = document.status.workers ?? [];
  const choices = [
    ...workers,
    ...approved.filter(id => !workers.some(worker => worker.id === id)).map(id => ({ id, name: 'Removed worker' })),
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
                  approvedWorkers: [...new Set([...approved, id])],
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
        Approving a worker lets it hold a copy of the machine proxy’s sign-in in memory for its browsers after you
        confirm with your passkey.
      </p>
      {choices.length === 0 ? (
        <p className="m-0 text-meta text-muted">
          No workers are registered. New workers always start without approval.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {choices.map(worker => {
            const allowed = approved.includes(worker.id);
            return (
              <li
                key={worker.id}
                className="flex min-w-0 flex-col gap-2 rounded-panel border border-border p-3"
                data-proxy-worker={worker.id}
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <strong className="text-cell text-fg">{worker.name}</strong>
                  <span className="break-all text-meta text-muted">{worker.id}</span>
                  <span className="text-meta text-muted">{allowed ? 'Approved' : 'Not approved'}</span>
                </div>
                <ActionRow
                  primary={
                    <Button
                      variant={allowed ? 'destructive-quiet' : 'secondary'}
                      disabled={!mayChange || busy || (!allowed && document.waiting.length > 0)}
                      reason={
                        !allowed && document.waiting.length > 0
                          ? 'Confirm or discard the pending proxy edit in Config first.'
                          : undefined
                      }
                      onClick={() => void change(worker.id, allowed)}
                      aria-label={`${allowed ? 'Remove approval for' : 'Approve'} ${worker.name}`}
                    >
                      {allowed ? 'Remove approval' : 'Approve worker'}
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
