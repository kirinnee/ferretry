/**
 * The live, daemon-bound Accounts surface (sign-ins and 2FA keys).
 *
 * Like the saved-logins surface it owns no module cache: an account belongs to a machine, and the app shell builds this
 * half once per machine with that machine's client, so a new client is a new load; a load that failed is a stated refusal
 * rather than "no accounts". Every write goes out through a person route and the list is read again afterwards, so the
 * screen is what the daemon holds. Look-alikes and the defaults file are best effort: when either cannot be read the
 * screen says so (defaults) or shows no banner (look-alikes), and the list still stands.
 */

import type {
  AccountId,
  AccountList,
  PutAccountDefaultRequest,
  TwoFactorStageId,
} from '../../../contract/routes/index.ts';
import { ConfirmToSee, Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isStepUpRefusal } from '../../lib/step-up-refusal.ts';
import type { DefaultsRead } from '../../lib/accounts-screen.ts';
import type { RuleAsk } from '../../lib/sign-in-rules.ts';
import { readDefaults } from '../../shell.tsx';
import {
  type AccountsClient,
  addSignIn,
  addTwoFactorKey,
  archiveAccount,
  unarchiveAccount,
  decideProposal,
  keepApart,
  mergeAccounts,
  putAccount,
  putAccountDefault,
  readAccountsWithArchived,
  putSignIn,
  readLookAlike,
  readGitAccounts,
  readHealth,
  removeAccount,
  removeSignIn,
  removeTwoFactorKey,
} from './accounts-api.ts';
import type { AccountOps } from './accounts-parts.tsx';
import { AccountsScreen } from './accounts-screen.tsx';

import type { AccountsHealth } from '../../../contract/routes/health.ts';
import type { GitAccountsView } from '../../../contract/git-view.ts';

interface Loaded {
  readonly list: AccountList;
  readonly lookAlike: readonly (readonly AccountId[])[];
  readonly defaults: DefaultsRead;
  /** The Git accounts' public facts; absent when they could not be read (the list then draws none, and says nothing of them). */
  readonly git: GitAccountsView | undefined;
}

const message = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

async function readAll(client: AccountsClient, pressed = false): Promise<Loaded> {
  const list = await readAccountsWithArchived(client, pressed ? { quiet: false } : {});
  const [lookAlike, defaults, git] = await Promise.all([
    readLookAlike(client).then(
      found => found.groups,
      () => [],
    ),
    readDefaults(client).catch(
      (): DefaultsRead => ({
        kind: 'unreadable',
        why: 'This daemon would not show accounts.yaml',
      }),
    ),
    readGitAccounts(client, pressed ? { quiet: false } : {}).then(
      found => (found.available ? found : undefined),
      () => undefined,
    ),
  ]);
  return { list, lookAlike, defaults, git };
}

