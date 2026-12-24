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
import { loginNeed } from '../../contract/index.ts';
import { canFixHere, LoginFix } from '../features/login-fix.tsx';
import { refusalSentence } from '../lib/client.ts';
import {
  type ChatSignIn,
  chatSignInOf,
  type FerretFacts,
  goOnId,
  goOnMessage,
  type GoOnWay,
  goesOnWith,
  loginOfFerret,
  recoveryOf,
} from '../lib/ferret-login.ts';
import {
  readFerretFacts,
  readRestartWaits,
  readToolSaysEnded,
  restartFerret,
  startFerret,
  tellFerret,
} from '../lib/ferret-login-api.ts';
import { type Memory, memoryOf, remember } from '../lib/ferret-login-memory.ts';
import { type HomeLogins, homeLoginsOf, useHomeLogins } from '../lib/home-logins-store.ts';
import { readLogins } from '../lib/logins-api.ts';
import { loginExplanation, loginTitles, refusedKey } from '../lib/logins-view.ts';
import { settledLogins, useLookAgain } from '../lib/settled-logins.ts';
import { Button } from '../ui.ts';

type PanelClient = Pick<PluginClient, 'call' | 'subscribe'>;

/** How long a ferret that was told to go on may show nothing new before what it shows counts as its answer. */
const ANSWER_MS = 15_000;
/** How often a restart that waits is asked about: one that gave up moves nothing that would say so. */
const RESTART_LOOK_MS = 15_000;
const GAVE_UP = 'It was not restarted. Press the button to try again.';
const NOT_READ = 'This computer did not answer, so nothing was sent. Press the button to try again.';

