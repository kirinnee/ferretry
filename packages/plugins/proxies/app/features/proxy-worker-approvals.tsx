import { Button, RadioChoices } from '@ferretry/app/ui';
import { useState } from 'react';
import type { CallClient, ProxiesDocument } from '../lib/proxies-config.ts';
import { reasonOf } from '../lib/proxies-config.ts';

/** Consent is a passkey act on a worker and current pool entry, never an editable line of YAML. */
export function ProxyWorkerApprovals({
  client,
  document,
  reload,
  mayChange,
}: {
  readonly client: CallClient;
  readonly document: ProxiesDocument;
  readonly reload: () => void;
  readonly mayChange: boolean;
}) {
  const [proxy, setProxy] = useState(document.status.machine.via === 'off' ? '' : document.status.machine.via);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const entry = document.status.pool.find(one => one.name === proxy);
  const change = async (worker: string, remove: boolean) => {
    setBusy(true);
    setProblem('');
    try {
      if (remove) await client.call('DELETE /v1/proxies/workers/:worker', { params: { worker } });
      else await client.call('POST /v1/proxies/workers/approve', { body: { worker, proxy } });
      reload();
    } catch (error) {
      setProblem(reasonOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex min-w-0 flex-col gap-3" data-proxy-workers="">
      <h3 className="m-0 text-ui font-semibold text-fg">Approved workers</h3>
      <p className="m-0 max-w-xl text-meta leading-base text-muted">
        Let a worker hold a proxy’s sign-in in memory for its browsers. Confirm each pair with your passkey. Editing or
        removing the proxy deletes its approvals. A proxy without a sign-in needs no approval.
      </p>
      {document.status.approvalProblem === undefined ? null : (
        <p role="status" className="m-0 text-meta text-warn">
          {document.status.approvalProblem}
        </p>
      )}
      <RadioChoices
        legend="Sign-in to share"
        name="worker-proxy-sign-in"
        value={proxy}
        onChoose={setProxy}
        options={document.status.pool.map(one => ({ id: one.name, title: one.name, detail: one.url }))}
      />
      {(document.status.workers ?? []).length === 0 ? (
        <p className="m-0 text-meta text-muted">No workers are registered.</p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {(document.status.workers ?? []).map(worker => {
          const approved = worker.approved.includes(proxy);
          return (
            <li
              key={worker.id}
              className="flex min-w-0 flex-col gap-2 rounded-panel border border-border p-3 md:flex-row md:items-center md:gap-3"
            >
              <strong className="min-w-0 break-all text-cell text-fg md:flex-1 md:truncate" title={worker.name}>
                {worker.name}
              </strong>
              <span className="break-all text-meta text-muted md:shrink-0">{worker.id}</span>
              <span className="text-meta text-muted md:shrink-0">
                {entry?.signsIn === false
                  ? 'No sign-in to approve'
                  : approved
                    ? `Approved for ${proxy}`
                    : `Not approved${proxy === '' ? ': choose a proxy' : ` for ${proxy}`}`}
              </span>
              <Button
                className="w-full md:w-auto md:shrink-0"
                variant={approved ? 'destructive-quiet' : 'secondary'}
                disabled={!mayChange || busy || entry?.signsIn !== true || document.waiting.length > 0}
                onClick={() => void change(worker.id, approved)}
              >
                {approved ? 'Remove approval' : 'Approve sign-in'}
              </Button>
            </li>
          );
        })}
      </ul>
      {problem === '' ? null : (
        <p role="status" className="m-0 text-meta text-warn">
          {problem}
        </p>
      )}
    </section>
  );
}
