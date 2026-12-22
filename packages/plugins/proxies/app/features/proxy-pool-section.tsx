import { SettingField, SettingFieldset, SettingSaveBar } from '@ferretry/app';
import { ActionRow, Button, SecretInput, SetupNote, SetupSection, useSecretField } from '@ferretry/app/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PROXY_NAME, type ProxySignInBinding, proxyUrlProblem } from '../../contract/index.ts';
import {
  browserProxyAddress,
  type CallClient,
  fileSignIn,
  proxyEntry,
  type ProxiesChange,
  type ProxiesDocument,
  readProxies,
  reasonOf,
  secretNamesFor,
} from '../lib/proxies-config.ts';
import { type Outcome, OutcomeNotes } from './outcome.tsx';
import { ProxyRemove } from './proxy-remove.tsx';
import { ProxyRowSignIn } from './proxy-row-sign-in.tsx';

/** Why the typed proxy cannot be added yet, or `undefined` when it can. Never repeats an address or a value. */
function addProblem(name: string, url: string, taken: ReadonlySet<string>, half: boolean): string | undefined {
  if (name !== '' && !PROXY_NAME.test(name))
    return 'A name is 1 to 32 lower-case letters, digits or dashes, starting with a letter or digit.';
  if (taken.has(name)) return `There is already a proxy named ${name}.`;
  const bad = url.trim() === '' ? undefined : proxyUrlProblem(url.trim());
  if (bad !== undefined) return bad;
  return half ? 'A proxy that signs in needs both a username and a password.' : undefined;
}

/** How often a held add looks at whether the owner has confirmed it. */
const CONFIRM_POLL_MS = 3_000;

