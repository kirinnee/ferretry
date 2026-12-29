/**
 * MCP'S REQUEST KIND: how "Sign in again: <server>" and "Sign in tonight" join the one Requests modal Asks owns (owner, 28 Dec 2026: "its login AND perms -- all
 * are requests"). A tool server whose sign-in ended or was refused leaves the ferrets without that tool, so the owner is told in the window,
 * not only on a list.
 *
 * THE CARD DRAWS NOTHING TO TYPE. It names the server, says in one line what stopped, and has ONE button that opens the Settings page where
 * the sign-in already is (Settings › MCP › Sign-ins). No code, token or address is drawn, read or kept here: the daemon's own OAuth client
 * does the sign-in and closes the request when it finishes (so an answer on one device is gone on every device). The words are the
 * daemon's own (`raisedBy: daemon` is part of what makes the row a Request); they are never a ferret's.
 *
 * THE SAME CARD SHAPE DRAWS "Approve this repository's files" (`mcp.repo-files:`), a ferret stopped until its repository's files are
 * approved: the daemon's words and ONE button that opens the item where the live review stands. It approves nothing here, because a yes must be
 * given over the entries read in full, with the passkey step-up that item has; so it stands in the window and the list, never in a chat.
 *
 * The list is the machine's open Requests this plugin raised, read through the Agenda's one machine-wide read; with Agenda off nothing is
 * listed and the machine's own "Waiting on you" page still draws the row.
 */
import { AsksChangedV2, askBuzzPath } from '@ferretry/core-asks/contract/v2';
import {
  type BackgroundViewProps,
  DaemonCallError,
  daemonHomeHref,
  daemonSettingsHref,
  RequestButtons,
  type RequestCard,
  type RequestKind,
  useOptionalRouter,
  useRegisterRequestKind,
} from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useMemo } from 'react';
import { z } from 'zod';
import { Button } from '@ferretry/app/ui';

/** The Agenda's machine-wide list and one whole ask, called by route key (the half declares no route of another plugin). */
const ASK_LIST_ROUTE = 'GET /v1/agenda/asks';
const ASK_ONE_ROUTE = 'GET /v1/agenda/asks/:ask';

/**
 * Who raises the asks, and how their raise keys start: `mcp.sign-in:<server>:<reason>:<sequence>` ("Sign in again") and `mcp.evening:<day>` ("Sign in tonight").
 * The table marks BOTH a Request, so a tap on either goes to the window: both are drawn here, in the same words-and-one-button card.
 */
const SIGN_IN_RAISER = 'mcp';
const SIGN_IN_KEY_PREFIXES: readonly string[] = ['mcp.sign-in:', 'mcp.evening:'];
/** The approval of a repository's files (`mcp.repo-files:<hash>`): raised about the ferret that was refused, approved only on its item. */
const REPO_FILES_KEY_PREFIX = 'mcp.repo-files:';

/** Only the Requests of this machine that are open; rows are read by what they say, never by their words. */
const SIGN_IN_LIST_QUERY = { state: 'open', in: 'machine', requests: 'only', limit: '200' } as const;

/** After a code and the grants: a tool is gone until it is signed in, but nothing waits on a clock. */
const SIGN_IN_RANK = 1;

const RowSchema = z.looseObject({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
  title: z.string().optional(),
  raiser: z.string().optional(),
  /** The ferret the ask is from: where the item of a repository-files approval opens. */
  from: z.string().optional(),
  at: z.string(),
});
const WholeSchema = z.looseObject({
  title: z.string(),
  why: z.string(),
  raiseKey: z.string().optional(),
  state: z.string(),
  version: z.number(),
});

/** The ids of the listed rows this plugin raised; a row this build cannot read is skipped, never fatal. */
export function mcpRows(
  page: unknown,
): readonly { readonly id: string; readonly at: string; readonly title?: string; readonly from?: string }[] {
  const rows = z.looseObject({ rows: z.array(z.unknown()) }).parse(page).rows;
  return rows.flatMap(each => {
    const row = RowSchema.safeParse(each);
    return row.success && row.data.raiser === SIGN_IN_RAISER
      ? [
          {
            id: row.data.id,
            at: row.data.at,
            ...(row.data.title === undefined ? {} : { title: row.data.title }),
            ...(row.data.from === undefined ? {} : { from: row.data.from }),
          },
        ]
      : [];
  });
}

