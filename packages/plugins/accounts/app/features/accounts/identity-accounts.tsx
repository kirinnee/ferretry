/**
 * "SIGNED-IN ACCOUNTS" under one browser identity (Settings › Browser › Identities, the `browsers.identity-accounts` slot).
 * Accounts owns which sign-in lives in which identity, so the list is read from Accounts' own route
 * (`GET /v1/accounts/identity-links`) and Browsers works nothing out: it only offers the place. Each line is the account's label,
 * who it goes through and the host it signs in at. Names and hosts only: nothing here can show a credential or a profile value.
 *
 * Where the route cannot be read (a device that may not see accounts, a daemon that is down) the panel draws NOTHING, never
 * "none noticed": an unreadable list is not an empty one.
 */
import { type ReactNode, useEffect, useState } from 'react';
import type { IdentityLinkRow } from '../../../contract/routes/index.ts';
import { type AccountsClient, readIdentityLinks } from './accounts-api.ts';

/** One line: `GitHub via Google alice · github.com`. A terminal place has no host to name. */
export function signedInWords(row: IdentityLinkRow): string {
  const host = row.place.kind === 'site' ? row.place.domains[0] : undefined;
  return `${row.account.label}${row.via === undefined ? '' : ` via ${row.via.label}`}${host === undefined ? '' : ` · ${host}`}`;
}

export function IdentityAccounts({
  client,
  identity,
}: {
  readonly client: AccountsClient;
  readonly identity: string;
}): ReactNode {
  const [rows, setRows] = useState<readonly IdentityLinkRow[] | null>(null);
  useEffect(() => {
    let current = true;
    // Quiet: Settings › Browser mounting this is not the owner acting, so a per-act step-up never prompts for it. A throw
    // anywhere in the chain (a refused read, an answer that does not parse, the filter) hides the list; it never escapes.
    readIdentityLinks(client, { quiet: true })
      .then(view => {
        if (current) setRows(view.links.filter(row => row.identity === identity && row.place.kind === 'site'));
      })
      .catch(() => {
        if (current) setRows(null);
      });
    return () => {
      current = false;
    };
  }, [client, identity]);
  if (rows === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 pt-1" data-identity-accounts={identity}>
      <p className="m-0 text-meta font-semibold text-muted">Signed-in accounts</p>
      {rows.length === 0 ? (
        <p className="m-0 min-w-0 break-words text-cell text-fg-soft" data-identity-accounts-none="">
          None noticed yet
        </p>
      ) : (
        <ul className="m-0 flex min-w-0 list-none flex-col gap-1 p-0">
          {rows.map(row => (
            <li
              key={`${row.signIn}:${row.identity}`}
              className="min-w-0 break-words text-cell text-fg-soft"
              data-identity-account=""
            >
              {signedInWords(row)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
