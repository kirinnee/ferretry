/**
 * EXPRESS, WALKED: which page is on screen and what each press does (`express-model.ts` holds the rules, `express-ops.ts` the machine's side,
 * `pages.tsx` the drawing). It is drawn by the setup flow in place of its first page; Advanced goes on to the setup pages as they are.
 *
 * NOTHING IS LOST BY A RELOAD: the place (never a key) is kept for this tab, and the first ferret is asked for with one request id, so a
 * reload while it is starting finds the same ferret.
 */
import { daemonHomeHref, daemonOfClient, daemonSettingsHref, useScreenHref } from '@ferretry/app';
import { useChangeAuthority } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  backFrom,
  cleanKey,
  type ExpressTool,
  haveOf,
  type KeyAnswer,
  type KeyPrefixes,
  type Place,
  placeFor,
  readPlace,
  START,
  tasksOf,
  toolName,
  whoseKey,
} from './express-model.ts';
import {
  type FirstAnswer,
  type Made,
  FirstFerretFailed,
  finishSignIn,
  getTool,
  hasWorkingLogin,
  isInstalled,
  readPrefixes,
  sayHello,
  type SignIn,
  signedIn,
  signInLogin,
  startSignIn,
  takeKey,
  type Run,
  runFor,
  wordsOf,
} from './express-ops.ts';
import { keepTry, leaveTry, noteTry, startTry, tidyUp } from './express-tidy.ts';
import {
  HavePage,
  KeyPage,
  LeftBehind,
  type KeyState,
  type Offer,
  PlanPage,
  type PlanState,
  ReadyPage,
  StartPage,
  WalkedBefore,
} from './pages.tsx';
import { CHECKING, type StandingRow } from '../permissions/permissions-model.ts';
import { readStandingAfterWrites } from '../permissions/permissions-panel.tsx';
import './express.css';

/** How long the last page waits for the permission files before it says it could not read them. */
const STANDING_WAIT_MS = 10_000;
/** The longest each step may hold the page when the machine goes silent: then it says so, and Back and Try again are there. */
const KEY_MS = 90_000;
const TOOL_MS = 600_000;
const HELLO_MS = 240_000;
const STILL_RUNS = 'The first ferret could not be stopped yet, so no second one is started. Try again.';

const placeKey = (daemon: string): string => `fy:onboarding:express:${daemon}`;
const tab = (): Storage | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
};
const keptPlace = (daemon: string): Place => {
  try {
    return readPlace(tab()?.getItem(placeKey(daemon)) ?? null);
  } catch {
    return START;
  }
};
const keep = (daemon: string, place: Place): void => {
  try {
    tab()?.setItem(placeKey(daemon), JSON.stringify(place));
  } catch {
    // A tab that keeps nothing starts at the first question after a reload.
  }
};

export interface ExpressFlowProps {
  readonly client: PluginClient;
  /** The machine's name, for "Connected to". */
  readonly machine: string | undefined;
  readonly onAdvanced: () => void;
  /** "Skip for now" on the first question: nothing is answered and the setup is left. */
  readonly onSkip: () => void;
  /** Express is over: this ferret answered; go to this address. */
  readonly onDone: (href: string, ferret: string) => void;
  /** The steps walked in the /start stepper, held by the setup since it opened: the bar counts them in front of Express's three. */
  readonly walked?: readonly string[];
}

export function ExpressFlow({ walked = NONE_WALKED, ...props }: ExpressFlowProps): ReactNode {
  const [left, setLeft] = useState<string>();
  return (
    <WalkedBefore.Provider value={walked}>
      <LeftBehind.Provider value={left}>
        <Pages {...props} stays={setLeft} />
      </LeftBehind.Provider>
    </WalkedBefore.Provider>
  );
}

const NONE_WALKED: readonly string[] = [];

