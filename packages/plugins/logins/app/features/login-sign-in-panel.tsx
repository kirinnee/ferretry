/**
 * One login's sign-in, mounted by itself (the `claude-code-login` and `codex-login` panels): reads the login named by
 * the panel's subject and draws its harness's sign-in. A subject that names no login, or one of the other harness,
 * says so instead of starting anything.
 */

import { Loading } from '@ferretry/app/ui';
import { useCallback, useEffect, useState } from 'react';
import type { LoginList } from '../../contract/index.ts';
import type { HarnessKey } from '@ferretry/core-ferrets/contract';
import { harnessName } from '../../contract/harness-words.ts';
import { type LoginsClient, refusalSentence } from '../lib/client.ts';
import { readLogins } from '../lib/logins-api.ts';
import { signInTitle } from '../lib/logins-view.ts';
import { LoginSignIn } from './login-sign-in.tsx';
import type { ActSink } from './step-act.ts';

export interface LoginSignInPanelProps {
  readonly client: LoginsClient;
  readonly harness: HarnessKey;
  /** The login's id. */
  readonly subject?: string;
  readonly pollMs?: number;
  /** Told, with nothing, once the sign-in finished and the logins were re-read (Runtimes' Add runtime page). */
  readonly onSignedIn?: () => void;
  /** A first-run page's footer takes the idle sign-in press (`StepHost.act`). */
  readonly onAct?: ActSink;
}

export function LoginSignInPanel({ client, harness, subject, pollMs, onSignedIn, onAct }: LoginSignInPanelProps) {
  const [list, setList] = useState<LoginList | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    try {
      setList(await readLogins(client));
    } catch (error) {
      setFailure(refusalSentence(error));
    }
  }, [client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (failure !== null)
    return (
      <p role="alert" className="m-0 text-cell leading-base text-warn">
        {failure}
      </p>
    );
  if (list === null) return <Loading kind="page" label="Reading the logins on this machine…" />;
  const login = subject === undefined ? undefined : list.logins.find(item => item.id === subject);
  if (login === undefined || login.harness !== harness)
    return (
      <p className="m-0 text-cell leading-base text-muted" data-login-sign-in-panel="none">
        {subject === undefined
          ? `Name a ${harnessName(harness)} login to sign in.`
          : `There is no ${harnessName(harness)} login ${subject} on ${list.machine}.`}
      </p>
    );
  return (
    <LoginSignIn
      login={login}
      title={signInTitle(list, login)}
      machineName={list.machine}
      client={client}
      onSignedIn={() => {
        void reload();
        onSignedIn?.();
      }}
      {...(pollMs === undefined ? {} : { pollMs })}
      {...(onAct === undefined ? {} : { onAct })}
    />
  );
}
