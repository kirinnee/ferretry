/**
 * One MCP server, as a row a person can act on: its scope, where it stands, Check, and Sign in.
 *
 * The ferret's MCP panel and Settings › MCP servers both draw THIS row and run its acts through {@link useMcpServerActions},
 * so a server reads and behaves the same in both places.
 *
 * Signing in is the server's flow (docs/mcp-oauth.md): the row starts it with the server's `signIn.subject` — a
 * component's name, or a project server's `<name>..<project key>` — and hands the flow to the same `McpSignInSheet`, which
 * owns the provider page, the callback hand-over and the paste way.
 */
import { daemonOfClient } from '@ferretry/app';
import { Button, cn, type PlainFailure, plainFailure, WaitsForYourOk } from '@ferretry/app/ui';
import { harnessWord } from '@ferretry/plugin-runtimes/contract';
import { type ReactNode, useCallback, useRef, useState } from 'react';
import type { McpApprovePreview, McpInventoryServer, McpOAuthFlow } from '../../contract/index.ts';
import { type TrustPick, trustPickFor } from '../lib/trust-model.ts';
import { TrustChoice } from './trust-choice.tsx';
import {
  approveMcpServer,
  checkMcpServer,
  type McpClient,
  previewMcpApproval,
  startMcpSignIn,
  switchMcpServer,
} from '../lib/client.ts';
import {
  checkedTools,
  MCP_SCOPE_LABEL,
  MCP_SCOPE_TITLE,
  MCP_TRANSPORT_LABEL,
  type McpCheckState,
  mcpOriginLabel,
  mcpRowStatus,
  mcpSwitchState,
  type McpTone,
} from '../lib/mcp-model.ts';
import { changeRefusalSentence, refusalCode } from '../lib/refusal.ts';
import { mcpRedirectUri } from '../lib/sign-in-model.ts';
import { type McpSignInChannelFactory, McpSignInSheet } from './sign-in-sheet.tsx';

/** What a row needs to check a server and sign in to it on one machine. */
export interface McpActionsHost {
  readonly client: McpClient;
  /** The machine's own name, as the sheet and the failures say it. */
  readonly machineName: string;
  /** Check as this ferret reaches the server. Absent in Settings: the machine's view. */
  readonly ferretId?: string;
  /** The origin the provider sends the browser back to. This page's own unless a test says otherwise. */
  readonly origin?: string;
  /** Supplied in tests. */
  readonly channel?: McpSignInChannelFactory;
  readonly now?: () => number;
}

/**
 * Where one server's Approve stands: looking at what it runs, the person's confirm, the write — and, when the approval was
 * for an organization the owner still has to confirm, the note that nothing runs on it yet.
 */
export type McpApproveState =
  | { readonly kind: 'looking' }
  | { readonly kind: 'confirm'; readonly preview: McpApprovePreview }
  | { readonly kind: 'writing'; readonly preview: McpApprovePreview }
  | { readonly kind: 'org-held'; readonly org: string };

export interface McpServerActions {
  /** Whether a row may offer Approve: only where a ferret is known (the project folder is derived from it). */
  readonly canApprove: boolean;
  /** The machine the rows are about, for the one Decide line (`WaitsForYourOk`); `undefined` without a client. */
  readonly daemon?: string | undefined;
  readonly approvals: ReadonlyMap<string, McpApproveState>;
  /** Look at what the server runs, before anything is approved. */
  readonly askApprove: (server: McpInventoryServer) => Promise<void>;
  /** Approve exactly what the preview showed, as far as the person chose to trust the repository. */
  readonly approve: (server: McpInventoryServer, pick: TrustPick | undefined) => Promise<void>;
  readonly cancelApprove: (server: McpInventoryServer) => void;
  /** Whether a row may offer its on/off switches: only where a ferret is known (the switches are per ferret and per project). */
  readonly canSwitch: boolean;
  /** Turns one row on or off for this ferret or for its whole project; the list is read again after. */
  readonly switchRow: (server: McpInventoryServer, scope: 'ferret' | 'project', on: boolean) => Promise<void>;
  /** The row switch being turned (`<server id>:<scope>`), while it is. */
  readonly switching?: string | null;
  readonly checks: ReadonlyMap<string, McpCheckState>;
  readonly check: (server: McpInventoryServer) => Promise<void>;
  readonly signIn: (server: McpInventoryServer) => Promise<void>;
  /** The server whose Sign in is opening, while it is. */
  readonly starting: string | null;
  /** Why a Sign in did not start, by server id. */
  readonly refusals: ReadonlyMap<string, PlainFailure>;
  /** The sign-in sheet, when one is open. Render it once, beside the list. */
  readonly sheet: ReactNode;
}

