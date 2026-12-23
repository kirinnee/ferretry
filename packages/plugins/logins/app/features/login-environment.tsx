/**
 * An environment login's page section (docs/provider-presets.md): its preset, its variables — a plain
 * value as it is, a secret by NAME with "set ✓" or "needs" — its cloud credential reference, its Codex
 * provider, what it still needs, and its Test. No value of a secret is ever on this wire.
 */

import { daemonOfClient, daemonSettingsHref, useOptionalRouter } from '@ferretry/app';
import { type ReactNode, useState } from 'react';
import type { LoginEnvironment, LoginEnvironmentVariable } from '../../contract/index.ts';
import type { LoginsClient } from '../lib/client.ts';
import type { LoginChanges } from '../lib/login-changes.ts';
import { Button } from '../ui.ts';
import { EnvironmentEditor } from './environment-editor.tsx';
import { LoginTest } from './login-test.tsx';
import { SecretPill } from './secret-pill.tsx';

/** "Environment · GLM / Z.ai", or "Environment" for a login no preset made. */
export const environmentChip = (environment: LoginEnvironment): string =>
  environment.preset === undefined ? 'Environment' : `Environment · ${environment.preset.label}`;

function VariableValue({ variable }: { readonly variable: LoginEnvironmentVariable }) {
  if (variable.kind === 'plain')
    return (
      <span className="min-w-0 break-all font-mono text-muted">{variable.value === '' ? '""' : variable.value}</span>
    );
  if (variable.kind === 'hidden') return <span className="text-muted">hidden</span>;
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {variable.secrets.map(name => (
        <SecretPill key={name} name={name} set={variable.set} />
      ))}
    </span>
  );
}

/** Opens this machine's Settings › Secrets; the plain words when the machine has no address here. */
function SecretsLink({ daemon, children }: { readonly daemon: string | undefined; readonly children: ReactNode }) {
  const router = useOptionalRouter();
  if (daemon === undefined) return <>{children}</>;
  const to = daemonSettingsHref(daemon, 'vault', 'secrets');
  return (
    <a
      className="text-accent underline"
      href={to}
      data-login-secrets-link=""
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (router === null) return;
        event.preventDefault();
        router.navigate(to);
      }}
    >
      {children}
    </a>
  );
}

export interface LoginEnvironmentSectionProps {
  readonly loginId: string;
  readonly environment: LoginEnvironment;
  readonly client: LoginsClient;
  readonly online: boolean;
  readonly machineName: string;
  readonly changes: LoginChanges;
  readonly reload: () => Promise<void>;
}

export function LoginEnvironmentSection({
  loginId,
  environment,
  client,
  online,
  machineName,
  changes,
  reload,
}: LoginEnvironmentSectionProps) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="fy-lg-group" data-login-environment={loginId}>
      <p className="m-0 text-cell leading-base text-muted">
        Variables injected into the CLI at launch. Secrets come from the secret store and are never shown.
        {environment.preset === undefined ? null : (
          <>
            {' '}
            Made from {environment.preset.label} · docs:{' '}
            <span className="break-all font-mono">{environment.preset.docs}</span>
          </>
        )}
      </p>
      {environment.missingPreset === undefined ? null : (
        <p className="m-0 text-cell text-warn" data-login-missing-preset="">
          Preset {environment.missingPreset} is not on this machine any more.
        </p>
      )}
      {editing ? (
        <EnvironmentEditor
          loginId={loginId}
          environment={environment}
          machineName={machineName}
          changes={changes}
          reload={reload}
          onDone={() => {
            changes.clear();
            setEditing(false);
          }}
        />
      ) : (
        <ul className="fy-lg-pairs">
          {environment.variables.map(variable => (
            <li
              key={variable.name}
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-cell"
              data-login-variable={variable.name}
            >
              <span className="break-all font-mono font-semibold text-fg">{variable.name}</span>
              <VariableValue variable={variable} />
            </li>
          ))}
        </ul>
      )}
      {environment.cloudCredential === undefined ? null : (
        <p className="m-0 text-cell leading-base text-fg" data-login-cloud="">
          <span className="font-mono">{environment.cloudCredential.reference}</span> —{' '}
          {environment.cloudCredential.sentence}
        </p>
      )}
      {environment.codexProvider === undefined ? null : (
        <p className="m-0 text-cell leading-base text-fg" data-login-codex-provider="">
          Codex model provider: {environment.codexProvider.name}
          {environment.codexProvider.baseUrl === undefined ? null : (
            <span className="break-all font-mono text-muted"> · {environment.codexProvider.baseUrl}</span>
          )}
        </p>
      )}
      {environment.missingSecrets.length === 0 ? null : (
        <p className="m-0 text-cell font-semibold text-warn" data-login-needs="">
          needs: {environment.missingSecrets.join(', ')} —{' '}
          <SecretsLink daemon={daemonOfClient(client)}>
            add {environment.missingSecrets.length === 1 ? 'it' : 'them'} in Settings › Secrets
          </SecretsLink>{' '}
          before a runtime on it launches.
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2" data-login-env-actions="">
        {editing ? null : (
          <Button type="button" size="sm" data-login-env-edit="" disabled={!online} onClick={() => setEditing(true)}>
            Edit variables
          </Button>
        )}
        <LoginTest loginId={loginId} act={environment.test} client={client} disabled={!online} />
      </div>
    </div>
  );
}
