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
 * THE BUTTON RULE (docs/design/button-rule.md). The action of a line is a real button IN that line (Open, Copy link, Check);
 * this part never hands a button to a page's footer, which only goes on to the next step. In the SETUP (`setup`) the sign-in is
 * PREPARED when the page opens: once per visit, only where the person may change things without a passkey, and never for a login
 * that already works; leaving ends only a sign-in THIS visit began (one picked up, as after a reload, is left to run out). A
 * prepared sign-in nobody uses ends quietly; one that has run out makes a new link at the press on Open or Copy link. Outside the
 * setup nothing starts by itself: the card keeps its own "Sign in" press.
 *
 * The live flow is re-read every two seconds only while it waits for the person, because they are acting somewhere
 * this browser cannot see; it stops the moment the flow ends. The code or address a person pastes goes to the daemon
 * and is cleared from this tree before the request settles. The daemon says when a sign-in ends (`expiresAt`); this part only reads it.
 */

import { daemonOfClient, PanelSlot, useSlotHasUsablePanels } from '@ferretry/app';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { harnessName, isHarnessKey } from '../../contract/harness-words.ts';
import {
  type HarnessLoginCodexMethod,
  type HarnessLoginFlow,
  type LoginView,
  MISSING_TOOL_SLOT,
  chipNames,
} from '../../contract/index.ts';
import { refusalCode, refusalSentence, type LoginsClient } from '../lib/client.ts';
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
import {
  Button,
  browserClipboardWriter,
  type ClipboardWriter,
  ChangeApplyPanel,
  type WindowOpener,
  useChangeAuthority,
} from '../ui.ts';
import { ClaudeLoginPanel } from './claude-login-panel.tsx';
import { CodexLoginPanel } from './codex-login-panel.tsx';
import { type LinkLife, LinkLine, NO_LIFE } from './sign-in-restart.tsx';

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
  /**
   * A setup page's sign-in: PREPARED when the page opens (once per visit, only where no passkey is asked, never for a login that
   * works), and leaving ends the one this visit began. The page's footer is only Next; nothing here goes to it.
   */
  readonly setup?: boolean;
  /** In the setup: one more quiet button for the row under the field (the page's "Use a key instead"). */
  readonly extra?: ReactNode;
  /** The person cancelled, or chose not to start: a card that opened this folds it away again. Absent, there is nothing to fold. */
  readonly onClose?: () => void;
  /** The running sign-in in its small form, where the card around it already says whose it is (a chat's). */
  readonly compact?: boolean;
  /** Supplied in tests: the clock the end of a sign-in is read on, the clipboard and the window a press takes. */
  readonly clock?: () => number;
  readonly copy?: ClipboardWriter;
  readonly openWindow?: WindowOpener;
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

/** The link a flow shows, when it shows one. */
const linkOf = (flow: HarnessLoginFlow | null): string | undefined =>
  flow !== null &&
  (flow.state === 'awaiting-code' || flow.state === 'awaiting-approval' || flow.state === 'awaiting-callback')
    ? flow.verificationUrl
    : undefined;

/** A login that works: nothing to prepare. `refresh_due` is renewed by the harness itself. */
const works = (login: LoginView): boolean => login.status.word === 'ready' || login.status.word === 'refresh_due';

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

/** A code or an address is with the provider and its answer is still out. */
const withProvider = (flow: LoginSignInFlow): boolean =>
  flow.state === 'finishing' || (flow.state === 'awaiting-code' && flow.checking === true);