/** A sign-in refusal the daemon worded (`mcp_auth_*`) — about the provider, never about reaching this machine. */
const signInRefusal = (error: unknown): boolean => refusalCode(error)?.startsWith('mcp_auth_') === true;

/** The error's own text, for Details; a sentence when it has none. */
const rawReason = (error: unknown): string =>
  error instanceof Error && error.message.trim() !== '' ? error.message : changeRefusalSentence(error);

/**
 * Check and Sign in for a list of servers. `onSignedIn` re-reads the list once a sign-in lands. With no host both acts do
 * nothing and no row offers them.
 */
export function useMcpServerActions(host: McpActionsHost | undefined, onSignedIn: () => void): McpServerActions {
  const checkingHeld = useRef(new Set<string>());
  const approvalHeld = useRef(new Set<string>());
  const signInHeld = useRef(false);
  const [checks, setChecks] = useState<ReadonlyMap<string, McpCheckState>>(new Map());
  const [refusals, setRefusals] = useState<ReadonlyMap<string, PlainFailure>>(new Map());
  const [starting, setStarting] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<ReadonlyMap<string, McpApproveState>>(new Map());
  const [flow, setFlow] = useState<McpOAuthFlow | null>(null);
  const client = host?.client;
  const machineName = host?.machineName ?? '';
  const ferretId = host?.ferretId;
  const redirectUri = mcpRedirectUri(host?.origin ?? window.location.origin);

  const check = useCallback(
    async (server: McpInventoryServer): Promise<void> => {
      if (client === undefined || checkingHeld.current.has(server.id)) return;
      checkingHeld.current.add(server.id);
      setChecks(previous => new Map(previous).set(server.id, { kind: 'checking' }));
      let next: McpCheckState;
      try {
        next = { kind: 'done', result: await checkMcpServer(client, server.id, ferretId) };
      } catch (error) {
        next = { kind: 'failed', failure: plainFailure(rawReason(error), machineName, `check ${server.name}`) };
      }
      setChecks(previous => new Map(previous).set(server.id, next));
      checkingHeld.current.delete(server.id);
    },
    [client, machineName, ferretId],
  );

  const settle = useCallback((id: string, next?: McpApproveState) => {
    setApprovals(previous => {
      const map = new Map(previous);
      if (next === undefined) map.delete(id);
      else map.set(id, next);
      return map;
    });
  }, []);
  const fail = useCallback(
    (server: McpInventoryServer, error: unknown, what: string) => {
      settle(server.id);
      setRefusals(previous =>
        new Map(previous).set(server.id, plainFailure(rawReason(error), machineName, `${what} ${server.name}`)),
      );
    },
    [machineName, settle],
  );
  const askApprove = useCallback(
    async (server: McpInventoryServer): Promise<void> => {
      if (client === undefined || ferretId === undefined || approvalHeld.current.has(server.id)) return;
      approvalHeld.current.add(server.id);
      settle(server.id, { kind: 'looking' });
      setRefusals(previous => {
        const next = new Map(previous);
        next.delete(server.id);
        return next;
      });
      try {
        settle(server.id, { kind: 'confirm', preview: await previewMcpApproval(client, ferretId, server.id) });
      } catch (error) {
        fail(server, error, 'look at');
      } finally {
        approvalHeld.current.delete(server.id);
      }
    },
    [client, ferretId, settle, fail],
  );
  const approve = useCallback(
    async (server: McpInventoryServer, pick: TrustPick | undefined): Promise<void> => {
      const held = approvals.get(server.id);
      if (
        client === undefined ||
        ferretId === undefined ||
        held?.kind !== 'confirm' ||
        approvalHeld.current.has(server.id)
      )
        return;
      approvalHeld.current.add(server.id);
      settle(server.id, { kind: 'writing', preview: held.preview });
      try {
        const done = await approveMcpServer(
          client,
          ferretId,
          server.id,
          held.preview.digest,
          // Covered by a repository or branch trust: no choice was shown, so none is sent and the server joins it. An
          // organization's cover is the one a person may narrow to this repository, so the choice is sent.
          held.preview.trust.covered === undefined || held.preview.trust.covered === 'org' ? pick : undefined,
        );
        settle(server.id, done.orgHeld === true ? { kind: 'org-held', org: held.preview.trust.org ?? '' } : undefined);
        // The row re-checks: it shows where the server stands now, never a guess made here.
        setChecks(new Map());
        onSignedIn();
      } catch (error) {
        fail(server, error, 'approve');
      } finally {
        approvalHeld.current.delete(server.id);
      }
    },
    [client, ferretId, approvals, settle, fail, onSignedIn],
  );
  const cancelApprove = useCallback((server: McpInventoryServer) => settle(server.id), [settle]);
  const switchRow = useCallback(
    async (server: McpInventoryServer, scope: 'ferret' | 'project', on: boolean): Promise<void> => {
      if (client === undefined || ferretId === undefined) return;
      setSwitching(`${server.id}:${scope}`);
      try {
        await switchMcpServer(client, ferretId, server.id, scope, on);
        onSignedIn();
      } catch (error) {
        fail(server, error, 'switch');
      } finally {
        setSwitching(null);
      }
    },
    [client, ferretId, fail, onSignedIn],
  );

  const signIn = useCallback(
    async (server: McpInventoryServer): Promise<void> => {
      if (server.signIn === undefined || client === undefined || signInHeld.current) return;
      signInHeld.current = true;
      setStarting(server.id);
      setRefusals(previous => {
        const next = new Map(previous);
        next.delete(server.id);
        return next;
      });
      try {
        setFlow(await startMcpSignIn(client, server.signIn.subject, { redirectUri }));
      } catch (error) {
        const failure = plainFailure(
          rawReason(error),
          machineName,
          `start signing in to ${server.name}`,
          signInRefusal(error),
        );
        setRefusals(previous => new Map(previous).set(server.id, failure));
      } finally {
        signInHeld.current = false;
        setStarting(null);
      }
    },
    [client, machineName, redirectUri],
  );

  const sheet =
    flow === null || host === undefined ? null : (
      <McpSignInSheet
        component={flow.component}
        machineName={machineName}
        flow={flow}
        redirectUri={redirectUri}
        client={host.client}
        onSignedIn={() => {
          // A new sign-in makes an older check's "needs sign-in" stale.
          setChecks(new Map());
          onSignedIn();
        }}
        onClose={() => setFlow(null)}
        {...(host.channel === undefined ? {} : { channel: host.channel })}
        now={host.now ?? Date.now}
      />
    );

  return {
    checks,
    check,
    signIn,
    starting,
    refusals,
    sheet,
    canApprove: client !== undefined && ferretId !== undefined,
    daemon: client === undefined ? undefined : daemonOfClient(client),
    canSwitch: client !== undefined && ferretId !== undefined,
    switchRow,
    switching,
    approvals,
    askApprove,
    approve,
    cancelApprove,
  };
}

