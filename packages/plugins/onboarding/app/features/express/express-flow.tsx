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
  HAVES,
  haveAt,
  madeFor,
  haveOf,
  type KeyAnswer,
  type KeyPrefixes,
  type Place,
  placeFor,
  readPlace,
  refusedWords,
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
  takeProfile,
  type Run,
  runFor,
  wordsOf,
} from './express-ops.ts';
import { FOUND_TOOL, type FoundSetup, findSetup, takeSetup } from '../found-setup/found-setup.ts';
import { type CloudGiven, CloudPage } from './cloud-page.tsx';
import { ConnectGithubPage } from './github-panel.tsx';
import {
  type CutOff,
  holdCutOff,
  keepTry,
  leaveTry,
  noteLeft,
  noteTry,
  savedBy,
  startTry,
  tidyUp,
} from './express-tidy.ts';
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
  ToolsNote,
  WalkedBefore,
} from './pages.tsx';
import {
  didNotInstall,
  footNote,
  installRows,
  installLine,
  nixStepNeeded,
  planOf,
  stillInstalling,
  tmuxOf,
  workingIds,
} from './express-tools.ts';
import { defaultWay, needsPassword } from '../host-tools/tools-model.ts';
import { AskPage, LinePage, LookingPage } from './tools-pages.tsx';
import { type ExpressTools, useExpressTools } from './use-express-tools.ts';
import { CHECKING, type StandingRow } from '../permissions/permissions-model.ts';
import { readStandingAfterWrites } from '../permissions/permissions-panel.tsx';
import './express.css';

