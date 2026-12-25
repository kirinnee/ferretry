/**
 * "LOG ME BACK IN", IN THE CHAT (slot `conversation.row`): the card a ferret asks for with `fy show sign-in [login or tool]`.
 *
 * It is drawn from the command's own words and this machine's list of logins. It starts nothing: not when it appears, not on
 * a reload, a second device or a day later. Only the newest one of a chat is open; an older one is a line with "Open again".
 * The sign-in and the key box are Logins' own (`LoginFix`), and "Done, go on" sends the ferret one ordinary message.
 */
import { useHarnessPromptCards } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { type LoginList, loginNeed, type LoginView, signInAsked } from '../../contract/index.ts';
import { canFixHere, LoginFix } from '../features/login-fix.tsx';
import { refusalSentence } from '../lib/client.ts';
import { goOnId, goOnMessage, recoveryOf } from '../lib/ferret-login.ts';
import { readFerretFacts, tellFerret } from '../lib/ferret-login-api.ts';
import { type HomeLogins, homeLoginsOf, useHomeLogins } from '../lib/home-logins-store.ts';
import { loginExplanation, loginTitles } from '../lib/logins-view.ts';
import { settledLogins, useLookAgain } from '../lib/settled-logins.ts';
import { newestSignInOf, type SignInCommand, signInCommandsOf } from '../lib/show-sign-in.ts';
import { Button } from '../ui.ts';

type PanelClient = Pick<PluginClient, 'call' | 'subscribe'>;

export interface ShowSignInPanelProps {
  readonly client: PanelClient;
  readonly ferret?: string;
  /** The transcript row, as Conversation hands it. */
  readonly entry?: unknown;
  /** Supplied in tests. */
  readonly store?: HomeLogins;
  readonly pollMs?: number;
}

export function ShowSignInPanel({ client, ferret, entry, store, pollMs }: ShowSignInPanelProps): ReactNode {
  const commands = signInCommandsOf(entry);
  if (ferret === undefined || commands.length === 0) return null;
  return commands.map(command => (
    <OneCommand
      client={client}
      command={command}
      ferret={ferret}
      key={command.key}
      pollMs={pollMs}
      store={store ?? homeLoginsOf(client)}
    />
  ));
}

interface CardProps {
  readonly client: PanelClient;
  readonly command: SignInCommand;
  readonly ferret: string;
  readonly store: HomeLogins;
  readonly pollMs: number | undefined;
}

function OneCommand(props: CardProps): ReactNode {
  const { client, command, ferret } = props;
  const chat = newestSignInOf(client, ferret);
  chat.note(command);
  const newest = useSyncExternalStore(chat.subscribe, chat.newest, chat.newest) === command.key;
  const [again, setAgain] = useState(false);
  // Drawn for the first time: the cards above it learn that a newer one stands here.
  useEffect(() => {
    chat.announce();
  }, [chat]);
  // A card somebody signs in on stays open when the ferret asks again: what was typed there is not lost.
  if (newest || again) return <OpenCard {...props} onUse={() => setAgain(true)} />;
  return (
    <div className="fy-lg-chat fy-lg-chat--old" data-show-sign-in="old" data-transcript-density="chrome">
      <div className="fy-lg-chat__line">
        <p className="fy-lg-chat__words fy-lg-chat__why">An earlier sign-in</p>
        <Button type="button" variant="ghost" onClick={() => setAgain(true)}>
          Open again
        </Button>
      </div>
    </div>
  );
}

function OpenCard({
  client,
  command,
  ferret,
  onUse,
  store,
  pollMs,
}: CardProps & { readonly onUse: () => void }): ReactNode {
  const read = useHomeLogins(client, store);
  /** The logins this card has shown waiting: one that was signed in since stays, to say so and to offer what is next. */
  const waited = useRef(new Set<string>());
  if (read.kind !== 'ready') return null;
  const { list, checking, unsure } = settledLogins(store, read.list);
  const asked = signInAsked(command.named, list.logins);
  const meant = asked.kind === 'logins' ? asked.logins : [];
  for (const login of meant) if (loginNeed(login) !== undefined) waited.current.add(login.id);
  // With no name, a login nobody knows about yet may be one that waits.
  const maybe = (login: LoginView): boolean =>
    command.named === '' && login.disabled === undefined && unsure.has(login.id);
  const shown = list.logins.filter(login => meant.includes(login) || waited.current.has(login.id) || maybe(login));
  if (shown.length === 0)
    return asked.kind === 'none' ? (
      <div className="fy-lg-chat" data-show-sign-in="none" data-transcript-density="chrome">
        <p className="fy-lg-chat__title">No login needs a sign-in</p>
      </div>
    ) : null;
  return (
    <div className="fy-lg-chat" data-show-sign-in="open" data-transcript-density="chrome">
      {shown.map(login => (
        <OneLogin
          client={client}
          commandKey={command.key}
          ferret={ferret}
          key={login.id}
          checking={checking.has(login.id)}
          list={list}
          login={login}
          onUse={onUse}
          pollMs={pollMs}
          store={store}
          unsure={unsure.has(login.id)}
        />
      ))}
    </div>
  );
}

