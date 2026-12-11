/**
 * Antigravity's own sign-in, on screen: the same shape as Claude's (a link out, one code back), driven by the daemon through
 * `/v1/antigravity/sign-in`. Nothing here is a token: the page holds Google's sign-in link and, for one moment, the code a
 * person pastes, which goes to the daemon in a body and is emptied from the field the moment it is sent.
 */
import { Spinner } from '@ferretry/app/ui';
import { Button, SecretInput, useSecretField } from '@ferretry/app/ui';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { AntigravitySignIn } from '../../contract/index.ts';
import { wordsOf } from './sign-in-words.ts';

/** What the panel needs from the daemon: four calls, each answering the one sign-in's state. */
export interface AntigravitySignInApi {
  read(): Promise<AntigravitySignIn>;
  start(): Promise<AntigravitySignIn>;
  submit(code: string): Promise<AntigravitySignIn>;
  cancel(): Promise<AntigravitySignIn>;
}

/** How often a running sign-in is read again. */
const POLL_MS = 2_000;

export function AntigravitySignInPanel({
  api,
  onSignedIn,
}: {
  readonly api: AntigravitySignInApi;
  /** Told once the sign-in finished (the page reads the tools again). */
  readonly onSignedIn?: () => void;
}): ReactNode {
  const [state, setState] = useState<AntigravitySignIn>({ state: 'idle' });
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const code = useSecretField(typed => typed.trim().length);
  const told = useRef(false);

  const take = useCallback(
    (next: AntigravitySignIn): void => {
      setState(next);
      if (next.state === 'signed-in' && !told.current) {
        told.current = true;
        onSignedIn?.();
      }
    },
    [onSignedIn],
  );
  const run = useCallback(
    (call: () => Promise<AntigravitySignIn>): void => {
      setProblem(undefined);
      call().then(take, (cause: unknown) =>
        setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.'),
      );
    },
    [take],
  );

  // One read on show (a sign-in may already be running), then again while one runs.
  useEffect(() => {
    run(api.read);
  }, [api, run]);
  const running = state.state === 'starting' || state.state === 'awaiting-code';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => run(api.read), POLL_MS);
    return () => clearInterval(timer);
  }, [api, run, running]);

  const send = (event: FormEvent): void => {
    event.preventDefault();
    const value = code.read().trim();
    if (value === '') return;
    // Emptied BEFORE the request settles, so a code never sits in a rendered tree.
    code.clear();
    run(() => api.submit(value));
  };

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
      {state.state === 'awaiting-code' ? (
        <form className="flex min-w-0 flex-col gap-2" onSubmit={send}>
          <a
            href={state.verificationUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-cell font-semibold text-accent underline"
            data-antigravity-link=""
          >
            Open Google’s sign-in page
          </a>
          <label className="text-cell text-muted" htmlFor="antigravity-code">
            The code the page shows
          </label>
          <SecretInput id="antigravity-code" field={code} className="kt-input w-full font-mono text-meta" required />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="secondary" disabled={!code.filled} data-antigravity-send="">
              Finish sign-in
            </Button>
            <Button variant="quiet" onClick={() => run(api.cancel)} data-antigravity-cancel="">
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {state.state === 'idle' || state.state === 'failed' ? (
        <div>
          <Button variant="secondary" onClick={() => run(api.start)} data-antigravity-start="">
            {state.state === 'failed' ? 'Try again' : 'Sign in with Google'}
          </Button>
        </div>
      ) : null}
      {state.state === 'starting' ? (
        <div>
          <Button variant="quiet" onClick={() => run(api.cancel)} data-antigravity-cancel="">
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}
