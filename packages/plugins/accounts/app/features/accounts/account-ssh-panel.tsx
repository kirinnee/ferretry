/**
 * AN SSH KEY ACCOUNT (W3-3b): the public key to copy, the servers a ferret may use it for, and the one act that makes a server
 * usable: the OWNER confirming the fingerprint its host key shows. The private key goes in once (pasted into a write-only box, or
 * made here) and is never shown again: a screen reader is told it is hidden, and there is no reveal anywhere.
 *
 * A host key is looked at, shown with its fingerprint to compare against what the owner trusts (the server's own console, their
 * notes), and pinned by a press on that one fingerprint. Nothing pins a host key by itself.
 */
import { ActionButton, browserClipboardWriter, CopyButton, SecretInput, useSecretField } from '@ferretry/app/ui';
import { type ReactNode, useId, useMemo, useState } from 'react';
import {
  parseSshTarget,
  type AccountSummary,
  type HostKey,
  type SshServerSummary,
} from '../../../contract/routes/index.ts';
import { Check, Plus, Trash2 } from '../../shell.tsx';
import {
  addSshServer,
  type AccountsClient,
  lookAtHostKeys,
  pinHostKey,
  putSshKey,
  removeSshServer,
} from './accounts-api.ts';
import { INPUT } from './accounts-parts.tsx';

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : 'That did not work.');

interface Props {
  readonly account: AccountSummary;
  readonly client: AccountsClient;
  readonly busy: boolean;
  readonly onChanged: () => void;
}

export function AccountSshPanel({ account, client, busy, onChanged }: Props): ReactNode {
  const ssh = account.ssh;
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setProblem(null);
    try {
      await work();
      onChanged();
      return true;
    } catch (cause) {
      setProblem(message(cause));
      return false;
    }
  };
  return (
    <section
      aria-label="SSH key"
      className="flex min-w-0 flex-col gap-3"
      data-accounts-ssh-panel={ssh === undefined ? 'empty' : 'keyed'}
    >
      <h4 className="m-0 text-cell font-medium text-fg">SSH key</h4>
      <p className="m-0 text-meta text-muted" data-accounts-ssh-note="">
        Held by this machine’s agent. A ferret can use it for the servers below and can never read it.
      </p>
      {ssh === undefined ? (
        <KeyForm {...{ account, busy, client, run }} />
      ) : (
        <KeyShown {...{ account, busy, client, run }} />
      )}
      {ssh === undefined ? null : <Servers {...{ account, busy, client, run }} />}
      {problem === null ? null : (
        <p className="m-0 text-meta text-err" data-accounts-ssh-problem="" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

interface PartProps {
  readonly account: AccountSummary;
  readonly client: AccountsClient;
  readonly busy: boolean;
  readonly run: (work: () => Promise<unknown>) => Promise<boolean>;
}

/** No key yet: make one here, or paste one into the write-only box. */
function KeyForm({ account, client, busy, run }: PartProps): ReactNode {
  const pasted = useSecretField();
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-ssh-form="">
      <ActionButton
        busyLabel="Making…"
        className="min-h-[44px] self-start"
        data-accounts-ssh-make=""
        disabled={busy}
        icon={<Plus aria-hidden="true" size={14} />}
        onAction={() => run(() => putSshKey(client, account.id, { make: true }))}
        variant="primary"
      >
        Make one
      </ActionButton>
      <p className="m-0 text-meta text-muted">
        Or paste a private key you already have (no passphrase). It is sealed and never shown again.
      </p>
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg" htmlFor={id}>
        Private key
        <SecretInput
          className={`${INPUT} mono max-w-[28rem]`}
          data-accounts-ssh-paste=""
          disabled={busy}
          field={pasted}
          id={id}
        />
      </label>
      <div>
        <ActionButton
          busyLabel="Sealing…"
          className="min-h-[44px]"
          data-accounts-ssh-add=""
          disabled={busy || !pasted.filled}
          onAction={async () => {
            if (await run(() => putSshKey(client, account.id, { privateKey: pasted.read() }))) pasted.clear();
          }}
        >
          Seal this key
        </ActionButton>
      </div>
    </div>
  );
}

/** The public half, to copy, and a way to replace the key. */
function KeyShown({ account, client, busy, run }: PartProps): ReactNode {
  const ssh = account.ssh;
  const write = useMemo(() => browserClipboardWriter(), []);
  const [replacing, setReplacing] = useState(false);
  if (ssh === undefined) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-ssh-key="">
      <div className="flex min-w-0 items-start gap-1">
        <code
          className="mono min-w-0 flex-1 break-all rounded-control border border-border bg-surface-2 p-2 text-meta text-fg"
          data-accounts-ssh-public=""
        >
          {ssh.publicKey}
        </code>
        <CopyButton label="Copy the public key" text={ssh.publicKey} touch write={write} />
      </div>
      <p className="m-0 break-all text-meta text-muted">
        Fingerprint{' '}
        <span className="mono" data-accounts-ssh-fingerprint="">
          {ssh.fingerprint}
        </span>
      </p>
      <p className="m-0 text-meta text-muted">The private key is hidden. There is no way to read it back.</p>
      {replacing ? (
        <div className="flex flex-wrap gap-2">
          <p className="m-0 basis-full text-meta text-err" data-accounts-ssh-replace-warning="" role="alert">
            A new key replaces this one. Every server needs the new public key before it lets a ferret in.
          </p>
          <ActionButton
            busyLabel="Making…"
            className="min-h-[44px]"
            data-accounts-ssh-replace-confirm=""
            disabled={busy}
            onAction={async () => {
              if (await run(() => putSshKey(client, account.id, { make: true }))) setReplacing(false);
            }}
            variant="danger"
          >
            Yes, make a new key
          </ActionButton>
          <button className="kt-btn min-h-[44px]" onClick={() => setReplacing(false)} type="button">
            Keep this key
          </button>
        </div>
      ) : (
        <button
          className="kt-btn min-h-[44px] self-start"
          data-accounts-ssh-replace=""
          disabled={busy}
          onClick={() => setReplacing(true)}
          type="button"
        >
          Make a new key…
        </button>
      )}
    </div>
  );
}

/** The servers, each with its pinned host keys; the owner looks and confirms one fingerprint to pin it. */
function Servers({ account, client, busy, run }: PartProps): ReactNode {
  const servers = account.ssh?.servers ?? [];
  const [target, setTarget] = useState('');
  const typed = target.trim();
  const readable = typed !== '' && parseSshTarget(typed) !== undefined;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-accounts-ssh-servers="">
      <h5 className="m-0 text-cell font-medium text-fg">Servers</h5>
      {servers.length === 0 ? (
        <p className="m-0 text-meta text-muted">None yet. A ferret can only use this key for a server listed here.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {servers.map(server => (
            <li
              className="flex min-w-0 flex-col gap-2 border-b border-border pb-3 last:border-b-0"
              data-accounts-ssh-server={server.id}
              key={server.id}
            >
              <Server {...{ account, busy, client, run, server }} />
            </li>
          ))}
        </ul>
      )}
      <label className="flex min-w-0 flex-col gap-1 text-cell font-medium text-fg">
        Add a server
        <input
          autoCapitalize="off"
          autoComplete="off"
          className={`${INPUT} max-w-[28rem]`}
          data-accounts-ssh-target=""
          disabled={busy}
          onChange={event => setTarget(event.target.value)}
          placeholder="deploy@box.example or deploy@box.example:2222"
          spellCheck={false}
          value={target}
        />
        <span className="text-meta font-normal text-muted">
          {typed === '' || readable ? 'user@host, or user@host:port.' : 'Write it as user@host or user@host:port.'}
        </span>
      </label>
      <div>
        <ActionButton
          busyLabel="Adding…"
          className="min-h-[44px]"
          data-accounts-ssh-server-add=""
          disabled={busy || !readable}
          icon={<Plus aria-hidden="true" size={14} />}
          onAction={async () => {
            if (await run(() => addSshServer(client, account.id, typed))) setTarget('');
          }}
        >
          Add server
        </ActionButton>
      </div>
    </div>
  );
}

