/**
 * "SIGNED-IN ACCOUNTS" under one browser identity (Settings › Browser › Identities, the `browsers.identity-accounts` slot).
 * Accounts owns which sign-in lives in which identity, so the tree is read from Accounts' own route
 * (`GET /v1/accounts/sign-in-trees`) and Browsers works nothing out: it only offers the place. Since W1-7 the list is the
 * profile's sign-in TREE (Google → GitHub → another site), every line tagged with its account and the profile. Names and
 * hosts only: nothing here can show a credential or a profile value.
 *
 * Where the route cannot be read (a device that may not see accounts, a daemon that is down) the panel draws NOTHING, never
 * "none noticed": an unreadable list is not an empty one.
 */
import { type ReactNode, useEffect, useState } from 'react';
import type { SignInTree } from '../../../contract/routes/index.ts';
import { type AccountsClient, readSignInTrees } from './accounts-api.ts';
import { SignInTreeView } from './sign-in-tree.tsx';

export function IdentityAccounts({
  client,
  identity,
}: {
  readonly client: AccountsClient;
  readonly identity: string;
}): ReactNode {
  const [tree, setTree] = useState<SignInTree | null>(null);
  useEffect(() => {
    let current = true;
    // Quiet: Settings › Browser mounting this is not the owner acting, so a per-act step-up never prompts for it. A throw
    // anywhere in the chain (a refused read, an answer that does not parse) hides the tree; it never escapes.
    readSignInTrees(client, { quiet: true })
      .then(view => {
        if (current) setTree(view.trees.find(each => each.profile === identity) ?? { profile: identity, nodes: [] });
      })
      .catch(() => {
        if (current) setTree(null);
      });
    return () => {
      current = false;
    };
  }, [client, identity]);
  if (tree === null) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 pt-1" data-identity-accounts={identity}>
      <p className="m-0 text-meta font-semibold text-muted">Signed-in accounts</p>
      {tree.nodes.length === 0 ? (
        <p className="m-0 min-w-0 break-words text-cell text-fg-soft" data-identity-accounts-none="">
          None noticed yet
        </p>
      ) : (
        <SignInTreeView tree={tree} />
      )}
    </div>
  );
}