const DOT: Readonly<Record<McpTone, string>> = { ok: 'bg-ok', warn: 'bg-warn', err: 'bg-err', none: 'bg-faint' };

/** A failure: the sentence, and the raw text behind Details. */
export function PlainFailureText({ failure, spot }: { readonly failure: PlainFailure; readonly spot: string }) {
  return (
    <div className="m-0 flex w-full min-w-0 flex-col gap-0.5 text-meta" role="alert" data-mcp-failure={spot}>
      <span className="break-words text-err">{failure.headline}</span>
      {failure.details === undefined ? null : (
        <details className="min-w-0 text-faint">
          <summary className="cursor-pointer select-none">Details</summary>
          <span className="block break-words font-mono text-2xs" data-mcp-failure-details="">
            {failure.details}
          </span>
        </details>
      )}
    </div>
  );
}

/** The confirm step: exactly what would be started, so one click approves that one server and nothing else. */
function ApproveConfirm({
  preview,
  writing,
  onApprove,
  onCancel,
}: {
  readonly preview: McpApprovePreview | undefined;
  readonly writing: boolean;
  readonly onApprove: (pick: TrustPick) => void;
  readonly onCancel: () => void;
}) {
  if (preview === undefined)
    return (
      <p className="m-0 text-meta text-faint" data-mcp-approve-looking="">
        Reading what it runs…
      </p>
    );
  return <ApproveConfirmBody preview={preview} writing={writing} onApprove={onApprove} onCancel={onCancel} />;
}