/** How long the last page waits for the permission files before it says it could not read them. */
const STANDING_WAIT_MS = 10_000;
/** How long the page waits before it looks again for the login of a sign-in a reload cut off, while the machine does not answer. */
const LOOK_AGAIN_MS = 3_000;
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
/** What the person did about the programs, kept for this tab: a reload in the middle must know whether a press went out. */
type Chosen = 'pressed' | 'declined';
const toolsKey = (daemon: string): string => `${placeKey(daemon)}:tools`;
const chosenOf = (daemon: string): Chosen | undefined => {
  try {
    const kept = tab()?.getItem(toolsKey(daemon));
    return kept === 'pressed' || kept === 'declined' ? kept : undefined;
  } catch {
    return undefined;
  }
};
const choose = (daemon: string, chosen: Chosen | undefined): void => {
  try {
    if (chosen === undefined) tab()?.removeItem(toolsKey(daemon));
    else tab()?.setItem(toolsKey(daemon), chosen);
  } catch {
    // A tab that keeps nothing asks again after a reload.
  }
};
/** After the press the page waits this long for sudo to say yes (a tool installs) or no (refused), then goes on: a later no is shown on the last page. */
const ASK_WAIT_MS = 10_000;
/** The first question waits this long for the machine's first read when somebody presses Express before it came. */
const LOOK_MS = 3_000;
const HAVE_PLACE: Place = { at: 'have' };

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
  /** The Advanced way; with an agent, that agent is already picked on its first page. */
  readonly onAdvanced: (agent?: string) => void;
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
  /** The sign-in a reload cut off on the page this tab opened with, until somebody knows whether its login is there. */
  const cutOff = useRef<(CutOff & { readonly have: string; readonly tool: ExpressTool }) | undefined>(undefined);
  /** The page went on from such a sign-in: nothing that waited for the look goes on beside it. */
  const wentOn = useRef(false);
  const go = useCallback(
    (next: Place): void => {
      const cut = cutOff.current;
      cutOff.current = undefined;
      wentOn.current = false;
      if (cut !== undefined) {
        // The person walks away before anybody could look: it is taken away like any try that is left.
        noteLeft(daemon, cut.id);
        leaveTry(cut.id);
      }
      keep(daemon, next);
      setPlace(next);
    },
    [daemon],
  );
  /** Looks for the login of the cut-off sign-in: there, the page goes on where Next would have led. Throws where nobody could look. */
  const resume = useCallback(async (): Promise<void> => {
    const cut = cutOff.current;
    if (cut === undefined) return;
    const login = await savedBy(client, cut);
    if (cutOff.current !== cut) return;
    cutOff.current = undefined;
    if (login === undefined) {
      leaveTry(cut.id);
      return;
    }
    keepTry(daemon, cut.id);
    go({ at: 'ready', have: cut.have, tool: cut.tool, login });
    wentOn.current = true;
  }, [client, daemon, go]);
  const [missed, setMissed] = useState(0);
  const back = useCallback((): void => {
    const to = backFrom(place);
    if (to !== undefined) go(to);
  }, [go, place]);
  // One clean-up at a time; the first one is for what a reload left behind.
  const tidying = useRef<Promise<unknown>>(Promise.resolve());
  const tidy = useCallback<Tidy>(
    left => {
      if (left !== undefined) noteLeft(daemon, left.id);
      const before = left === undefined ? undefined : left.run.settled.then(() => leaveTry(left.id));
      const now = tidying.current
        .then(() => before)
        .then(resume)
        .catch(() => setMissed(count => count + 1))
        .then(() => tidyUp(client, daemon, stays));
      tidying.current = now;
      return now;
    },
    [client, daemon, resume, stays],
  );
  /** Where a reload found this tab. */
  const opened = useRef(place);
  useEffect(() => {
    const at = opened.current;
    opened.current = START;
    const tool = at.at === 'plan' ? haveOf(at.have)?.plan?.tool : undefined;
    const cut = tool === undefined ? undefined : holdCutOff(daemon, tool);
    if (cut !== undefined && tool !== undefined && at.at === 'plan') cutOff.current = { ...cut, have: at.have, tool };
    void tidy();
  }, [daemon, tidy]);
  // A page is loaded anew exactly when the line is bad: it looks again until it knows, or the person goes elsewhere.
  useEffect(() => {
    if (missed === 0) return;
    const again = setTimeout(() => void (cutOff.current === undefined ? undefined : tidy()), LOOK_AGAIN_MS);
    return () => clearTimeout(again);
  }, [missed, tidy]);
  // Read quietly and early; a paste waits for it. Without it a key is simply taken for the company that was picked.
  const prefixes = useMemo(() => readPrefixes(client).catch((): readonly KeyPrefixes[] => []), [client]);

  // The programs: read once at the start (the read carries a running job, so a reload finds it again), read again while one runs.
  const tools = useExpressTools(client);
  const [refused, setRefused] = useState<string | undefined>();
  /** Express was pressed before the first read came back: the card says so and waits (at most LOOK_MS) so nothing is installed that it did not name. */
  const [looking, setLooking] = useState(false);
  const pressing = useRef(false);
  const { settled } = tools;
  useEffect(() => {
    if (!looking) return;
    if (settled) {
      // The card names what it would install now: the person decides with that line in front of them.
      setLooking(false);
      if (planOf(tools.view) === undefined) go({ at: 'have' });
      return;
    }
    const wait = setTimeout(() => {
      setLooking(false);
      go({ at: 'have' });
    }, LOOK_MS);
    return () => clearTimeout(wait);
  }, [looking, settled, tools.view, go]);
  const express = (): void => {
    if (pressing.current || looking) return;
    setRefused(undefined);
    if (!settled) {
      setLooking(true);
      return;
    }
    const plan = planOf(tools.view);
    // Nothing missing, or the machine did not answer: Express goes on as it always did.
    if (plan === undefined) {
      go({ at: 'have' });
      return;
    }
    // Where Nix has to be installed the press is its own page (never in silence), with a field only where sudo asks.
    if (plan.asks || nixStepNeeded(plan, tools.view)) {
      go({ at: 'ask' });
      return;
    }
    // No password asked: the press on Express IS the consent, and the programs install at once.
    choose(daemon, 'pressed');
    // A second press while this one is on its way sends nothing.
    pressing.current = true;
    void tools.press(plan.ids, undefined, plan.via).then(pressed => {
      pressing.current = false;
      if (pressed.ok) {
        go({ at: 'have' });
        return;
      }
      choose(daemon, undefined);
      setRefused(pressed.words);
    });
  };

  // Where the person's own Claude Code already runs: read once, quietly. Unread, the first question is as it always was.
  const [found, setFound] = useState<FoundSetup | undefined>();
  const [looked, setLooked] = useState(false);
  const [taking, setTaking] = useState(false);
  const [notTaken, setNotTaken] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    findSetup(client).then(
      setup => {
        if (!live) return;
        setFound(setup);
        setLooked(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client]);
  /** The page the press was made on, still open: a person who picked something else meanwhile is never pulled back. */
  const here = useRef<Place>(place);
  here.current = place;
  const takeOver = (): void => {
    if (found === undefined || taking) return;
    if (found.lacksKey !== undefined) {
      // Nothing to take over that could answer: the key is entered where a key of it is entered, or the Advanced way takes it.
      const own = HAVES.find(each => each.preset === found.preset);
      if (own === undefined) onAdvanced();
      else go(placeFor(own));
      return;
    }
    const from = here.current;
    setTaking(true);
    setNotTaken(undefined);
    const run = runFor(client, TOOL_MS, async line => {
      await getTool(line, FOUND_TOOL);
      return takeSetup(line, found);
    });
    run.answer
      .then(
        login => {
          if (here.current === from) go({ at: 'ready', have: 'taken', tool: FOUND_TOOL, login, taken: found.name });
        },
        (cause: unknown) => setNotTaken(wordsOf(cause)),
      )
      .finally(() => setTaking(false));
  };

  const have = place.at === 'start' || place.at === 'have' || place.at === 'ask' ? undefined : haveAt(place);
  // The foot line "tmux and git are installing. You can go on." stands on the pages between the first question and the working page.
  const note =
    place.at === 'have' || place.at === 'plan' || place.at === 'key' || place.at === 'cloud'
      ? footNote(tools.view)
      : undefined;
  const page = (): ReactNode => {
    if (place.at === 'start')
      return (
        <StartPage
          machine={machine}
          toolsLine={looking ? 'Looking at this computer…' : installLine(planOf(tools.view))}
          refused={refused}
          onExpress={express}
          onAdvanced={() => onAdvanced()}
          onSkip={onSkip}
        />
      );
    if (place.at === 'ask')
      return (
        <Ask
          daemon={daemon}
          tools={tools}
          restarted={place.restarted === true}
          from={place.from}
          tidy={tidy}
          go={go}
          back={back}
          onRefused={words => {
            setRefused(words);
            go(START);
          }}
        />
      );
    if (place.at === 'have' || have === undefined)
      return (
        <HavePage
          onBack={() => go(START)}
          onPick={picked => go(placeFor(picked))}
          onAgent={onAdvanced}
          onElse={() => onAdvanced()}
          found={found === undefined ? undefined : { setup: found, taking, problem: notTaken, onPress: takeOver }}
          onShell={looked && found === undefined ? () => go({ at: 'cloud', have: 'bedrock' }) : undefined}
        />
      );
    if (place.at === 'plan')
      return (
        <Plan
          key={have.id}
          client={client}
          daemon={daemon}
          place={place}
          go={go}
          back={back}
          tidy={tidy}
          free={async () => {
            await resume();
            return !wentOn.current;
          }}
        />
      );
    if (place.at === 'cloud')
      return <Cloud client={client} daemon={daemon} place={place} go={go} back={back} tidy={tidy} />;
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
        tools={tools}
        onDone={(href, ferret) => {
          // It is over: opened again in this tab, the setup asks its first question again.
          keep(daemon, START);
          choose(daemon, undefined);
          onDone(href, ferret);
        }}
      />
    );
  };
  return <ToolsNote.Provider value={note}>{page()}</ToolsNote.Provider>;
}

