/**
 * MCP'S REQUEST KIND: how "Sign in again: <server>" joins the one Requests modal Asks owns (owner, 28 Dec 2026: "its login AND perms -- all
 * are requests"). A tool server whose sign-in ended or was refused leaves the ferrets without that tool, so the owner is told in the window,
 * not only on a list.
 *
 * THE CARD DRAWS NOTHING TO TYPE. It names the server, says in one line what stopped, and has ONE button that opens the Settings page where
 * the sign-in already is (Settings › MCP › Sign-ins). No code, token or address is drawn, read or kept here: the daemon's own OAuth client
 * does the sign-in and closes the request when it finishes (so an answer on one device is gone on every device). The words are the
 * daemon's own (`raisedBy: daemon` is part of what makes the row a Request); they are never a ferret's.
 *
 * The list is the machine's open Requests this plugin raised, read through the Agenda's one machine-wide read; with Agenda off nothing is
 * listed and the machine's own "Waiting on you" page still draws the row.
 */
import { AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import {
  type BackgroundViewProps,
  daemonSettingsHref,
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
export const ASK_LIST_ROUTE = 'GET /v1/agenda/asks';
export const ASK_ONE_ROUTE = 'GET /v1/agenda/asks/:ask';

/** Who raises the ask, and how its raise key starts (`mcp.sign-in:<server>:<reason>:<sequence>`; the evening ask is a different one). */
export const SIGN_IN_RAISER = 'mcp';
export const SIGN_IN_KEY_PREFIX = 'mcp.sign-in:';

/** Only the Requests of this machine that are open; rows are read by what they say, never by their words. */
export const SIGN_IN_LIST_QUERY = { state: 'open', in: 'machine', requests: 'only', limit: '200' } as const;

/** After a code and the grants: a tool is gone until it is signed in, but nothing waits on a clock. */
const SIGN_IN_RANK = 1;

const RowSchema = z.looseObject({
  id: z.string().regex(/^A[1-9][0-9]*$/u),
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

/** The ids of the listed rows this plugin raised; a row this build cannot read is skipped, never fatal. */
export function mcpRows(page: unknown): readonly { readonly id: string; readonly at: string }[] {
  const rows = z.looseObject({ rows: z.array(z.unknown()) }).parse(page).rows;
  return rows.flatMap(each => {
    const row = RowSchema.safeParse(each);
    return row.success && row.data.raiser === SIGN_IN_RAISER ? [{ id: row.data.id, at: row.data.at }] : [];
  });
}

/** The card one sign-in Request draws: its title, the daemon's one line, and where the sign-in is done. */
export function SignInRequestCard({
  title,
  why,
  onOpen,
}: {
  readonly title: string;
  readonly why: string;
  readonly onOpen: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-mcp-sign-in-request="">
      <p className="m-0 min-w-0 break-words text-ui" data-mcp-sign-in-title="">
        {title}
      </p>
      <p className="m-0 min-w-0 break-words text-cell text-muted" data-mcp-sign-in-why="">
        {why}
      </p>
      <Button data-mcp-sign-in-open="" onClick={onOpen} type="button">
        Open sign-ins
      </Button>
    </div>
  );
}

type KindClient = Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;

/** The kind over one machine's client. `open` goes to the page where the sign-in is (Settings › MCP › Sign-ins). */
export function mcpSignInKind(client: KindClient, open: () => void): RequestKind {
  return {
    list: async () => {
      let page: unknown;
      try {
        page = await client.call(ASK_LIST_ROUTE, { query: SIGN_IN_LIST_QUERY, quiet: true });
      } catch {
        // Agenda is off (its list is not served) or the machine would not say: no card, and the machine's own page still lists the row.
        return [];
      }
      const read = await Promise.allSettled(
        mcpRows(page).map(async row => ({
          row,
          whole: WholeSchema.parse(await client.call(ASK_ONE_ROUTE, { params: { ask: row.id }, quiet: true })),
        })),
      );
      return read.flatMap((each): RequestCard[] => {
        if (each.status !== 'fulfilled') return [];
        const { row, whole } = each.value;
        if (whole.state !== 'open' || whole.raiseKey?.startsWith(SIGN_IN_KEY_PREFIX) !== true) return [];
        return [
          {
            key: row.id,
            ask: row.id,
            pending: true,
            rank: SIGN_IN_RANK,
            raisedAt: row.at,
            version: String(whole.version),
            title: whole.title,
            render: hooks => (
              <SignInRequestCard
                onOpen={() => {
                  open();
                  hooks.onDone();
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

/** Mounted once per paired machine (`shell.background`): gives that machine's sign-in Requests to the window. Draws nothing. */
export function McpSignInRequestSource({ daemon, client }: BackgroundViewProps) {
  const router = useOptionalRouter();
  const kind = useMemo(
    () => mcpSignInKind(client, () => router?.navigate(daemonSettingsHref(daemon, 'mcp', 'sign-ins'))),
    [client, daemon, router],
  );
  useRegisterRequestKind(daemon, 'mcp.sign-in', kind);
  return null;
}
