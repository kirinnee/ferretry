/**
 * WHERE ONE ACCOUNT LIVES: the browser identities its sign-ins are live in ("Lives in: work (via Google alice), seen
 * 2h ago"), read from Accounts' own graph (`GET /v1/accounts/identity-links`) and never from the browser. Each line has
 * "Forget this link", which takes the graph's edge and only the edge: the account, its sign-in and the login inside the
 * browser identity all stay. A forgotten pair stays forgotten until the owner chooses "Link again" here.
 *
 * Names, places and times only: nothing on this panel can show a credential, a token or what a browser profile holds.
 */
import { relativeTime } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { AccountSummary, ForgottenEdge, IdentityLinkRow, SignInSummary } from '../../../contract/routes/index.ts';
import { placeTitle } from '../../lib/accounts-screen.ts';
import { failureWords } from '../../lib/sign-in-rules.ts';
import { type AccountsClient, forgetIdentityLink, linkIdentityAgain, readIdentityLinks } from './accounts-api.ts';

/** How the graph came to know it, in the owner's words. */
const HOW_WORDS: Readonly<Record<IdentityLinkRow['how'], string>> = {
  filled: 'after a saved sign-in',
  'provider-round-trip': 'after signing in through the provider',
  owner: 'you said so',
};

export const FORGOT_WORDS =
  'Forgot that link. The account, its sign-in and the login in the browser are all still there.';

type Reading =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly links: readonly IdentityLinkRow[]; readonly forgotten: readonly ForgottenEdge[] }
  | { readonly kind: 'unavailable'; readonly why: string };

export function AccountLivesIn({
  account,
  client,
  signIns = [],
}: {
  readonly account: AccountSummary;
  readonly client: AccountsClient;
  /** The account's sign-ins, to name the site each forgotten link restores; a sign-in not listed is named by its id. */
  readonly signIns?: readonly SignInSummary[];
}): ReactNode {
  const [reading, setReading] = useState<Reading>({ kind: 'reading' });
  const [forgetting, setForgetting] = useState<string | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ readonly ok: boolean; readonly words: string } | undefined>(undefined);

  const load = useCallback((): (() => void) => {
    let current = true;
    readIdentityLinks(client, { quiet: true }).then(
      view => {
        if (current) setReading({ kind: 'ready', links: view.links, forgotten: view.forgotten ?? [] });
      },
      (cause: unknown) => {
        if (current) setReading({ kind: 'unavailable', why: failureWords(cause) });
      },
    );
    return () => {
      current = false;
    };
  }, [client]);
  useEffect(() => load(), [load]);

  const forget = (row: IdentityLinkRow): void => {
    setForgetting(`${row.signIn}:${row.identity}`);
    setOutcome(undefined);
    forgetIdentityLink(client, row.signIn, row.identity).then(
      () => {
        setForgetting(null);
        setOutcome({ ok: true, words: FORGOT_WORDS });
        load();
      },
      (cause: unknown) => {
        setForgetting(null);
        setOutcome({ ok: false, words: failureWords(cause) });
      },
    );
  };

  const linkAgain = (row: ForgottenEdge): void => {
    setLinking(`${row.signIn}:${row.identity}`);
    setOutcome(undefined);
    linkIdentityAgain(client, row.signIn, row.identity, row.forgottenAt).then(
      () => {
        setLinking(null);
        setOutcome({ ok: true, words: 'Linked again because you chose it.' });
        load();
      },
      (cause: unknown) => {
        setLinking(null);
        setOutcome({ ok: false, words: failureWords(cause) });
      },
    );
  };

  if (reading.kind === 'reading') return null;
  const siteOf = (signIn: ForgottenEdge['signIn']): string => {
    const known = signIns.find(each => each.id === signIn);
    return known === undefined ? signIn : placeTitle(known.place);
  };
  const mine = reading.kind === 'ready' ? reading.links.filter(row => row.account.id === account.id) : [];
  const held = reading.kind === 'ready' ? reading.forgotten.filter(row => account.signIns?.includes(row.signIn)) : [];
  return (
    <section
      aria-label="Where this account lives"
      className="flex min-w-0 flex-col gap-2"
      data-accounts-lives-in={account.id}
    >
      {reading.kind === 'unavailable' ? (
        <p className="m-0 min-w-0 break-words text-cell text-muted" data-accounts-lives-in-unavailable="">
          Where this account lives cannot be shown: {reading.why}
        </p>
      ) : mine.length === 0 ? (
        <p className="m-0 min-w-0 break-words text-cell text-muted" data-accounts-lives-in-none="">
          Lives in: no browser identity yet. It is noticed the first time a ferret signs in with it.
        </p>
      ) : (
        <ul aria-label="Browser identities" className="m-0 flex list-none flex-col gap-2 p-0">
          {mine.map(row => (
            <li
              key={`${row.signIn}:${row.identity}`}
              className="flex min-w-0 flex-col gap-1"
              data-accounts-lives-in-link={`${row.signIn}:${row.identity}`}
            >
              <p className="m-0 min-w-0 break-words text-ui text-fg" data-accounts-lives-in-line="">
                Lives in: <code className="mono">{row.identity}</code>
                {row.via === undefined ? '' : ` (via ${row.via.label})`}, seen {relativeTime(row.seenAt)}
              </p>
              <p className="m-0 min-w-0 break-words text-meta text-muted" data-accounts-lives-in-detail="">
                {placeTitle(row.place)} · noticed {HOW_WORDS[row.how]}
              </p>
              <div>
                <button
                  aria-label={`Forget that ${account.label} lives in ${row.identity}`}
                  className="kt-btn min-h-[44px]"
                  data-accounts-lives-in-forget=""
                  disabled={forgetting !== null || linking !== null}
                  onClick={() => forget(row)}
                  type="button"
                >
                  {forgetting === `${row.signIn}:${row.identity}` ? 'Forgetting…' : 'Forget this link'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {held.length === 0 ? null : (
        <ul aria-label="Forgotten browser identities" className="m-0 flex list-none flex-col gap-2 p-0">
          {held.map(row => (
            <li
              key={`${row.signIn}:${row.identity}`}
              className="flex min-w-0 flex-col gap-1"
              data-accounts-lives-in-forgotten=""
            >
              <p className="m-0 min-w-0 whitespace-normal text-cell text-muted [overflow-wrap:anywhere]">
                Forgotten: <code className="mono">{siteOf(row.signIn)}</code> in{' '}
                <code className="mono">{row.identity}</code>. Future sign-ins keep this link forgotten.
              </p>
              <div>
                <button
                  aria-label={`Link again: ${siteOf(row.signIn)} to ${row.identity}`}
                  className="kt-btn !h-auto min-h-[44px] max-w-full !whitespace-normal py-2 text-left [overflow-wrap:anywhere]"
                  data-accounts-lives-in-link-again=""
                  disabled={forgetting !== null || linking !== null}
                  onClick={() => linkAgain(row)}
                  type="button"
                >
                  {linking === `${row.signIn}:${row.identity}` ? 'Linking…' : `Link again: ${siteOf(row.signIn)}`}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {outcome === undefined ? null : (
        <p
          className={`m-0 min-w-0 break-words text-ui ${outcome.ok ? 'text-muted' : 'text-err'}`}
          data-accounts-lives-in-outcome={outcome.ok ? 'forgotten' : 'failed'}
          role={outcome.ok ? 'status' : 'alert'}
        >
          {outcome.words}
        </p>
      )}
    </section>
  );
}
