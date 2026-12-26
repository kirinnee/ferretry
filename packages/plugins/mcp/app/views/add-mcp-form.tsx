/**
 * Add MCP server… — from a ferret's Actions ▾ menu (offered through Ferrets' `ferrets.actions-row` slot) and from the
 * MCP panel's "Add…" link, which opens this same form.
 *
 * THE FLOW:
 *   1. Scope: Every ferret (the default: one item the daemon carries for every runtime, signing in when its address asks
 *      for it), This login (every ferret on it) or This project (the repo's `.mcp.json`, shown as a diff). Opened without a
 *      ferret (Settings › MCP servers) it is Every ferret only.
 *   2. Type: a command (stdio) or a URL (HTTP); a name; the command line or the address; environment lines, where a
 *      secret is a reference and never a value.
 *   3. The daemon's preview — the diff for a project, the profile it lands in for a login — appears under the form as soon
 *      as the draft is complete, and Add sends exactly what was previewed (a project add carries the previewed etag, so a
 *      file that changed meanwhile is refused).
 *   4. Added: Reload this ferret (its CLI restarts with its conversation and picks the server up), for a login add also
 *      the other live ferrets on that runtime (one POST /v1/restarts by id, answered per ferret), and for a URL server
 *      on a login, Sign in through the daemon's MCP OAuth. A server the daemon says signs in opens its sign-in at once.
 *
 * Nothing here decides what is allowed: the contract's refusal rule runs as the person types, and the daemon runs it again.
 */
import { useReportUnsaved } from '@ferretry/app';
import { Button, cn, Loading, useChangeAuthority } from '@ferretry/app/ui';
import { CheckCircle2, Plus, RotateCw } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  McpOAuthFlow,
  SessionMcpAdded,
  SessionMcpDiffLine,
  SessionMcpListing,
  SessionMcpMachineAdded,
  SessionMcpMachinePreview,
  SessionMcpPreview,
} from '../../contract/index.ts';
import {
  draftRequest,
  EMPTY_MCP_DRAFT,
  type McpDraft,
  type McpDraftScope,
  dealtWith,
  otherLiveFerrets,
  projectFolderName,
  reloadReport,
  slashTwinLine,
} from '../lib/add-model.ts';
import {
  addFerretMcp,
  addMachineMcp,
  type FerretRow,
  type McpClient,
  previewFerretMcp,
  previewMachineMcp,
  readFerretMcpListing,
  readFerrets,
  readStoredMcpServers,
  restartFerrets,
  startMcpSignIn,
} from '../lib/client.ts';
import type { RestartWhen } from '@ferretry/core-ferrets/contract';
import { profileDisplayName } from '@ferretry/plugin-runtimes/contract';
import { changeRefusalSentence } from '../lib/refusal.ts';
import { type RuntimeNames, useRuntimeNames } from '../lib/runtime-names.ts';
import { mcpRedirectUri } from '../lib/sign-in-model.ts';
import { FormFailure, FormField, FormFoot } from './form-parts.tsx';
import { type McpSignInChannelFactory, McpSignInSheet } from './sign-in-sheet.tsx';
import './mcp.css';

/** A half talks to ONE daemon and does not know its label. */
const MACHINE_NAME = 'This machine';

type OtherFerret = Pick<FerretRow, 'id' | 'name'>;

/** What the form may ask of the surface around it. */
interface AddMcpHost {
  readonly close: () => void;
}

/** `${inner}` spelled without a template literal the linter would read as a mistake. */
const reference = (inner: string): string => ['$', `{${inner}}`].join('');

/** How long typing must pause before the daemon is asked for a preview. */
const PREVIEW_DEBOUNCE_MS = 350;

type Preview =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly key: string }
  | { readonly kind: 'ready'; readonly key: string; readonly preview: SessionMcpPreview | SessionMcpMachinePreview }
  | { readonly kind: 'failed'; readonly key: string; readonly reason: string };

