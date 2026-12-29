import { daemonOfClient } from '@ferretry/app';
import {
  type ChangeAuthority,
  changeRefusalExplanation,
  ConfirmToSee,
  isStepUpRefusal,
  Loading,
  SetupNote,
  useChangeAuthority,
  WaitsForYourOk,
} from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  type CallClient,
  type ProxiesChange,
  type ProxiesDocument,
  readProxies,
  reasonOf,
  routeWords,
  writeProxies,
} from '../lib/proxies-config.ts';
import { ProxyWorkerApprovals } from './proxy-worker-approvals.tsx';
import { ProxyMachineSection } from './proxy-machine-section.tsx';
import { ProxyPoolSection } from './proxy-pool-section.tsx';
import { HeldNote, type Outcome } from './outcome.tsx';

type Reading =
  | { readonly kind: 'reading' }
  | { readonly kind: 'shown'; readonly document: ProxiesDocument }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'unavailable'; readonly sentence: string };

const mayChange = (authority: ChangeAuthority | null): boolean => authority !== null && authority.kind !== 'refused';

/** Settings › machine › Proxy (docs/proxies.md): where ferret traffic goes, and the pool it can go through. */
export function ProxyTab({
  client,
  confirmPollMs,
}: {
  readonly client: CallClient;
  /** How often a held add looks for the owner's confirmation; a test makes it short. */
  readonly confirmPollMs?: number;
}) {
  const [reading, setReading] = useState<Reading>({ kind: 'reading' });
  const authority = useChangeAuthority(client);
  const read = useCallback(
    (press?: { readonly quiet: false }): (() => void) => {
      let current = true;
      readProxies(client, press).then(
        document => current && setReading({ kind: 'shown', document }),
        (caught: unknown) =>
          current &&
          setReading(
            isStepUpRefusal(caught) ? { kind: 'confirm' } : { kind: 'unavailable', sentence: reasonOf(caught) },
          ),
      );
      return () => {
        current = false;
      };
    },
    [client],
  );
  const load = useCallback(() => read(), [read]);
  useEffect(() => load(), [load]);

  // One write at a time against the digest it was read at; what is in effect is read again, never guessed.
  const save = useCallback(
    async (change: ProxiesChange): Promise<Outcome> => {
      if (reading.kind !== 'shown')
        return { kind: 'refused', sentence: 'This machine’s proxy settings are not loaded.' };
      let written: Awaited<ReturnType<typeof writeProxies>>;
      try {
        written = await writeProxies(client, reading.document, change);
      } catch (caught) {
        // A refusal (a stale digest, a held edit) leaves the page on old bytes: read again so the next try can succeed.
        load();
        return { kind: 'refused', sentence: reasonOf(caught) };
      }
      load();
      return { kind: written.outcome === 'pending' ? 'pending' : 'saved', revision: written.etag };
    },
    [client, reading, load],
  );

  if (reading.kind === 'reading') return <Loading kind="page" label="Checking this machine’s proxies…" />;
  if (reading.kind === 'confirm')
    return (
      <ConfirmToSee
        line="This machine wants your passkey before it shows its proxies."
        onConfirm={() => void read({ quiet: false })}
      />
    );
  if (reading.kind === 'unavailable')
    return (
      <SetupNote tone="warn" name="proxy-unavailable" title="This machine’s proxy settings did not load">
        <span data-proxy-reason="">{reading.sentence}</span>
      </SetupNote>
    );
  const { document } = reading;
  const route = routeWords(document.status);
  return (
    <div className="flex min-w-0 flex-col gap-5" data-proxy-tab="">
      <SetupNote tone={route.tone} name="proxy-status" title="Status">
        <span data-proxy-status="" className={route.tone === 'warn' ? 'font-semibold text-warn' : undefined}>
          {route.words}
        </span>
      </SetupNote>
      {authority?.kind === 'refused' ? (
        <p role="status" className="m-0 text-cell leading-base text-warn" data-proxy-grant-refused="">
          {changeRefusalExplanation(authority.refusal)}
        </p>
      ) : null}
      <HeldNote waiting={document.waiting} />
      <WaitsForYourOk daemon={daemonOfClient(client)} file="proxies.yaml" onAnswered={load} />
      <ProxyMachineSection
        key={`${document.status.machine.via}:${document.status.machine.onDown}`}
        document={document}
        mayChange={mayChange(authority)}
        save={machine => save({ machine })}
      />
      <ProxyWorkerApprovals client={client} document={document} mayChange={mayChange(authority)} reload={load} />
      <ProxyPoolSection
        client={client}
        document={document}
        mayChange={mayChange(authority)}
        save={save}
        reload={load}
        {...(confirmPollMs === undefined ? {} : { confirmPollMs })}
      />
    </div>
  );
}
