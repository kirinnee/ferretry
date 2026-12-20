import { SettingField, SettingFieldset, SettingSaveBar } from '@ferretry/app';
import { Button, SecretInput, SetupNote, SetupSection, useSecretField } from '@ferretry/app/ui';
import { useState } from 'react';
import { PROXY_NAME, proxyUrlProblem } from '../../contract/index.ts';
import {
  browserProxyAddress,
  type CallClient,
  type ProxiesChange,
  type ProxiesDocument,
  putSecret,
  readProxiesText,
  reasonOf,
  referencedSecrets,
  removeSecret,
  secretNamesFor,
  secretRefsOf,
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
}: {
  readonly client: CallClient;
  readonly document: ProxiesDocument;
  readonly mayChange: boolean;
  readonly save: (change: ProxiesChange) => Promise<Outcome>;
}) {
  const user = useSecretField();
  const pass = useSecretField();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [removed, setRemoved] = useState<string | null>(null);
  /** Stored sign-in secrets of a removed proxy that could not all be deleted, and why: the owner may try again. */
  const [left, setLeft] = useState<{ readonly names: readonly string[]; readonly sentence: string } | null>(null);
  const taken = new Set(document.status.pool.map(one => one.name));
  const half = user.filled !== pass.filled;
  const problem = addProblem(name, url, taken, half);
  const ready = name !== '' && url.trim() !== '' && problem === undefined;
  const dirty = name !== '' || url !== '' || user.filled || pass.filled;
  const edited = (): void => setOutcome(null);

  const add = async (): Promise<void> => {
    setBusy(true);
    const names = secretNamesFor(name);
    const signsIn = user.filled && pass.filled;
    try {
      // The file goes first and names the sign-in only by reference, so a refused add files nothing: there is nothing to
      // take back, and a secret of the same name that was already there is never touched.
      const result = await save({ add: { name, url: url.trim(), ...(signsIn ? { signIn: names } : {}) } });
      if (result.kind !== 'refused') {
        // The sign-in goes straight to the secret store and the boxes are emptied; the file only has the two references.
        if (signsIn) {
          await putSecret(client, names.user, user.read());
          await putSecret(client, names.pass, pass.read());
          user.clear();
          pass.clear();
        }
        setName('');
        setUrl('');
      }
      setOutcome(result);
    } catch (caught) {
      setOutcome({
        kind: 'refused',
        sentence: `The proxy was added, but its sign-in did not save: ${reasonOf(caught)} Remove it and add it again.`,
      });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Deletes stored sign-in secrets a removed proxy named in its own entry, but only those no other entry names now
   * (read again at this moment). A secret that is already gone is not a failure; any other failure is said and can be retried.
   */
  const cleanUp = async (names: readonly string[]): Promise<void> => {
    try {
      const keep = referencedSecrets(await readProxiesText(client));
      const failed: string[] = [];
      let why = '';
      for (const each of names.filter(one => !keep.has(one)))
        await removeSecret(client, each).catch((caught: unknown) => {
          if (/no secret named|unknown_secret/iu.test(reasonOf(caught))) return;
          failed.push(each);
          why = reasonOf(caught);
        });
      setLeft(failed.length === 0 ? null : { names: failed, sentence: why });
    } catch (caught) {
      setLeft({ names, sentence: reasonOf(caught) });
    }
  };

  const removeProxy = async (proxy: string): Promise<void> => {
    const own = secretRefsOf(document.text, proxy);
    const result = await save({ remove: proxy });
    if (result.kind === 'refused') return setRemoved(result.sentence);
    setRemoved(null);
    if (result.kind === 'saved' && own.length > 0) await cleanUp(own);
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
                  void removeProxy(one.name);
                }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {left === null ? null : (
        <SetupNote live tone="warn" name="proxy-cleanup">
          The proxy was removed, but its stored sign-in could not all be deleted: {left.sentence}
          <Button
            type="button"
            size="sm"
            className="w-fit"
            data-proxy-cleanup-retry=""
            onClick={() => void cleanUp(left.names)}
          >
            Try again
          </Button>
        </SetupNote>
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
      <OutcomeNotes outcome={outcome} name="proxy-add" />
      <SettingSaveBar
        dirty={dirty}
        saving={busy}
        saved={outcome?.kind === 'saved' && !dirty}
        blocked={!ready || !mayChange}
        saveLabel="Add proxy"
        saveMarks={{ 'data-proxy-add-save': '' }}
        onSave={() => void add()}
        onDiscard={() => {
          setName('');
          setUrl('');
          user.clear();
          pass.clear();
          setOutcome(null);
        }}
      />
    </SetupSection>
  );
}
