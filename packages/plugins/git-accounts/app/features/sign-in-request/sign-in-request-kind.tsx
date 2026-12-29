/**
 * GIT ACCOUNTS' REQUEST KIND: how "GitHub @<login> needs signing in" joins the one Requests modal Asks owns (owner, 28 Dec 2026: "its login
 * AND perms -- all are requests"). Ferrets cannot push or open pull requests with an account GitHub no longer accepts, so the owner is told
 * in the window, not only on the first page.
 *
 * This is the ONE card that draws this key: the Agenda's own kind for a right question leaves a notice of this plugin out (it is a notice,
 * and its yes gives no right), so nothing else lists it.
 *
 * THE CARD DRAWS NOTHING TO TYPE. It says in the daemon's own words which account and what to do, and has ONE button that opens the page
 * where the sign-in already is (Settings › GitHub). The device flow, its short code and the consent words stay on that page; no code, token
 * or address is drawn, read or kept here. The daemon closes the notice when the account is signed in again, so an answer on one device is
 * gone on every device. The words are the daemon's (`raisedBy: daemon` is part of what makes the row a Request), never a ferret's.
 *
 * With Agenda off its list is not served: no card, and the first page's own line plus the machine's "Waiting on you" page still say it.
 */
import {
  type BackgroundViewProps,
  DaemonCallError,
  daemonSettingsHref,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  useOptionalRouter,
  useRegisterRequestKind,
} from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { z } from 'zod';

/** The Agenda's machine-wide list and one whole ask, called by route key (the half declares no route of another plugin). */
export const ASK_LIST_ROUTE = 'GET /v1/agenda/asks';
export const ASK_ONE_ROUTE = 'GET /v1/agenda/asks/:ask';

/** Who raises the notice, and how its key starts (`git-accounts.signed-out:<accountId>:<ms>`). */
export const GIT_ACCOUNTS_RAISER = 'git-accounts';
export const SIGNED_OUT_KEY_PREFIX = 'git-accounts.signed-out:';

/** Only the Requests of this machine that are open. */
export const SIGN_IN_LIST_QUERY = { state: 'open', in: 'machine', requests: 'only', limit: '200' } as const;

/** After a code and a right question: pushes wait on it, but nothing runs out. */
const SIGNED_OUT_RANK = 0.9;

const RowSchema = z.looseObject({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
  title: z.string().optional(),
  type: z.string().optional(),
  raiser: z.string().optional(),
  at: z.string(),
});
const WholeSchema = z.looseObject({
  title: z.string(),
  why: z.string(),
  raiseKey: z.string().optional(),
  state: z.string(),
  version: z.number(),
});

/** The listed rows this plugin raised; a row this build cannot read is skipped, never fatal. */
export function gitAccountRows(
  page: unknown,
): readonly { readonly id: string; readonly at: string; readonly title?: string }[] {
  const rows = z.looseObject({ rows: z.array(z.unknown()) }).parse(page).rows;
  return rows.flatMap(each => {
    const row = RowSchema.safeParse(each);
    // A signed-out account is a NOTICE; a merge, a push, a GitHub command are right questions (janely's kind) and never this kind's, not even as a card it could not read.
    return row.success && row.data.raiser === GIT_ACCOUNTS_RAISER && row.data.type === 'notice'
      ? [{ id: row.data.id, at: row.data.at, ...(row.data.title === undefined ? {} : { title: row.data.title }) }]
      : [];
  });
}

/** The card one signed-out account draws: the daemon's title and first line, and where the sign-in is done. */
export function SignedOutRequestCard({
  title,
  why,
  onOpen,
}: {
  readonly title: string;
  readonly why: string;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-git-signed-out-request="">
      <p className="m-0 min-w-0 break-words text-ui" data-git-signed-out-title="">
        {title}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-git-signed-out-why="">
        {why}
      </p>
      <RequestButtons>
        <Button data-git-signed-out-open="" onClick={onOpen} type="button">
          Open GitHub sign-in
        </Button>
      </RequestButtons>
    </div>
  );
}

/** The plugin that serves the Agenda's list does not run on this machine (the client never sent the call). */
const isPluginPaused = (reason: unknown): boolean =>
  reason instanceof DaemonCallError && reason.code === 'plugin_paused';

/** The machine answered that this ask is not there (closed and gone meanwhile). */
const isNoSuchAsk = (reason: unknown): boolean => reason instanceof DaemonCallError && reason.status === 404;