/** The card one sign-in Request draws: the daemon's one line, and where the sign-in is done. `files`: the repository-files approval, whose button opens its item. */
function SignInRequestCard({
  why,
  onOpen,
  files = false,
}: {
  readonly why: string;
  readonly onOpen: () => void;
  readonly files?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-mcp-sign-in-request="">
      <p className="m-0 min-w-0 whitespace-pre-line break-words text-cell text-muted" data-mcp-sign-in-why="">
        {why}
      </p>
      <RequestButtons>
        <Button
          {...(files ? { 'data-mcp-repo-files-open': '' } : { 'data-mcp-sign-in-open': '' })}
          onClick={onOpen}
          type="button"
        >
          {files ? 'Review the files' : 'Open sign-ins'}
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

/**
 * The kind over one machine's client. `open` goes to the page where the sign-in is (Settings › MCP › Sign-ins); `openItem` to the item of an ask
 * (a repository-files approval is reviewed and approved there: the ferret it is from, and the ask).
 */
export function mcpSignInKind(
  client: KindClient,
  open: () => void,
  openItem: (ferret: string, ask: string) => void = () => undefined,
): RequestKind {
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
        mcpRows(page).map(async row => {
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
              rank: SIGN_IN_RANK,
              raisedAt: each.row.at,
              version: 'unread',
              title: each.row.title ?? 'Sign-in request',
              render: hooks => (
                <SignInRequestCard
                  onOpen={() => {
                    open();
                    openAndLater(hooks);
                  }}
                  why={UNREAD_WORDS}
                />
              ),
            },
          ];
        }
        const { row, whole } = each;
        if (whole.state !== 'open') return [];
        if (whole.raiseKey?.startsWith(REPO_FILES_KEY_PREFIX) === true) {
          const ferret = row.from ?? '';
          return [
            {
              key: row.id,
              ask: row.id,
              pending: true,
              // Not `anywhere`: it sends the person to the item and approves nothing, since a yes is given over the files read in full, so it stands in no chat and on no item.
              rank: SIGN_IN_RANK,
              raisedAt: row.at,
              version: String(whole.version),
              title: whole.title,
              render: hooks => (
                <SignInRequestCard
                  files
                  onOpen={() => {
                    openItem(ferret, row.id);
                    openAndLater(hooks);
                  }}
                  why={whole.why}
                />
              ),
            },
          ];
        }
        if (!SIGN_IN_KEY_PREFIXES.some(prefix => whole.raiseKey?.startsWith(prefix) === true)) return [];
        return [
          {
            key: row.id,
            ask: row.id,
            pending: true,
            // Words and one button that opens a page: no field, no value, no code, so it may stand whole in a chat and on an item too.
            anywhere: true,
            rank: SIGN_IN_RANK,
            raisedAt: row.at,
            version: String(whole.version),
            title: whole.title,
            render: hooks => (
              <SignInRequestCard
                onOpen={() => {
                  open();
                  openAndLater(hooks);
                }}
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

/** Mounted once per paired machine (`shell.background`): gives that machine's sign-in Requests to the window. Draws nothing. */
export function McpSignInRequestSource({ daemon, client }: BackgroundViewProps) {
  const router = useOptionalRouter();
  const kind = useMemo(
    () =>
      mcpSignInKind(
        client,
        () => router?.navigate(daemonSettingsHref(daemon, 'mcp', 'sign-ins')),
        (ferret, ask) =>
          router?.navigate(`${daemonHomeHref(daemon)}${askBuzzPath(ferret, ask as Parameters<typeof askBuzzPath>[1])}`),
      ),
    [client, daemon, router],
  );
  useRegisterRequestKind(daemon, 'mcp.sign-in', kind);
  return null;
}