/** E2: the computer's password, only where sudo asks. The press goes out; the page waits for sudo's answer to THAT press before it goes on. */
function Ask({
  daemon,
  tools,
  restarted,
  from,
  tidy,
  go,
  back,
  onRefused,
}: {
  readonly daemon: string;
  readonly tools: ExpressTools;
  readonly restarted: boolean;
  /** The page the person came from (the working page, after a late no or a restart); the way back and the way on. */
  readonly from: Place | undefined;
  readonly tidy: Tidy;
  readonly go: (place: Place) => void;
  readonly back: () => void;
  /** A refused press from the first question: back to it, with the sentence. */
  readonly onRefused: (words: string) => void;
}): ReactNode {
  /** The sentence of a refused press (the passkey was not given) that stays on this page when it was opened from the working page. */
  const [said, setSaid] = useState<string | undefined>();
  const view = tools.view;
  // The plan of the press stays on the page while it waits: once the job runs, the machine's read has nothing more to install.
  const planned = planOf(view);
  const kept = useRef(planned);
  if (planned !== undefined) kept.current = planned;
  const plan = planned ?? kept.current;
  const [asking, setAsking] = useState(false);
  /** One more read was asked from the page that says the computer did not answer. */
  const [trying, setTrying] = useState(false);
  /** The id of the job the accepted press started. The machine keeps its LAST job until the next one: only this one is sudo's answer. */
  const [pressed, setPressed] = useState<string | undefined>();
  /** Jobs whose "refused" is old news: the machine said the pause is over. */
  const [over, setOver] = useState<readonly string[]>([]);
  const viewNow = useRef(view);
  viewNow.current = view;
  const { refresh, take } = tools;
  const onward = from ?? HAVE_PLACE;
  // The reading and the leaving are used by timers: they must not restart the ten seconds when a render hands in a new function.
  const acts = useRef({ refresh, go, onward });
  acts.current = { refresh, go, onward };
  const job = view?.job;
  const mine = pressed !== undefined && job?.id === pressed ? job : undefined;
  // sudo said yes (a tool is installing or here, or the job ended otherwise) or no (the job came back refused).
  const answer =
    mine === undefined
      ? 'nothing'
      : mine.state === 'finished' && mine.refused !== undefined
        ? 'no'
        : mine.tools.some(tool => tool.state === 'installing' || tool.state === 'here') ||
            mine.state === 'finished' ||
            mine.nix?.state === 'installing' ||
            mine.nix?.state === 'ready'
          ? 'yes'
          : 'nothing';
  useEffect(() => {
    // The ten seconds start when the press is ACCEPTED, not while the person still answers the passkey question.
    if (!asking || pressed === undefined) return;
    if (answer === 'no') {
      setAsking(false);
      return;
    }
    if (answer === 'yes') {
      acts.current.go(acts.current.onward);
      return;
    }
    const poll = setInterval(() => void acts.current.refresh(), 1_000);
    const limit = setTimeout(() => acts.current.go(acts.current.onward), ASK_WAIT_MS);
    return () => {
      clearInterval(poll);
      clearTimeout(limit);
    };
  }, [asking, pressed, answer]);
  // Nothing (more) to install and no answer awaited: the question has no point, the flow goes on.
  useEffect(() => {
    if (view !== undefined && plan === undefined && !asking) acts.current.go(acts.current.onward);
  }, [view, plan, asking]);
  if (view === undefined || plan === undefined)
    return (
      <LookingPage
        onBack={back}
        failed={tools.settled && view === undefined && !trying}
        onTry={() => {
          setTrying(true);
          void refresh().finally(() => setTrying(false));
        }}
      />
    );
  const shown =
    job !== undefined && over.includes(job.id)
      ? (() => {
          const clean = { ...view };
          delete clean.job;
          return clean;
        })()
      : view;
  const markOver = (id: string | undefined): void => {
    if (id !== undefined) setOver(old => (old.includes(id) ? old : [...old, id]));
  };
  return (
    <AskPage
      view={shown}
      plan={plan}
      words={{ restarted, said }}
      asking={asking}
      read={tools.read}
      onRead={next => {
        take(next);
        const old = next.job;
        // A read that says no pause stands while the last job still says "paused": that job is old news.
        if (old?.state === 'finished' && old.refused === 'paused' && next.password?.pausedUntil === undefined)
          markOver(old.id);
      }}
      onOver={() => markOver(viewNow.current?.job?.id)}
      onInstall={password => {
        choose(daemon, 'pressed');
        setPressed(undefined);
        setSaid(undefined);
        setAsking(true);
        void tools.press(plan.ids, password, plan.via).then(result => {
          if (result.ok) {
            setPressed(result.job.id);
            return;
          }
          choose(daemon, undefined);
          setAsking(false);
          // From the working page the person stays here, at the field, with the sentence; from the first question it goes back there.
          if (from === undefined) onRefused(result.words);
          else setSaid(result.words);
        });
      }}
      onWithout={() => {
        choose(daemon, 'declined');
        go(onward);
      }}
      onBack={() => {
        // From the working page, Back leaves the try as that page's own Back does: its login and key go, so no second login is made.
        if (from?.at === 'ready') {
          forgetRequest(daemon, from.login);
          const id = crypto.randomUUID();
          startTry(daemon, { id, ...madeFor(from) });
          leaveTry(id);
          void tidy();
        }
        back();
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

function Plan({
  client,
  daemon,
  place,
  go,
  back,
  tidy,
  free,
}: At<'plan'> & {
  /** No cut-off sign-in stands here any more, so a new one may start. False: the page went on from it. Throws where nobody could look. */
  readonly free: () => Promise<boolean>;
}): ReactNode {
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
    startTry(daemon, { id, tool });
    const run = runFor(client, TOOL_MS, async line => {
      await cleared;
      if (!(await free())) throw new Error('The page went on from the login that was saved.');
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
        const mine = attempt.current !== undefined;
        if (mine) leave();
        back();
        // One a reload cut off was still being looked for: the person walks away from it too.
        if (!mine) void tidy();
      }}
      onSignIn={start}
      onOpened={() => setState(now => (now.kind === 'open' ? { ...now, opened: true } : now))}
      renew={renew}
      onCode={async code => {
        if (state.kind !== 'open' || code === '') return;
        setProblem(undefined);
        setState({ kind: 'checking', url: state.url, expiresAt: state.expiresAt });
        const mine = attempt.current;
        try {
          const answer = await finishSignIn(client, flow.current, code);
          if (answer.kind === 'refused') {
            // Refused, and the sign-in still waits: the field is empty, the link is the same, the sentence stands once under it. Nothing ends.
            if (live.current && attempt.current === mine)
              setState({ kind: 'open', url: state.url, opened: true, rejected: false, expiresAt: state.expiresAt });
            if (live.current && attempt.current === mine) setProblem(answer.words);
            return;
          }
          show(answer);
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
          (cause: unknown): KeyAnswer => ({
            kind: 'failed',
            words: wordsOf(cause),
          }),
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

/** Amazon Bedrock: a profile or a key, and a region. What it makes goes on to the first answer, which is the check. */
function Cloud({ client, daemon, place, go, back, tidy }: At<'cloud'>): ReactNode {
  const have = haveOf(place.have);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  if (have === undefined) return null;
  const tool = have.tools[0];
  const give = (given: CloudGiven): void => {
    setBusy(true);
    setProblem(undefined);
    const id = crypto.randomUUID();
    const key = given.way === 'key' ? cleanKey(given.read()) : '';
    const cleared = tidy();
    const run = runFor(client, KEY_MS, async line => {
      await cleared;
      const making = (names: Made): void => startTry(daemon, { id, ...names });
      return given.way === 'profile'
        ? takeProfile(line, have, tool, given, making)
        : takeKey(line, have, tool, key, making, { AWS_REGION: given.region });
    });
    void run.answer
      .catch((cause: unknown) => ({ kind: 'failed' as const, words: wordsOf(cause) }))
      .then(answer => {
        const made = answer.kind === 'unchecked' || answer.kind === 'works';
        if (live.current && made) keepTry(daemon, id);
        else void tidy({ id, run });
        if (!live.current) return;
        setBusy(false);
        if (made)
          go({
            at: 'ready',
            have: have.id,
            tool,
            login: answer.login,
            ...('secret' in answer ? { secret: answer.secret } : {}),
          });
        else setProblem(answer.kind === 'refused' ? refusedWords(have) : answer.words);
      });
  };
  return <CloudPage have={have} busy={busy} problem={problem} onBack={back} onGive={give} />;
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
  tools,
  onDone,
}: At<'ready'> & { readonly tools: ExpressTools; readonly onDone: ExpressFlowProps['onDone'] }): ReactNode {
  const have = useMemo(() => haveAt(place), [place]);
  // The latest reading of the programs, for the work that runs outside a render.
  const toolsNow = useRef(tools);
  toolsNow.current = tools;
  /** tmux is missing and nothing will bring it: the page says so (E6) BEFORE the first ferret is asked. */
  const [needsLine, setNeedsLine] = useState(false);
  const [checking, setChecking] = useState(false);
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
      // Programs that download beside it share the line: the time of this step counts only while none of them works.
      const behind = (): boolean => workingIds(toolsNow.current.view).length > 0;
      await runFor(client, TOOL_MS, line => getTool(line, place.tool), behind).answer;
      if (!live) return;
      // The first ferret needs tmux, and only tmux: the rest (git, Chrome, fonts) goes on behind. Nothing to wait for when tmux is here.
      setNeedsLine(false);
      for (;;) {
        if (!live) return;
        // Nothing to read when tmux is known to be here: Express with nothing missing makes no call of its own.
        if (tmuxOf(toolsNow.current.view) === 'here') break;
        const read = await toolsNow.current.refresh();
        const state = tmuxOf(read);
        if (state === 'here' || state === 'unknown') break;
        if (state === 'installing') {
          await new Promise<void>(resolve => setTimeout(resolve, 1_000));
          continue;
        }
        const job = read?.job;
        const refusedBy = job?.state === 'finished' ? job.refused : undefined;
        const canAsk = read !== undefined && needsPassword(read, ['tmux'], defaultWay(read));
        const chosen = chosenOf(daemon);
        // Where a password would do, the person is asked for it (also after a late no or a restart, and in another tab):
        // the one line stands only after "Go on without it", a failure, a pause that still stands, or where no command exists.
        const pauseStands = refusedBy === 'paused' && read?.password?.pausedUntil !== undefined;
        const noJobToJudge = job === undefined || refusedBy === 'paused';
        if (canAsk && !pauseStands && chosen !== 'declined' && (refusedBy === 'wrong-password' || noJobToJudge)) {
          go({ at: 'ask', from: place, ...(chosen === 'pressed' && job === undefined ? { restarted: true } : {}) });
        } else if (live) {
          setNeedsLine(true);
        }
        return;
      }
      if (!live) return;
      setStep('answer');
      let made: Made = {};
      const hello = runFor(
        client,
        HELLO_MS,
        line =>
          sayHello(line, have, place.tool, place.login, requestIdOf(daemon, place.login), more => {
            made = { ...made, ...more };
            trying.current = { made, run: hello };
          }),
        behind,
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
  }, [client, daemon, go, have, place.login, place.tool, tidy, attempt]);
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
  // "Connect GitHub" on the last page: a panel on this same page flow, Back returns to the last page.
  const [connectingGithub, setConnectingGithub] = useState(false);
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
      // Second, so it is on screen with the first two at a phone's width (it was last, half behind Start).
      {
        id: 'github',
        title: 'Connect GitHub',
        line: 'So your ferrets can push their work.',
        onPress: () => setConnectingGithub(true),
      },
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
  const leave = (): void => {
    // Nothing of a try that did not work stays, so another one with the same company makes no second login.
    giveUp(madeFor(place));
    back();
  };
  if (connectingGithub) return <ConnectGithubPage daemon={daemon} onBack={() => setConnectingGithub(false)} />;
  if (needsLine && tools.view !== undefined)
    return (
      <LinePage
        view={tools.view}
        checking={checking}
        onBack={leave}
        onCheck={() => {
          setChecking(true);
          void tools.refresh().then(read => {
            setChecking(false);
            if (tmuxOf(read) === 'here') setAttempt(count => count + 1);
          });
        }}
      />
    );
  return (
    <ReadyPage
      have={have}
      tasks={tasksOf(have, place.tool, step, problem !== undefined, installRows(tools.view))}
      notes={
        ferret === undefined
          ? []
          : [stillInstalling(tools.view), didNotInstall(tools.view)].filter(note => note !== undefined)
      }
      problem={problem}
      answer={answer?.words}
      ferret={answer?.name === undefined ? undefined : displayCallsign(answer.name)}
      offers={offers}
      onBack={leave}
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