function Pages({
  client,
  machine,
  onAdvanced,
  onSkip,
  onDone,
  stays,
}: ExpressFlowProps & { readonly stays: (login: string) => void }): ReactNode {
  const daemon = daemonOfClient(client) ?? '';
  const [place, setPlace] = useState<Place>(() => keptPlace(daemon));
  const go = useCallback(
    (next: Place): void => {
      keep(daemon, next);
      setPlace(next);
    },
    [daemon],
  );
  const back = useCallback((): void => {
    const to = backFrom(place);
    if (to !== undefined) go(to);
  }, [go, place]);
  // One clean-up at a time; the first one is for what a reload left behind.
  const tidying = useRef<Promise<unknown>>(Promise.resolve());
  const tidy = useCallback<Tidy>(
    left => {
      const before = left === undefined ? undefined : left.run.settled.then(() => leaveTry(left.id));
      const now = tidying.current.then(() => before).then(() => tidyUp(client, daemon, stays));
      tidying.current = now;
      return now;
    },
    [client, daemon, stays],
  );
  useEffect(() => void tidy(), [tidy]);
  // Read quietly and early; a paste waits for it. Without it a key is simply taken for the company that was picked.
  const prefixes = useMemo(() => readPrefixes(client).catch((): readonly KeyPrefixes[] => []), [client]);

  const have = place.at === 'start' || place.at === 'have' ? undefined : haveOf(place.have);
  if (place.at === 'start')
    return <StartPage machine={machine} onExpress={() => go({ at: 'have' })} onAdvanced={onAdvanced} onSkip={onSkip} />;
  if (place.at === 'have' || have === undefined)
    return <HavePage onBack={() => go(START)} onPick={picked => go(placeFor(picked))} onElse={onAdvanced} />;
  if (place.at === 'plan')
    return <Plan key={have.id} client={client} daemon={daemon} place={place} go={go} back={back} tidy={tidy} />;
  if (place.at === 'key')
    return (
      <Key
        client={client}
        daemon={daemon}
        place={place}
        machine={machine}
        prefixes={prefixes}
        go={go}
        back={back}
        tidy={tidy}
      />
    );
  return (
    <Ready
      key={place.login}
      client={client}
      daemon={daemon}
      place={place}
      go={go}
      back={back}
      tidy={tidy}
      onDone={(href, ferret) => {
        // It is over: opened again in this tab, the setup asks its first question again.
        keep(daemon, START);
        onDone(href, ferret);
      }}
    />
  );
}

/**
 * Takes away what every left try made (`express-tidy.ts`). A try whose work may still be going is handed over with it: it is taken away once
 * that work has ended, so nothing it does late is missed, and whatever is tried next waits for that. Never fails; what could not go now goes
 * the next time. Answers whether a ferret that was given up may still run.
 *
 * A run never calls this by itself once it may have been handed over: it would wait for its own end. It waits for a clean-up asked before it.
 */
type Tidy = (left?: { readonly id: string; readonly run: Run<unknown> }) => Promise<boolean>;

interface At<Name extends Place['at']> {
  readonly client: PluginClient;
  readonly daemon: string;
  readonly place: Extract<Place, { at: Name }>;
  readonly go: (next: Place) => void;
  readonly back: () => void;
  readonly tidy: Tidy;
}

