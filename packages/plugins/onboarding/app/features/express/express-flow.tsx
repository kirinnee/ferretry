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
  finishSignIn,
  getTool,
  isInstalled,
  readPrefixes,
  sayHello,
  type SignIn,
  signedIn,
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
  const [prefixes, setPrefixes] = useState<readonly KeyPrefixes[]>([]);
  useEffect(() => {
    // Read quietly and early: without it a paste is simply taken for the company that was picked.
    readPrefixes(client).then(setPrefixes, () => undefined);
  }, [client]);

  const have = place.at === 'start' || place.at === 'have' ? undefined : haveOf(place.have);
  if (place.at === 'start')
    return <StartPage machine={machine} onExpress={() => go({ at: 'have' })} onAdvanced={onAdvanced} />;
  if (place.at === 'have' || have === undefined)
    return <HavePage onBack={() => go(START)} onPick={picked => go(placeFor(picked))} onElse={onAdvanced} />;
  if (place.at === 'plan') return <Plan key={have.id} client={client} place={place} go={go} back={back} />;
  if (place.at === 'key')
    return <Key client={client} place={place} machine={machine} prefixes={prefixes} go={go} back={back} />;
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
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  /** What the sign-in says now, on the page. */
  const show = useCallback(
    (now: SignIn): void => {
      if (!live.current) return;
      if (now.kind === 'signed-in') go({ at: 'ready', have: place.have, tool, login: now.login });
      else if (now.kind === 'failed') {
        setProblem(now.words);
        setState({ kind: 'asked' });
      } else {
        flow.current = now.flow;
        setState({ kind: 'open', url: now.url, opened: now.rejected, rejected: now.rejected });
      }
    },
    [go, place.have, tool],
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
      .then(() => startSignIn(client, tool))
      .then(show, failed);
  };
  return (
    <PlanPage
      have={have}
      installed={installed}
      state={state}
      problem={problem}
      onBack={back}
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
      onKey={() => go({ at: 'key', have: have.id, tool: have.tools[0] })}
    />
  );
}

function Key({
  client,
  place,
  machine,
  prefixes,
  go,
  back,
}: At<'key'> & { readonly machine: string | undefined; readonly prefixes: readonly KeyPrefixes[] }): ReactNode {
  const have = haveOf(place.have);
  const installed = useInstalled(client, place.tool);
  const [state, setState] = useState<KeyState>({ kind: 'asked' });
  const [switchedFrom, setSwitchedFrom] = useState<string | undefined>();
  const live = useRef(true);
  const asking = useRef(false);
  /** What the accepted key made, and the wait before the page goes on by itself. */
  const made = useRef<MadeByKey & { readonly go: () => void }>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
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
      // The key says it is another company's: that company is asked, and only that one.
      const owner = whoseKey(key, prefixes) ?? have;
      const wanted = forTool ?? place.tool;
      const tool = owner.tools.includes(wanted) ? wanted : owner.tools[0];
      if (owner.id !== have.id) setSwitchedFrom(have.name);
      if (owner.id !== have.id || tool !== place.tool) go({ at: 'key', have: owner.id, tool });
      setState({ kind: 'checking' });
      const before = made.current;
      made.current = undefined;
      // The same key for another tool: what it made for the first one goes away first.
      const cleared = before === undefined ? Promise.resolve() : takeBack(client, before);
      void cleared
        .then(() => takeKey(client, owner, tool, key))
        .then(answer => {
          asking.current = false;
          if (!live.current) return;
          if (answer.kind !== 'works') {
            setState(answer);
            return;
          }
          setState({ kind: 'works', left: answer.left });
          const on = (): void => {
            if (live.current) go({ at: 'ready', have: owner.id, tool, login: answer.login, secret: answer.secret });
          };
          made.current = { login: answer.login, secret: answer.secret, go: on };
          timer.current = setTimeout(on, WORKS_MS);
        });
    },
    [client, go, have, place.tool, prefixes],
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
      const said = await sayHello(client, have, place.tool, place.login, requestIdOf(daemon, place.login));
      if (!live) return;
      setAnswer(said);
      setStep('done');
    };
    run().catch((cause: unknown) => {
      if (cause instanceof FirstFerretFailed) forgetRequest(daemon, place.login);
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
        if (place.secret !== undefined) void takeBack(client, place);
        back();
      }}
      onRetry={() => setAttempt(count => count + 1)}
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
