/**
 * EXPRESS, WALKED: which page is on screen and what each press does (`express-model.ts` holds the rules, `express-ops.ts` the machine's side,
 * `pages.tsx` the drawing). It is drawn by the setup flow in place of its first page; Advanced goes on to the setup pages as they are.
 *
 * NOTHING IS LOST BY A RELOAD: the place (never a key) is kept for this tab, and the first ferret is asked for with one request id, so a
 * reload while it is starting finds the same ferret.
 */
import { daemonHomeHref, daemonOfClient, daemonSettingsHref, useScreenHref } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { displayCallsign } from '@ferretry/core-ferrets/contract';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import {
  backFrom,
  cleanKey,
  type ExpressTool,
  haveOf,
  type KeyPrefixes,
  type Place,
  placeFor,
  readPlace,
  START,
  tasksOf,
  TOOL_NAME,
  whoseKey,
} from './express-model.ts';
import {
  type FirstAnswer,
  FirstFerretFailed,
  endFerret,
  finishSignIn,
  getTool,
  isInstalled,
  leaveSignIn,
  readPrefixes,
  sayHello,
  type SignIn,
  signedIn,
  signInLogin,
  startSignIn,
  type MadeByKey,
  takeBack,
  takeKey,
  wordsOf,
} from './express-ops.ts';
import {
  HavePage,
  KeyPage,
  type KeyState,
  type Offer,
  PlanPage,
  type PlanState,
  ReadyPage,
  StartPage,
} from './pages.tsx';
import { CHECKING, type StandingRow } from '../permissions/permissions-model.ts';
import { readStandingAfterWrites } from '../permissions/permissions-panel.tsx';
import './express.css';

/** How long "It works" stands before the next page comes by itself. */
const WORKS_MS = 1_800;
/** How long the last page waits for the permission files before it says it could not read them. */
const STANDING_WAIT_MS = 10_000;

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

/** The names of the login and key being made right now, kept for this tab only until the company answered. */
const tryingKey = (daemon: string): string => `${placeKey(daemon)}:trying`;
const MadeSchema = z.object({ login: z.string().optional(), secret: z.string().optional() });
const readTrying = (daemon: string): MadeByKey | undefined => {
  try {
    return MadeSchema.safeParse(JSON.parse(tab()?.getItem(tryingKey(daemon)) ?? 'null')).data;
  } catch {
    return undefined;
  }
};
const keepTrying = (daemon: string, names: MadeByKey | undefined): void => {
  try {
    if (names === undefined) tab()?.removeItem(tryingKey(daemon));
    else tab()?.setItem(tryingKey(daemon), JSON.stringify(names));
  } catch {
    // A tab that keeps nothing cannot tidy after a reload; the login is listed in Settings.
  }
};

export interface ExpressFlowProps {
  readonly client: PluginClient;
  /** The machine's name, for "Connected to". */
  readonly machine: string | undefined;
  readonly onAdvanced: () => void;
  /** Express is over: this ferret answered; go to this address. */
  readonly onDone: (href: string, ferret: string) => void;
}

export function ExpressFlow({ client, machine, onAdvanced, onDone }: ExpressFlowProps): ReactNode {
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
  // Read quietly and early; a paste waits for it. Without it a key is simply taken for the company that was picked.
  const prefixes = useMemo(() => readPrefixes(client).catch((): readonly KeyPrefixes[] => []), [client]);

  const have = place.at === 'start' || place.at === 'have' ? undefined : haveOf(place.have);
  if (place.at === 'start')
    return <StartPage machine={machine} onExpress={() => go({ at: 'have' })} onAdvanced={onAdvanced} />;
  if (place.at === 'have' || have === undefined)
    return <HavePage onBack={() => go(START)} onPick={picked => go(placeFor(picked))} onElse={onAdvanced} />;
  if (place.at === 'plan') return <Plan key={have.id} client={client} place={place} go={go} back={back} />;
  if (place.at === 'key')
    return (
      <Key client={client} daemon={daemon} place={place} machine={machine} prefixes={prefixes} go={go} back={back} />
    );
  return (
    <Ready
      key={place.login}
      client={client}
      daemon={daemon}
      place={place}
      go={go}
      back={back}
      onDone={(href, ferret) => {
        // It is over: opened again in this tab, the setup asks its first question again.
        keep(daemon, START);
        onDone(href, ferret);
      }}
    />
  );
}

