/**
 * Connect a GitHub account: the button, then the consent words, then the code card, then the answer. Many accounts are
 * allowed, so the button is always there when nothing is in flight.
 */
import { ExternalLink } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import { wrongLoginWords } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';
import { CodeCard } from './code-card.tsx';
import { ConsentCard } from './consent-card.tsx';
import { TokenForm } from './token-form.tsx';
import { useDeviceFlow } from './use-device-flow.ts';

/** For a person with no GitHub account at all: GitHub itself makes it; Ferretry never does. */
const GITHUB_SIGNUP_URL = 'https://github.com/signup';

export interface ConnectPanelProps {
  readonly client: GitAccountsClient;
  readonly onConnected: (accountId: string) => void;
  readonly pollDelay?: (seconds: number) => number;
  readonly now?: () => number;
  /** How many accounts are connected, to say "another". */
  readonly connected: number;
  /** The one GitHub login this card is for: it is named, and a different one is refused (nothing is connected). */
  readonly expectedLogin?: string;
  /** Shown above the button while no flow is open (hidden while the consent words or the code are on screen). */
  readonly idleNote?: ReactNode;
}

export function ConnectPanel({
  client,
  onConnected,
  pollDelay,
  now,
  connected,
  idleNote,
  expectedLogin,
}: ConnectPanelProps) {
  const [typingToken, setTypingToken] = useState(false);
  const { state, ask, cancel, proceed, confirmStepUp } = useDeviceFlow({
    client,
    onConnected,
    ...(expectedLogin === undefined ? {} : { expectedLogin }),
    ...(pollDelay === undefined ? {} : { pollDelay }),
    ...(now === undefined ? {} : { now }),
  });

  if (state.step === 'consent')
    return <ConsentCard onContinue={(format, webhooks) => void proceed(format, webhooks)} onCancel={cancel} />;
  if (state.step === 'starting')
    return (
      <p role="status" className="m-0 text-cell text-muted" data-testid="git-starting">
        Asking GitHub for a code…
      </p>
    );
  if (state.step === 'waiting')
    return (
      <>
        {expectedLogin === undefined ? null : <NeedsLogin login={expectedLogin} />}
        <CodeCard
          flow={state.flow}
          slow={state.slow}
          needsStepUp={state.needsStepUp}
          onConfirmStepUp={() => void confirmStepUp(state)}
          onCancel={cancel}
          {...(now === undefined ? {} : { now })}
        />
      </>
    );

  const signup = connected === 0 && state.step === 'idle';
  return (
    <div className="flex flex-col gap-2">
      {idleNote}
      {expectedLogin !== undefined && state.step !== 'wrong-login' && state.step !== 'done' ? (
        <NeedsLogin login={expectedLogin} />
      ) : null}
      {state.step === 'done' ? (
        <p role="status" className="m-0 text-ui text-ok" data-testid="git-done">
          Connected @{state.login}.
        </p>
      ) : null}
      {state.step === 'expired' ? (
        <p role="alert" className="m-0 text-ui text-warn" data-testid="git-expired">
          That code ran out of time. Start again to get a new one.
        </p>
      ) : null}
      {state.step === 'denied' ? (
        <p role="alert" className="m-0 text-ui text-warn" data-testid="git-denied">
          GitHub said no, so nothing was connected.
        </p>
      ) : null}
      {state.step === 'wrong-login' ? (
        <p role="alert" className="m-0 text-ui text-warn" data-testid="git-wrong-login">
          {wrongLoginWords(state.expectedLogin, state.signedInAs)}
        </p>
      ) : null}
      {state.step === 'error' ? (
        <p role="alert" className="m-0 text-ui text-err" data-testid="git-error">
          {state.message}
        </p>
      ) : null}
      <div className="py-1" data-connect-air="">
        <button
          type="button"
          className="kt-btn h-auto min-h-[44px] max-w-full whitespace-normal py-2"
          {...(connected === 0 || state.step !== 'idle' ? { 'data-variant': 'primary' } : {})}
          onClick={ask}
        >
          {state.step === 'expired' || state.step === 'denied' || state.step === 'wrong-login' || state.step === 'error'
            ? 'Try again'
            : connected === 0
              ? 'Connect a GitHub account'
              : 'Connect another GitHub account'}
        </button>
      </div>
      {/* ONE grey paragraph: the sign-up words (only while nothing is connected) and the token way, never two lines. */}
      {(signup || !typingToken) && (
        <p className="m-0 text-meta text-muted" {...(signup ? { 'data-testid': 'git-signup' } : {})}>
          {signup ? (
            <>
              No GitHub account at all?{' '}
              <ExternalLink href={GITHUB_SIGNUP_URL} className="text-accent underline">
                Create one on GitHub
              </ExternalLink>
              , then come back and connect it.{' '}
            </>
          ) : null}
          {typingToken ? null : (
            <>
              <button
                type="button"
                className="m-0 inline-flex min-h-[44px] items-center border-0 bg-transparent p-0 text-accent underline"
                data-testid="git-use-token"
                onClick={() => setTypingToken(true)}
              >
                Use a token instead
              </button>{' '}
              for orgs that block apps.
            </>
          )}
        </p>
      )}
      {typingToken ? (
        <TokenForm
          client={client}
          onConnected={id => {
            setTypingToken(false);
            onConnected(id);
          }}
          onClose={() => setTypingToken(false)}
          {...(expectedLogin === undefined ? {} : { expectedLogin })}
        />
      ) : null}
    </div>
  );
}

/** The login this card is for, said before and while the person signs in to GitHub. */
function NeedsLogin({ login }: { readonly login: string }) {
  return (
    <p className="m-0 text-ui text-fg" data-testid="git-needs-login">
      Sign in to GitHub as <strong>@{login}</strong>.
    </p>
  );
}