function ApproveConfirmBody({
  preview,
  writing,
  onApprove,
  onCancel,
}: {
  readonly preview: McpApprovePreview;
  readonly writing: boolean;
  readonly onApprove: (pick: TrustPick) => void;
  readonly onCancel: () => void;
}) {
  const [pick, setPick] = useState<TrustPick>(() => trustPickFor(preview.trust));
  const runs =
    preview.command === undefined
      ? `${preview.url ?? ''}${preview.urlHasQuery === true ? ' (its query is not shown)' : ''}`
      : [preview.command, ...(preview.args ?? [])].join(' ');
  const loaded = new Set(preview.loaderEnv.map(pair => pair.name));
  const names = [...preview.envNames.filter(name => !loaded.has(name)), ...preview.headerNames];
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-md border border-line p-sm" data-mcp-approve-confirm="">
      <p className="m-0 text-meta text-muted">
        Ferretry will start this on this machine for every ferret of this project, whichever harness it runs, from{' '}
        {preview.root}. This approves only this one server.
      </p>
      <code className="block break-all font-mono text-2xs text-fg" data-mcp-approve-runs="">
        {runs}
      </code>
      {preview.warning === undefined ? null : (
        <p className="m-0 text-meta text-muted" data-mcp-approve-masked="">
          {preview.warning}
        </p>
      )}
      {preview.headersHelper === undefined ? null : (
        <div data-mcp-approve-helper="">
          <p className="m-0 text-meta text-muted">This command will also run, to build its headers:</p>
          <code className="block break-all font-mono text-2xs text-fg">{preview.headersHelper}</code>
        </div>
      )}
      {preview.loaderEnv.length === 0 ? null : (
        <div data-mcp-approve-loader="">
          <p className="m-0 text-meta text-muted">
            Warning: these variables change how the program loads, so their values are shown:
          </p>
          <code className="block break-all font-mono text-2xs text-fg">
            {preview.loaderEnv.map(pair => `${pair.name}=${pair.value}`).join('\n')}
          </code>
        </div>
      )}
      {preview.variableNames.length === 0 ? null : (
        <p className="m-0 break-words text-meta text-muted" data-mcp-approve-variables="">
          It reads these variables from this machine: {preview.variableNames.join(', ')}.
        </p>
      )}
      {names.length === 0 ? null : (
        <p className="m-0 break-words text-meta text-faint" data-mcp-approve-names="">
          It also sets: {names.join(', ')} (values are not shown).
        </p>
      )}
      <p className="m-0 text-meta text-faint" data-mcp-approve-gap="">
        Approval is for what you see here: if the repository changes this entry, Ferretry asks again.
      </p>
      <TrustChoice trust={preview.trust} root={preview.root} pick={pick} onPick={setPick} />
      <div className="flex flex-wrap gap-xs">
        <Button
          busy={writing}
          busyLabel="Approving…"
          type="button"
          size="sm"
          variant="primary"
          disabled={writing}
          onClick={() => onApprove(pick)}
          data-mcp-approve-go=""
        >
          {`Approve ${preview.name}`}
        </Button>
        <Button type="button" size="sm" disabled={writing} onClick={onCancel} data-mcp-approve-cancel="">
          Cancel
        </Button>
      </div>
    </div>
  );
}

export interface McpServerRowProps {
  readonly server: McpInventoryServer;
  readonly actions: McpServerActions;
  readonly nowMs: number;
  /** Whether acts are offered (the machine is answering). */
  readonly online?: boolean;
  /** Draw only the status line and the acts, under a row that already names the server and its scope. */
  readonly compact?: boolean;
  /** Leave Sign in to a section beside the row that already offers it (a server's own page). */
  readonly offerSignIn?: boolean;
  /** What other plugins put at the end of the status line, after Check and Sign in (the `mcp.row` slot). */
  readonly rowSlot?: ReactNode;
}

