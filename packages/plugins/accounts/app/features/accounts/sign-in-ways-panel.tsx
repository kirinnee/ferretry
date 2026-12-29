/**
 * "SITES FERRETRY KNOWS THE STEPS OF" (Settings › Accounts, a quiet part under the rest). One row per exact start address:
 * the address whole, its steps in words, when a sign-in along them last worked, and Forget. Empty: nothing is drawn.
 *
 * It shows names only, because the steps hold none: "Never what you typed." Forget takes effect at once, asks nothing
 * twice, and removes only the steps (never an account); a refused one puts the row back with a sentence. A list that
 * cannot be read says so in one sentence, never "none"; a device that may not see accounts draws nothing.
 */
import { relativeTime } from '@ferretry/app';
import { type ReactNode, useEffect, useState } from 'react';
import {
  SIGN_IN_WAYS_FORGET_NOTE,
  SIGN_IN_WAYS_NEVER,
  SIGN_IN_WAYS_TITLE,
  type SignInWayRow,
  signInWayWords,
} from '../../../contract/routes/index.ts';
import { type AccountsClient, forgetSignInWay, readSignInWays } from './accounts-api.ts';

const codeOf = (error: unknown): string | undefined =>
  error !== null && typeof error === 'object' ? (error as { readonly code?: string }).code : undefined;

/** The one sentence for a list the daemon could not read. */
export const SIGN_IN_WAYS_UNREADABLE = 'The steps Ferretry keeps for sites cannot be read right now.';
/** What a refused Forget says; the row is back where it was. */
export const SIGN_IN_WAYS_REFUSED = 'Could not forget those steps. They are still kept.';

export function SignInWaysPanel({ client }: { readonly client: AccountsClient }): ReactNode {
  const [ways, setWays] = useState<readonly SignInWayRow[] | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    // Quiet: Settings opening this is not the owner acting, so a per-act step-up never prompts for it.
    readSignInWays(client, { quiet: true }).then(
      view => {
        if (live) setWays(view.ways);
      },
      error => {
        if (live && codeOf(error) === 'sign_in_ways_unreadable') setUnreadable(true);
      },
    );
    return () => {
      live = false;
    };
  }, [client]);

  const forget = (way: SignInWayRow): void => {
    const before = ways ?? [];
    setNote(null);
    setWays(before.filter(each => each.start !== way.start));
    forgetSignInWay(client, way.start).catch(() => {
      // Put back where it was, newest worked first, and say so.
      setWays(now => [...(now ?? []), way].sort((a, b) => Date.parse(b.workedAt) - Date.parse(a.workedAt)));
      setNote(SIGN_IN_WAYS_REFUSED);
    });
  };

  if (unreadable)
    return (
      <section className="flex min-w-0 flex-col gap-2" data-accounts-sign-in-ways="">
        <h4 className="m-0 text-cell font-medium text-fg">{SIGN_IN_WAYS_TITLE}</h4>
        <p className="m-0 text-meta text-err" data-accounts-sign-in-ways-unreadable="" role="alert">
          {SIGN_IN_WAYS_UNREADABLE}
        </p>
      </section>
    );
  if (ways === null || (ways.length === 0 && note === null)) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2" data-accounts-sign-in-ways="">
      <h4 className="m-0 text-cell font-medium text-fg">{SIGN_IN_WAYS_TITLE}</h4>
      <p className="m-0 text-meta text-muted">
        {SIGN_IN_WAYS_NEVER} {SIGN_IN_WAYS_FORGET_NOTE}
      </p>
      <ul className="m-0 flex min-w-0 list-none flex-col p-0">
        {ways.map(way => (
          <li
            key={way.start}
            className="flex min-w-0 items-center gap-2 border-t border-border py-2"
            data-sign-in-way={way.start}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <code className="mono min-w-0 break-all text-cell text-fg" data-sign-in-way-address="">
                {way.start}
              </code>
              <span className="min-w-0 break-words text-meta text-fg-soft" data-sign-in-way-steps="">
                {signInWayWords(way.steps)}
              </span>
              <span className="text-meta text-muted">last worked {relativeTime(way.workedAt)}</span>
            </div>
            <button
              aria-label={`Forget the steps of ${way.start}`}
              className="kt-btn min-h-[44px] min-w-[44px] shrink-0"
              data-sign-in-way-forget=""
              onClick={() => forget(way)}
              type="button"
            >
              Forget
            </button>
          </li>
        ))}
      </ul>
      {note === null ? null : (
        <p className="m-0 text-meta text-err" data-sign-in-ways-note="" role="alert">
          {note}
        </p>
      )}
    </section>
  );
}