/** Whether the tool is here, read once and quietly; `undefined` while nobody knows. */
function useInstalled(client: PluginClient, tool: ExpressTool): boolean | undefined {
  const [known, setKnown] = useState<{ readonly tool: ExpressTool; readonly here: boolean | undefined } | undefined>();
  useEffect(() => {
    let live = true;
    isInstalled(client, tool).then(
      here => live && setKnown({ tool, here }),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, tool]);
  return known?.tool === tool ? known.here : undefined;
}

function Plan({ client, daemon, place, go, back, tidy }: At<'plan'>): ReactNode {
  const have = haveOf(place.have);
  const tool = have?.plan?.tool ?? 'claude-code';
  const installed = useInstalled(client, tool);
  /** What this device may change here: the sign-in is prepared by itself only where no passkey is asked. */
  const authority = useChangeAuthority(client);
  const [state, setState] = useState<PlanState>({ kind: 'asked' });
  const [problem, setProblem] = useState<string | undefined>();
  const flow = useRef('');
  /** The login this page signs in to, once it is known. */
  const login = useRef('');
  /** This try and its work; nothing once it is over. It stays through "Signed in" until Next: Back from there takes the try away. */
  const attempt = useRef<{ readonly id: string; readonly run: Run<SignIn> }>(undefined);
  /** The try is over without a sign-in that goes on: it ends on the machine, and a login made only for it goes away. */
  const leave = useCallback((): void => {
    const left = attempt.current;
    attempt.current = undefined;
    login.current = '';
    flow.current = '';
    left?.run.stop();
    void tidy(left);
  }, [tidy]);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    // Whichever way the person goes on, a sign-in that is not finished ends here.
    return () => {
      live.current = false;
      if (attempt.current !== undefined) leave();
    };
  }, [leave]);
  /** What the sign-in says now, on the page. */
  const show = useCallback(
    (now: SignIn): void => {
      if (!live.current || attempt.current === undefined) return;
      if (now.kind === 'signed-in') {
        // Taken: both lines are ticked and Next is lit. Nothing is kept until Next, and nothing jumps.
        setProblem(undefined);
        setState({ kind: 'accepted' });
      } else if (now.kind === 'failed') {
        leave();
        setProblem(now.words);
        setState({ kind: 'asked' });
      } else {
        flow.current = now.flow;
        setState({
          kind: 'open',
          url: now.url,
          opened: now.rejected,
          rejected: now.rejected,
          expiresAt: now.expiresAt,
        });
      }
    },
    [leave],
  );
  const failed = (cause: unknown): void => show({ kind: 'failed', words: wordsOf(cause) });
  // The same login may be signed in by another door (a terminal, another device): then this page is signed in too.
  useEffect(
    () =>
      client.subscribe(LoginChanged, () => {
        const mine = login.current;
        if (mine === '') return;
        signedIn(client, mine).then(
          here => here && live.current && login.current === mine && show({ kind: 'signed-in', login: mine }),
          () => undefined,
        );
      }),
    [client, show],
  );
  const start = (): void => {
    setProblem(undefined);
    const installing = installed !== true;
    setState({
      kind: 'getting-ready',
      words: installing ? `Installing ${toolName(tool)}…` : 'Starting…',
      installing,
    });
    const id = crypto.randomUUID();
    const cleared = tidy();
    startTry(daemon, { id });
    const run = runFor(client, TOOL_MS, async line => {
      await cleared;
      await getTool(line, tool);
      const name = await signInLogin(line, tool, names => noteTry(daemon, { id, ...names }));
      login.current = name;
      return startSignIn(line, tool, name, started => noteTry(daemon, { id, flow: started }));
    });
    attempt.current = { id, run };
    // Only this try's own end is shown: one that was left says nothing any more.
    const mine = (now: SignIn): void => {
      if (attempt.current?.id === id) show(now);
    };
    run.answer.then(mine, (cause: unknown) => mine({ kind: 'failed', words: wordsOf(cause) }));
  };
  // PREPARED when the page opens: once for a visit, only where no passkey is asked and the tool is here, and not at all where a login
  // of this tool already works. A press (Install, Sign in) is the other way in, and a failed start waits for one.
  const prepared = useRef(false);
  const begin = useRef(start);
  begin.current = start;
  useEffect(() => {
    if (prepared.current || installed !== true || authority === null) return;
    prepared.current = true;
    if (authority.kind !== 'open') return;
    void hasWorkingLogin(client, tool).then(
      works => {
        if (!works && live.current) begin.current();
      },
      () => undefined,
    );
  }, [authority, client, installed, tool]);
  /** A new link over the one that ran out (or after Start over): the old sign-in ends, and only the new link is given back. */
  const renew = async (): Promise<string | undefined> => {
    if (attempt.current === undefined || login.current === '') return undefined;
    const mine = attempt.current.id;
    try {
      const next = await startSignIn(
        client,
        tool,
        login.current,
        started => noteTry(daemon, { id: mine, flow: started }),
        true,
      );
      if (attempt.current?.id !== mine) return undefined;
      show(next);
      return next.kind === 'open' ? next.url : undefined;
    } catch (cause) {
      failed(cause);
      return undefined;
    }
  };
  if (have === undefined) return null;
  return (
    <PlanPage
      have={have}
      installed={installed}
      state={state}
      problem={problem}
      onBack={() => {
        // Back from a sign-in that was taken: nothing of it stays behind.
        if (attempt.current !== undefined) leave();
        back();
      }}
      onSignIn={start}
      onOpened={() => setState(now => (now.kind === 'open' ? { ...now, opened: true } : now))}
      renew={renew}
      onCode={async code => {
        if (state.kind !== 'open' || code === '') return;
        setProblem(undefined);
        setState({ kind: 'checking', url: state.url, expiresAt: state.expiresAt });
        try {
          show(await finishSignIn(client, flow.current, code));
        } catch (cause) {
          failed(cause);
        }
      }}
      onNext={() => {
        // Goes on, sending nothing: the sign-in was taken once.
        const mine = attempt.current;
        if (mine === undefined || state.kind !== 'accepted') return;
        keepTry(daemon, mine.id);
        attempt.current = undefined;
        go({ at: 'ready', have: place.have, tool, login: login.current });
      }}
      onKey={() => go({ at: 'key', have: have.id, tool: have.tools[0] })}
    />
  );
}