function OneLogin({
  checking,
  client,
  commandKey,
  ferret,
  list,
  login,
  onUse,
  pollMs,
  store,
  unsure,
}: Omit<CardProps, 'command'> & {
  readonly commandKey: string;
  readonly list: LoginList;
  readonly login: LoginView;
  /** The machine checks this login now. */
  readonly checking: boolean;
  /** And nothing is known about it yet, so nothing is claimed and nothing is offered. */
  readonly unsure: boolean;
  /** The person opened the sign-in or key box here. */
  readonly onUse: () => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState<'no' | 'sending' | 'yes'>('no');
  const [refusal, setRefusal] = useState<string | null>(null);
  const pressing = useRef(false);
  const titleId = useId();
  // The card above the message box is about this very login: it is signed in there, and never offered twice.
  const above = useHarnessPromptCards(ferret).shows('sign-in', login.id);
  const off = login.disabled !== undefined;
  const need = loginNeed(login);
  useLookAgain(store, checking && !off, pollMs);
  // It works now, whoever signed it in: the open box has nothing left to do.
  const lastNeed = useRef(need);
  useEffect(() => {
    if (lastNeed.current !== undefined && need === undefined) setOpen(false);
    // It ended again, which is another sign-in to be told about.
    if (lastNeed.current === undefined && need !== undefined) setSent('no');
    lastNeed.current = need;
  }, [need]);
  const keyed = login.store === 'environment';
  const name = loginTitles(list).get(login.id) ?? login.id;
  const fixable = !off && canFixHere(login) && !above && (need !== undefined || !keyed);

  const done = async (): Promise<void> => {
    if (pressing.current) return;
    pressing.current = true;
    setSent('sending');
    setRefusal(null);
    try {
      // One id for this card and this recovery of the login: pressed again after a lost answer, or on another device, it is the
      // same message.
      const stands = (await readFerretFacts(client, ferret))?.since ?? '';
      const id = await goOnId(ferret, login, `${commandKey} ${recoveryOf(login, stands)}`);
      await tellFerret(client, ferret, goOnMessage(login), id);
      setSent('yes');
    } catch (error) {
      setRefusal(refusalSentence(error));
      setSent('no');
    } finally {
      pressing.current = false;
    }
  };

  const title = off
    ? `${name} is switched off`
    : unsure
      ? `Still checking ${name}`
      : need === 'sign-in'
        ? `${name} needs signing in again`
        : need === 'key'
          ? `${name} needs a key`
          : keyed
            ? `${name} has its key`
            : `${name} is signed in`;
  const why = off
    ? 'Turn it on in Settings › Logins.'
    : unsure
      ? undefined
      : above
        ? 'Sign in above the message box.'
        : need === 'key'
          ? loginExplanation(login)
          : !keyed && !login.signIn.available
            ? login.signIn.reason
            : sent === 'yes'
              ? 'Told the ferret to go on.'
              : undefined;
  const fix = (): void => {
    setOpen(true);
    onUse();
  };
  return (
    <section aria-labelledby={titleId} className="fy-lg-chat__login" data-show-sign-in-login={login.id}>
      <div className="fy-lg-chat__line">
        <div className="fy-lg-chat__words">
          <p className="fy-lg-chat__title" id={titleId}>
            {title}
          </p>
          <p className="fy-lg-chat__why" role="status">
            {why}
          </p>
        </div>
        {need === undefined && !off && !unsure && !above && sent !== 'yes' && !open ? (
          <Button
            type="button"
            variant="primary"
            busy={sent === 'sending'}
            disabled={sent === 'sending'}
            data-show-sign-in-done=""
            onClick={() => void done()}
          >
            Done, go on
          </Button>
        ) : null}
        {fixable && !unsure && !open ? (
          <Button type="button" variant={need === undefined ? 'ghost' : 'primary'} onClick={fix}>
            {need === undefined ? 'Sign in again' : keyed ? 'Add key' : 'Sign in'}
          </Button>
        ) : null}
      </div>
      {open && fixable ? (
        <LoginFix
          client={client}
          login={login}
          machineName={list.machine}
          name={name}
          onClose={() => setOpen(false)}
          onSignedIn={() => void store.again().then(() => setOpen(false))}
          pollMs={pollMs}
          reload={async () => await store.again()}
        />
      ) : null}
      {refusal === null ? null : (
        <p className="fy-lg-chat__why" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}
