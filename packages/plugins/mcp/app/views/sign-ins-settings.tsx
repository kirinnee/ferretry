/**
 * Settings › Sign-ins: one row per sign-in on this machine — an MCP server today, a tool install in a later wave — with
 * where it stands and the two things a person does about it. Refresh renews it now with no browser; Sign in opens the
 * existing sign-in sheet on THIS device (docs/mcp-oauth.md), so the provider's page opens where it was tapped.
 *
 * Both acts are `fleet`/`configure` on the daemon, so a device that may not change the fleet sees both buttons off, and a
 * device that must confirm with its passkey is asked by the carrier when the daemon wants it (docs/grants.md). The row
 * model is generic (`lib/sign-ins-list-model.ts`); no token, secret value or address with a code ever reaches this view.
 */
import { Badge, Button, changeRefusalExplanation, ContextNote, Loading, useChangeAuthority } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import type { McpOAuthConnection, McpOAuthFlow, McpOAuthRefreshOutcome } from '../../contract/index.ts';
import { type McpClient, refreshMcpSignIn, startMcpSignIn } from '../lib/client.ts';
import { changeRefusalSentence } from '../lib/refusal.ts';
import { mcpRedirectUri } from '../lib/sign-in-model.ts';
import { type SignInRow, signInRows } from '../lib/sign-ins-list-model.ts';
import { useMcpSignIns } from '../lib/use-sign-ins.ts';
import './mcp.css';
import { MACHINE_NAME } from './servers-panel.tsx';
import { type McpSignInChannelFactory, McpSignInSheet } from './sign-in-sheet.tsx';

export interface McpSignInsSettingsProps {
  readonly client: McpClient;
  readonly now?: () => number;
  /** The origin the provider sends the browser back to. This page's own, unless a test says otherwise. */
  readonly origin?: string;
  /** Supplied in tests. */
  readonly channel?: McpSignInChannelFactory;
}

const REFRESH_REFUSAL: Readonly<
  Record<McpOAuthRefreshOutcome, (connection: McpOAuthConnection) => string | undefined>
> = {
  renewed: () => undefined,
  failed: connection =>
    connection.lastRenewError === undefined ? 'Couldn’t renew just now. Try again, or sign in again.' : undefined,
  skipped: () => 'Nothing was renewed: this sign-in changed or ended while it ran.',
};