function Key({
  client,
  daemon,
  place,
  machine,
  prefixes,
  go,
  back,
  tidy,
}: At<'key'> & {
  readonly machine: string | undefined;
  readonly prefixes: Promise<readonly KeyPrefixes[]>;
}): ReactNode {
  const have = haveOf(place.have);
  const installed = useInstalled(client, place.tool);
  const [state, setState] = useState<KeyState>({ kind: 'asked' });
  const [switchedFrom, setSwitchedFrom] = useState<string | undefined>();
  const live = useRef(true);
  const asking = useRef(false);
  /** The try whose key was accepted, and how the page goes on. */
  const made = useRef<{ readonly login: string; readonly secret: string; readonly go: () => void }>(undefined);
  /** The key that worked is not wanted any more: what it made goes away. */
  const leave = useCallback((): void => {
    const left = made.current;
    made.current = undefined;
    if (left !== undefined) noteTry(daemon, { id: left.login, login: left.login, secret: left.secret });
  }, [daemon]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const take = useCallback(
    (read: () => string, forTool?: ExpressTool): void => {
      const key = cleanKey(read());
      if (have === undefined || key === '' || asking.current) return;
      asking.current = true;
      setState({ kind: 'checking' });
      const again = made.current !== undefined;
      // The same key for another tool: what it made for the first one goes away first.
      leave();
      const ask = async (): Promise<void> => {
        // The key says it is another company's: that company is asked, and only that one.
        const owner = whoseKey(key, await prefixes) ?? have;
        const wanted = forTool ?? place.tool;
        const tool = owner.tools.includes(wanted) ? wanted : owner.tools[0];
        if (owner.id !== have.id) setSwitchedFrom(have.name);
        if (again || owner.id !== have.id || tool !== place.tool) go({ at: 'key', have: owner.id, tool });
        const id = crypto.randomUUID();
        const cleared = tidy();
        const run = runFor(client, KEY_MS, async line => {
          await cleared;
          return takeKey(line, owner, tool, key, names => startTry(daemon, { id, ...names }));
        });
        const answer = await run.answer.catch(
          (cause: unknown): KeyAnswer => ({ kind: 'failed', words: wordsOf(cause) }),
        );
        if (live.current && (answer.kind === 'works' || answer.kind === 'unchecked')) keepTry(daemon, id);
        else void tidy({ id, run });
        asking.current = false;
        if (!live.current) return;
        if (answer.kind !== 'works' && answer.kind !== 'unchecked') {
          setState(answer);
          return;
        }
        const next: Place = { at: 'ready', have: owner.id, tool, login: answer.login, secret: answer.secret };
        const on = (): void => {
          if (live.current) go(next);
        };
        if (answer.kind === 'unchecked') {
          on();
          return;
        }
        setState({ kind: 'works', left: answer.left });
        // A reload from here on goes on with this key instead of asking for it again. Nothing jumps: Next, once lit, only goes on.
        keep(daemon, next);
        made.current = { login: answer.login, secret: answer.secret, go: on };
      };
      void ask();
    },
    [client, daemon, go, have, leave, place.tool, prefixes, tidy],
  );
  if (have === undefined) return null;
  return (
    <KeyPage
      have={have}
      tool={place.tool}
      installed={installed}
      state={state}
      machine={machine}
      switchedFrom={switchedFrom}
      onBack={() => {
        // Back from a key that works: nothing of it stays behind, so pasting it again makes no second login.
        leave();
        back();
        void tidy();
      }}
      onTool={(tool, read) => {
        if (made.current === undefined) go({ ...place, tool });
        else take(read, tool);
      }}
      onKey={take}
      onContinue={() => made.current?.go()}
    />
  );
}

const helloKey = (daemon: string, login: string): string => `${placeKey(daemon)}:hello:${login}`;
/** The kept request belongs to a ferret that failed: the next try asks for a new one. */
const forgetRequest = (daemon: string, login: string): void => {
  try {
    tab()?.removeItem(helloKey(daemon, login));
  } catch {
    // Nothing is kept in this tab, so nothing has to be forgotten.
  }
};
/** One request id per login, kept for this tab: a reload while the ferret starts asks for the same one. */
function requestIdOf(daemon: string, login: string): string {
  const key = helloKey(daemon, login);
  try {
    const kept = tab()?.getItem(key);
    if (typeof kept === 'string' && kept !== '') return kept;
    const made = crypto.randomUUID();
    tab()?.setItem(key, made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

function Ready({
  client,
  daemon,
  place,
  go,
  back,
  tidy,
  onDone,
}: At<'ready'> & { readonly onDone: ExpressFlowProps['onDone'] }): ReactNode {
  const have = haveOf(place.have);
  const [step, setStep] = useState<'tool' | 'answer' | 'done'>('tool');
  const [problem, setProblem] = useState<string | undefined>();
  const [answer, setAnswer] = useState<FirstAnswer | undefined>();
  const [attempt, setAttempt] = useState(0);
  /** What this try started, and its work: a try that is given up ends exactly that ferret. */
  const trying = useRef<{ readonly made: Made; readonly run: Run<unknown> }>(undefined);
  /** The try is over, with `more` that it stood on. Its ferret ends, and the next one is a new one. */
  const giveUp = (more: Made = {}): void => {
    const left = trying.current;
    trying.current = undefined;
    forgetRequest(daemon, place.login);
    const id = crypto.randomUUID();
    startTry(daemon, { id, ...left?.made, ...more });
    left?.run.stop();
    if (left === undefined) leaveTry(id);
    void tidy(left === undefined ? undefined : { id, run: left.run });
  };
  const failedFerret = useRef(false);
  const screenHref = useScreenHref();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is how Try again runs it once more.
  useEffect(() => {
    if (have === undefined) return;
    let live = true;
    const run = async (): Promise<void> => {
      setProblem(undefined);
      setStep('tool');
      // The ferret of the last try ends first: two never run beside each other.
      if (await runFor(client, KEY_MS, () => tidy()).answer) throw new Error(STILL_RUNS);
      if (!live) return;
      await runFor(client, TOOL_MS, line => getTool(line, place.tool)).answer;
      if (!live) return;
      setStep('answer');
      let made: Made = {};
      const hello = runFor(client, HELLO_MS, line =>
        sayHello(line, have, place.tool, place.login, requestIdOf(daemon, place.login), more => {
          made = { ...made, ...more };
          trying.current = { made, run: hello };
        }),
      );
      const said = await hello.answer;
      if (!live) return;
      setAnswer(said);
      setStep('done');
    };
    run().catch((cause: unknown) => {
      failedFerret.current = cause instanceof FirstFerretFailed;
      if (live) setProblem(wordsOf(cause));
    });
    return () => {
      live = false;
    };
  }, [client, daemon, have, place.login, place.tool, tidy, attempt]);
  const done = useRef(onDone);
  done.current = onDone;
  const ferret = answer?.ferret;
  const runtime = answer?.runtime;
  // The question nobody was asked: the row says what the machine's own files say now, never a guess.
  const [standing, setStanding] = useState<StandingRow>(CHECKING);
  useEffect(() => {
    if (ferret === undefined) return;
    let live = true;
    void readStandingAfterWrites(client, STANDING_WAIT_MS, [place.tool]).then(row => live && setStanding(row));
    return () => {
      live = false;
    };
  }, [client, ferret, place.tool]);
  const offers = useMemo<readonly Offer[]>(() => {
    if (ferret === undefined) return [];
    const at = (id: string, title: string, line: string, href: string | undefined): readonly Offer[] =>
      href === undefined ? [] : [{ id, title, line, onPress: () => done.current(href, ferret) }];
    return [
      ...at(
        'name',
        `Saved as ${runtime ?? 'a runtime'}`,
        `${toolName(place.tool)}. Give it your own name.`,
        daemonSettingsHref(daemon, 'runtimes'),
      ),
      ...at(
        'permissions',
        'How much may ferrets do alone?',
        standing.words,
        daemonSettingsHref(daemon, 'runtimes', 'agents'),
      ),
      ...at(
        'import',
        'Bring your setup over',
        'Instructions, skills and settings you already use',
        daemonSettingsHref(daemon, 'runtimes', 'import'),
      ),
    ];
  }, [daemon, ferret, place.tool, runtime, standing.words]);
  if (have === undefined) return null;
  return (
    <ReadyPage
      have={have}
      tasks={tasksOf(have, place.tool, step, problem !== undefined)}
      problem={problem}
      answer={answer?.words}
      ferret={answer?.name === undefined ? undefined : displayCallsign(answer.name)}
      offers={offers}
      onBack={() => {
        // Nothing of a try that did not work stays, so another one with the same company makes no second login.
        giveUp(place.secret === undefined ? {} : { login: place.login, secret: place.secret });
        back();
      }}
      onRetry={() => {
        // A ferret that failed is ended and a new one is asked for; after a lost connection the same one is found again.
        setProblem(undefined);
        if (failedFerret.current) giveUp();
        failedFerret.current = false;
        setAttempt(count => count + 1);
      }}
      onStart={() => {
        if (answer === undefined) return;
        onDone(
          screenHref(daemon, 'conversation', 'chat', { ferretId: answer.ferret }) ??
            `${daemonHomeHref(daemon)}/ferrets/${encodeURIComponent(answer.ferret)}/chat`,
          answer.ferret,
        );
      }}
      onMore={() => go({ at: 'have' })}
    />
  );
}
