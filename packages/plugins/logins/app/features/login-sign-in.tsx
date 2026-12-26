/**
 * Signing one login in, in place (docs/design/harness-login.md).
 *
 * The harness's own sign-in, driven from here: Claude shows a link and takes back the code its page shows; Codex shows
 * a link and a device code and finishes on its own — or, when device codes do not work for the account, shows a link
 * and takes back the address the browser ends on. The daemon holds no token while it happens — the harness writes its
 * own login into the one store every runtime on it reads, so one sign-in fixes all of them.
 *
 * A login has one sign-in at a time. Starting one that is already running — a page that reloaded, a phone that slept —
 * picks it up and shows it again; "Start over" ends it and starts a fresh one. A start after a sign-in failed is a
 * start-over too, so a leftover Codex sign-in holding the machine's callback port is cleared on the way.
 *
 * The live flow is re-read every two seconds only while it waits for the person, because they are acting somewhere
 * this browser cannot see; it stops the moment the flow ends. The code or address a person pastes goes to the daemon
 * and is cleared from this tree before the request settles.
 */

import { daemonOfClient, PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import { harnessName, isHarnessKey } from '../../contract/harness-words.ts';
import {
  type HarnessLoginCodexMethod,
  type HarnessLoginFlow,
  type LoginView,
  MISSING_TOOL_SLOT,
  chipNames,
} from '../../contract/index.ts';
import { refusalSentence, type LoginsClient } from '../lib/client.ts';
import type { LoginPanelWording } from '../lib/harness-login-model.ts';
import {
  cancelLoginSignIn,
  type LoginSignInFlow,
  readLoginSignIn,
  recheckLoginSignIn,
  restartLoginSignIn,
  startLoginSignIn,
  submitLoginSignInCode,
  switchLoginSignInToLink,
} from '../lib/harness-login-api.ts';
import { finishSignInLabel, signedInSentence, signInCoverage } from '../lib/logins-view.ts';
import { Button, ChangeApplyPanel, useChangeAuthority } from '../ui.ts';
import { ClaudeLoginPanel } from './claude-login-panel.tsx';
import { CodexLoginPanel } from './codex-login-panel.tsx';
import { type ActSink, useStepAct } from './step-act.ts';

/** How often a waiting sign-in is re-read. */
const SIGN_IN_POLL_MS = 2_000;

export interface LoginSignInProps {
  readonly login: LoginView;
  readonly machineName: string;
  readonly client: LoginsClient;
  /** What the login's card is called: the panel is headed by it. Absent, no card is there yet and the tool's name stands. */
  readonly title?: string;
  /** The harness accepted the sign-in. The caller re-reads what changed. */
  readonly onSignedIn: () => void;
  /** Supplied in tests. */
  readonly pollMs?: number;
  /** Start the sign-in on mount: the login was made a moment ago by the person's own press, so a second press would add nothing. */
  readonly autoStart?: boolean;
  /** A first-run page's footer takes the idle "Sign in to <tool>" press as its primary (`StepHost.act`); absent, the card draws the button. */
  readonly onAct?: ActSink;
  /** The person cancelled, or chose not to start: a card that opened this folds it away again. Absent, there is nothing to fold. */
  readonly onClose?: () => void;
  /** The running sign-in in its small form, where the card around it already says whose it is (a chat's). */
  readonly compact?: boolean;
}

const WAITING: ReadonlySet<HarnessLoginFlow['state']> = new Set([
  'starting',
  'awaiting-code',
  'awaiting-approval',
  'awaiting-callback',
  'finishing',
]);

const waiting = (flow: HarnessLoginFlow | null): boolean => flow !== null && WAITING.has(flow.state);

/** A Codex flow that is on its link sign-in, which its endings and its next start follow. */
const onLink = (flow: HarnessLoginFlow | null): boolean =>
  flow !== null && isHarnessKey(flow, 'codex') && (flow.state === 'awaiting-callback' || flow.state === 'finishing');

/** The install of the tool a sign-in did not find (Runtimes' panel, in `logins.missing-tool`); nothing where none is placed. */
function InstallTool({
  client,
  harness,
  onInstalled,
}: {
  readonly client: LoginsClient;
  readonly harness: string;
  readonly onInstalled: () => void;
}) {
  const daemon = daemonOfClient(client);
  const usable = useSlotHasUsablePanels(daemon ?? '', MISSING_TOOL_SLOT);
  if (daemon === undefined || !usable) return null;
  return (
    <PanelSlot daemon={daemon} slot={MISSING_TOOL_SLOT} props={{ harness, label: harnessName(harness), onInstalled }} />
  );
}

export function LoginSignIn({
  login,
  title,
  machineName,
  client,
  onSignedIn,
  pollMs = SIGN_IN_POLL_MS,
  autoStart = false,
  onAct,
  onClose,
  compact = false,
}: LoginSignInProps) {
  const [flow, setFlow] = useState<LoginSignInFlow | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Codex's sign-in method for the next start: a link unless the person picks a device code (r11 O6). Follows a flow that moved to a link by itself. */
  const [method, setMethod] = useState<HarnessLoginCodexMethod>('link');
  const reported = useRef<string | null>(null);
  /** What this caller may change here: a remote caller that needs a passkey is told so, one that is refused is not offered the button. */
  const authority = useChangeAuthority(client);

  const finished = useCallback(
    (next: LoginSignInFlow): void => {
      setFlow(next);
      if (onLink(next)) setMethod('link');
      if (next.state === 'complete' && reported.current !== next.flowId) {
        reported.current = next.flowId;
        onSignedIn();
      }
    },
    [onSignedIn],
  );

  useEffect(() => {
    if (flow === null || !waiting(flow)) return;
    const timer = globalThis.setTimeout(() => {
      void readLoginSignIn(client, flow.flowId)
        .then(finished)
        .catch((error: unknown) => setRefusal(refusalSentence(error)));
    }, pollMs);
    return () => globalThis.clearTimeout(timer);
  }, [client, finished, flow, pollMs]);

  /**
   * Start this login's sign-in. `over` ends whatever sign-in is running for it first (`running` names it, when this
   * screen knows it); otherwise one already running is picked up.
   */
  const start = async (over: boolean, running?: string, chosen: HarnessLoginCodexMethod = method): Promise<void> => {
    setRefusal(null);
    setBusy(true);
    try {
      const request = {
        loginId: login.id,
        ...(isHarnessKey(login, 'codex') && chosen === 'link' ? { method: chosen } : {}),
      } as Parameters<typeof startLoginSignIn>[1];
      finished(over ? await restartLoginSignIn(client, request, running) : await startLoginSignIn(client, request));
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  /**
   * "Start a new sign-in" after an ending: ONE press starts the new sign-in (over the ended one, so a leftover Codex sign-in
   * holding the callback port is cleared on the way) rather than only returning to the idle card. A refusal shows on the
   * ended panel it was pressed on.
   */
  const again = (chosen?: HarnessLoginCodexMethod): void => void start(true, undefined, chosen);

  const autoStarted = useRef(false);
  useEffect(() => {
    if (!autoStart || autoStarted.current) return;
    autoStarted.current = true;
    void start(false);
  }); // runs once: the ref guards it; `start` closes over the latest state

  const answer = async (
    send: (flowId: string) => Promise<Awaited<ReturnType<typeof submitLoginSignInCode>>>,
    afterAccept?: () => void,
  ): Promise<void> => {
    if (flow === null) return;
    setBusy(true);
    setRefusal(null);
    try {
      const reply = await send(flow.flowId);
      if (reply.outcome === 'accepted') {
        afterAccept?.();
        finished(reply.flow);
      } else setRefusal(reply.reason);
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  const submit = (code: string): Promise<void> => answer(flowId => submitLoginSignInCode(client, flowId, code));
  const switchToLink = (): Promise<void> =>
    answer(
      flowId => switchLoginSignInToLink(client, flowId),
      () => setMethod('link'),
    );

  /**
   * Look in the store again, launching nothing: for a sign-in whose harness finished but whose login was not found — it
   * may have landed late. Found, the flow completes; still missing, the flow's own reason now says what THIS look found.
   */
  const recheck = async (): Promise<void> => {
    if (flow === null) return;
    setBusy(true);
    setRefusal(null);
    try {
      const reply = await recheckLoginSignIn(client, flow.flowId);
      if (reply.outcome === 'accepted') finished(reply.flow);
      else {
        setRefusal('Looked again just now, and there is still no usable login. What that look found is below.');
        finished(await readLoginSignIn(client, flow.flowId));
      }
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (): Promise<void> => {
    if (flow === null) return;
    setBusy(true);
    try {
      await cancelLoginSignIn(client, flow.flowId);
    } catch {
      // The flow ends on its own within minutes; the panel goes back to its start either way.
    } finally {
      setBusy(false);
      setFlow(null);
      onClose?.();
    }
  };

  /** The way out while nothing is under way: before a start, and after an ending that offers only another try. */
  const notNow =
    onClose === undefined || busy ? null : (
      <Button type="button" variant="ghost" className="self-start" data-login-sign-in-close="" onClick={onClose}>
        Not now
      </Button>
    );
  const name = harnessName(login.harness);
  const linkStart = isHarnessKey(login, 'codex') && method === 'link';
  useStepAct(
    onAct,
    login.signIn.available && flow === null
      ? {
          label: linkStart ? `Sign in to ${name} with a link` : `Sign in to ${name}`,
          busy,
          busyLabel: 'Starting sign-in…',
          disabled: authority === null || authority.kind === 'refused',
          onClick: () => void start(false),
        }
      : null,
  );
  if (!login.signIn.available)
    return (
      <p className="m-0 text-cell leading-base text-muted" data-login-sign-in="unavailable">
        {login.signIn.reason}
      </p>
    );

  if (flow === null)
    return (
      <section className="fy-lg-group" data-login-sign-in="start">
        <div>
          <p className="m-0 text-row font-semibold text-fg">Sign in to {title ?? name}</p>
          <p className="mb-0 mt-1 text-cell leading-base text-muted">{signInCoverage(login, machineName)}</p>
        </div>
        {/* A tool that is not on the machine installs right here, and the sign-in begins when it is. Nothing is drawn for a tool that is. */}
        <InstallTool client={client} harness={login.harness} onInstalled={() => void start(false)} />
        <ChangeApplyPanel
          machineName={machineName}
          authority={authority}
          busy={busy}
          busyLabel="Starting sign-in…"
          refusal={refusal}
          submitLabel={linkStart ? `Sign in to ${name} with a link` : `Sign in to ${name}`}
          onSubmit={() => void start(false)}
          hideSubmit={onAct !== undefined}
        />
        {isHarnessKey(login, 'codex') ? (
          <div data-login-sign-in-method={method}>
            <p className="m-0 text-meta leading-base text-muted">
              {linkStart ? 'You’ll paste back the address the browser ends on.' : 'You’ll type a code at the provider.'}
            </p>
            <Button
              type="button"
              className="mt-2"
              disabled={busy}
              onClick={() => setMethod(linkStart ? 'device-code' : 'link')}
            >
              {linkStart ? 'Use a device code instead' : 'Sign in with a link instead'}
            </Button>
          </div>
        ) : null}
        {notNow}
      </section>
    );

  const wording: LoginPanelWording = {
    coverage: signInCoverage(login, machineName),
    signedIn: signedInSentence(login.usedBy.length),
    finishLabel: finishSignInLabel(login),
  };
  const common = {
    accountLabel: title ?? chipNames([login])[0] ?? login.id,
    loginId: login.id,
    busy,
    refusal,
    wording,
    compact,
    onStart: () => again(),
    onCancel: () => void cancel(),
    ...(waiting(flow) ? { onStartOver: () => void start(true, flow.flowId) } : {}),
    ...(flow.state === 'failed' && flow.recheck === true ? { onRecheck: () => void recheck() } : {}),
    ...(flow.state === 'failed' && flow.missingTool === true
      ? { install: <InstallTool client={client} harness={login.harness} onInstalled={() => again()} /> }
      : {}),
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-login-sign-in={flow.state}>
      {isHarnessKey(flow, 'claude-code') ? (
        <ClaudeLoginPanel key={flow.flowId} {...common} flow={flow} onSubmitCode={code => void submit(code)} />
      ) : (
        <CodexLoginPanel
          key={flow.flowId}
          {...common}
          flow={flow}
          linked={linkStart}
          onUseLink={() => void switchToLink()}
          onStartLink={() => {
            setMethod('link');
            again('link');
          }}
          onStartDeviceCode={() => {
            setMethod('device-code');
            again('device-code');
          }}
          onSubmitAddress={address => void submit(address)}
        />
      )}
      {waiting(flow) || flow.state === 'complete' ? null : notNow}
    </div>
  );
}