export function McpSignInsSettings({
  client,
  now = Date.now,
  origin = window.location.origin,
  channel,
}: McpSignInsSettingsProps) {
  const { read, reload, press } = useMcpSignIns(client);
  const authority = useChangeAuthority(client);
  const [flow, setFlow] = useState<McpOAuthFlow | null>(null);
  /** The one act in flight, as `<verb>:<row id>`: one press at a time keeps the list's answers in order. */
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<ReadonlyMap<string, string>>(new Map());
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(new Map());
  const redirectUri = mcpRedirectUri(origin);
  const allowed = authority !== null && authority.kind !== 'refused';
  useEffect(() => {
    // A before-bed link can land before the asynchronous list has mounted.
    if (read.kind !== 'ready' || !window.location.hash.startsWith('#sign-in-')) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView?.({ block: 'center' });
  }, [read]);

  const settle = (id: string, sentence: string | undefined, refusal: string | undefined): void => {
    setSaid(previous => withEntry(previous, id, sentence));
    setRefused(previous => withEntry(previous, id, refusal));
  };

  const act = async (verb: 'refresh' | 'sign-in', row: SignInRow): Promise<void> => {
    if (busy !== null) return;
    setBusy(`${verb}:${row.id}`);
    settle(row.id, undefined, undefined);
    try {
      if (verb === 'sign-in') setFlow(await startMcpSignIn(client, row.id, { redirectUri }));
      else {
        const { outcome, connection } = await refreshMcpSignIn(client, row.id);
        // Only what the daemon says happened is announced. A renewal that failed with a reason is the row's own state
        // line; one that failed with none (the daemon could not even try) and one that found the sign-in gone are said here.
        settle(row.id, outcome === 'renewed' ? 'Renewed just now.' : undefined, REFRESH_REFUSAL[outcome](connection));
        await reload();
      }
    } catch (error) {
      settle(row.id, undefined, changeRefusalSentence(error));
    } finally {
      setBusy(null);
    }
  };

  if (read.kind === 'loading') return <Loading kind="page" label="Reading the sign-ins…" />;
  if (read.kind === 'failed')
    return (
      <section aria-label="Sign-ins" className="flex min-w-0 flex-col gap-sm" data-settings="sign-ins">
        <p className="m-0 break-words text-cell text-warn" role="status" data-sign-ins-failed="">
          {`Couldn’t read the sign-ins. ${read.reason}`}
        </p>
        <div>
          <Button type="button" size="sm" onClick={() => void press()} data-sign-ins-retry="">
            Try again
          </Button>
        </div>
      </section>
    );

  const nowMs = now();
  const rows = signInRows(read.list.connections, nowMs);
  return (
    <section aria-label="Sign-ins" className="flex min-w-0 flex-col gap-sm" data-settings="sign-ins">
      <p className="m-0 text-cell leading-base text-muted">
        Every server that signs in, and where each stands. Refresh renews one now, with no browser. Sign in opens the
        provider’s page on this device; the token goes straight to the store and never to this page.
      </p>
      {authority?.kind === 'refused' ? (
        <p className="m-0 break-words text-cell text-warn" role="status" data-sign-ins-refused="">
          {changeRefusalExplanation(authority.refusal)}
        </p>
      ) : null}
      {authority?.kind === 'step-up' ? (
        <p className="m-0 text-meta text-muted" data-sign-ins-step-up="">
          {`${MACHINE_NAME} will ask you to confirm with your passkey when you refresh or sign in.`}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <ContextNote>
          No server on this machine signs in. A remote MCP server that needs OAuth shows up here.
        </ContextNote>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0" data-sign-ins-list="">
          {rows.map(row => (
            <li
              key={row.id}
              id={`sign-in-${encodeURIComponent(row.id)}`}
              className="flex min-w-0 flex-col gap-1 border-b border-border-soft py-xs"
              data-sign-in-row={row.name}
              data-sign-in-kind={row.kind}
              data-sign-in-tone={row.tone}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs">
                <span className="min-w-0 flex-1 truncate font-mono text-cell text-fg" data-sign-in-name="">
                  {row.name}
                </span>
                <Badge tone="pend" data-sign-in-origin="">
                  {row.origin}
                </Badge>
              </div>
              <div className="flex min-w-0 flex-wrap items-start gap-x-sm gap-y-xs">
                {/* The state takes a line of its own on a phone: it asks for 14rem, so two buttons beside it wrap under it. */}
                <span className="flex min-w-0 flex-1 basis-[14rem] flex-wrap items-center min-h-[var(--control-h-sm)] gap-x-xs gap-y-1 text-meta text-muted">
                  <Badge tone={row.tone} data-sign-in-status="">
                    {row.status}
                  </Badge>
                  {row.detail === undefined ? null : (
                    <span className="min-w-0 break-words" data-sign-in-detail="">
                      {row.detail}
                    </span>
                  )}
                </span>
                {/* Why Refresh is off sits UNDER both buttons, never between them; the 18rem cap keeps a long reason from pushing the buttons off the badge's line at laptop width. */}
                <div
                  className="ml-auto flex min-w-0 max-w-[18rem] flex-wrap items-center justify-end gap-xs [&_.kt-btn-reason]:order-last [&_.kt-btn-reason]:basis-full [&_.kt-btn-reason]:text-right"
                  data-sign-in-actions=""
                >
                  <Button
                    type="button"
                    size="sm"
                    disabled={!allowed || busy !== null || !row.refresh.can}
                    busy={busy === `refresh:${row.id}`}
                    busyLabel="Renewing…"
                    onClick={() => void act('refresh', row)}
                    {...(row.refresh.can ? {} : { reason: row.refresh.reason })}
                    data-sign-in-refresh={row.name}
                  >
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={row.tone === 'warn' ? 'primary' : 'outline'}
                    disabled={!allowed || busy !== null}
                    busy={busy === `sign-in:${row.id}`}
                    busyLabel="Opening sign-in…"
                    onClick={() => void act('sign-in', row)}
                    data-sign-in-start={row.name}
                  >
                    {row.signIn}
                  </Button>
                </div>
              </div>
              {said.get(row.id) === undefined ? null : (
                <p className="m-0 break-words text-meta text-ok" role="status" data-sign-in-said="">
                  {said.get(row.id)}
                </p>
              )}
              {refused.get(row.id) === undefined ? null : (
                <p className="m-0 break-words text-meta text-err" role="alert" data-sign-in-refusal="">
                  {refused.get(row.id)}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {flow === null ? null : (
        <McpSignInSheet
          component={flow.component}
          machineName={MACHINE_NAME}
          flow={flow}
          redirectUri={redirectUri}
          client={client}
          onSignedIn={() => void reload()}
          onClose={() => setFlow(null)}
          {...(channel === undefined ? {} : { channel })}
          now={now}
        />
      )}
    </section>
  );
}

/** A copy of a map with one entry set, or removed when the value is `undefined`. */
function withEntry(
  map: ReadonlyMap<string, string>,
  key: string,
  value: string | undefined,
): ReadonlyMap<string, string> {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
}
