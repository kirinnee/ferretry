/**
 * Antigravity's own sign-in, on screen: the same shape as Claude's (a link out, one code back), driven by the daemon through
 * `/v1/antigravity/sign-in`. Nothing here is a token: the page holds Google's sign-in link and, for one moment, the code a
 * person pastes, which goes to the daemon in a body and is emptied from the field the moment it is sent.
 *
 * THE BUTTON RULE (docs/design/button-rule.md): the same lines as every other sign-in. Open and Copy link are real buttons in the
 * line, the code is checked by itself after a paste (and by Check for a typed one), once; the daemon says when the sign-in ends
 * (`expiresAt`) and a sign-in nobody used ends quietly, with a new link made at the press on Open or Copy link.
 */
import { Spinner } from '@ferretry/app/ui';
import { Button, lateWords, SentValue, SignInCode, SignInLine, takenWords } from '@ferretry/app/ui';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { AntigravitySignIn, AntigravityUsage } from '../../contract/index.ts';
import { wordsOf } from './sign-in-words.ts';
import { AntigravityUsageLines } from './usage-lines.tsx';

/** What the panel needs from the daemon: four calls, each answering the one sign-in's state. */
export interface AntigravitySignInApi {
  read(): Promise<AntigravitySignIn>;
  start(): Promise<AntigravitySignIn>;
  submit(code: string): Promise<AntigravitySignIn>;
  cancel(): Promise<AntigravitySignIn>;
  /** What is left on the machine's sign-in, from agy's own `usage` command. */
  usage(): Promise<AntigravityUsage>;
}

/** How often a running sign-in is read again. */
const POLL_MS = 2_000;

