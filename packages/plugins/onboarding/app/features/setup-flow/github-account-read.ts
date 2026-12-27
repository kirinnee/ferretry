/**
 * WHETHER A GITHUB ACCOUNT IS ALREADY CONNECTED, for the closing page's small "Connect GitHub" card: with one there, the card goes
 * (it offers what is done). Onboarding imports nothing of Git accounts: this is its own quiet read of the route Projects also reads.
 * A read that is refused for the passkey, or fails, answers `unknown` and the card stays: it never hides on a guess.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useState } from 'react';
import { z } from 'zod';

/** reading: asked, not answered · there: at least one account is connected · none · unknown: the read was refused or failed. */
export type GithubAccountRead = 'reading' | 'there' | 'none' | 'unknown';

/** Another plugin's route, called by key (Projects does the same): a daemon with Git accounts off refuses it, and the page then says `unknown`. */
const ACCOUNTS_ROUTE = 'GET /v1/git-accounts';

const AccountsSchema = z.array(z.looseObject({ id: z.string().min(1) }));

/** Reads once `active` (the run reached its end); asked again for a new run, and when `returns` goes up (the machine is back). */
export function useGithubAccountRead(
  client: Pick<PluginClient, 'call'> | undefined,
  active: boolean,
  returns: number,
): GithubAccountRead {
  const [read, setRead] = useState<GithubAccountRead>('reading');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `returns` asks again; its value is not read.
  useEffect(() => {
    if (!active) {
      setRead('reading');
      return;
    }
    if (client === undefined) {
      setRead('unknown');
      return;
    }
    let live = true;
    client.call(ACCOUNTS_ROUTE, { quiet: true }).then(
      answer => {
        const parsed = AccountsSchema.safeParse(answer);
        if (live) setRead(parsed.success ? (parsed.data.length > 0 ? 'there' : 'none') : 'unknown');
      },
      () => live && setRead(known => (known === 'reading' ? 'unknown' : known)),
    );
    return () => {
      live = false;
    };
  }, [client, active, returns]);
  return read;
}