/** "Proxy pool": the proxies a machine or a browser identity may use, and + Add. The sign-in is write-only: it goes to the secret store. */
export function ProxyPoolSection({
  client,
  document,
  mayChange,
  save,
  reload,
  confirmPollMs = CONFIRM_POLL_MS,
}: {
  readonly client: CallClient;
  readonly document: ProxiesDocument;
  readonly mayChange: boolean;
  readonly save: (change: ProxiesChange) => Promise<Outcome>;
  /** Reads the file and the pool again, after something outside a save changed them. */
  readonly reload: () => void;
  readonly confirmPollMs?: number;
}) {
  const user = useSecretField();
  const pass = useSecretField();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{
    readonly name: string;
    readonly entry: ReturnType<typeof proxyEntry>;
  } | null>(null);
  /** The proxy a held add is waiting on: its sign-in stays in the boxes (never sent, never kept) until the owner confirms it. */
  const [awaiting, setAwaiting] = useState<({ readonly name: string } & ProxySignInBinding) | null>(null);
  const boxes = useRef({ user, pass });
  boxes.current = { user, pass };
  const taken = new Set(document.status.pool.map(one => one.name));
  const half = user.filled !== pass.filled;
  const problem = addProblem(name, url, taken, half);
  const ready = name !== '' && url.trim() !== '' && problem === undefined;
  const dirty = name !== '' || url !== '' || user.filled || pass.filled;
  const edited = (): void => setOutcome(null);

  /** One attempt for the approved entry. Fresh input on its row handles any refusal. */
  const fileTyped = useCallback(
    async (proxy: string, binding: ProxySignInBinding): Promise<Outcome> => {
      const { user: username, pass: password } = boxes.current;
      try {
        await fileSignIn(client, proxy, username.read(), password.read(), binding);
      } catch (caught) {
        // A name that already holds a secret is never replaced here, so the approved row cannot help: Secrets can.
        const held = (caught as { readonly code?: unknown } | null)?.code === 'secret_exists';
        return {
          kind: 'refused',
          sentence: `The proxy was added, but its sign-in did not save: ${reasonOf(caught)} ${held ? 'Change it in Secrets.' : 'Enter it again on the approved row.'}`,
        };
      } finally {
        username.clear();
        password.clear();
      }
      return { kind: 'saved' };
    },
    [client],
  );

  const add = async (): Promise<void> => {
    setBusy(true);
    const signsIn = user.filled && pass.filled;
    try {
      // The file goes first and names the sign-in only by reference, so a refused add files nothing. The daemon files the
      // sign-in itself, and only for a proxy in effect: a held add waits here (the boxes keep the values) until the owner
      // confirms it, so one that is declined leaves no secret behind.
      const result = await save({
        add: { name, url: url.trim(), ...(signsIn ? { signIn: secretNamesFor(name) } : {}) },
      });
      if (result.kind === 'refused') return setOutcome(result);
      const proxy = name;
      setName('');
      setUrl('');
      if (!signsIn) return setOutcome(result);
      const names = secretNamesFor(proxy);
      const binding = {
        revision: result.revision ?? '',
        entry: { url: url.trim(), username: `\${secret:${names.user}}`, password: `\${secret:${names.pass}}` },
        request: crypto.randomUUID(),
      };
      if (result.kind === 'pending') {
        setAwaiting({ name: proxy, ...binding });
        return setOutcome(result);
      }
      setOutcome(await fileTyped(proxy, binding));
      reload();
    } catch (caught) {
      setOutcome({ kind: 'refused', sentence: reasonOf(caught) });
    } finally {
      setBusy(false);
    }
  };

  // A held add: look until the owner has confirmed the proxy (file its sign-in) or the hold is gone without it (declined).
  useEffect(() => {
    if (awaiting === null) return;
    let live = true;
    // One look at a time, and none after it has decided: a second look must not file the sign-in again.
    let looking = false;
    const look = async (): Promise<void> => {
      if (looking) return;
      looking = true;
      try {
        const now = await readProxies(client);
        if (!live) return;
        const entry = proxyEntry(now.text, awaiting.name);
        const matches =
          now.etag === awaiting.revision &&
          entry?.url === awaiting.entry.url &&
          entry?.username === awaiting.entry.username &&
          entry?.password === awaiting.entry.password;
        if (!matches || (now.waiting.length === 0 && !now.status.pool.some(one => one.name === awaiting.name))) {
          live = false;
          setAwaiting(null);
          boxes.current.user.clear();
          boxes.current.pass.clear();
          setOutcome({
            kind: 'refused',
            sentence: `The proxy ${awaiting.name} was not confirmed as saved, so no sign-in was stored.`,
          });
          reload();
        } else if (now.waiting.length === 0) {
          live = false;
          setAwaiting(null);
          const complete = boxes.current.user.filled && boxes.current.pass.filled;
          setOutcome(
            complete
              ? await fileTyped(awaiting.name, awaiting)
              : {
                  kind: 'refused',
                  sentence: `The proxy ${awaiting.name} is approved. Enter its sign-in on the row below.`,
                },
          );
          reload();
        }
      } catch {
        // The next look tries again.
      } finally {
        looking = false;
      }
    };
    const timer = setInterval(() => void look(), confirmPollMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [awaiting, client, reload, confirmPollMs, fileTyped]);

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
          {document.status.pool.map(one => {
            const remove = (
              <Button
                type="button"
                size="lg"
                variant="destructive-quiet"
                disabled={!mayChange}
                aria-label={`Remove the proxy ${one.name}`}
                data-proxy-remove={one.name}
                onClick={() => {
                  setRemoving({ name: one.name, entry: proxyEntry(document.text, one.name) });
                }}
              >
                Remove
              </Button>
            );
            return (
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
                {one.signsIn && !one.usable && document.waiting.length === 0 ? (
                  <ProxyRowSignIn
                    key={`${one.name}@${document.etag}`}
                    client={client}
                    name={one.name}
                    entry={proxyEntry(document.text, one.name)}
                    revision={document.etag}
                    mayChange={mayChange}
                    reload={reload}
                    remove={remove}
                  />
                ) : (
                  <ActionRow primary={remove} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {removing === null ? null : (
        <ProxyRemove
          key={removing.name}
          client={client}
          name={removing.name}
          entry={removing.entry}
          poolText={document.text}
          remove={() => save({ remove: removing.name })}
          close={() => setRemoving(null)}
        />
      )}
      <SettingFieldset saving={busy || awaiting !== null} className="flex max-w-[28rem] flex-col gap-3">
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
          A new proxy is held for you to confirm, because it sees every site that goes through it. Its sign-in is stored
          only once it is in effect, and never over a secret that is already there.
        </p>
      </SettingFieldset>
      {awaiting === null ? null : (
        <SetupNote live tone="warn" name="proxy-add-waiting">
          The proxy {awaiting.name} waits for your confirmation. Keep this page open to finish its sign-in after
          approval, or enter fresh input on its approved row later. Nothing is stored if you decline.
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
        discardMarks={{ 'data-proxy-add-discard': '' }}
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
