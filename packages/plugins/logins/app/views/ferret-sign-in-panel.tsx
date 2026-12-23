/**
 * THE SIGN-IN A CHAT'S OWN FERRET WAITS FOR (slot `conversation.above-composer`, the ferret as its `subject`).
 *
 * A ferret whose login needs a sign-in or a key can not say so, so nothing here asks it: the card is decided from the daemon's
 * record of the ferret and that login's own status (`chatSignInOf`), and it draws nothing for every other ferret. The sign-in
 * and the key box are the ones of Settings › Logins, mounted by the login's id; this file adds no second one. Afterwards the
 * person's "Go on" sends the ferret one ordinary message. Nothing here starts, signs in, sends or restarts by itself.
 *
 * Every ferret on one login shares one read of the logins (`home-logins-store.ts`), so one sign-in moves all their cards.
 */
import { useComputerBack, useReportHarnessPromptCard } from '@ferretry/app';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useCallback, useEffect, useId, useReducer, useRef, useState } from 'react';
import { canFixHere, LoginFix } from '../features/login-fix.tsx';
import { refusalCode, refusalSentence } from '../lib/client.ts';
import { chatSignInOf, type ChatSignIn, type FerretFacts, goOnMessage, type GoOnWay } from '../lib/ferret-login.ts';
import { goOn, readFerretFacts, readToolSaysEnded } from '../lib/ferret-login-api.ts';
import { type HomeLogins, homeLoginsOf, useHomeLogins } from '../lib/home-logins-store.ts';
import { loginExplanation, loginTitles, refusedKey } from '../lib/logins-view.ts';
import { Button } from '../ui.ts';

type PanelClient = Pick<PluginClient, 'call' | 'subscribe'>;

/** How long a ferret that was told to go on may show nothing new before what it shows counts as its answer. */
const ANSWER_MS = 15_000;

/** What Conversation says the ferret's tool asks for, as far as this panel relies on it: that there is something, and its title. */
export const needsInputOf = (props: Readonly<Record<string, unknown>>): string | undefined => {
  const needs = props.needsInput as { readonly harnessDialog?: { readonly title?: unknown } } | undefined;
  const dialog = needs?.harnessDialog;
  return dialog === undefined ? undefined : typeof dialog.title === 'string' ? dialog.title : '';
};

/** What this page remembers of one ferret while its login waits, so leaving the chat and coming back loses nothing. */
interface Memory {
  /** The login that was seen waiting. */
  sawNeed?: string | undefined;
  /** "Go on" was pressed; `moved` once the ferret did something after it. */
  pressed?: { readonly moved: boolean } | undefined;
}

const MEMORIES = new WeakMap<object, Map<string, Memory>>();

const memoryOf = (client: object, ferret: string): Memory => {
  const mine = MEMORIES.get(client) ?? new Map<string, Memory>();
  MEMORIES.set(client, mine);
  const known = mine.get(ferret) ?? {};
  mine.set(ferret, known);
  return known;
};

/** The ferret and its tool's line, read together, so one never stands beside an older other. */
interface Seen {
  readonly facts: FerretFacts;
  readonly toolSaysEnded: boolean;
}

export interface FerretSignInPanelProps {
  readonly client: PanelClient;
  readonly ferret?: string;
  /** The title of the dialog the ferret's tool shows, or `undefined` for none: a reason to look again, never the decision. */
  readonly toolAsks?: string | undefined;
  /** Supplied in tests. */
  readonly store?: HomeLogins;
  readonly answerMs?: number;
  readonly pollMs?: number;
}

export function FerretSignInPanel({ ferret, ...props }: FerretSignInPanelProps): ReactNode {
  return ferret === undefined ? null : <OneFerret ferret={ferret} key={ferret} {...props} />;
}

function OneFerret({
  client,
  ferret,
  toolAsks,
  ...card
}: Omit<FerretSignInPanelProps, 'ferret'> & { readonly ferret: string }): ReactNode {
  const memory = memoryOf(client, ferret);
  const [seen, setSeen] = useState<Seen | undefined>(undefined);
  const turn = useRef(0);
  const asks = useRef(toolAsks);
  asks.current = toolAsks;

  const read = useCallback(async (): Promise<void> => {
    const mine = ++turn.current;
    const facts = await readFerretFacts(client, ferret);
    const look = facts?.state === 'idle' && (asks.current !== undefined || memory.pressed !== undefined);
    const toolSaysEnded = look ? await readToolSaysEnded(client, ferret) : false;
    // An older read that lands late never wins, and a read that failed leaves what is known.
    if (mine === turn.current && facts !== undefined) setSeen({ facts, toolSaysEnded });
  }, [client, ferret, memory]);

  useEffect(() => {
    void read();
    const stop = client.subscribe(FerretsChanged, change => {
      if (change.ferret === ferret) void read();
    });
    return () => {
      turn.current += 1;
      stop();
    };
  }, [client, ferret, read]);
  // The dialog came, changed or went: the ferret may stand somewhere else now.
  const lastAsks = useRef(toolAsks);
  useEffect(() => {
    if (lastAsks.current === toolAsks) return;
    lastAsks.current = toolAsks;
    void read();
  }, [read, toolAsks]);
  useComputerBack(() => void read());

  // A ferret that is done, moved or on another computer asks for no login, so the logins are not even read.
  if (seen === undefined || seen.facts.over) return null;
  return <SignInCard client={client} ferret={ferret} memory={memory} readAgain={read} seen={seen} {...card} />;
}

