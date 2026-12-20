import { SettingField, SettingFieldset, SettingSaveBar } from '@ferretry/app';
import { Button, SecretInput, SetupNote, SetupSection, useSecretField } from '@ferretry/app/ui';
import { useEffect, useState } from 'react';
import { PROXY_NAME, proxyUrlProblem } from '../../contract/index.ts';
import {
  browserProxyAddress,
  type CallClient,
  type ProxiesChange,
  type ProxiesDocument,
  putSecret,
  reasonOf,
  removeSecret,
  secretNamesFor,
} from '../lib/proxies-config.ts';
import { type Outcome, OutcomeNotes } from './outcome.tsx';

/** Why the typed proxy cannot be added yet, or `undefined` when it can. Never repeats an address or a value. */
function addProblem(name: string, url: string, taken: ReadonlySet<string>, half: boolean): string | undefined {
  if (name !== '' && !PROXY_NAME.test(name))
    return 'A name is 1 to 32 lower-case letters, digits or dashes, starting with a letter or digit.';
  if (taken.has(name)) return `There is already a proxy named ${name}.`;
  const bad = url.trim() === '' ? undefined : proxyUrlProblem(url.trim());
  if (bad !== undefined) return bad;
  return half ? 'A proxy that signs in needs both a username and a password.' : undefined;
}

