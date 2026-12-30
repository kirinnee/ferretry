/**
 * SIGN IN TO KIRO, on screen: choose Google, GitHub or AWS, open a link on any device, compare a short code, and the page says "Signed in"
 * by itself. The daemon drives Kiro through `/v1/kiro/sign-in`; nothing is pasted back, and nothing here is a token.
 *
 * The same lines as every other sign-in (docs/design/button-rule.md). The code is on this page only while the sign-in runs. Whether Kiro
 * is signed in is asked when the panel opens, on "Look again" and after a sign-in ended, never by a clock: each look starts Kiro once.
 */
import { browserClipboardWriter, Button, type ClipboardWriter, CopyButton, Spinner } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { KiroSignInLook, KiroSignInView, KiroSignInWay } from '../../contract/index.ts';
import { flowOf, Muted, runs, SignInSteps, Ways } from './sign-in-steps.tsx';
import { ALL_THE_SAME, ALREADY, folderOf, ONE_ACCOUNT, SIGNED_IN, terminalLine } from './sign-in-words.ts';

export interface KiroSignInApi {
  read(): Promise<KiroSignInView>;
  look(): Promise<KiroSignInLook>;
  /** `account`: an own account by its id; without it, this computer's own sign-in. */
  start(way: KiroSignInWay, account?: string): Promise<KiroSignInView>;
  cancel(): Promise<KiroSignInView>;
  use(what: 'this-computer' | 'key'): Promise<KiroSignInView>;
  /** Makes the runtime a Kiro ferret starts on, once; answers its name. */
  runtime(): Promise<string>;
}

const POLL_MS = 2_000;
/** How long a press on Open waits for the new link of a sign-in that ran out. */
const RENEW_TRIES = 10;

/** A line to run at a terminal, with Copy. */
function TerminalLine({
  text,
  label,
  copy,
}: {
  readonly text: string;
  readonly label: string;
  readonly copy: ClipboardWriter;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 flex-1 select-all break-all rounded-input border border-border-soft bg-surface-2 px-[max(0.5rem,var(--radius-input))] py-1 text-cell text-fg">
        {text}
      </code>
      <CopyButton text={text} label={label} write={copy} />
    </div>
  );
}

type SeenView = Omit<KiroSignInView, 'flow'> & { readonly flow: ReturnType<typeof flowOf> };