export function AntigravitySignInPanel({
  api,
  onSignedIn,
  clock = Date.now,
  pollMs = POLL_MS,
}: {
  readonly api: AntigravitySignInApi;
  /** Told once the sign-in finished (the page reads the tools again). */
  readonly onSignedIn?: () => void;
  /** Supplied in tests: the clock the end of a sign-in is read on. */
  readonly clock?: () => number;
  /** Supplied in tests. */
  readonly pollMs?: number;
}): ReactNode {
  const [state, setState] = useState<AntigravitySignIn>({ state: 'idle' });
  const [problem, setProblem] = useState<string | undefined>(undefined);
  /** The link was opened or copied: its line says "Open again". */
  const [opened, setOpened] = useState(false);
  /** The sign-in ran out before anybody used it: it ended QUIETLY, and its link stays until a press makes a new one. */
  const [ended, setEnded] = useState(false);
  /** What is left, read once on show and again when a sign-in just finished: nothing is drawn for a number nobody read. */
  const [left, setLeft] = useState<AntigravityUsage | undefined>(undefined);
  const told = useRef(false);
  const latest = useRef<AntigravitySignIn>(state);
  const openedNow = useRef(false);
  openedNow.current = opened;

  const take = useCallback(
    (next: AntigravitySignIn): void => {
      const before = latest.current;
      const ranOut =
        next.state === 'failed' &&
        before.state === 'awaiting-code' &&
        !openedNow.current &&
        clock() >= Date.parse(String(before.expiresAt));
      if (ranOut) {
        setEnded(true);
        return;
      }
      latest.current = next;
      setState(next);
      if (next.state === 'awaiting-code' || next.state === 'starting') setEnded(false);
      if (next.state === 'signed-in' && !told.current) {
        told.current = true;
        onSignedIn?.();
      }
    },
    [clock, onSignedIn],
  );
  const run = useCallback(
    (call: () => Promise<AntigravitySignIn>): Promise<void> => {
      setProblem(undefined);
      return call().then(take, (cause: unknown) =>
        setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.'),
      );
    },
    [take],
  );

  // One read on show (a sign-in may already be running), then again while one runs.
  useEffect(() => {
    void run(api.read);
  }, [api, run]);
  const readLeft = useCallback((): (() => void) => {
    let live = true;
    void api.usage().then(
      next => {
        if (live) setLeft(next);
      },
      () => {
        if (live) setLeft(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [api]);
  // Once on show, and once more when a sign-in has just finished (what was unknown before it may be known now).
  useEffect(() => readLeft(), [readLeft]);
  const signedIn = state.state === 'signed-in';
  useEffect(() => (signedIn ? readLeft() : undefined), [readLeft, signedIn]);
  const running =
    (state.state === 'starting' || state.state === 'awaiting-code' || state.state === 'confirming') && !ended;
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => void run(api.read), pollMs);
    return () => clearInterval(timer);
  }, [api, pollMs, run, running]);

  /** A new link at the press on Open or Copy link of a sign-in that ran out: the old one ends and a new one starts over it. */
  const renew = async (): Promise<string | undefined> => {
    try {
      await api.cancel().catch(() => undefined);
      const next = await api.start();
      setOpened(false);
      take(next);
      return next.state === 'awaiting-code' ? next.verificationUrl : undefined;
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.');
      return undefined;
    }
  };

  const send = (code: string): Promise<void> => run(() => api.submit(code));

  return (
    <div className="flex min-w-0 flex-col gap-2" data-antigravity-sign-in={state.state}>
      <p className="m-0 flex items-center gap-2 text-cell leading-base text-muted" data-antigravity-words="">
        {state.state === 'starting' ? <Spinner size={14} /> : null}
        {wordsOf(state)}
      </p>
      {problem === undefined ? null : (
        <p className="m-0 text-cell text-muted" role="alert" data-antigravity-problem="">
          {problem}
        </p>
      )}
      {left?.state === 'read' ? <AntigravityUsageLines usage={left} now={clock()} /> : null}
      {left?.state === 'unavailable' && state.state === 'signed-in' ? (
        <p className="m-0 text-cell text-muted" data-antigravity-left-unread="">
          What is left is not known yet. {left.reason}
        </p>
      ) : null}
      {state.state === 'awaiting-code' ? (
        <div className="flex min-w-0 flex-col gap-3">
          <SignInLine
            tool="Google"
            words="1 · Open Google’s sign-in page and sign in."
            url={state.verificationUrl}
            expired={ended}
            expiresAt={Date.parse(String(state.expiresAt))}
            now={clock}
            renew={renew}
            opened={opened}
            onOpened={() => setOpened(true)}
          />
          <SignInCode
            key={state.verificationUrl}
            id="antigravity-code"
            label="2 · Copy the code it shows. Paste it here."
            kind="token"
            link={state.verificationUrl}
            send={send}
            asks="Google"
            problem={
              state.lastCode === 'rejected'
                ? 'Antigravity did not take that code. Open the page again and paste the whole code it shows.'
                : undefined
            }
          />
          <div>
            <Button variant="quiet" onClick={() => void run(api.cancel)} data-antigravity-cancel="">
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {state.state === 'confirming' ? (
        <div className="flex min-w-0 flex-col gap-3">
          <SentValue label="The code you pasted" words={takenWords('Google')} late={lateWords('Google')} />
          <div>
            <Button variant="quiet" onClick={() => void run(api.cancel)} data-antigravity-cancel="">
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {state.state === 'idle' || state.state === 'failed' ? (
        <div>
          <Button variant="secondary" onClick={() => void run(api.start)} data-antigravity-start="">
            {state.state === 'failed' ? 'Try again' : 'Sign in with Google'}
          </Button>
        </div>
      ) : null}
      {state.state === 'starting' ? (
        <div className="flex min-w-0 flex-col gap-2">
          <SignInLine
            tool="Google"
            words="1 · Open Google’s sign-in page and sign in."
            url={undefined}
            renew={renew}
            opened={false}
            onOpened={() => undefined}
          />
          <div>
            <Button variant="quiet" onClick={() => void run(api.cancel)} data-antigravity-cancel="">
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
