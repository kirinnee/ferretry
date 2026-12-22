import { SettingField, SettingFieldset } from '@ferretry/app';
import { ActionRow, Button, SecretInput, SetupNote, useSecretField } from '@ferretry/app/ui';
import { type ReactNode, useState } from 'react';
import type { PoolEntry } from '../../contract/index.ts';
import { type CallClient, fileSignIn, reasonOf } from '../lib/proxies-config.ts';

/** Fresh owner input for an approved row, including after backgrounding erased a held draft's secret boxes. */
export function ProxyRowSignIn({
  client,
  name,
  entry,
  revision,
  mayChange,
  reload,
  remove,
}: {
  readonly client: CallClient;
  readonly name: string;
  readonly entry: PoolEntry | undefined;
  readonly revision: string;
  readonly mayChange: boolean;
  readonly reload: () => void;
  readonly remove: ReactNode;
}) {
  const user = useSecretField();
  const pass = useSecretField();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const edited = (): void => {
    setRequest(crypto.randomUUID());
    setProblem(null);
  };
  const save = async (): Promise<void> => {
    if (entry === undefined) return;
    setBusy(true);
    try {
      await fileSignIn(client, name, user.read(), pass.read(), { entry, revision, request });
      user.clear();
      pass.clear();
      setOpen(false);
      reload();
    } catch (caught) {
      setProblem(reasonOf(caught));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <ActionRow
        secondary={remove}
        primary={
          <Button
            type="button"
            size="lg"
            data-proxy-finish={name}
            disabled={!mayChange || entry === undefined}
            onClick={() => setOpen(true)}
          >
            Finish sign-in
          </Button>
        }
      />
    );
  return (
    <SettingFieldset saving={busy} className="flex w-full flex-col gap-2" data-proxy-sign-in={name}>
      <SettingField label={`Username for ${name}`}>
        {({ id }) => (
          <SecretInput id={id} field={user} className="kt-input min-w-0" data-proxy-row-user={name} onTyped={edited} />
        )}
      </SettingField>
      <SettingField label={`Password for ${name}`}>
        {({ id }) => (
          <SecretInput id={id} field={pass} className="kt-input min-w-0" data-proxy-row-pass={name} onTyped={edited} />
        )}
      </SettingField>
      {problem === null ? null : (
        <SetupNote live tone="warn" name={`proxy-sign-in-${name}`}>
          {problem}
        </SetupNote>
      )}
      <ActionRow
        primary={
          <Button
            type="button"
            size="lg"
            variant="primary"
            data-proxy-row-save={name}
            disabled={!mayChange || !user.filled || !pass.filled}
            onClick={() => void save()}
          >
            Save sign-in
          </Button>
        }
        secondary={
          <>
            <Button
              type="button"
              size="lg"
              variant="quiet"
              onClick={() => {
                user.clear();
                pass.clear();
                setOpen(false);
              }}
            >
              Cancel
            </Button>
            {remove}
          </>
        }
      />
    </SettingFieldset>
  );
}
