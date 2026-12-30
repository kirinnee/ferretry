/**
 * SIGN IN TO ONE OWN ACCOUNT OF KIRO: the same lines as this computer's sign-in, for the account Logins names. Kiro writes the sign-in
 * into that account's own place. Being signed in lets nothing spend it: which runtime uses it is chosen at the runtime.
 */
import { browserClipboardWriter, type ClipboardWriter, Spinner } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { KiroSignInView, KiroSignInWay } from '../../contract/index.ts';
import type { KiroSignInApi } from './sign-in-panel.tsx';
import { flowOf, Muted, runs, type SeenFlow, SignInSteps, Ways } from './sign-in-steps.tsx';
import { ORGANIZATION, signedInTo } from './sign-in-words.ts';

const POLL_MS = 2_000;
const RENEW_TRIES = 10;

export function KiroAccountSignIn({
  api,
  account,
  name,
  onSignedIn,
  copy = browserClipboardWriter(),
  clock = Date.now,
  pollMs = POLL_MS,
}: {
  readonly api: Pick<KiroSignInApi, 'read' | 'start' | 'cancel'>;
  readonly account: string;
  /** What a person calls the account. */
  readonly name: string;
  /** Told once when Kiro says yes. */
  readonly onSignedIn?: (() => void) | undefined;
  readonly copy?: ClipboardWriter;
  readonly clock?: () => number;
  readonly pollMs?: number;
}): ReactNode {
  const [flow, setFlow] = useState<SeenFlow | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [opened, setOpened] = useState(false);
  const live = useRef(true);
  const told = useRef(false);
  const tellSignedIn = useRef(onSignedIn);
  tellSignedIn.current = onSignedIn;

  const run = useCallback(
    async (call: () => Promise<KiroSignInView>, press = false): Promise<SeenFlow | undefined> => {
      if (press) setBusy(true);
      try {
        const next = flowOf(await call(), account);
        if (!live.current) return undefined;
        setProblem(undefined);
        setFlow(next);
        if (!runs(next)) setOpened(false);
        if (next.state !== 'signed-in') told.current = false;
        else if (!told.current) {
          told.current = true;
          tellSignedIn.current?.();
        }
        return next;
      } catch (cause) {
        if (live.current) setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.');
        return undefined;
      } finally {
        if (press && live.current) setBusy(false);
      }
    },
    [account],
  );

  useEffect(() => {
    live.current = true;
    void run(api.read);
    return () => {
      live.current = false;
    };
  }, [api, run]);
  const running = flow !== undefined && runs(flow);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => void run(api.read), pollMs);
    return () => clearInterval(timer);
  }, [api, pollMs, run, running]);

  const renew = async (way: KiroSignInWay): Promise<string | undefined> => {
    await run(api.cancel);
    let next = await run(async () => await api.start(way, account));
    for (let tries = 0; tries < RENEW_TRIES && next?.state === 'starting'; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, pollMs / 2));
      next = await run(api.read);
    }
    return next?.state === 'awaiting-approval' ? next.verificationUrl : undefined;
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-3"
      data-kiro-account={account}
      data-kiro-sign-in={flow?.state ?? 'looking'}
    >
      {problem === undefined ? null : (
        <p className="m-0 text-cell text-warn" role="alert" data-kiro-problem="">
          {problem}
        </p>
      )}
      {flow === undefined ? (
        problem === undefined ? (
          <p className="m-0 flex items-center gap-2 text-cell leading-base text-muted" role="status">
            <Spinner size={14} />
            Asking this computer…
          </p>
        ) : null
      ) : running ? (
        <SignInSteps
          flow={flow}
          busy={busy}
          opened={opened}
          onOpened={() => setOpened(true)}
          renew={renew}
          cancel={() => void run(api.cancel, true)}
          copy={copy}
          clock={clock}
        />
      ) : flow.state === 'signed-in' ? (
        <p className="m-0 text-ui leading-base text-fg" role="status" data-kiro-signed-in="">
          {signedInTo(name)}
        </p>
      ) : (
        <>
          <Ways flow={flow} busy={busy} start={way => void run(async () => await api.start(way, account), true)} />
          <Muted>{ORGANIZATION}</Muted>
        </>
      )}
    </div>
  );
}