function Server({ account, client, busy, run, server }: PartProps & { readonly server: SshServerSummary }): ReactNode {
  const [seen, setSeen] = useState<readonly HostKey[] | null>(null);
  const pinned = server.pinned.length > 0;
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <span className="mono min-w-0 flex-1 break-all text-ui text-fg" data-accounts-ssh-server-target="">
          {server.target}
        </span>
        <button
          aria-label={`Remove server ${server.target}`}
          className="kt-btn min-h-[44px] min-w-[44px]"
          data-accounts-ssh-server-remove=""
          disabled={busy}
          onClick={() => void run(() => removeSshServer(client, account.id, server.id))}
          type="button"
        >
          <Trash2 aria-hidden="true" size={14} />
        </button>
      </div>
      {pinned ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" data-accounts-ssh-pinned="">
          {server.pinned.map(key => (
            <li className="min-w-0 break-all text-meta text-muted" key={key.fingerprint}>
              <Check aria-hidden="true" className="mr-1 inline text-ok" size={14} />
              Pinned {key.type} <span className="mono">{key.fingerprint}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-meta text-warn" data-accounts-ssh-unpinned="">
          Not usable yet: confirm the host key this server shows.
        </p>
      )}
      <div>
        <ActionButton
          busyLabel="Looking…"
          className="min-h-[44px]"
          data-accounts-ssh-look=""
          disabled={busy}
          onAction={async () => {
            await run(async () => setSeen((await lookAtHostKeys(client, account.id, server.id)).seen));
          }}
        >
          {pinned ? 'Look at its host key again' : 'Look at its host key'}
        </ActionButton>
      </div>
      {seen === null ? null : (
        <div className="flex min-w-0 flex-col gap-2" data-accounts-ssh-seen="">
          <p className="m-0 text-meta text-muted">
            This is what {server.host} shows right now. Compare a fingerprint with one you trust (the server’s own
            console, or your notes) before you pin it. Pin only a fingerprint that matches.
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {seen.map(key => (
              <li className="flex min-w-0 flex-col gap-1" data-accounts-ssh-seen-key={key.type} key={key.fingerprint}>
                <span className="mono min-w-0 break-all text-meta text-fg">
                  {key.type} {key.fingerprint}
                </span>
                <ActionButton
                  busyLabel="Pinning…"
                  className="min-h-[44px] self-start"
                  data-accounts-ssh-pin=""
                  disabled={busy || server.pinned.some(each => each.fingerprint === key.fingerprint)}
                  onAction={async () => {
                    if (await run(() => pinHostKey(client, account.id, server.id, key.fingerprint))) setSeen(null);
                  }}
                  variant="primary"
                >
                  This matches: pin it
                </ActionButton>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