export function McpServerRow({
  server,
  actions,
  nowMs,
  online = true,
  compact = false,
  offerSignIn = true,
  rowSlot,
}: McpServerRowProps) {
  const state = actions.checks.get(server.id);
  const result = state?.kind === 'done' ? state.result : undefined;
  const status = mcpRowStatus(server, result, nowMs);
  const names = checkedTools(result);
  const refusal = actions.refusals.get(server.id);
  const checking = state?.kind === 'checking';
  const approving = actions.approvals.get(server.id);
  const [switching, setSwitching] = useState<'ferret' | 'project' | null>(null);
  const switchScope = async (scope: 'ferret' | 'project', on: boolean): Promise<void> => {
    setSwitching(scope);
    try {
      await actions.switchRow(server, scope, on);
    } finally {
      setSwitching(null);
    }
  };
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-1 py-xs', server.shadowedBy !== undefined && 'opacity-70')}
      data-mcp-row={server.name}
      data-mcp-scope={server.scope}
    >
      {compact ? null : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs">
          <span className="min-w-0 flex-1 truncate font-mono text-cell text-fg" data-mcp-title="">
            {/* Each tool carries its own built-in server, so two rows share the name; the harness tells them apart. */}
            {server.scope === 'ferretry' ? `${server.name} · ${harnessWord(server.harness)}` : server.name}
          </span>
          <span
            className="fy-mcp-chip"
            data-tone={server.scope === 'project' || server.scope === 'local' ? 'accent' : 'muted'}
            title={MCP_SCOPE_TITLE[server.scope]}
            data-mcp-scope-chip=""
            {...(server.origin === undefined ? {} : { 'data-mcp-origin': server.origin.layer })}
          >
            {server.origin === undefined ? MCP_SCOPE_LABEL[server.scope] : mcpOriginLabel(server.origin)}
          </span>
          <span className="text-meta text-faint">{MCP_TRANSPORT_LABEL[server.transport]}</span>
        </div>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-sm gap-y-xs">
        <span className="flex min-w-0 flex-1 items-center gap-1 text-meta text-muted" data-mcp-status={status.tone}>
          <span aria-hidden="true" className={cn('h-2 w-2 shrink-0 rounded-full', DOT[status.tone])} />
          <span className="min-w-0 break-words">{checking ? 'Checking…' : status.label}</span>
        </span>
        {status.canCheck ? (
          <Button
            type="button"
            size="sm"
            disabled={!online || checking}
            onClick={() => void actions.check(server)}
            busy={checking}
            busyLabel="Checking…"
            data-mcp-check={server.name}
          >
            Check
          </Button>
        ) : null}
        {status.signIn === undefined || !offerSignIn ? null : (
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={!online || actions.starting !== null}
            onClick={() => void actions.signIn(server)}
            busy={actions.starting === server.id}
            busyLabel="Opening sign-in…"
            data-mcp-sign-in={server.name}
          >
            {status.signIn}
          </Button>
        )}
        {status.approve !== true ||
        !actions.canApprove ||
        (approving !== undefined && approving.kind !== 'looking') ? null : (
          <Button
            type="button"
            size="sm"
            variant="primary"
            disabled={!online}
            onClick={() => void actions.askApprove(server)}
            busy={approving?.kind === 'looking'}
            busyLabel="Reading…"
            data-mcp-approve={server.name}
          >
            Approve
          </Button>
        )}
        {server.enabled === undefined || !actions.canSwitch ? null : (
          <span className="flex w-full flex-wrap items-center gap-xs sm:w-auto" data-mcp-switches="">
            {(['ferret', 'project'] as const).map(scope => {
              const on = mcpSwitchState(server)[scope];
              return (
                <Button
                  key={scope}
                  type="button"
                  size="sm"
                  aria-pressed={on}
                  disabled={!online || switching !== null}
                  onClick={() => void switchScope(scope, !on)}
                  busy={switching === scope}
                  busyLabel="Switching…"
                  data-mcp-switch={scope}
                >
                  {`${scope === 'ferret' ? 'This ferret' : 'Project'}: ${on ? 'on' : 'off'}`}
                </Button>
              );
            })}
          </span>
        )}
        {rowSlot}
      </div>
      {approving === undefined ? null : approving.kind === 'org-held' ? (
        <div
          className="m-0 flex flex-wrap items-center gap-xs text-meta text-warn"
          data-mcp-approve-org-held=""
          role="status"
        >
          Adding {approving.org} to your trusted organizations waits for your OK. Nothing runs on this approval until
          then.
          <WaitsForYourOk daemon={actions.daemon} file="mcp-trust.yaml" />
          <Button type="button" size="sm" onClick={() => actions.cancelApprove(server)} data-mcp-approve-dismiss="">
            Got it
          </Button>
        </div>
      ) : (
        <ApproveConfirm
          preview={approving.kind === 'looking' ? undefined : approving.preview}
          writing={approving.kind === 'writing'}
          onApprove={pick => void actions.approve(server, pick)}
          onCancel={() => actions.cancelApprove(server)}
        />
      )}
      {status.detail === undefined || checking ? null : (
        <p className="m-0 break-words text-meta text-faint" data-mcp-detail="">
          {status.detail}
        </p>
      )}
      {status.signInUnsupported === undefined ? null : (
        <p className="m-0 break-words text-meta text-faint" data-mcp-sign-in-unsupported="">
          {status.signInUnsupported}
        </p>
      )}
      {names.length === 0 ? null : (
        <p className="m-0 break-words font-mono text-2xs text-faint" data-mcp-tools="">
          {names.join(' · ')}
        </p>
      )}
      {state?.kind === 'failed' ? <PlainFailureText failure={state.failure} spot="check" /> : null}
      {refusal === undefined ? null : <PlainFailureText failure={refusal} spot="sign-in" />}
    </div>
  );
}