interface At<Name extends Place['at']> {
  readonly client: PluginClient;
  readonly place: Extract<Place, { at: Name }>;
  readonly go: (next: Place) => void;
  readonly back: () => void;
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

function Plan({ client, place, go, back }: At<'plan'>): ReactNode {
  const have = haveOf(place.have);
  const tool = have?.plan?.tool ?? 'claude-code';
  const installed = useInstalled(client, tool);
  const [state, setState] = useState<PlanState>({ kind: 'asked' });
  const [problem, setProblem] = useState<string | undefined>();
  const flow = useRef('');
  /** The login this page signs in to, and whether it was made only for that. */
  const own = useRef<Awaited<ReturnType<typeof signInLogin>>>(undefined);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  /** The person goes another way: the sign-in ends, and nothing made for it stays. */
  const leave = useCallback((): void => {
    const left = own.current;
    own.current = undefined;
    if (left !== undefined) void leaveSignIn(client, { ...left, flow: flow.current === '' ? undefined : flow.current });
  }, [client]);
  /** What the sign-in says now, on the page. */
  const show = useCallback(
    (now: SignIn): void => {
      if (!live.current) {
        if (now.kind === 'open') flow.current = now.flow;
        if (now.kind !== 'signed-in') leave();
        return;
      }
      if (now.kind === 'signed-in') go({ at: 'ready', have: place.have, tool, login: now.login });
      else if (now.kind === 'failed') {
        setProblem(now.words);
        setState({ kind: 'asked' });
      } else {
        flow.current = now.flow;
        setState({ kind: 'open', url: now.url, opened: now.rejected, rejected: now.rejected });
      }
    },
    [go, leave, place.have, tool],
  );
  const failed = (cause: unknown): void => show({ kind: 'failed', words: wordsOf(cause) });
  // The same login may be signed in by another door (a terminal, another device): then this page is over too.
  useEffect(
    () =>
      client.subscribe(LoginChanged, () => {
        if (flow.current === '') return;
        signedIn(client, tool).then(
          login => login !== undefined && show({ kind: 'signed-in', login }),
          () => undefined,
        );
      }),
    [client, show, tool],
  );
  if (have === undefined) return null;
  const start = (): void => {
    setProblem(undefined);
    setState({ kind: 'getting-ready', words: installed === true ? 'Starting…' : `Installing ${TOOL_NAME[tool]}…` });
    getTool(client, tool)
      .then(async () => {
        // Left while the tool was installing: no login is made and no sign-in started.
        if (!live.current) return;
        own.current ??= await signInLogin(client, tool);
        show(await startSignIn(client, tool, own.current.login));
      })
      .catch(failed);
  };
  return (
    <PlanPage
      have={have}
      installed={installed}
      state={state}
      problem={problem}
      onBack={() => {
        leave();
        back();
      }}
      onSignIn={start}
      onOpen={() => {
        if (state.kind !== 'open') return;
        window.open(state.url, '_blank', 'noopener,noreferrer');
        setState({ ...state, opened: true });
      }}
      onCode={read => {
        const code = read().trim();
        if (state.kind !== 'open' || code === '') return;
        setProblem(undefined);
        setState({ kind: 'checking', url: state.url });
        finishSignIn(client, flow.current, code).then(show, failed);
      }}
      onKey={() => {
        leave();
        go({ at: 'key', have: have.id, tool: have.tools[0] });
      }}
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
}: At<'key'> & {
  readonly daemon: string;
  readonly machine: string | undefined;
  readonly prefixes: Promise<readonly KeyPrefixes[]>;
}): ReactNode {
  const have = haveOf(place.have);
  const installed = useInstalled(client, place.tool);
  const [state, setState] = useState<KeyState>({ kind: 'asked' });
  const [switchedFrom, setSwitchedFrom] = useState<string | undefined>();
  const live = useRef(true);
  const asking = useRef(false);
  /** What the accepted key made, and the wait before the page goes on by itself. */
  const made = useRef<MadeByKey & { readonly go: () => void }>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A reload while the last key was being asked about left a login half made: it goes away before the next one.
  const [cleaned] = useState(() => {
    const left = readTrying(daemon);
    return left === undefined ? Promise.resolve() : takeBack(client, left).then(() => keepTrying(daemon, undefined));
  });
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  const take = useCallback(
    (read: () => string, forTool?: ExpressTool): void => {
      const key = cleanKey(read());
      if (have === undefined || key === '' || asking.current) return;
      asking.current = true;
      setState({ kind: 'checking' });
      const before = made.current;
      made.current = undefined;
      const ask = async (): Promise<void> => {
        // The key says it is another company's: that company is asked, and only that one.
        const owner = whoseKey(key, await prefixes) ?? have;
        const wanted = forTool ?? place.tool;
        const tool = owner.tools.includes(wanted) ? wanted : owner.tools[0];
        if (owner.id !== have.id) setSwitchedFrom(have.name);
        if (before !== undefined || owner.id !== have.id || tool !== place.tool)
          go({ at: 'key', have: owner.id, tool });
        await cleaned;
        // The same key for another tool: what it made for the first one goes away first.
        if (before !== undefined) await takeBack(client, before);
        const answer = await takeKey(client, owner, tool, key, names => keepTrying(daemon, names));
        keepTrying(daemon, undefined);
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
        // A reload from here on goes on with this key instead of asking for it again.
        keep(daemon, next);
        made.current = { login: answer.login, secret: answer.secret, go: on };
        timer.current = setTimeout(on, WORKS_MS);
      };
      void ask();
    },
    [cleaned, client, daemon, go, have, place.tool, prefixes],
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
        if (made.current !== undefined) void takeBack(client, made.current);
        back();
      }}
      onTool={(tool, read) => {
        if (made.current === undefined) go({ ...place, tool });
        else take(read, tool);
      }}
      onKey={take}
      onHold={() => clearTimeout(timer.current)}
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
  onDone,
}: At<'ready'> & { readonly daemon: string; readonly onDone: ExpressFlowProps['onDone'] }): ReactNode {
  const have = haveOf(place.have);
  const [step, setStep] = useState<'tool' | 'answer' | 'done'>('tool');
  const [problem, setProblem] = useState<string | undefined>();
  const [answer, setAnswer] = useState<FirstAnswer | undefined>();
  const [attempt, setAttempt] = useState(0);
  /** The ferret of this try, as soon as it is there: a try that is given up ends it. */
  const trying = useRef<string>(undefined);
  const giveUp = async (): Promise<void> => {
    const left = trying.current;
    trying.current = undefined;
    forgetRequest(daemon, place.login);
    if (left !== undefined) await endFerret(client, left);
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
      await getTool(client, place.tool);
      if (!live) return;
      setStep('answer');
      const said = await sayHello(client, have, place.tool, place.login, requestIdOf(daemon, place.login), id => {
        trying.current = id;
      });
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
  }, [client, daemon, have, place.login, place.tool, attempt]);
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
        `${TOOL_NAME[place.tool]}. Give it your own name.`,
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
        // It did not work, and another choice starts clean: a second try with the same company makes no second login.
        void giveUp().then(() => (place.secret === undefined ? undefined : takeBack(client, place)));
        back();
      }}
      onRetry={() => {
        // A ferret that failed is ended and a new one is asked for; after a lost connection the same one is found again.
        if (failedFerret.current) void giveUp();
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