/** What Conversation says the ferret's tool asks for, as far as this panel relies on it: that there is something, and its title. */
export const needsInputOf = (props: Readonly<Record<string, unknown>>): string | undefined => {
  const needs = props.needsInput as { readonly harnessDialog?: { readonly title?: unknown } } | undefined;
  const dialog = needs?.harnessDialog;
  return dialog === undefined ? undefined : typeof dialog.title === 'string' ? dialog.title : '';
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
  readonly restartLookMs?: number;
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

  const over = seen?.facts.over === true;
  useEffect(() => {
    // What was asked for before it was over is not done after it, also when somebody takes it up again.
    if (over) remember(client, ferret, { owed: undefined, watching: undefined });
  }, [client, ferret, over]);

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
  restartLookMs = RESTART_LOOK_MS,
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
  const drawn = useRef<ChatSignIn>({ kind: 'none' });
  const card = useRef<HTMLElement>(null);
  const hadFocus = useRef(false);
  const { state } = seen.facts;
  const latestState = useRef(state);
  latestState.current = state;

  // An old list that is being read again draws no new card, and takes none away.
  const settled = read.kind === 'ready' && (read.checking !== true || drawn.current.kind !== 'none');
  // A login that is being checked keeps what was known of it: an open box stays, with what was typed in it.
  const logins = settled ? settledLogins(store, read.list) : undefined;
  const list = logins?.list;
  const own = list === undefined ? undefined : loginOfFerret(seen.facts, list)?.id;
  const unsure = own !== undefined && logins?.unsure.has(own) === true;
  useLookAgain(store, own !== undefined && logins?.checking.has(own) === true, pollMs);
  const { owed, pressed } = memory;
  const restartDone = owed !== undefined && seen.facts.launches > owed.launches;
  const now = chatSignInOf({
    ferret: seen.facts,
    list,
    unsure: logins?.unsure,
    sawNeed: memory.sawNeed?.login,
    toolSaysEnded: seen.toolSaysEnded,
    wentOn: pressed?.moved === true,
    // Until the message is out it is one step for the person, so the card stays the same one.
    restart: owed === undefined ? undefined : memory.watching === true ? 'waits' : restartDone ? 'done' : undefined,
  });
  // A restart moves the ferret while its press is still out: the card stays where it is until the press has its answer.
  const sight = busy && drawn.current.kind !== 'none' ? drawn.current : now;
  const told = !busy && sight.kind === 'go-on' && pressed !== undefined;
  const need = now.kind === 'needs' ? now.login.id : undefined;
  const loginGood = list !== undefined && !unsure && now.kind !== 'needs';
  const waits = sight.kind === 'needs' || sight.kind === 'stuck';
  const open = waits && openFor === sight.login.id;

  useEffect(() => {
    if (!waits) setOpenFor(undefined);
  }, [waits]);
  useEffect(() => {
    drawn.current = sight;
  });
  const { since } = seen.facts;
  useEffect(() => {
    if (need === undefined) return;
    remember(client, ferret, { sawNeed: { login: need, at: since }, pressed: undefined });
    redraw();
  }, [client, ferret, need, since]);
  useEffect(() => {
    if (busy || !loginGood) return;
    const moving = state === 'working' || state === 'starting';
    if (pressed === undefined) {
      // It goes on by itself, or another device told it to: nothing is left to say here.
      if (moving && owed === undefined) remember(client, ferret, { sawNeed: undefined });
      return;
    }
    if (!pressed.moved) {
      if (moving) {
        remember(client, ferret, { pressed: { moved: true } });
        redraw();
        return;
      }
      const timer = globalThis.setTimeout(() => {
        remember(client, ferret, { pressed: { moved: true } });
        void readAgain().then(redraw);
      }, answerMs);
      return () => globalThis.clearTimeout(timer);
    }
    if (!moving && now.kind === 'none') remember(client, ferret, { sawNeed: undefined, pressed: undefined });
  }, [answerMs, busy, client, ferret, loginGood, now.kind, owed, pressed, readAgain, state]);
  useEffect(() => {
    // Nobody waits here and it stopped, or it works because somebody told it: nothing is owed any more.
    if (busy || owed === undefined || memory.watching === true || (state !== 'stopped' && state !== 'working')) return;
    remember(client, ferret, { owed: undefined });
    redraw();
  }, [busy, client, ferret, memory, owed, state]);
  // Its login was switched off or removed: what was asked for before that is not done after it.
  const calledOff =
    owed !== undefined && list !== undefined && !goesOnWith(seen.facts, loginOfFerret(seen.facts, list));
  useEffect(() => {
    if (busy || !calledOff) return;
    remember(client, ferret, { owed: undefined, watching: undefined });
    redraw();
  }, [busy, calledOff, client, ferret]);

  // Said for exactly as long as this card is drawn: Claude Code's own "sign-in ended" card stands back for it, never for nothing.
  const shown = sight.kind !== 'none' && read.kind === 'ready';
  useReportHarnessPromptCard(ferret, 'login', shown ? 'sign-in' : undefined);
  // Which login it is about, for the card of a `fy show sign-in` in the same chat.
  useReportHarnessPromptCard(ferret, 'sign-in', shown ? sight.login.id : undefined);

  /** One write at a time. What it says when it did not work stands in the card, whose button then does the rest. */
  const act = useCallback(async (write: () => Promise<string | undefined>): Promise<void> => {
    if (pressing.current) return;
    pressing.current = true;
    setBusy(true);
    setRefusal(null);
    try {
      const refused = await write();
      if (refused !== undefined) setRefusal(refused);
    } catch (error) {
      setRefusal(refusalSentence(error));
    } finally {
      pressing.current = false;
      setBusy(false);
    }
  }, []);
  const wentOn = useCallback(
    (): void =>
      remember(client, ferret, {
        pressed: { moved: latestState.current !== 'idle' && latestState.current !== 'stopped' },
        owed: undefined,
        watching: undefined,
      }),
    [client, ferret],
  );

  /**
   * THE ONE WAY a message goes after a restart, whoever starts it. The restart took its time, so the ferret and the
   * logins are read once more right before it. It is about the login and the recovery the person pressed for: when either is
   * another one by now, nothing goes by itself, and the button is there again, for the one that holds now. A ferret that is over,
   * or whose login was switched off meanwhile, is told nothing at all.
   */
  const tellOwed = useCallback(
    async (by: 'press' | 'itself'): Promise<string | undefined> => {
      const [facts, logins] = await Promise.all([readFerretFacts(client, ferret), readLogins(client)]);
      const { owed: owe, sawNeed } = memory;
      if (facts === undefined) return NOT_READ;
      if (owe === undefined) return undefined;
      const login = loginOfFerret(facts, logins);
      if (!goesOnWith(facts, login)) {
        remember(client, ferret, { owed: undefined, watching: undefined });
        return undefined;
      }
      if (loginNeed(login) !== undefined) return undefined;
      const recovery = recoveryOf(login, sawNeed?.at ?? facts.since);
      const same = login.id === owe.login && recovery === owe.recovery;
      const sendId = same ? owe.sendId : `${await goOnId(ferret, login, recovery)}-restarted`;
      if (!same) {
        remember(client, ferret, { owed: { ...owe, sendId, login: login.id, recovery } });
        if (by === 'itself') return undefined;
      }
      await tellFerret(client, ferret, goOnMessage(login), sendId);
      wentOn();
      return undefined;
    },
    [client, ferret, memory, wentOn],
  );
  // The restart the person asked for here is done: the message that belongs to it goes, once.
  const due =
    restartDone && memory.watching === true && loginGood && !busy && (state === 'idle' || state === 'working');
  useEffect(() => {
    if (!due) return;
    // Whatever becomes of it, it is tried by itself only this once; the button is there for more.
    remember(client, ferret, { watching: undefined });
    void act(async () => await tellOwed('itself'));
  }, [act, client, due, ferret, tellOwed]);
  // A restart that gave up changes nothing of the ferret, so the daemon's own queue is asked now and then.
  const restarting = now.kind === 'restarting';
  useEffect(() => {
    if (!restarting) return;
    const timer = globalThis.setInterval(() => {
      void (async () => {
        if ((await readRestartWaits(client, ferret)) !== false) return;
        const facts = await readFerretFacts(client, ferret);
        const { owed: still } = memory;
        if (facts !== undefined && still !== undefined && facts.launches <= still.launches) {
          remember(client, ferret, { owed: undefined, watching: undefined, gaveUp: (memory.gaveUp ?? 0) + 1 });
          setRefusal(GAVE_UP);
        }
        await readAgain();
        redraw();
      })();
    }, restartLookMs);
    return () => globalThis.clearInterval(timer);
  }, [client, ferret, memory, readAgain, restartLookMs, restarting]);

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

  const press = (way: GoOnWay): Promise<void> =>
    act(async () => {
      if (way === 'message' && restartDone) return await tellOwed('press');
      const message = goOnMessage(login);
      // A ferret that says it ended, or has stopped, stands since that; any other since the login was last seen waiting.
      const waited = memory.sawNeed?.login === login.id ? memory.sawNeed.at : since;
      const at = seen.toolSaysEnded || state === 'stopped' ? since : waited;
      remember(client, ferret, { sawNeed: { login: login.id, at } });
      const recovery = recoveryOf(login, at);
      const id = await goOnId(ferret, login, recovery, sight.kind === 'stuck' ? seen.facts.launches : undefined);
      if (way === 'resume') await startFerret(client, ferret, message, id);
      else if (way === 'message') await tellFerret(client, ferret, message, id);
      else {
        const owe = { sendId: `${id}-restarted`, login: login.id, recovery };
        // Written down first: with no answer, or after a reload, it is known that a message is owed once it was launched again.
        remember(client, ferret, { owed: { ...owe, launches: seen.facts.launches } });
        const answer = await restartFerret(client, ferret, `${id}-restart${String(memory.gaveUp ?? '')}`);
        if (answer.kind === 'refused') {
          remember(client, ferret, { owed: undefined });
          return answer.sentence;
        }
        if (answer.kind === 'waits') {
          remember(client, ferret, { watching: true });
          return undefined;
        }
        remember(client, ferret, { owed: { ...owe, launches: -1 } });
        return await tellOwed('itself');
      }
      wentOn();
      return undefined;
    });

  const signedIn = (): void => {
    remember(client, ferret, { sawNeed: { login: login.id, at: since }, pressed: undefined });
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
            ...(sight.kind === 'restarting'
              ? { why: 'This ferret restarts as soon as it can. Then it goes on.' }
              : !told && sight.way === 'restart'
                ? { why: 'This ferret restarts, with its conversation.' }
                : {}),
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
      <div className="fy-lg-chat__line">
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