/**
 * What Open does to the window: the page it opens must be free, so the whole batch is put off as Later does and the bar keeps the line until the
 * daemon closes the ask. The host gives `later` (one function beside `onDone`); until it does, the card is only marked done, as before. ONE line to swap.
 */
const openAndLater = (hooks: { readonly onDone: () => void; readonly later?: () => void }): void => {
  if (hooks.later === undefined) hooks.onDone();
  else hooks.later();
};

/** What a card says when its ask could not be read: it is there, and the page has it. */
const UNREAD_WORDS = "Couldn't read it. Open the page to see it.";

type KindClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** The kind over one machine's client. `open` goes to Settings › GitHub, where the account is signed in again. */
export function gitSignedOutKind(client: KindClient, open: () => void): RequestKind {
  return {
    list: async () => {
      let page: unknown;
      try {
        page = await client.call(ASK_LIST_ROUTE, { query: SIGN_IN_LIST_QUERY, quiet: true });
      } catch (reason) {
        // Agenda is off on this machine (its list is not served): nothing to list, and the machine's own page still draws the row. Any other failure
        // THROWS: a kind that throws keeps what it last listed, so a hiccup of the line never reads as "all gone" and never opens what was put off.
        if (isPluginPaused(reason)) return [];
        throw reason;
      }
      const read = await Promise.all(
        gitAccountRows(page).map(async row => {
          try {
            const parsed = WholeSchema.safeParse(
              await client.call(ASK_ONE_ROUTE, { params: { ask: row.id }, quiet: true }),
            );
            // An ask of a shape this build cannot read (a newer machine may ask what this app does not know) stands as the same small card: the way to its page still works.
            return parsed.success ? { row, whole: parsed.data } : { row, failed: parsed.error };
          } catch (reason) {
            // Only "there is no such ask" drops it (it was closed meanwhile). Any other failed read leaves THAT ask as a small card (below); only the LIST failing throws, so one ask that never reads cannot hide a new one, not even when it is the only one.
            if (isNoSuchAsk(reason)) return undefined;
            return { row, failed: reason };
          }
        }),
      );
      return read.flatMap((each): RequestCard[] => {
        if (each === undefined) return [];
        if ('failed' in each) {
          // The one that could not be read stands from its list row: its title, "Couldn't read it", and the way to the page. No button that answers.
          return [
            {
              key: each.row.id,
              ask: each.row.id,
              pending: true,
              // Words and one button that opens a page: no field, no value, no code, so it may stand whole in a chat and on an item too.
              anywhere: true,
              rank: SIGNED_OUT_RANK,
              raisedAt: each.row.at,
              version: 'unread',
              title: each.row.title ?? 'Sign-in request',
              render: hooks => (
                <SignedOutRequestCard
                  onOpen={() => {
                    open();
                    openAndLater(hooks);
                  }}
                  title={each.row.title ?? 'Sign-in request'}
                  why={UNREAD_WORDS}
                />
              ),
            },
          ];
        }
        const { row, whole } = each;
        if (whole.state !== 'open' || whole.raiseKey?.startsWith(SIGNED_OUT_KEY_PREFIX) !== true) return [];
        return [
          {
            key: row.id,
            ask: row.id,
            pending: true,
            // Words and one button that opens a page: no field, no value, no code, so it may stand whole in a chat and on an item too.
            anywhere: true,
            raisedAsNotice: true,
            rank: SIGNED_OUT_RANK,
            raisedAt: row.at,
            version: String(whole.version),
            title: whole.title,
            render: hooks => (
              <SignedOutRequestCard
                onOpen={() => {
                  open();
                  openAndLater(hooks);
                }}
                title={whole.title}
                why={whole.why}
              />
            ),
          },
        ];
      });
    },
    subscribe: changed => client.subscribe?.(AsksChangedV2, changed) ?? (() => undefined),
  };
}

/** Mounted once per paired machine (`shell.background`): gives that machine's signed-out accounts to the window. Draws nothing. */
export function GitSignedOutRequestSource({ daemon, client }: BackgroundViewProps) {
  const router = useOptionalRouter();
  const kind = useMemo(
    () => gitSignedOutKind(client, () => router?.navigate(daemonSettingsHref(daemon, 'git-accounts', 'accounts'))),
    [client, daemon, router],
  );
  useRegisterRequestKind(daemon, 'git-accounts.signed-out', kind);
  return null;
}
