/**
 * LINKED HOSTS in Settings › Devices: each Tail host on another machine that this machine trusts, as one row: its name, when it
 * was paired, when it last linked, and the Revoke that ends its link at once.
 *
 * A host is text its own machine chose, so its name is rendered as text and WRAPS. A host is not a device: it holds one grant
 * (`tails.link`), has no passkey and no unlock, so there are no switches here, only the consequence said beside the button.
 * A list this browser could not read is a stated reason, never "no hosts are linked".
 */
import { viewerTime } from '@ferretry/app';
import { SettingGroup, SettingRow } from '@ferretry/app';
import type { LinkedHostView } from '@ferretry/core-gate/contract';
import { Trash2 } from 'lucide-react';
import { useCallback, useId, useState } from 'react';
import { useQuietRead } from '../../hooks/use-quiet-read.ts';
import type { PairingClient } from './add-device-api.ts';
import { AccessTab, ConfirmStrip } from './access-kit.tsx';
import { pairingFailure, type PairingFailure } from './add-device-api.ts';
import { readLinkedHosts, revokeLinkedHost } from './hosts-api.ts';
import { FailureNotice } from './invite-panel.tsx';

const REVOKE_CONSEQUENCE = 'Its link ends at once and it cannot link again until you pair it with a new code.';

/** When a host was paired and last linked, as a sentence; an unreadable time is said to be unknown, never hidden. */
export function linkedHostSummary(host: LinkedHostView): string {
  const at = (iso: string): string => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? 'an unknown time' : viewerTime(date);
  };
  const paired = `${host.local ? 'This machine’s own host, paired' : 'Paired'} ${at(host.pairedAt)}`;
  return host.lastLinkedAt === undefined
    ? `${paired} · not linked yet`
    : `${paired} · last linked ${at(host.lastLinkedAt)}`;
}

function LinkedHostRow({
  host,
  busy,
  onRevoke,
}: {
  readonly host: LinkedHostView;
  readonly busy: boolean;
  readonly onRevoke: () => void;
}) {
  const describedBy = useId();
  const [confirming, setConfirming] = useState(false);
  return (
    <SettingRow
      name={host.name}
      dataAttributes={{ 'data-linked-host': host.id }}
      control={() => (
        <button
          type="button"
          disabled={busy}
          aria-describedby={describedBy}
          aria-expanded={confirming}
          data-linked-host-revoke={host.id}
          onClick={() => setConfirming(true)}
          className="kt-btn min-h-[44px] shrink-0 disabled:cursor-not-allowed disabled:opacity-60"
          data-variant="danger"
        >
          <Trash2 size={14} aria-hidden="true" />
          Revoke
        </button>
      )}
    >
      <div className="fy-acc-body">
        <p className="fy-acc-fine">{linkedHostSummary(host)}</p>
        <span className="sr-only" id={describedBy}>
          {REVOKE_CONSEQUENCE}
        </span>
        {confirming ? (
          // A host name is text its own machine chose: an unbroken one breaks anywhere rather than running off the screen.
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <ConfirmStrip
              question={`Revoke ${host.name}?`}
              consequence={REVOKE_CONSEQUENCE}
              confirmLabel="Yes, revoke"
              busy={busy}
              onConfirm={() => {
                setConfirming(false);
                onRevoke();
              }}
              onCancel={() => setConfirming(false)}
              marks={{ 'data-linked-host-confirming': host.id }}
              confirmMarks={{ 'data-linked-host-confirm': host.id }}
              cancelMarks={{ 'data-linked-host-cancel': host.id }}
            />
          </div>
        ) : null}
      </div>
    </SettingRow>
  );
}

/** The hosts of ONE machine, read with the client the caller bound to it. */
export function LinkedHostsSection({ client }: { readonly client: PairingClient }) {
  // Every read of the Devices page hands this section a new client; it reads again behind its rows, not after emptying them
  // (an open "Revoke?" question stays). The caller keys it on its machine.
  const read = useCallback(async () => (await readLinkedHosts(client)).hosts, [client]);
  const page = useQuietRead('linked-hosts', read);
  const { begin, commit } = page;
  const hosts = page.state.kind === 'ready' ? page.state.value : null;
  const [revokeFailure, setRevokeFailure] = useState<PairingFailure | null>(null);
  const failure = revokeFailure ?? (page.state.kind === 'failed' ? pairingFailure(page.state.cause) : null);
  const [busy, setBusy] = useState(false);

  const revoke = useCallback(
    async (id: string) => {
      setBusy(true);
      setRevokeFailure(null);
      try {
        await revokeLinkedHost(client, id);
        const ticket = begin();
        commit(ticket, (await readLinkedHosts(client)).hosts, false);
      } catch (cause) {
        setRevokeFailure(pairingFailure(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, begin, commit],
  );

  const label =
    hosts === null || hosts.length === 0
      ? 'Linked hosts'
      : `${String(hosts.length)} linked host${hosts.length === 1 ? '' : 's'}`;
  return (
    <AccessTab name="linked-hosts">
      <div data-linked-hosts="">
        <SettingGroup label={label}>
          {hosts === null && failure === null ? (
            <SettingRow name="Reading the linked hosts…" />
          ) : hosts !== null && hosts.length === 0 ? (
            <SettingRow
              name="No Tail hosts are linked"
              hint="A Tail host on another machine links here once you pair it with a code from `pair --host`. It may link to this machine and do nothing else."
            />
          ) : (
            hosts?.map(host => (
              <LinkedHostRow key={host.id} host={host} busy={busy} onRevoke={() => void revoke(host.id)} />
            ))
          )}
        </SettingGroup>
        {failure === null ? null : (
          <FailureNotice message={failure.message} marks={{ 'data-linked-hosts-failure': '' }} />
        )}
      </div>
    </AccessTab>
  );
}
