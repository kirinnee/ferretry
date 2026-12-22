/**
 * "Use a token instead": the path for an organisation that blocks apps. A classic personal access token is typed into a
 * password field on this device and sent once; the daemon checks it and seals it. The page never shows it back, never
 * stores it, and drops it from state the moment the request ends (kept ONLY while a "Replace" answer is waiting, so the
 * person does not have to type it twice).
 */
import { ExternalLink } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useMemo, useState } from 'react';
import {
  GIT_ACCOUNT_CODES,
  GitAccountEndpoints,
  GITHUB_NEW_TOKEN_URL,
  GITHUB_TOKEN_SCOPES,
  TOKEN_SAML_WORDS,
} from '../../../contract/index.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';

export interface TokenFormProps {
  readonly client: GitAccountsClient;
  readonly onConnected: (accountId: string) => void;
  /** The one login this form is for; a token for anyone else is refused. */
  readonly expectedLogin?: string;
  /** Replace the account without asking (an account whose token stopped working). */
  readonly replace?: boolean;
  /** Closes the form (Cancel). */
  readonly onClose: () => void;
}

type Step =
  | { readonly step: 'typing' }
  | { readonly step: 'sending' }
  | { readonly step: 'replace'; readonly message: string }
  | { readonly step: 'error'; readonly message: string };

const codeOf = (cause: unknown): string | undefined =>
  typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
    ? cause.code
    : undefined;

export function TokenForm({ client, onConnected, expectedLogin, replace = false, onClose }: TokenFormProps) {
  const api = useMemo(() => endpointsClient(GitAccountEndpoints, client), [client]);
  const [typed, setTyped] = useState('');
  const [state, setState] = useState<Step>({ step: 'typing' });

  const send = async (replacing: boolean): Promise<void> => {
    setState({ step: 'sending' });
    try {
      const connected = await api.connectToken({
        params: { provider: 'github' },
        body: { token: typed, replace: replacing, ...(expectedLogin === undefined ? {} : { expectedLogin }) },
      });
      setTyped('');
      onConnected(connected.accountId);
    } catch (cause) {
      if (codeOf(cause) === GIT_ACCOUNT_CODES.alreadyConnected)
        setState({ step: 'replace', message: explainFailure(cause) });
      else setState({ step: 'error', message: explainFailure(cause) });
    }
  };

  const busy = state.step === 'sending';
  return (
    <form
      className="flex flex-col gap-2 rounded-panel bg-surface-2 p-4"
      aria-label="Connect with a token"
      data-testid="git-token-form"
      onSubmit={event => {
        event.preventDefault();
        if (typed !== '' && !busy) void send(replace);
      }}
    >
      <p className="m-0 text-cell leading-base text-muted">
        For organisations that block apps. Make a <strong>classic</strong> token on GitHub (the scopes are filled in:{' '}
        {GITHUB_TOKEN_SCOPES.join(', ')}), then paste it here.
      </p>
      <p className="m-0 text-cell">
        <ExternalLink href={GITHUB_NEW_TOKEN_URL} className="text-accent underline">
          Make a classic token on GitHub
        </ExternalLink>
      </p>
      <p className="m-0 text-meta text-faint">{TOKEN_SAML_WORDS}</p>
      <label className="flex flex-col gap-1 text-cell text-fg">
        GitHub token
        <input
          type="password"
          className="kt-input min-h-[44px]"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={typed}
          disabled={busy}
          onChange={event => {
            setTyped(event.target.value);
            if (state.step !== 'typing') setState({ step: 'typing' });
          }}
          data-testid="git-token-input"
        />
      </label>
      {state.step === 'error' ? (
        <p role="alert" className="m-0 text-ui text-err" data-testid="git-token-error">
          {state.message}
        </p>
      ) : null}
      {state.step === 'replace' ? (
        <p role="alert" className="m-0 text-ui text-warn" data-testid="git-token-replace">
          {state.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {state.step === 'replace' ? (
          <button
            type="button"
            className="kt-btn min-h-[44px]"
            data-variant="primary"
            disabled={busy}
            onClick={() => void send(true)}
          >
            Replace
          </button>
        ) : (
          <button type="submit" className="kt-btn min-h-[44px]" data-variant="primary" disabled={busy || typed === ''}>
            {busy ? 'Checking…' : 'Connect with this token'}
          </button>
        )}
        <button
          type="button"
          className="kt-btn min-h-[44px]"
          disabled={busy}
          onClick={() => {
            setTyped('');
            onClose();
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