export function LoginSignIn({
  login,
  title,
  machineName,
  client,
  onSignedIn,
  pollMs = SIGN_IN_POLL_MS,
  autoStart = false,
  setup = false,
  extra,
  onClose,
  compact = false,
  clock = Date.now,
  copy,
  openWindow,
}: LoginSignInProps) {
  const [flow, setFlow] = useState<LoginSignInFlow | null>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Codex's sign-in method for the next start: a link unless the person picks a device code (r11 O6). Follows a flow that moved to a link by itself. */
  const [method, setMethod] = useState<HarnessLoginCodexMethod>('link');
  /** The flow whose link was opened or copied. A new flow (Start over, a new link) is not opened until its own press. */
  const [openedFlow, setOpenedFlow] = useState<string | null>(null);
  /** The sign-in ran out before anybody used it: it ended QUIETLY, its link stays on the line and a press makes a new one. */
  const [ended, setEnded] = useState(false);
  /** Readings that did not get through, in a row: each arms the next one, so one lost answer never leaves the card standing. */
  const [missed, setMissed] = useState(0);
  const reported = useRef<string | null>(null);
  /** The flow now, for what is said after an await (a press that made a new link must tell the NEW flow it was opened). */
  const current = useRef<LoginSignInFlow | null>(null);
  /** The flow THIS visit began. One picked up from another page or device (a reload too) is never ended by leaving. */
  const began = useRef<string | null>(null);
  const clientNow = useRef(client);
  clientNow.current = client;
  /** What the page hands in anew at every draw. A wait for the next reading never begins again because of it: an open page draws often. */
  const handed = useRef({ clock, onSignedIn });
  handed.current = { clock, onSignedIn };
  /** What this caller may change here: a remote caller that needs a passkey is told so, one that is refused is not offered the button. */
  const authority = useChangeAuthority(client);

  const finished = useCallback((next: LoginSignInFlow): void => {
    current.current = next;
    setFlow(next);
    if (onLink(next)) setMethod('link');
    if (next.state === 'complete' && reported.current !== next.flowId) {
      reported.current = next.flowId;
      handed.current.onSignedIn();
    }
  }, []);

  const opened = flow !== null && openedFlow === flow.flowId;
  useEffect(() => {
    if (flow === null || !waiting(flow) || ended) return;
    const timer = globalThis.setTimeout(() => {
      void readLoginSignIn(client, flow.flowId)
        .then(next => {
          // A prepared sign-in nobody used ran out: that is no failure to tell, only a link that needs a new one at its press.
          const ranOut =
            ('lastCode' in next && next.lastCode === 'expired') ||
            handed.current.clock() >= Date.parse(String(flow.expiresAt));
          if (next.state === 'failed' && linkOf(flow) !== undefined && !opened && ranOut) setEnded(true);
          else finished(next);
          // What a lost reading said goes with the first one that gets through.
          if (missed > 0) {
            setMissed(0);
            setRefusal(null);
          }
        })
        .catch((error: unknown) => {
          setRefusal(refusalSentence(error));
          if (refusalCode(error) !== 'fleet_login_unknown') setMissed(count => count + 1);
          // The machine has no such sign-in any more (it was started anew): nothing more comes, so nothing is waited for.
          else if (withProvider(flow)) {
            current.current = null;
            setFlow(null);
          }
        });
    }, pollMs);
    return () => globalThis.clearTimeout(timer);
  }, [client, ended, finished, flow, missed, opened, pollMs]);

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
      const next = over ? await restartLoginSignIn(client, request, running) : await startLoginSignIn(client, request);
      if (next.resumed !== true) began.current = next.flowId;
      setEnded(false);
      finished(next);
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      setBusy(false);
    }
  };

  /**
   * A NEW link, at the press on Open or Copy link of a sign-in that ran out: the old sign-in ends, a new one starts over it, and
   * only its link is given back. Never an old link. It holds no `busy`: the line says "Getting a new link…" itself.
   */
  const renew = async (): Promise<string | undefined> => {
    try {
      const request = {
        loginId: login.id,
        ...(isHarnessKey(login, 'codex') && method === 'link' ? { method } : {}),
      } as Parameters<typeof startLoginSignIn>[1];
      const next = await restartLoginSignIn(client, request, current.current?.flowId);
      began.current = next.flowId;
      setEnded(false);
      setRefusal(null);
      finished(next);
      return linkOf(next);
    } catch (error) {
      setRefusal(refusalSentence(error));
      return undefined;
    }
  };

  /**
   * "Start a new sign-in" after an ending: ONE press starts the new sign-in (over the ended one, so a leftover Codex sign-in
   * holding the callback port is cleared on the way) rather than only returning to the idle card. A refusal shows on the
   * ended panel it was pressed on.
   */
  const again = (chosen?: HarnessLoginCodexMethod): void => void start(true, undefined, chosen);

  /**
   * Starts by itself, ONCE for a visit, and only where it is the person's own doing: right after a press (`autoStart`), or in the
   * setup where no passkey is asked (`setup`, authority open) and the login does not work already. A start that fails waits for
   * a press: nothing here tries again.
   */
  const startedOnce = useRef(false);
  useEffect(() => {
    if (startedOnce.current || flow !== null) return;
    if (autoStart) {
      startedOnce.current = true;
      void start(false);
      return;
    }
    if (!setup || authority === null) return;
    startedOnce.current = true;
    if (authority.kind !== 'open' || !login.signIn.available || works(login)) return;
    void start(false);
  }); // runs once: the ref guards it; `start` closes over the latest state

  // Leaving the setup page ends the sign-in this visit began, quietly; one picked up from elsewhere runs out by itself.
  useEffect(
    () => () => {
      const running = current.current;
      if (!setup || running === null || !waiting(running) || began.current !== running.flowId) return;
      void cancelLoginSignIn(clientNow.current, running.flowId).catch(() => undefined);
    },
    [setup],
  );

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
    // The flow ends on its own within minutes when this does not get through; the panel goes back to its start either way.
    const last = await cancelLoginSignIn(client, flow.flowId).catch(() => null);
    setBusy(false);
    if (last?.state === 'complete') {
      // The login was saved before the Cancel arrived: it is said, not folded away.
      finished(last);
      return;
    }
    setFlow(null);
    current.current = null;
    onClose?.();
  };

  /** The way out while nothing is under way: before a start, and after an ending that offers only another try. */
  const notNow =
    onClose === undefined || busy ? null : (
      <Button type="button" variant="ghost" className="self-start" data-login-sign-in-close="" onClick={onClose}>
        Not now
      </Button>
    );
  const name = harnessName(login.harness);
  const toolWord = isHarnessKey(login, 'claude-code') ? 'Claude' : 'Codex';
  const linkStart = isHarnessKey(login, 'codex') && method === 'link';
  if (!login.signIn.available)
    return (
      <p className="m-0 text-cell leading-base text-muted" data-login-sign-in="unavailable">
        {login.signIn.reason}
      </p>
    );

  const life: LinkLife = {
    renew,
    opened,
    onOpened: () => setOpenedFlow(current.current?.flowId ?? null),
    expired: ended,
    ...(flow === null || Number.isNaN(Date.parse(String(flow.expiresAt)))
      ? {}
      : { expiresAt: Date.parse(String(flow.expiresAt)) }),
    now: clock,
    ...(openWindow === undefined ? {} : { open: openWindow }),
  };
  const lineCopy = copy ?? browserClipboardWriter();

  if (flow === null) {
    // The setup page's sign-in is prepared as it opens: while it is, the line is busy; a refused start is the sentence and Try again.
    const mayPrepare = setup && !works(login) && (authority === null || authority.kind === 'open');
    if (setup && (mayPrepare || refusal !== null))
      return (
        <section className="fy-lg-group" data-login-sign-in="preparing">
          <LinkLine
            tool={toolWord}
            words={`1 · Open ${toolWord}${toolWord === 'Claude' ? ' and press Authorize.' : ' and sign in.'}`}
            url={undefined}
            life={NO_LIFE}
            copy={lineCopy}
            refusal={refusal ?? undefined}
            onRetry={() => void start(false)}
          />
          {notNow}
        </section>
      );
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
  }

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
    life,
    setup,
    ...(copy === undefined ? {} : { copy }),
    onStart: () => again(),
    onCancel: () => void cancel(),
    // In the setup Start over stands only after something was opened, failed or ran out; elsewhere whenever the sign-in waits.
    ...(waiting(flow) && (!setup || opened || ended) ? { onStartOver: () => void start(true, flow.flowId) } : {}),
    ...(extra === undefined ? {} : { extra }),
    ...(flow.state === 'failed' && flow.recheck === true ? { onRecheck: () => void recheck() } : {}),
    ...(flow.state === 'failed' && flow.missingTool === true
      ? { install: <InstallTool client={client} harness={login.harness} onInstalled={() => again()} /> }
      : {}),
  };
  return (
    <div className="flex min-w-0 flex-col gap-2" data-login-sign-in={flow.state}>
      {isHarnessKey(flow, 'claude-code') ? (
        <ClaudeLoginPanel {...common} flow={flow} onSubmitCode={code => submit(code)} />
      ) : (
        <CodexLoginPanel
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
          onSubmitAddress={address => submit(address)}
        />
      )}
      {waiting(flow) || flow.state === 'complete' ? null : notNow}
    </div>
  );
}