export function KiroSignInPanel({
  api,
  onSignedIn,
  onUseKey,
  copy = browserClipboardWriter(),
  clock = Date.now,
  pollMs = POLL_MS,
}: {
  readonly api: KiroSignInApi;
  /** Told once Kiro ferrets use this computer's sign-in (the page reads the tools again). */
  readonly onSignedIn?: (() => void) | undefined;
  /** "Use a key instead": the page that mounts this shows its keys. */
  readonly onUseKey?: (() => void) | undefined;
  readonly copy?: ClipboardWriter;
  readonly clock?: () => number;
  readonly pollMs?: number;
}): ReactNode {
  const [view, setView] = useState<SeenView | undefined>(undefined);
  const [look, setLook] = useState<KiroSignInLook | undefined>(undefined);
  const [looking, setLooking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [opened, setOpened] = useState(false);
  const [otherWay, setOtherWay] = useState(false);
  const [which, setWhich] = useState(false);
  const [runtime, setRuntime] = useState<{ readonly name?: string; readonly problem?: string } | undefined>(undefined);
  /** This page saw the sign-in end: it says so at once. A page that opens later waits for Kiro's own word. */
  const [sawTheEnd, setSawTheEnd] = useState(false);
  const live = useRef(true);
  /** A press asked for the sign-in that is here already. */
  const asked = useRef(false);
  /** "Signed in" was acted on: once for each sign-in and each opened page. */
  const told = useRef(false);
  /** Only the newest look counts: one that began before the sign-in ended would still say no. */
  const looks = useRef(0);
  const latest = useRef<SeenView | undefined>(undefined);
  // Held, not depended on: a page that hands a new function at every paint must not start a new look at every paint.
  const tellSignedIn = useRef(onSignedIn);
  tellSignedIn.current = onSignedIn;

  const lookNow = useCallback(async (): Promise<void> => {
    looks.current += 1;
    const mine = looks.current;
    setLooking(true);
    const next = await api.look().catch(() => undefined);
    if (!live.current || mine !== looks.current) return;
    setLook(next);
    setLooking(false);
  }, [api]);

  const take = useCallback(
    (answer: KiroSignInView): void => {
      if (!live.current) return;
      // A sign-in to an own account is not this computer's: how it ended is not told here.
      const next = { ...answer, flow: flowOf(answer) };
      const before = latest.current;
      latest.current = next;
      setView(next);
      if (runs(next.flow)) {
        told.current = false;
        setSawTheEnd(false);
        return;
      }
      setOpened(false);
      if (next.flow.state === 'failed') setOtherWay(next.flow.terminal === true);
      if (before === undefined || (!runs(before.flow) && before.flow.state === next.flow.state)) return;
      // What was looked up before the sign-in ended is old.
      setSawTheEnd(true);
      setLook(undefined);
      void lookNow();
    },
    [lookNow],
  );

  const run = useCallback(
    async (call: () => Promise<KiroSignInView>, press = false): Promise<KiroSignInView | undefined> => {
      if (press) setBusy(true);
      try {
        const next = await call();
        if (live.current) setProblem(undefined);
        take(next);
        return next;
      } catch (cause) {
        asked.current = false;
        if (live.current) setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.');
        return undefined;
      } finally {
        if (press && live.current) setBusy(false);
      }
    },
    [take],
  );

  useEffect(() => {
    live.current = true;
    void run(api.read);
    void lookNow();
    return () => {
      live.current = false;
    };
  }, [api, run, lookNow]);
  const running = view !== undefined && runs(view.flow);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => void run(api.read), pollMs);
    return () => clearInterval(timer);
  }, [api, pollMs, run, running]);

  const start = (way: KiroSignInWay): void => {
    setOtherWay(false);
    void run(async () => await api.start(way), true);
  };
  /** A new link at the press on Open or Copy link of a sign-in that ran out. */
  const renew = async (way: KiroSignInWay): Promise<string | undefined> => {
    await run(api.cancel);
    let next = await run(async () => await api.start(way));
    for (let tries = 0; tries < RENEW_TRIES && next?.flow.state === 'starting'; tries += 1) {
      await new Promise(resolve => setTimeout(resolve, pollMs / 2));
      next = await run(api.read);
    }
    return next?.flow.state === 'awaiting-approval' ? next.flow.verificationUrl : undefined;
  };
  const useThis = (): void => {
    asked.current = true;
    told.current = false;
    void run(async () => await api.use('this-computer'), true).then(next => {
      // The machine asked Kiro itself before it said yes.
      if (next !== undefined && live.current) setLook(seen => ({ ...seen, signedIn: 'yes' }));
    });
  };
  const useKey = (): void => {
    const back = view?.spends === 'this-computer' || running ? run(async () => await api.use('key'), true) : undefined;
    void Promise.resolve(back).then(() => onUseKey?.());
  };

  const flow = view?.flow ?? { state: 'idle' as const };
  const program = look?.program;
  // Kiro's own "no" beats a kept good end: somebody signed out at a terminal since.
  const looked = look !== undefined || !looking;
  const ends = (state: 'signed-in' | 'not-in-use'): boolean =>
    flow.state === state && look?.signedIn !== 'no' && (looked || sawTheEnd);
  const inUse = !running && view?.spends === 'this-computer' && (ends('signed-in') || look?.signedIn === 'yes');
  const notInUse = !running && !inUse && (ends('not-in-use') || look?.signedIn === 'yes');
  const known = view !== undefined && (looked || inUse || notInUse);
  const choosing = !running && !inUse && !notInUse;

  // Signed in and used: the page that mounts this reads the tools again. After a sign-in (also one that ended while this page was away: a
  // phone throws a page away while its owner is on Kiro's) or a press on "Use this sign-in", the runtime is made; nothing is made twice.
  useEffect(() => {
    if (!inUse || told.current) return;
    told.current = true;
    tellSignedIn.current?.();
    if (flow.state !== 'signed-in' && !asked.current) return;
    asked.current = false;
    api.runtime().then(
      name => live.current && setRuntime({ name }),
      (cause: unknown) =>
        live.current &&
        setRuntime({ problem: cause instanceof Error ? cause.message : 'This machine did not answer.' }),
    );
  }, [api, inUse, flow.state]);

  const keyButton =
    onUseKey === undefined && view?.spends !== 'this-computer' ? null : (
      <Button type="button" variant="quiet" disabled={busy} onClick={useKey} data-kiro-use-key="">
        Use a key instead
      </Button>
    );
  const otherWayButton = (
    <Button
      type="button"
      variant="quiet"
      aria-expanded={otherWay}
      onClick={() => setOtherWay(value => !value)}
      data-kiro-another-way=""
    >
      Another way
    </Button>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3" data-kiro-sign-in={known || running ? flow.state : 'looking'}>
      {problem === undefined ? null : (
        <p className="m-0 text-cell text-warn" role="alert" data-kiro-problem="">
          {problem}
        </p>
      )}
      {!known && !running ? (
        <p className="m-0 flex items-center gap-2 text-cell leading-base text-muted" role="status">
          <Spinner size={14} />
          Looking whether Kiro is signed in…
        </p>
      ) : null}

      <SignInSteps
        flow={flow}
        busy={busy}
        opened={opened}
        onOpened={() => setOpened(true)}
        renew={renew}
        cancel={() => void run(api.cancel, true)}
        copy={copy}
        clock={clock}
        beside={keyButton}
      />

      {inUse ? (
        <>
          <p className="m-0 text-ui leading-base text-fg" role="status" data-kiro-signed-in="">
            {SIGNED_IN}
            {runtime?.name === undefined ? '' : ` Start a ferret with ${runtime.name}.`}
          </p>
          {runtime?.problem === undefined ? null : <Muted>{runtime.problem}</Muted>}
        </>
      ) : null}
      {notInUse ? (
        <>
          <p className="m-0 text-ui leading-base text-fg" data-kiro-not-in-use="">
            {flow.state === 'not-in-use' && flow.why === 'after-the-end' ? ALL_THE_SAME : ALREADY}
          </p>
          <div>
            <Button type="button" variant="primary" disabled={busy} onClick={useThis} data-kiro-use="">
              Use this sign-in
            </Button>
          </div>
          <Muted>{ONE_ACCOUNT}</Muted>
        </>
      ) : null}
      {(inUse || notInUse) && program !== undefined ? (
        <div className="flex min-w-0 flex-col items-start gap-2" data-kiro-which="">
          <Button
            type="button"
            variant="quiet"
            aria-expanded={which}
            onClick={() => setWhich(value => !value)}
            data-kiro-which-account=""
          >
            Which account?
          </Button>
          {which ? (
            <div className="flex w-full min-w-0 flex-col gap-1">
              <Muted>Ferretry does not know it. This line shows it, at a terminal on this computer:</Muted>
              <TerminalLine
                text={terminalLine(program, 'whoami')}
                label="Copy the line that shows the account"
                copy={copy}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {choosing && known ? (
        <>
          <Ways flow={flow} busy={busy} start={start} />
          <Muted>{ONE_ACCOUNT}</Muted>
        </>
      ) : null}

      {(known && !running) || inUse ? (
        <div className="flex flex-wrap items-center gap-2">
          {keyButton}
          {otherWayButton}
        </div>
      ) : null}
      {otherWay && !running ? (
        <div className="flex min-w-0 flex-col gap-2" data-kiro-other="">
          {program === undefined ? (
            <Muted>Kiro did not say where it is installed. Look again.</Muted>
          ) : (
            <>
              <Muted>With an organization, or at a terminal on this computer: run this, then press Look again.</Muted>
              <TerminalLine text={terminalLine(program, 'login')} label="Copy the sign-in line" copy={copy} />
              <Muted>To change the account, sign out first. This signs out Kiro in your own terminal too.</Muted>
              <TerminalLine text={terminalLine(program, 'logout')} label="Copy the sign-out line" copy={copy} />
              <Muted>
                <span className="break-all" data-kiro-folder="">
                  Kiro is installed in {folderOf(program)}
                </span>
              </Muted>
            </>
          )}
          <div>
            <Button type="button" variant="quiet" disabled={looking} onClick={() => void lookNow()} data-kiro-look="">
              Look again
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