export function AccountsSurface({
  client: given,
  addKey,
  askPasskey,
  withKeys = true,
}: {
  /** The machine's client (the shell builds the half per machine). */
  readonly client: AccountsClient;
  /** Asks for the passkey bound to a staged seed. Absent when this machine or this browser cannot save a seed. */
  readonly addKey?: (stage: TwoFactorStageId, words: string) => Promise<boolean>;
  /** Asks for the passkey bound to a staged sign-in rule. Absent where nothing can ask: no rule can then be widened. */
  readonly askPasskey?: RuleAsk;
  /** Whether this machine has 2FA keys; false hides their tab. */
  readonly withKeys?: boolean;
}) {
  const [client, setClient] = useState<AccountsClient | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  /** The health answer and the list revision that asked for it: an answer for an older list is never shown. */
  const [healthRead, setHealthRead] = useState<{ readonly for: Loaded; readonly value: AccountsHealth | null } | null>(
    null,
  );
  /** undefined while THIS revision's scan runs, null when it could not be: the list never waits for it. */
  const health: AccountsHealth | null | undefined =
    healthRead !== null && healthRead.for === loaded ? healthRead.value : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ readonly reason: string; readonly stepUp: boolean } | null>(null);
  /** How many times the owner pressed "Confirm it's you to see this"; the read after a press is theirs. */
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let current = true;
    setClient(null);
    setLoaded(null);
    setHealthRead(null);
    setError(null);
    setFailure(null);
    void Promise.resolve(given)
      .then(async next => {
        const all = await readAll(next, reads > 0);
        if (!current) return;
        setClient(next);
        setLoaded(all);
      })
      .catch(cause => {
        if (current) setFailure({ reason: message(cause), stepUp: isStepUpRefusal(cause) });
      });
    return () => {
      current = false;
    };
  }, [given, reads]);

  useEffect(() => {
    if (client === null || loaded === null) return;
    let current = true;
    const revision = loaded;
    void readHealth(client).then(
      found => {
        if (current) setHealthRead({ for: revision, value: found });
      },
      () => {
        if (current) setHealthRead({ for: revision, value: null });
      },
    );
    return () => {
      current = false;
    };
  }, [client, loaded]);

  const refresh = useCallback(async (): Promise<void> => {
    if (client === null) return;
    try {
      setLoaded(await readAll(client));
    } catch (cause) {
      setError(message(cause));
    }
  }, [client]);

  /** Runs one write, reads again so the screen is what the daemon holds, and says whether it took. */
  const write = useCallback(
    async (action: (next: AccountsClient) => Promise<unknown>): Promise<boolean> => {
      if (client === null) return false;
      setBusy(true);
      setError(null);
      try {
        await action(client);
      } catch (cause) {
        setError(message(cause));
        return false;
      } finally {
        setBusy(false);
      }
      await refresh();
      return true;
    },
    [client, refresh],
  );

  const ops = useMemo<AccountOps>(
    () => ({
      putAccount: (id, body) => write(next => putAccount(next, id, body)),
      removeAccount: id => write(next => removeAccount(next, id)),
      archive: id => write(next => archiveAccount(next, id)),
      unarchive: id => write(next => unarchiveAccount(next, id)),
      addSignIn: (id, body) => write(next => addSignIn(next, id, body)),
      putSignIn: (id, body) => write(next => putSignIn(next, id, body)),
      removeSignIn: id => write(next => removeSignIn(next, id)),
      decide: (id, proposalId, decision) => write(next => decideProposal(next, id, proposalId, decision)),
      addKey: (id, body) => write(next => addTwoFactorKey(next, id, body)),
      removeKey: (id, key) => write(next => removeTwoFactorKey(next, id, key)),
      merge: (keep, from) => write(next => mergeAccounts(next, keep, from)),
      apart: (one, other) => write(next => keepApart(next, one, other)),
      setDefault: (body: PutAccountDefaultRequest) => write(next => putAccountDefault(next, body)),
    }),
    [write],
  );

  if (failure?.stepUp === true)
    return (
      <section className="kt-panel p-panel" role="status" aria-label="Accounts need your passkey">
        <h3 className="m-0 text-row font-semibold text-fg">Accounts</h3>
        <div className="mt-2">
          <ConfirmToSee
            line="This machine wants your passkey before it shows its accounts."
            onConfirm={() => setReads(n => n + 1)}
          />
        </div>
      </section>
    );
  if (failure !== null)
    return (
      <section className="kt-panel p-panel" role="status" aria-label="Accounts unavailable">
        <h3 className="m-0 text-row font-semibold text-fg">Accounts unavailable</h3>
        <p className="mb-0 mt-1 text-cell leading-base text-muted">
          This browser could not read this daemon’s accounts: {failure.reason}. That is not the same as having none, and
          Ferretry will not show it as one.
        </p>
      </section>
    );

  if (loaded === null || client === null) return <Loading kind="page" label="Reading this daemon’s accounts…" />;

  return (
    <AccountsScreen
      addKey={addKey}
      withKeys={withKeys}
      busy={busy}
      client={client}
      defaults={loaded.defaults}
      git={loaded.git}
      error={error}
      list={loaded.list}
      health={health}
      lookAlike={loaded.lookAlike}
      onNavigate={() => setError(null)}
      onRefresh={() => void refresh()}
      ops={ops}
      rules={{ client, askPasskey }}
    />
  );
}