/** "Proxy pool": the proxies a machine or a browser identity may use, and + Add. The sign-in is write-only: it goes to the secret store. */
export function ProxyPoolSection({
  client,
  document,
  mayChange,
  save,
  reload,
}: {
  readonly client: CallClient;
  readonly document: ProxiesDocument;
  readonly mayChange: boolean;
  readonly save: (change: ProxiesChange) => Promise<Outcome>;
  /** Reads the file again; used while an add waits for the owner, to notice the confirmation. */
  readonly reload: () => void;
}) {
  const user = useSecretField();
  const pass = useSecretField();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  /** The name of an add the owner has not confirmed yet: its sign-in stays in the boxes, unsaved, until the proxy is in the pool. */
  const [awaiting, setAwaiting] = useState<string | null>(null);
  const taken = new Set(document.status.pool.map(one => one.name));
  const half = user.filled !== pass.filled;
  const problem = addProblem(name, url, taken, half);
  const ready = name !== '' && url.trim() !== '' && problem === undefined;
  const dirty = name !== '' || url !== '' || user.filled || pass.filled || awaiting !== null;
  const edited = (): void => setOutcome(null);

  /** Files the typed sign-in under the proxy's secret names, then empties the boxes. Only ever called for a proxy that is in the pool. */
  const fileSignIn = async (proxy: string): Promise<void> => {
    const names = secretNamesFor(proxy);
    await putSecret(client, names.user, user.read());
    await putSecret(client, names.pass, pass.read());
    user.clear();
    pass.clear();
  };

  // The owner confirmed (the proxy is in the pool now): only now does the sign-in reach the secret store.
  const landed = awaiting !== null && taken.has(awaiting);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once when the held proxy lands; the boxes are read at that moment.
  useEffect(() => {
    if (awaiting === null || !landed) return;
    setAwaiting(null);
    fileSignIn(awaiting).then(
      () => {
        setName('');
        setUrl('');
        setOutcome({ kind: 'saved' });
      },
      (caught: unknown) => setOutcome({ kind: 'refused', sentence: reasonOf(caught) }),
    );
  }, [awaiting, landed]);
  // Nothing else tells this page the owner confirmed elsewhere, so look again while one waits.
  useEffect(() => {
    if (awaiting === null) return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [awaiting, reload]);

  const add = async (): Promise<void> => {
    setBusy(true);
    const signsIn = user.filled && pass.filled;
    try {
      // The file goes first and names the sign-in only by reference. A secret is filed only for a proxy that is in effect:
      // a refused add files nothing (so nothing is rolled back, and no secret of the same name is touched), and a held one waits.
      const result = await save({
        add: { name, url: url.trim(), ...(signsIn ? { signIn: secretNamesFor(name) } : {}) },
      });
      if (result.kind === 'saved') {
        if (signsIn) await fileSignIn(name);
        setName('');
        setUrl('');
      } else if (result.kind === 'pending' && signsIn) setAwaiting(name);
      else if (result.kind === 'pending') {
        setName('');
        setUrl('');
      }
      setOutcome(result);
    } catch (caught) {
      setOutcome({
        kind: 'refused',
        sentence: `The proxy was added, but its sign-in did not save: ${reasonOf(caught)}`,
      });
    } finally {
      setBusy(false);
    }
  };

  /** Removing a proxy takes its stored sign-in with it, so no password outlives the entry that used it. */
  const removeProxy = async (proxy: string, signsIn: boolean): Promise<void> => {
    const result = await save({ remove: proxy });
    if (result.kind === 'refused') return setRemoved(result.sentence);
    if (result.kind === 'saved' && signsIn) {
      const names = secretNamesFor(proxy);
      for (const each of [names.user, names.pass]) await removeSecret(client, each).catch(() => undefined);
    }
    setRemoved(null);
  };

  const copyFromBrowser = (): void => {
    setCopyNote(null);
    browserProxyAddress(client).then(
      address => {
        if (address === undefined) setCopyNote('The Browser tab has no proxy address to copy.');
        else {
          setUrl(address);
          edited();
        }
      },
      (caught: unknown) => setCopyNote(reasonOf(caught)),
    );
  };

  return (
    <SetupSection title="Proxy pool" name="proxy-pool" saves="on-save">
      <p className="m-0 max-w-xl text-meta leading-base text-muted">
        Proxies the machine and your browser identities can pick from. Passwords live in this machine’s secret store; a
        ferret never sees them and this page never shows them back.
      </p>
      {document.status.pool.length === 0 ? (
        <p className="m-0 text-ui text-muted" data-proxy-empty="">
          No proxies yet. Add one below.
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-proxy-pool="">
          {document.status.pool.map(one => (
            <li
              key={one.name}
              className="kt-panel flex min-w-0 flex-wrap items-center gap-2 p-panel"
              data-proxy-row={one.name}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <code className="text-row font-semibold text-fg">{one.name}</code>
                <span className="min-w-0 [overflow-wrap:anywhere] text-cell text-muted">
                  {one.url} · {one.signsIn ? 'signs in' : 'no sign-in'}
                </span>
                {one.usable ? null : (
                  <span className="min-w-0 [overflow-wrap:anywhere] text-cell text-warn" data-proxy-problem="">
                    Cannot be used: {one.problem}
                  </span>
                )}
              </div>
              <Button
                type="button"
                size="sm"
                disabled={!mayChange}
                aria-label={`Remove the proxy ${one.name}`}
                data-proxy-remove={one.name}
                onClick={() => {
                  setRemoved(null);
                  void removeProxy(one.name, one.signsIn);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {removed === null ? null : (
        <SetupNote live tone="warn" name="proxy-remove-refusal">
          {removed}
        </SetupNote>
      )}
      <SettingFieldset saving={busy} className="flex max-w-[28rem] flex-col gap-3">
        <SettingField label="New proxy name">
          {({ id }) => (
            <input
              id={id}
              className="kt-input min-w-0 font-mono"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="us1"
              value={name}
              data-proxy-name=""
              onChange={event => {
                setName(event.target.value);
                edited();
              }}
            />
          )}
        </SettingField>
        <SettingField label="Address">
          {({ id }) => (
            <>
              <input
                id={id}
                className="kt-input min-w-0 font-mono"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="http://host:8080 or socks5://host:1080"
                value={url}
                data-proxy-url=""
                onChange={event => {
                  setUrl(event.target.value);
                  edited();
                }}
              />
              <Button type="button" size="sm" className="mt-1 w-fit" data-proxy-copy="" onClick={copyFromBrowser}>
                Copy the address from the Browser tab
              </Button>
              {copyNote === null ? null : (
                <p role="status" className="m-0 text-meta text-warn">
                  {copyNote}
                </p>
              )}
            </>
          )}
        </SettingField>
        <SettingField label="Username (optional)">
          {({ id }) => (
            <SecretInput id={id} field={user} className="kt-input min-w-0" data-proxy-user="" onTyped={edited} />
          )}
        </SettingField>
        <SettingField label="Password (optional)">
          {({ id }) => (
            <SecretInput id={id} field={pass} className="kt-input min-w-0" data-proxy-pass="" onTyped={edited} />
          )}
        </SettingField>
        {problem === undefined ? null : (
          <p role="alert" className="m-0 text-meta leading-base text-err" data-proxy-add-problem="">
            {problem}
          </p>
        )}
        <p className="m-0 text-meta leading-base text-muted">
          A new proxy is held for you to confirm, because it sees every site that goes through it.
        </p>
      </SettingFieldset>
      {awaiting === null ? null : (
        <SetupNote live tone="pend" name="proxy-add-waiting">
          Waiting for you to confirm “{awaiting}”. Its username and password are kept in the boxes above, not saved, and
          are filed the moment you confirm. Leave this page and they are dropped.
        </SetupNote>
      )}
      <OutcomeNotes outcome={outcome} name="proxy-add" />
      <SettingSaveBar
        dirty={dirty}
        saving={busy}
        saved={outcome?.kind === 'saved' && !dirty}
        blocked={!ready || !mayChange || awaiting !== null}
        saveLabel="Add proxy"
        saveMarks={{ 'data-proxy-add-save': '' }}
        onSave={() => void add()}
        onDiscard={() => {
          setName('');
          setUrl('');
          user.clear();
          pass.clear();
          setAwaiting(null);
          setOutcome(null);
        }}
      />
    </SetupSection>
  );
}