interface SignInCardProps extends Omit<FerretSignInPanelProps, 'ferret' | 'toolAsks'> {
  readonly ferret: string;
  readonly memory: Memory;
  readonly seen: Seen;
  readonly readAgain: () => Promise<void>;
}

function SignInCard({
  client,
  ferret,
  memory,
  seen,
  readAgain,
  store = homeLoginsOf(client),
  answerMs = ANSWER_MS,
  pollMs,
}: SignInCardProps): ReactNode {
  const read = useHomeLogins(client, store);
  const headingId = useId();
  /** The login whose sign-in or key box the person opened here: never carried over to another login or a later need. */
  const [openFor, setOpenFor] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  /** Set the moment a press starts, so a second one in the same tick finds it taken. */
  const pressing = useRef(false);
  /** The id of a press whose answer never came: pressed again, it is the same message. */
  const sendId = useRef<string | undefined>(undefined);
  const restarted = useRef(false);
  const drawn = useRef<ChatSignIn>({ kind: 'none' });
  const card = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const { state } = seen.facts;
  const latestState = useRef(state);
  latestState.current = state;

  // An old list that is being read again draws no new card, and takes none away.
  const settled = read.kind === 'ready' && (read.checking !== true || drawn.current.kind !== 'none');
  const list = settled ? read.list : undefined;
  const now = chatSignInOf({
    ferret: seen.facts,
    list,
    sawNeed: memory.sawNeed,
    toolSaysEnded: seen.toolSaysEnded,
    wentOn: memory.pressed?.moved === true,
  });
  // A restart moves the ferret while its press is still out: the card stays where it is until the press has its answer.
  const sight = busy && drawn.current.kind !== 'none' ? drawn.current : now;
  const told = !busy && sight.kind === 'go-on' && memory.pressed !== undefined;
  const need = now.kind === 'needs' ? now.login.id : undefined;
  const loginGood = list !== undefined && now.kind !== 'needs';
  const { pressed } = memory;
  const waits = sight.kind === 'needs' || sight.kind === 'stuck';
  const open = waits && openFor === sight.login.id;

  useEffect(() => {
    if (!waits) setOpenFor(undefined);
  }, [waits]);
  useEffect(() => {
    drawn.current = sight;
  });
  useEffect(() => {
    if (need === undefined) return;
    memory.sawNeed = need;
    memory.pressed = undefined;
    redraw();
  }, [memory, need]);
  useEffect(() => {
    if (busy || !loginGood) return;
    const moving = state === 'working' || state === 'starting';
    if (pressed === undefined) {
      // It goes on by itself, or another device told it to: nothing is left to say here.
      if (moving) memory.sawNeed = undefined;
      return;
    }
    if (!pressed.moved) {
      if (moving) {
        memory.pressed = { moved: true };
        redraw();
        return;
      }
      const timer = globalThis.setTimeout(() => {
        memory.pressed = { moved: true };
        void readAgain().then(redraw);
      }, answerMs);
      return () => globalThis.clearTimeout(timer);
    }
    if (!moving && now.kind === 'none') {
      memory.sawNeed = undefined;
      memory.pressed = undefined;
    }
  }, [answerMs, busy, loginGood, memory, now.kind, pressed, readAgain, state]);

  // Said for exactly as long as this card is drawn: Claude Code's own "sign-in ended" card stands back for it, never for nothing.
  const shown = sight.kind !== 'none' && read.kind === 'ready';
  useReportHarnessPromptCard(ferret, 'login', shown ? 'sign-in' : undefined);

  // What had the focus was taken away with the step it belonged to: the card takes it, so the next Tab goes on from here.
  const step = `${sight.kind} ${String(open)} ${String(told)}`;
  const lastStep = useRef(step);
  useEffect(() => {
    if (lastStep.current === step) return;
    lastStep.current = step;
    if (hadFocus.current && document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  }, [step]);

  if (sight.kind === 'none' || read.kind !== 'ready') return null;
  const { login } = sight;
  const name = loginTitles(read.list).get(login.id) ?? login.id;
  const refused = refusedKey(login);
  const missing = login.environment?.missingSecrets.length ?? 0;

  const press = async (way: GoOnWay): Promise<void> => {
    if (pressing.current) return;
    pressing.current = true;
    setBusy(true);
    setRefusal(null);
    sendId.current ??= `go-on-${globalThis.crypto.randomUUID()}`;
    try {
      const ended = await goOn(
        client,
        ferret,
        way === 'restart' && restarted.current ? 'message' : way,
        goOnMessage(login),
        sendId.current,
        () => {
          restarted.current = true;
        },
      );
      sendId.current = undefined;
      if (ended.ok) {
        restarted.current = false;
        memory.pressed = { moved: latestState.current !== 'idle' && latestState.current !== 'stopped' };
      } else setRefusal(ended.sentence);
    } catch (error) {
      // The machine answered no, so that message is over; with no answer it may have arrived, and stays the same one.
      if (refusalCode(error) !== undefined) sendId.current = undefined;
      setRefusal(refusalSentence(error));
    } finally {
      pressing.current = false;
      setBusy(false);
    }
  };

  const signedIn = (): void => {
    memory.sawNeed = login.id;
    memory.pressed = undefined;
    // The sign-in's own "Signed in" stays until the logins are read again; the card then says what is next.
    void store.again().then(() => setOpenFor(undefined));
  };

  const keyed = login.store === 'environment';
  const words: { readonly title: string; readonly why?: string } =
    sight.kind === 'needs'
      ? sight.need === 'key'
        ? {
            title: `${name} needs ${refused === null && missing > 0 ? 'its key' : 'a new key'}`,
            why: loginExplanation(login),
          }
        : {
            title: `${name} needs signing in again`,
            why: login.signIn.available ? 'This ferret can’t go on without it.' : login.signIn.reason,
          }
      : sight.kind === 'stuck'
        ? sight.way === 'restart'
          ? {
              title: `${name} works again, but this ferret still uses the old sign-in`,
              why: 'A restart keeps its conversation.',
            }
          : { title: `This ferret stopped on ${name} again` }
        : {
            title: keyed ? `${name} has its key` : `${name} is signed in`,
            ...(told ? {} : sight.way === 'restart' ? { why: 'This ferret restarts, with its conversation.' } : {}),
          };

  const fixable = (sight.kind === 'needs' || (sight.kind === 'stuck' && sight.way === 'sign-in')) && canFixHere(login);
  const fixing = open && fixable;
  return (
    <section
      aria-labelledby={headingId}
      className="fy-lg-chat"
      data-ferret-sign-in={told ? 'told' : sight.kind}
      onFocus={() => {
        hadFocus.current = true;
      }}
      onBlur={event => {
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget))
          hadFocus.current = false;
      }}
      ref={card}
      tabIndex={-1}
    >
      {/* An open sign-in carries the login's name itself: on a phone the room goes to its steps, and a reader still hears this. */}
      <div className={fixing && !keyed ? 'sr-only' : 'fy-lg-chat__line'}>
        <div className="fy-lg-chat__words">
          <p className="fy-lg-chat__title" id={headingId} role="status">
            {words.title}
          </p>
          {words.why === undefined || (fixing && !keyed) ? null : <p className="fy-lg-chat__why">{words.why}</p>}
          {told ? <p className="fy-lg-chat__why">Told the ferret to go on.</p> : null}
        </div>
        {fixable && !open ? (
          <Button type="button" variant="primary" data-ferret-sign-in-open="" onClick={() => setOpenFor(login.id)}>
            {sight.kind === 'stuck' ? 'Sign in again' : keyed ? 'Add key' : 'Sign in'}
          </Button>
        ) : null}
        {sight.kind === 'go-on' && !told ? (
          <Button
            type="button"
            variant="primary"
            busy={busy}
            disabled={busy}
            data-ferret-go-on={sight.way}
            onClick={() => void press(sight.way)}
          >
            {sight.way === 'restart' ? 'Restart and go on' : 'Go on'}
          </Button>
        ) : null}
        {sight.kind === 'stuck' && sight.way === 'restart' ? (
          <Button
            type="button"
            variant="primary"
            busy={busy}
            disabled={busy}
            data-ferret-go-on="restart"
            onClick={() => void press('restart')}
          >
            Restart and go on
          </Button>
        ) : null}
      </div>
      {fixing ? (
        <LoginFix
          client={client}
          login={login}
          machineName={read.list.machine}
          name={name}
          onClose={() => setOpenFor(undefined)}
          onSignedIn={signedIn}
          pollMs={pollMs}
          reload={async () => await store.again()}
        />
      ) : null}
      {refusal === null ? null : (
        <p className="fy-lg-chat__why" data-ferret-sign-in-refusal="" role="alert">
          {refusal}
        </p>
      )}
    </section>
  );
}