interface AddMcpFormProps {
  readonly client: McpClient;
  readonly host: AddMcpHost;
  /** The ferret the server is added for; none when the form opens from Settings, where it can only be Every ferret. */
  readonly ferretId?: string;
  /** The ferret's name, for the words. */
  readonly agentName?: string;
  /** The ferret's runtime (login), when known, for the words. */
  readonly login?: string;
  readonly initialScope?: McpDraftScope;
  readonly previewDebounceMs?: number;
  readonly origin?: string;
  readonly channel?: McpSignInChannelFactory;
}

export function AddMcpForm({
  client,
  host,
  ferretId,
  agentName = 'This ferret',
  login,
  initialScope,
  previewDebounceMs = PREVIEW_DEBOUNCE_MS,
  origin = window.location.origin,
  channel,
}: AddMcpFormProps) {
  const id = useId();
  const [draft, setDraft] = useState<McpDraft>({ ...EMPTY_MCP_DRAFT, scope: initialScope ?? 'machine' });
  const [listing, setListing] = useState<SessionMcpListing | null>(null);
  const [preview, setPreview] = useState<Preview>({ kind: 'idle' });
  const submittingHeld = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [added, setAdded] = useState<SessionMcpAdded | SessionMcpMachineAdded | null>(null);
  // Any typed word is lost with the form, so leaving the page asks first; once the server is added nothing is left to lose.
  useReportUnsaved(
    added === null && [draft.name, draft.command, draft.url, draft.env].some(words => words.trim() !== ''),
  );
  // The request key a project draft's address answered with a sign-in challenge for (read through the machine preview).
  const [signsInKey, setSignsInKey] = useState<string | null>(null);
  const live = useRef('');
  // The preview names the runtime in words; the read waits until a login add is chosen.
  const runtimeNames = useRuntimeNames(client, draft.scope === 'login');
  // The sign-in look below is a POST that needs fleet.configure; it runs only while that is open now, never to raise a prompt.
  const authority = useChangeAuthority(client);
  const mayLook = authority?.kind === 'open';

  // Whether a project write is possible here at all: read once.
  useEffect(() => {
    if (ferretId === undefined) return;
    const controller = new AbortController();
    readFerretMcpListing(client, ferretId, controller.signal)
      .then(read => {
        setListing(read);
        // Nowhere to write a project file: the default scope serves instead.
        if (read.project === null)
          setDraft(current => (current.scope === 'project' ? { ...current, scope: 'machine' } : current));
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setListing({ project: null, projectUnavailable: 'Ferretry could not read this ferret’s project.' });
      });
    return () => controller.abort();
  }, [client, ferretId]);

  // The addresses added here already, for the one line about a '/' at the end. A read that fails says nothing.
  const [addresses, setAddresses] = useState<readonly string[]>([]);
  const typesAddress = draft.transport === 'url';
  useEffect(() => {
    if (!typesAddress) return;
    let wanted = true;
    readStoredMcpServers(client).then(
      list => {
        if (wanted) setAddresses(list.servers.flatMap(server => (server.url === undefined ? [] : [server.url])));
      },
      () => undefined,
    );
    return () => {
      wanted = false;
    };
  }, [client, typesAddress]);

  const result = draftRequest(draft);
  const key = result.kind === 'ready' ? JSON.stringify([draft.scope, result.request]) : '';
  live.current = key;

  // The preview follows the draft, debounced, and a stale answer is dropped.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the identity of the request, scope and draft
  useEffect(() => {
    if (result.kind !== 'ready') {
      setPreview({ kind: 'idle' });
      return;
    }
    const request = result.request;
    const scope = draft.scope;
    const timer = setTimeout(() => {
      setPreview({ kind: 'loading', key });
      const asked =
        scope === 'machine' || ferretId === undefined
          ? previewMachineMcp(client, request)
          : previewFerretMcp(client, ferretId, scope, request);
      asked.then(
        answer => {
          if (live.current === key) setPreview({ kind: 'ready', key, preview: answer });
        },
        (reason: unknown) => {
          if (live.current === key) setPreview({ kind: 'failed', key, reason: changeRefusalSentence(reason) });
        },
      );
    }, previewDebounceMs);
    return () => clearTimeout(timer);
  }, [key, client, ferretId, previewDebounceMs]);

  // A project server whose address asks for a sign-in makes Claude ask and sign in itself: ask the daemon to look, so the
  // form can say so. It is skipped unless fleet.configure is open right now (the look is a POST the person did not ask for,
  // so it must never raise a passkey step-up). A refused or failed look says nothing (the project add is not blocked by it).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the identity of the request, scope and draft
  useEffect(() => {
    setSignsInKey(null);
    if (!mayLook || result.kind !== 'ready' || draft.scope !== 'project' || result.request.server.transport !== 'url')
      return;
    const request = result.request;
    const timer = setTimeout(() => {
      previewMachineMcp(client, request).then(
        answer => {
          if (live.current === key && answer.oauth) setSignsInKey(key);
        },
        () => undefined,
      );
    }, previewDebounceMs);
    return () => clearTimeout(timer);
  }, [key, client, previewDebounceMs, mayLook]);

  const update = (patch: Partial<McpDraft>): void => {
    setFailure(null);
    setDraft(current => ({ ...current, ...patch }));
  };

  const fresh = preview.kind === 'ready' && preview.key === key ? preview.preview : null;

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (result.kind !== 'ready' || fresh === null || submittingHeld.current) return;
    submittingHeld.current = true;
    setSubmitting(true);
    setFailure(null);
    try {
      setAdded(
        draft.scope === 'machine' || ferretId === undefined
          ? await addMachineMcp(client, result.request)
          : await addFerretMcp(client, ferretId, draft.scope, {
              ...result.request,
              ...(fresh.scope === 'project' ? { etag: fresh.etag } : {}),
            }),
      );
    } catch (reason) {
      setFailure(changeRefusalSentence(reason));
    } finally {
      submittingHeld.current = false;
      setSubmitting(false);
    }
  };

  if (added !== null)
    return (
      <AddedStep
        added={added}
        agentName={agentName}
        client={client}
        {...(ferretId === undefined ? {} : { ferretId })}
        host={host}
        loginFerrets={fresh?.scope === 'login' ? fresh.ferrets : 0}
        oauth={added.scope === 'machine' ? added.oauth : draft.transport === 'url' && draft.oauth}
        origin={origin}
        {...(channel === undefined ? {} : { channel })}
      />
    );

  const projectUnavailable = listing === null ? null : listing.project === null ? listing.projectUnavailable : null;
  const reason = result.kind === 'incomplete' ? result.reason : null;
  const twin = typesAddress ? slashTwinLine(draft.url.trim(), addresses) : undefined;
  // The registered project's name when Projects has one for this folder, else the folder the .mcp.json sits in.
  const projectFolder =
    listing?.project == null ? null : (listing.project.name ?? projectFolderName(listing.project.path));

  return (
    <form
      aria-busy={submitting ? true : undefined}
      className="fy-action-form__body"
      data-add-mcp=""
      noValidate
      onSubmit={event => void submit(event)}
    >
      {ferretId === undefined ? null : (
        <fieldset className="fy-action-form__fieldset">
          <legend className="fy-action-form__label">Scope</legend>
          <div className="fy-choice-cards">
            <ChoiceCard
              checked={draft.scope === 'machine'}
              name={`${id}-scope`}
              onChange={() => update({ scope: 'machine' })}
              title="Every ferret"
              value="machine"
            >
              One server on this machine for every ferret, now and later. If it asks for a sign-in, you sign in next.
            </ChoiceCard>
            <ChoiceCard
              checked={draft.scope === 'project'}
              disabled={projectUnavailable !== null && projectUnavailable !== undefined}
              name={`${id}-scope`}
              onChange={() => update({ scope: 'project' })}
              title="This project"
              value="project"
            >
              {projectUnavailable ?? (
                <>
                  Writes <span className="font-mono">.mcp.json</span>
                  {projectFolder === null ? '' : ` in ${projectFolder}`}; shared with everyone on the repo.
                </>
              )}
            </ChoiceCard>
            <ChoiceCard
              checked={draft.scope === 'login'}
              name={`${id}-scope`}
              onChange={() => update({ scope: 'login' })}
              title="This login"
              value="login"
            >
              Every ferret on <span className="font-mono">{login ?? 'this login'}</span>.
            </ChoiceCard>
          </div>
        </fieldset>
      )}
      <fieldset className="fy-action-form__fieldset">
        <legend className="fy-action-form__label">Type</legend>
        <div className="fy-segmented">
          {(['command', 'url'] as const).map(transport => (
            <label className="fy-segmented__option" key={transport}>
              <input
                checked={draft.transport === transport}
                name={`${id}-type`}
                onChange={() => update({ transport })}
                type="radio"
                value={transport}
              />
              <span>{transport === 'command' ? 'Command (stdio)' : 'URL (HTTP)'}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <FormField id={`${id}-name`} label="Name">
        <input
          autoCapitalize="none"
          autoComplete="off"
          className="kt-input w-full"
          id={`${id}-name`}
          onChange={event => update({ name: event.target.value })}
          placeholder="sentry"
          spellCheck={false}
          value={draft.name}
        />
      </FormField>
      {draft.transport === 'url' ? (
        <>
          <FormField id={`${id}-url`} label="URL">
            <input
              autoCapitalize="none"
              className="kt-input w-full"
              id={`${id}-url`}
              inputMode="url"
              onChange={event => update({ url: event.target.value })}
              placeholder="https://mcp.sentry.dev/mcp"
              spellCheck={false}
              value={draft.url}
            />
          </FormField>
          {twin === undefined ? null : (
            <p className="fy-action-form__note" data-add-mcp-slash-twin="" role="status">
              {twin}
            </p>
          )}
          {draft.scope === 'login' ? (
            <label className="fy-action-form__check">
              <input
                checked={draft.oauth}
                onChange={event => update({ oauth: event.target.checked })}
                type="checkbox"
              />
              <span>Sign in through Ferretry (OAuth); the token goes to the secret store.</span>
            </label>
          ) : draft.scope === 'machine' ? (
            <p className="fy-action-form__note" data-add-mcp-machine-note="">
              Ferretry looks at the address once. If it asks for a sign-in, you sign in right after Add; no ferret gets
              the server before then.
            </p>
          ) : (
            <>
              <p className="fy-action-form__note">
                If it asks for a sign-in, sign in from Info › Context › MCP once it is added: Ferretry keeps the token
                for this project.
              </p>
              {signsInKey === key && key !== '' ? (
                <p className="fy-action-form__failure" data-add-mcp-project-signs-in="" role="alert">
                  This address asks for a sign-in. A project server makes Claude ask and sign in itself: use Every
                  ferret so Ferretry signs in once, from your phone too.
                </p>
              ) : null}
            </>
          )}
        </>
      ) : (
        <>
          <FormField id={`${id}-command`} label="Command">
            <input
              autoCapitalize="none"
              className="kt-input w-full font-mono"
              id={`${id}-command`}
              onChange={event => update({ command: event.target.value })}
              placeholder="npx -y @sentry/mcp-server"
              spellCheck={false}
              value={draft.command}
            />
          </FormField>
          <FormField
            help={
              draft.scope !== 'project' ? (
                <>
                  One NAME=value per line. A secret is <span className="font-mono">{reference('secret:NAME')}</span>,
                  never the value.
                </>
              ) : (
                <>
                  One NAME=value per line. A secret is <span className="font-mono">{reference('NAME')}</span>, filled in
                  from the ferret’s environment.
                </>
              )
            }
            id={`${id}-env`}
            label="Environment"
          >
            <textarea
              className="kt-input w-full font-mono"
              id={`${id}-env`}
              onChange={event => update({ env: event.target.value })}
              placeholder={`SENTRY_TOKEN=${reference(draft.scope !== 'project' ? 'secret:SENTRY_TOKEN' : 'SENTRY_TOKEN')}`}
              rows={2}
              spellCheck={false}
              value={draft.env}
            />
          </FormField>
        </>
      )}
      {reason === null ? null : (
        <p className="fy-action-form__error" data-add-mcp-refusal="" role="alert">
          {reason}
        </p>
      )}
      <PreviewView preview={preview} currentKey={key} runtimeNames={runtimeNames} />
      <FormFailure message={failure} />
      <FormFoot
        disabled={fresh === null}
        icon={<Plus aria-hidden="true" size={14} />}
        onCancel={host.close}
        submitLabel={twin === undefined ? 'Add server' : 'Add anyway'}
        submitting={submitting}
      />
    </form>
  );
}

function ChoiceCard({
  name,
  value,
  title,
  checked,
  disabled = false,
  onChange,
  children,
}: {
  readonly name: string;
  readonly value: string;
  readonly title: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onChange: () => void;
  readonly children: ReactNode;
}) {
  return (
    <label className={cn('fy-choice-card', disabled && 'fy-choice-card--disabled')} data-choice={value}>
      <input checked={checked} disabled={disabled} name={name} onChange={onChange} type="radio" value={value} />
      <span className="fy-choice-card__text">
        <strong>{title}</strong>
        <small>{children}</small>
      </span>
    </label>
  );
}

/** A diff repeats lines, so a line's position is the only identity it has. */
const numbered = (diff: readonly SessionMcpDiffLine[]) =>
  diff.map((line, position) => ({ id: `line-${position}`, line }));

function PreviewView({
  preview,
  currentKey,
  runtimeNames,
}: {
  readonly preview: Preview;
  readonly currentKey: string;
  readonly runtimeNames: RuntimeNames;
}) {
  if (preview.kind === 'idle' || currentKey === '') return null;
  if (preview.kind === 'loading' || preview.key !== currentKey)
    return <Loading kind="bar" label="Reading what this would change…" />;
  if (preview.kind === 'failed')
    return (
      <p className="fy-action-form__failure" data-add-mcp-preview-failed="" role="alert">
        {preview.reason}
      </p>
    );
  const shown = preview.preview;
  if (shown.scope === 'machine')
    return (
      <div className="fy-action-form__note" data-add-mcp-preview="machine">
        <p className="m-0">
          {shown.replaces ? 'Replaces' : 'Adds'} the server for every ferret on this machine
          {shown.ferrets > 1 ? ` (${shown.ferrets} ferrets)` : ''}.
          {shown.oauth ? ' This server signs in — you’ll sign in next.' : ''}
        </p>
        {shown.note === undefined ? null : (
          <p className="m-0" data-add-mcp-preview-note="" role="status">
            {shown.note}
          </p>
        )}
      </div>
    );
  if (shown.scope === 'login')
    return (
      <p className="fy-action-form__note" data-add-mcp-preview="login">
        {shown.replaces ? 'Replaces' : 'Adds'} the server in profile{' '}
        <strong>{profileDisplayName(shown.profile)}</strong>, used by{' '}
        <strong>{runtimeNames.get(shown.runtime) ?? 'this ferret’s runtime'}</strong>
        {shown.ferrets > 1 ? ` — ${shown.ferrets} ferrets run on it` : ''}.
      </p>
    );
  return (
    <div className="fy-action-form__field" data-add-mcp-preview="project">
      <span className="fy-action-form__label">Preview of the repo change</span>
      <div className="fy-diff">
        <div className="fy-diff__file">
          <span className="font-mono">{shown.path}</span>
          <span>{shown.etag === null ? 'new file' : shown.replaces ? 'replaces 1 server' : '+1 server'}</span>
        </div>
        <pre className="fy-diff__body">
          {numbered(shown.diff).map(({ id, line }) => (
            <span className="fy-diff__line" data-kind={line.kind} key={id}>
              {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
              {line.text}
            </span>
          ))}
        </pre>
      </div>
    </div>
  );
}

function AddedStep({
  added,
  agentName,
  client,
  ferretId,
  loginFerrets,
  oauth,
  origin,
  channel,
  host,
}: {
  readonly added: SessionMcpAdded | SessionMcpMachineAdded;
  readonly agentName: string;
  readonly client: McpClient;
  /** Absent when the form opened from Settings: there is no ferret to reload. */
  readonly ferretId?: string;
  /** How many ferrets the preview said run on the login the server went to. */
  readonly loginFerrets: number;
  readonly oauth: boolean;
  readonly origin: string;
  readonly channel?: McpSignInChannelFactory;
  readonly host: AddMcpHost;
}) {
  const id = useId();
  const actionHeld = useRef(false);
  const [busy, setBusy] = useState<'reload' | 'sign-in' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [flow, setFlow] = useState<McpOAuthFlow | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [queued, setQueued] = useState<string | null>(null);
  const [others, setOthers] = useState<readonly OtherFerret[]>([]);
  const [reloadAll, setReloadAll] = useState(false);
  // v4 restarted at once, so that stays the default; "when idle" is the choice that interrupts nothing.
  const [when, setWhen] = useState<RestartWhen>('now');
  // "Restart now" interrupts a turn, so it is asked once before anything is sent.
  const [confirming, setConfirming] = useState(false);
  const redirectUri = useMemo(() => mcpRedirectUri(origin), [origin]);

  // A login add reaches every ferret on that runtime: read who else is alive on it, once, when more than this one run there.
  const runtime = added.scope === 'login' ? added.runtime : null;
  useEffect(() => {
    if (runtime === null || ferretId === undefined || loginFerrets <= 1) return;
    let live = true;
    readFerrets(client).then(
      rows => live && setOthers(otherLiveFerrets(runtime, ferretId, rows)),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, ferretId, loginFerrets, runtime]);

  const reload = async (): Promise<void> => {
    if (ferretId === undefined || actionHeld.current) return;
    actionHeld.current = true;
    setBusy('reload');
    setFailure(null);
    try {
      const otherIds = reloadAll ? others.map(other => other.id) : [];
      const result = await restartFerrets(client, [ferretId, ...otherIds], when);
      const report = reloadReport(result, ferretId, agentName, otherIds);
      // A retry is for this ferret (and any other that was not reloaded or queued): the ones already dealt with stay out.
      const settled = dealtWith(result, otherIds);
      if (settled.size > 0) {
        const remaining = others.filter(other => !settled.has(other.id));
        setOthers(remaining);
        if (remaining.length === 0) setReloadAll(false);
      }
      if (report.closes) host.close();
      else if (report.retry) setFailure(report.sentence);
      else setQueued(report.sentence);
    } catch (reason) {
      setFailure(changeRefusalSentence(reason));
    } finally {
      setConfirming(false);
      actionHeld.current = false;
      setBusy(null);
    }
  };

  const startSignIn = async (): Promise<void> => {
    if (actionHeld.current) return;
    actionHeld.current = true;
    setBusy('sign-in');
    setFailure(null);
    try {
      setFlow(await startMcpSignIn(client, added.name, { redirectUri }));
    } catch (reason) {
      setFailure(changeRefusalSentence(reason));
    } finally {
      actionHeld.current = false;
      setBusy(null);
    }
  };

  // A server the daemon says signs in opens its sign-in straight away, once: nothing else works until it is done.
  const autoStarted = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival
  useEffect(() => {
    if (added.scope !== 'machine' || !added.oauth || autoStarted.current) return;
    autoStarted.current = true;
    void startSignIn();
  }, []);

  const canReload = ferretId !== undefined;
  // An Every ferret server that signs in reaches no ferret before the sign-in: a reload now would pick up nothing.
  const reloadReady = canReload && !(added.scope === 'machine' && oauth && !signedIn);
  return (
    <div className="fy-action-form__body" data-add-mcp-added={added.scope}>
      <p className="fy-action-form__ok" role="status">
        <CheckCircle2 aria-hidden="true" size={16} />
        <span>
          Added <strong className="font-mono">{added.name}</strong>{' '}
          {added.scope === 'machine' ? (
            'for every ferret'
          ) : added.scope === 'project' ? (
            <>
              to <span className="font-mono">{added.path}</span>
            </>
          ) : (
            <>
              to login <span className="font-mono">{added.runtime}</span>
            </>
          )}
          .
        </span>
      </p>
      {added.scope === 'machine' && added.note !== undefined ? (
        <p className="fy-action-form__note" data-add-mcp-added-note="" role="status">
          {added.note}
        </p>
      ) : null}
      <p className="fy-action-form__note">
        {canReload ? `${agentName} picks it up after a reload: its CLI restarts with its conversation. ` : ''}
        {added.scope === 'machine'
          ? `${canReload ? 'Other ferrets' : 'Every ferret'} get it on their next start${added.oauth ? ', once you have signed in' : ''}.`
          : added.scope === 'project'
            ? 'Other ferrets on this repo get it on their next start. Claude Code asks once to trust a new project server; answer it in the Console.'
            : 'Other ferrets on this login get it on their next start.'}
      </p>
      {oauth ? (
        <div className="fy-action-form__row">
          <span className="fy-action-form__note">
            {signedIn ? 'Signed in; the token is in the secret store.' : 'This server signs in through Ferretry.'}
          </span>
          {signedIn ? null : (
            <Button
              busy={busy === 'sign-in'}
              busyLabel="Opening sign-in…"
              data-add-mcp-sign-in=""
              disabled={busy !== null}
              onClick={() => void startSignIn()}
              size="sm"
              type="button"
            >
              Sign in
            </Button>
          )}
        </div>
      ) : null}
      {added.scope === 'login' && others.length > 0 && queued === null ? (
        <label className="fy-action-form__check">
          <input checked={reloadAll} onChange={event => setReloadAll(event.target.checked)} type="checkbox" />
          <span>
            Also reload the other {others.length} ferret{others.length === 1 ? '' : 's'} on this login
          </span>
        </label>
      ) : null}
      {reloadReady && queued === null && !confirming ? (
        <fieldset className="fy-action-form__fieldset" data-add-mcp-when="">
          <legend className="fy-action-form__label">Reload</legend>
          <div className="fy-choice-cards">
            <ChoiceCard
              checked={when === 'now'}
              name={`${id}-when`}
              onChange={() => setWhen('now')}
              title="Restart now"
              value="now"
            >
              At once, even in the middle of a turn: that turn is interrupted and the conversation resumes.
            </ChoiceCard>
            <ChoiceCard
              checked={when === 'idle'}
              name={`${id}-when`}
              onChange={() => setWhen('idle')}
              title="When each ferret is idle"
              value="idle"
            >
              Nothing is interrupted: a ferret that is working reloads at its next idle moment.
            </ChoiceCard>
          </div>
        </fieldset>
      ) : null}
      {queued === null ? null : (
        <p className="fy-action-form__note" data-add-mcp-queued="" role="status">
          {queued}
        </p>
      )}
      {confirming ? (
        <p className="fy-action-form__note" data-add-mcp-confirm="" role="alert">
          Restart{' '}
          {reloadAll && others.length > 0
            ? `${agentName} and ${others.length} other ferret${others.length === 1 ? '' : 's'}`
            : agentName}{' '}
          now? A ferret that is working has its current turn interrupted; its conversation resumes.
        </p>
      ) : null}
      <FormFailure message={failure} />
      <div className="fy-action-form__foot">
        {confirming ? (
          <>
            <Button
              disabled={busy !== null}
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="ghost"
            >
              Back
            </Button>
            <Button
              busy={busy === 'reload'}
              busyLabel="Reloading…"
              icon={<RotateCw aria-hidden="true" size={14} />}
              data-add-mcp-reload-confirm=""
              disabled={busy !== null}
              onClick={() => void reload()}
              size="sm"
              type="button"
              variant="primary"
            >
              Restart now
            </Button>
          </>
        ) : (
          <>
            <Button disabled={busy !== null} onClick={host.close} size="sm" type="button" variant="ghost">
              {queued === null ? (canReload ? 'Later' : 'Done') : 'Close'}
            </Button>
            {queued === null && reloadReady ? (
              <Button
                busy={busy === 'reload'}
                busyLabel="Reloading…"
                icon={<RotateCw aria-hidden="true" size={14} />}
                data-add-mcp-reload=""
                disabled={busy !== null}
                onClick={() => (when === 'now' ? setConfirming(true) : void reload())}
                size="sm"
                type="button"
                variant="primary"
              >
                Reload this ferret
              </Button>
            ) : null}
          </>
        )}
      </div>
      {flow === null ? null : (
        <McpSignInSheet
          client={client}
          component={flow.component}
          flow={flow}
          machineName={MACHINE_NAME}
          onClose={() => setFlow(null)}
          onSignedIn={() => setSignedIn(true)}
          redirectUri={redirectUri}
          {...(channel === undefined ? {} : { channel })}
        />
      )}
    </div>
  );
}
