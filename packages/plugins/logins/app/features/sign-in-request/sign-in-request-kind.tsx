/**
 * LOGINS' REQUEST KIND: how "<login> needs signing in again" and "Sign-ins end soon" join the one Requests modal Asks owns (owner, 28 Dec
 * 2026: "its login AND perms -- all are requests"). A ferret on a login that ended stands still, so the owner is told in the window.
 *
 * THE CARD DRAWS NOTHING TO TYPE. It says in the daemon's own words what stopped, and has ONE button that opens the page where the sign-in
 * already is (Settings › Logins, at the login itself when the raise key names it). No code, key or address is drawn, read or kept here: the
 * harness's own sign-in runs on that page, and the daemon closes the request when the login works again, so an answer on one device is
 * gone on every device. The words are the daemon's (`raisedBy: daemon` is part of what makes the row a Request), never a ferret's.
 *
 * A QUIET LOGIN IS NO WINDOW. A login that ended while no ferret waits for it is raised below `ENDED_BLOCKING_URGENCY`: it stays in the lists
 * and on the login's page, and this kind does not draw it. The urgency is read off the ask, never a word inside it.
 *
 * With Agenda off its list is not served: no card, and the machine's own "Waiting on you" page still draws the row.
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
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { z } from 'zod';
import { ENDED_BLOCKING_URGENCY } from '../../../contract/ended-urgency.ts';
import { Button } from '../../ui.ts';

/** The Agenda's machine-wide list and one whole ask, called by route key (the half declares no route of another plugin). */
export const ASK_LIST_ROUTE = 'GET /v1/agenda/asks';
export const ASK_ONE_ROUTE = 'GET /v1/agenda/asks/:ask';

/** Who raises the asks, and how the ended-login key starts (`logins.login-ended:<loginId>:<signIn>`). */
export const LOGINS_RAISER = 'logins';
export const ENDED_KEY_PREFIX = 'logins.login-ended:';

/** Only the Requests of this machine that are open. */
export const SIGN_IN_LIST_QUERY = { state: 'open', in: 'machine', requests: 'only', limit: '200' } as const;

/** A login's own ferret waits (so it comes first); "ends soon" can wait a little. */
const ENDED_RANK = 0.8;
const SOON_RANK = 1;

const RowSchema = z.looseObject({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
  title: z.string().optional(),
  raiser: z.string().optional(),
  urgency: z.number(),
  requestKey: z.string().optional(),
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
export function loginRows(page: unknown): readonly z.infer<typeof RowSchema>[] {
  const rows = z.looseObject({ rows: z.array(z.unknown()) }).parse(page).rows;
  return rows.flatMap(each => {
    const row = RowSchema.safeParse(each);
    return row.success && row.data.raiser === LOGINS_RAISER ? [row.data] : [];
  });
}

/** What an ask is to this window: an ended login that blocks a ferret, the ahead-of-time request (no key), or nothing. */
export function loginCardOf(
  row: Pick<z.infer<typeof RowSchema>, 'urgency'>,
  raiseKey: string | undefined,
): { readonly kind: 'ended'; readonly login: string } | { readonly kind: 'soon' } | undefined {
  if (raiseKey === undefined) return { kind: 'soon' };
  if (!raiseKey.startsWith(ENDED_KEY_PREFIX) || row.urgency < ENDED_BLOCKING_URGENCY) return undefined;
  // `<loginId>:<signIn>`: a login id has no colon, so the last one splits it.
  const rest = raiseKey.slice(ENDED_KEY_PREFIX.length);
  const login = rest.slice(0, Math.max(0, rest.lastIndexOf(':')));
  return login === '' ? undefined : { kind: 'ended', login };
}

/** The card one sign-in Request draws: the daemon's title and first line, and where the sign-in is done. */
export function LoginRequestCard({
  title,
  why,
  onOpen,
}: {
  readonly title: string;
  readonly why: string;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-login-request="">
      <p className="m-0 min-w-0 break-words text-ui" data-login-request-title="">
        {title}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-login-request-why="">
        {why}
      </p>
      <RequestButtons>
        <Button data-login-request-open="" onClick={onOpen} type="button">
          Open Logins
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

/** The kind over one machine's client. `open(login)` goes to Settings › Logins, at that login when one is named. */
export function loginSignInKind(client: KindClient, open: (login: string | undefined) => void): RequestKind {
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
        loginRows(page).map(async row => {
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
          if (each.row.urgency < ENDED_BLOCKING_URGENCY) return [];
          // The one that could not be read stands from its list row: its title, "Couldn't read it", and the way to the page. No button that answers.
          return [
            {
              key: each.row.id,
              ask: each.row.id,
              pending: true,
              // Words and one button that opens a page: no field, no value, no code, so it may stand whole in a chat and on an item too.
              anywhere: true,
              rank: SOON_RANK,
              raisedAt: each.row.at,
              version: 'unread',
              title: each.row.title ?? 'Sign-in request',
              render: hooks => (
                <LoginRequestCard
                  onOpen={() => {
                    open(undefined);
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
        const card = whole.state === 'open' ? loginCardOf(row, whole.raiseKey) : undefined;
        if (card === undefined) return [];
        return [
          {
            key: row.id,
            ask: row.id,
            pending: true,
            // Words and one button that opens a page: no field, no value, no code, so it may stand whole in a chat and on an item too.
            anywhere: true,
            ...(card.kind === 'ended' ? { raisedAsNotice: true as const } : {}),
            rank: card.kind === 'ended' ? ENDED_RANK : SOON_RANK,
            raisedAt: row.at,
            version: String(whole.version),
            title: whole.title,
            render: hooks => (
              <LoginRequestCard
                onOpen={() => {
                  open(card.kind === 'ended' ? card.login : undefined);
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

/** Mounted once per paired machine (`shell.background`): gives that machine's login Requests to the window. Draws nothing. */
export function LoginSignInRequestSource({ daemon, client }: BackgroundViewProps) {
  const router = useOptionalRouter();
  const kind = useMemo(
    () =>
      loginSignInKind(client, login => {
        const page = daemonSettingsHref(daemon, 'logins', 'logins');
        const machine = encodeURIComponent(daemon);
        router?.navigate(
          login === undefined ? page : `${page}#machines/${machine}/sign-ins/${encodeURIComponent(login)}`,
        );
      }),
    [client, daemon, router],
  );
  useRegisterRequestKind(daemon, 'logins.sign-in', kind);
  return null;
}
