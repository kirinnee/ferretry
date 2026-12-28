/**
 * Setting one login right, in place, wherever a chat asks for it: the sign-in or the key box of Settings › Logins, whichever
 * the login takes, mounted by the login itself. It holds no code, key or flow of its own.
 */
import { type ReactNode, useRef } from 'react';
import { loginNeed } from '../../contract/index.ts';
import type { LoginView } from '../../contract/index.ts';
import type { LoginsClient } from '../lib/client.ts';
import { useKeepFieldInSight } from '../lib/keep-field-in-sight.ts';
import { readLogins } from '../lib/logins-api.ts';
import { refusedKey } from '../lib/logins-view.ts';
import { Button, useChangeAuthority } from '../ui.ts';
import { LoginSignIn } from './login-sign-in.tsx';
import { MissingKeyForms } from './missing-key-form.tsx';

/** Whether the login can be set right here: a sign-in Ferretry drives, or a key it knows the name of. */
export const canFixHere = (login: LoginView): boolean =>
  login.store === 'environment'
    ? refusedKey(login) !== null || (login.environment?.missingSecrets.length ?? 0) > 0
    : login.signIn.available;

export interface LoginFixProps {
  readonly login: LoginView;
  /** What the login is called on its card in Settings › Logins. */
  readonly name: string;
  readonly machineName: string;
  readonly client: LoginsClient;
  readonly onSignedIn: () => void;
  readonly onClose: () => void;
  /** Reads the logins again after a key was saved. */
  readonly reload: () => Promise<void>;
  /** Supplied in tests. */
  readonly pollMs?: number | undefined;
}

/** Mounted by the person's own press, so the sign-in starts at once, except for a device that is not allowed to: it is told. */
export function LoginFix({
  login,
  name,
  machineName,
  client,
  onSignedIn,
  onClose,
  reload,
  pollMs,
}: LoginFixProps): ReactNode {
  const authority = useChangeAuthority(client);
  const box = useRef<HTMLDivElement>(null);
  useKeepFieldInSight(box);
  if (login.store !== 'environment')
    // Whether it may start by itself is known once the grants are read; a mount before that would start it too early.
    return authority === null ? null : (
      <div className="fy-lg-chat__fix" ref={box}>
        <LoginSignIn
          autoStart={authority.kind !== 'refused'}
          client={client}
          compact
          login={login}
          machineName={machineName}
          onClose={onClose}
          onSignedIn={onSignedIn}
          title={name}
          {...(pollMs === undefined ? {} : { pollMs })}
        />
      </div>
    );
  if (login.environment === undefined) return null;
  return (
    <div className="fy-lg-chat__fix" ref={box}>
      <MissingKeyForms
        authority={authority}
        client={client}
        environment={login.environment}
        machineName={machineName}
        refused={refusedKey(login)}
        reload={reload}
        stillRefused={async secret => {
          const fresh = (await readLogins(client)).logins.find(each => each.id === login.id);
          return fresh !== undefined && loginNeed(fresh) === 'key' && refusedKey(fresh) === secret;
        }}
      />
      <Button type="button" variant="ghost" className="self-start" onClick={onClose}>
        Not now
      </Button>
    </div>
  );
}
