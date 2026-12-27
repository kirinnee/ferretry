/**
 * THE SETUP FLOW'S STATE for one machine: it reads every paired machine's steps ONCE, flattens them, and walks the pages.
 *
 * - The snapshot is taken at the start and never re-read mid-run: a client page that answers writes the device ledger, and
 *   a re-flatten would then drop the very page on screen as `already-set`. Resuming after a reload reads again.
 * - Answers (`use-answers.ts` holds the lanes): a daemon step is recorded on the machine (`POST /v1/onboarding/steps/…`); a client step on the device ledger
 *   (done) or the device's later list (later). A failed record never holds the person on a page: the flow moves on and
 *   says "That answer was not saved" with Try again. Each failed answer is kept PER STEP until it is saved (one success
 *   never clears another step's failure), so the end page can say which ones failed.
 * - A later answer may become done (Later → Back → Next records done), but the same answer is never written twice.
 * - Daemon answers go out ONE AT A TIME per step: while one is in flight a newer intent replaces any queued one, so the machine
 *   (which applies answers in arrival order) always ends on the latest intent, and a retry sends only that latest intent.
 * - The first page is drawn as soon as the machine being set up has answered. Every other paired machine gets a bounded
 *   grace to answer (`PEER_WAIT_MS`); one that is still silent (say, parked behind its own passkey unlock) is left out of
 *   this run, and only the machine being set up is ever asked to unlock.
 * - Every move a page asks for (Next, Back, Later) names the page visit that issued it; a callback from a page the run
 *   has already left is ignored, so a slow page can never advance whichever page is current.
 * - A plugin's segment memory (`StepHost.segment`) lives HERE, in memory, for this run only. Nothing in this file writes
 *   storage except the two device lists above.
 * - A page that is not needed for this run (`StepHost.notNeeded`, contract rule 7) is a mark in the run state ONLY: nothing is
 *   answered or recorded for it, a reload starts with none, and any change to its plugin's segment memory clears that
 *   plugin's marks so its pages are asked again. ONE exception to "nothing recorded": when the run reaches its END, a daemon
 *   page that is STILL marked not needed (a page that was SHOWN can never be marked: the host ignores `notNeeded()` after
 *   `ready()`/`busy(label)`, so only a page that was truly passed over is recorded) is recorded `skipped` on the machine, because a step left `pending` there reopens the first run on every
 *   later visit (steps-opener) and keeps the machine "not set up". That write is final only for the run as it ended: it does
 *   not mark the page answered in this run, so Back -> change the mode -> Next can still record `done` over it.
 */
import { daemonOfClient, useEveryDaemon } from '@ferretry/app';
import { readPress } from '@ferretry/app/ui';
import { forgetSetupScanAhead, readSetupScanAhead } from './machine-scan.ts';
import { useGithubAccountRead } from './github-account-read.ts';
import { type RuntimesRead, useRuntimesRead, withRuntimesRead } from './runtimes-made.ts';
import { endpointsClient, type PluginClient } from '@ferretry/kernel/manifest';
import type { StepSegmentMemory } from '@ferretry/kernel/contract';
import { type Instant, instantFromEpochMs } from '@ferretry/std';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { OnboardingEndpoints } from '../../../contract/index.ts';
import {
  flattenFlow,
  type Flow,
  type FlowStep,
  type Journey,
  type LedgerStorage,
  type PairedDaemon,
  readLedger,
  unaskedSteps,
} from '../../lib/index.ts';
import type { SummaryStep } from '../../views/steps-screen.tsx';
import { readLater } from './client-later.ts';
import { finishingOf, PROJECTS_PLUGIN } from './finishing.ts';
import { nowSaved, readNotSaved } from './not-saved.ts';
import {
  forgetProjectDraft,
  markProjectSetupShown,
  PROJECT_SETUP_STEP,
  settleProjectSetup,
  unfinishedProjectSetup,
} from './project-resume.ts';
import type { Settled } from './defaults-host.tsx';
import { type Unsaved, useAnswers } from './use-answers.ts';
import { useAway } from './use-away.ts';
import { useHeldWalkedSteps, withWalkedSteps } from './walked-steps.ts';
import {
  advance,
  AGENTS_KEY,
  applyPicked,
  answeredBefore,
  clearNotNeeded,
  dropPage,
  END,
  isAnsweredBefore,
  isOffer,
  doneNoLongerHeld,
  finishRun,
  mergedMemory,
  markNotNeeded,
  passedOver,
  passesOffer,
  pickedOf,
  type Place,
  type ProgressRead,
  type RunState,
  pagesOf,
  progressOf,
  withUnfinished,
  retreat,
  startRun,
  byAuthority,
  summaryOf,
} from './flow-model.ts';
import { defaultPick, segmentsOf } from '../agents/agents-model.ts';
import { locatedPages, undecidedPages } from './foresight.ts';
import { readFlowAddress } from './flow-href.ts';

/** What the flow needs from its surroundings; the defaults are the browser's. Tests hand in fakes. */
export interface FlowDeps {
  readonly storage?: () => LedgerStorage | undefined;
  readonly now?: () => Instant;
  readonly search?: () => string;
  /** Test seam: how long a page may stay silent under its loading cover. */
  readonly silenceMs?: number;
  /** Test seam: how long the other paired machines get to answer once the machine being set up has. */
  readonly peerWaitMs?: number;
  /** Test seam: where a flagless page's development report goes (the page frame's default is a development console warning). */
  readonly report?: (message: string) => void;
}

/** How long the other paired machines get to answer after the machine being set up has: a silent one is left out. */
const PEER_WAIT_MS = 1500;

const nowInstant = (): Instant => instantFromEpochMs(Date.now());

export const browserLedgerStorage = (): LedgerStorage | undefined => {
  try {
    const candidate = (globalThis as { localStorage?: LedgerStorage }).localStorage;
    return candidate !== undefined && typeof candidate.getItem === 'function' && typeof candidate.setItem === 'function'
      ? candidate
      : undefined;
  } catch {
    return undefined;
  }
};

type Loading =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'ready';
      readonly flow: Flow;
      readonly pages: readonly FlowStep[];
      readonly answered: ReadonlySet<string>;
      /** The steps declared `asked: false` that were answered before this run (they are not pages, so `answered` does not hold them). */
      readonly unaskedAnswered: ReadonlySet<string>;
      readonly journey: Journey;
    };

export interface SetupFlow {
  readonly loading: 'loading' | 'failed' | 'ready';
  readonly flow: Flow | undefined;
  readonly journey: Journey;
  readonly at: Place;
  readonly direction: RunState['direction'];
  readonly page: FlowStep | undefined;
  /**
   * The next two pages `next` would move to from here, in order (what the screen draws in advance, hidden). Two, because a
   * page that passes itself over (Shells, when nix is found) is gone in a frame and the page behind it is the one drawn.
   */
  readonly upcoming: readonly FlowStep[];
  readonly canBack: boolean;
  readonly progress: ProgressRead | undefined;
  /** The steps walked in the /start stepper, held from when this setup opened: Express draws them in front of its own bar too. */
  readonly walked: readonly string[];
  /** Every answer the machine did not take, oldest first; one entry per step. */
  readonly unsaved: readonly Unsaved[];
  /** The move counter of this run: pass it back with `next`, `back`, `later` and `skip` so a stale page's call is ignored. */
  readonly visit: number;
  /** The machine this run sets up (and where a client page's panel is drawn when no other carries it). */
  readonly target: string | undefined;
  readonly memoryOf: (plugin: string) => StepSegmentMemory;
  readonly remember: (plugin: string, patch: StepSegmentMemory) => void;
  readonly done: (step: FlowStep) => void;
  readonly skip: (step: FlowStep, why: 'not-needed' | 'already-set', visit: number) => void;
  /** The page is not needed for THIS run: passed over, nothing recorded (see `StepHost.notNeeded`). */
  readonly notNeeded: (step: FlowStep, visit: number) => void;
  readonly next: (key: string, visit: number) => void;
  readonly back: (key: string, visit: number) => void;
  readonly later: (step: FlowStep, visit: number) => void;
  /** A page was truly drawn (it said ready or put up a busy label): project setup is then marked as shown on the device ledger. */
  readonly shown: (step: FlowStep) => void;
  readonly retry: () => void;
  /** Express did it all: every page still open is passed over (recorded `skipped` like any page not needed), and the run ends. */
  readonly finish: () => void;
  /** The machine's own steps and where each ended: what the closing summary lists (a page that skipped itself is not in it). */
  readonly summary: readonly SummaryStep[];
  /** Whether the machine's runtime check has answered (the closing heading waits for it). */
  readonly runtimesRead: RuntimesRead;
  /** The steps the closing page answers with their own default, in the order they run (permissions first); empty until the run is at its end. */
  readonly toSettle: readonly FlowStep[];
  /** Defaults whose save failed while the machine was away are about to run again. */
  readonly redoing: boolean;
  /** Try again was pressed and waits for a default that still runs. */
  readonly retrying: boolean;
  /** How many answers were sent to the machine and are not answered yet. */
  readonly unheard: number;
  /** The steps the machine has not said are saved: still to settle, sent and not answered, or a default that was left for later. */
  readonly notSaved: readonly FlowStep[];
  /** A defaulted step ended: record it (done, found, skipped or left for later). */
  readonly settled: (step: FlowStep, how: Settled, wrote: boolean) => void;
  /** The person pressed Change on a default's closing row (see the closing page). */
  readonly tookOver: (key: string) => void;
  /** The offers the closing page makes (an `asked: false` offer step not yet answered): GitHub. */
  readonly offers: readonly FlowStep[];
  /** Tries every unsaved answer again. */
  readonly retrySave: () => void;
  /** The machine has not been online for a while. */
  readonly away: boolean;
  /** The name of the machine being set up. */
  readonly machine: string | undefined;
}

export function useSetupFlow(client: PluginClient, deps: FlowDeps = {}): SetupFlow {
  const target = daemonOfClient(client);
  const rows = useEveryDaemon();
  // What the flow reads from its surroundings is read when it is needed, so a new object each render restarts nothing.
  const env = useRef({
    storage: deps.storage ?? browserLedgerStorage,
    now: deps.now ?? nowInstant,
    rows,
    peerWaitMs: deps.peerWaitMs ?? PEER_WAIT_MS,
  });
  env.current = {
    storage: deps.storage ?? browserLedgerStorage,
    now: deps.now ?? nowInstant,
    rows,
    peerWaitMs: deps.peerWaitMs ?? PEER_WAIT_MS,
  };
  // The address is read once: the run does not follow later changes to it.
  const [address] = useState(() =>
    readFlowAddress(deps.search?.() ?? (typeof window === 'undefined' ? '' : window.location.search)),
  );
  const [loading, setLoading] = useState<Loading>({ kind: 'loading' });
  const [run, setRun] = useState<RunState>({
    at: 'end',
    trail: [],
    gone: new Set(),
    notNeeded: new Set(),
    aside: new Set(),
    direction: 'forward',
    visit: 0,
  });
  const targetRow = rows.find(row => row.daemon === target);
  // Back after it was away: the answers it did not take are sent again (use-answers.ts), so the closing page goes on by itself.
  const { away, returns, open } = useAway(targetRow?.online ?? false, targetRow?.locked ?? false);
  const {
    failed,
    outcomes,
    applied,
    answered: answeredInRun,
    unheard,
    left,
    pressed,
    redo,
    maySend,
    answeredOf,
    answeredKeys,
    sendDaemon,
    answer,
    settled,
    tookOver,
    retrySave,
    reset,
  } = useAnswers(client, target, env, { returns, open });
  /** The run as the last render saw it (for guards that must not wait for the next render). */
  const runNow = useRef<RunState | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  /** Bumped when a segment's memory changes, so the page counter (which reads it) is drawn again. */
  const [, setMemoryRead] = useState(0);
  /** The run this page takes over from one the shell drew before it, while that one was finishing (finishing.ts). */
  const [resumed] = useState(() => finishingOf(target));
  /** Segment memory: per plugin, this run only, never stored. */
  const memory = useRef(
    new Map<string, StepSegmentMemory>(
      resumed === undefined ? [] : [[PROJECTS_PLUGIN, { openHref: resumed.href, firstFerretId: resumed.ferret }]],
    ),
  );
  /** The machine and attempt whose plan was read: a machine that is gone for a moment and comes back is not read again. */
  const planRead = useRef<string | undefined>(undefined);
  /** The pages the end of the run already told the machine about (a page still marked not needed when the run ends). */
  const toldAtEnd = useRef(new Set<string>());
  /** The pages truly drawn in this run: an offer page is walked only after one of them (`passesOffer`). */
  const drawn = useRef(new Set<string>());
  const stage = useRef(loading);
  stage.current = loading;
  runNow.current = run;
  const targetReady = targetRow !== undefined;

  // C59 O8-4 / O8-15: the machine's own Claude Code and Codex setup (tools, logins, runtimes, versions) is read ONCE, the moment
  // the flow opens, beside the steps list and not after it: a machine being set up (not one a device is only pairing to) has
  // such pages, so the read is the first thing the flow asks, and the pages then open already answered because the shared scan
  // store takes this read for its first read on that machine. ONE effect owns that read for the whole life of the flow: the
  // steps list (its own effect below, declared after so the scan is asked first) is retried by `attempt`, and a retry must never start another scan or drop a settled one,
  // so nothing here depends on the steps, the pages or `attempt`. The read is forgotten when this flow closes, so a later flow
  // never shows it.
  useEffect(() => {
    if (target === undefined || !targetReady || address.journey === 'pair') return;
    const scanned = env.current.rows.find(row => row.daemon === target)?.client;
    if (scanned === undefined) return;
    readSetupScanAhead(scanned);
    return () => forgetSetupScanAhead(scanned);
  }, [target, targetReady, address.journey]);

  // One read of every paired machine, once the machine being set up can be reached.
  useEffect(() => {
    if (target === undefined || !targetReady) return;
    const plan = `${target}\n${attempt}`;
    // Read again, the run would begin again: its answers, and what it still has to save, would be gone.
    if (planRead.current === plan) return;
    let live = true;
    setLoading({ kind: 'loading' });
    // Try again is the person's own act: its read may raise the passkey prompt a first, quiet read must not. Only the
    // machine being set up is ever asked that way; the others are read quietly and never hold the run.
    const press = attempt > 0 ? readPress(true) : {};
    const read = async (): Promise<void> => {
      const landed = new Map<string, PairedDaemon>();
      const start = (row: (typeof rows)[number]): Promise<void> =>
        endpointsClient(OnboardingEndpoints, row.client)
          .view(row.daemon === target ? press : {})
          .then(view => {
            landed.set(row.daemon, {
              id: row.daemon,
              name: row.machine,
              steps: view.steps,
              harnesses: view.harnesses ?? [],
            });
          });
      const everyRow = env.current.rows;
      const mine = everyRow.find(row => row.daemon === target);
      const others = everyRow.filter(row => row.daemon !== target);
      // Start every read together, then wait for the machine being set up alone: it must answer or there is no flow.
      const peerReads = others.map(row => start(row).catch(() => undefined));
      if (mine === undefined) throw new Error('target unreadable');
      await start(mine);
      // The others get a bounded grace; whoever has not answered by then is left out of this run (never awaited again).
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(peerReads),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, env.current.peerWaitMs);
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      const daemons = everyRow.flatMap(row => landed.get(row.daemon) ?? []);
      const flow = flattenFlow({
        journey: address.journey,
        target,
        daemons,
        ledger: readLedger(env.current.storage()),
        pluginTitles: {},
      });
      const pages = pagesOf(flow);
      const later = readLater(env.current.storage());
      const answered = answeredBefore(pages, later, flow.harnesses);
      // A default an earlier run could not save is still named to the person (not-saved.ts): opening the setup runs its save again.
      const named = readNotSaved().get(mine.daemon);
      const owed = (step: FlowStep): boolean =>
        named?.has(step.key) === true && (step.phase === 'client' || step.state === 'later');
      const unaskedAnswered = new Set(
        [...unaskedSteps(flow.daemon), ...unaskedSteps(flow.client)]
          .filter(step => isAnsweredBefore(step, later) && !owed(step))
          .map(step => step.key),
      );
      if (!live) return;
      // An answer can be saved while only its reply was lost, or finished on another device: the machine says it here.
      for (const { plugin, id, state } of landed.get(mine.daemon)?.steps ?? [])
        if (state !== 'pending' && state !== 'later') nowSaved(mine.daemon, `${plugin}.${id}`);
      setLoading({ kind: 'ready', flow, pages, answered, unaskedAnswered, journey: address.journey });
      planRead.current = plan;
      setRun(resumed === undefined ? startRun(pages, answered) : finishRun(startRun(pages, answered), pages, answered));
      reset();
      toldAtEnd.current = new Set();
      drawn.current = new Set();
    };
    read().catch(() => {
      if (live) setLoading({ kind: 'failed' });
    });
    return () => {
      live = false;
    };
  }, [target, targetReady, attempt, address.journey, reset, resumed]);

  const ready = loading.kind === 'ready' ? loading : undefined;
  const pages = ready?.pages ?? [];
  const answered = ready?.answered ?? new Set<string>();

  /** Whether the page that issued a move is still the one on screen (a stale callback is ignored). */
  const current = useCallback(
    (key: string, visit: number): boolean => runNow.current?.at === key && runNow.current.visit === visit,
    [],
  );
  const done = useCallback((step: FlowStep): void => answer(step, 'done'), [answer]);
  const later = useCallback(
    (step: FlowStep, visit: number): void => {
      if (!current(step.key, visit)) return;
      answer(step, 'later');
      setRun(state => (state.at === step.key && state.visit === visit ? advance(state, pages, answered) : state));
    },
    [answer, current, pages, answered],
  );
  /** A page was truly drawn: project setup leaves a mark on the device ledger so a relaunch returns to it (project-resume.ts). */
  const shown = useCallback(
    (step: FlowStep): void => {
      drawn.current.add(step.key);
      if ((step.key === PROJECT_SETUP_STEP || isOffer(step.key)) && target !== undefined)
        markProjectSetupShown(env.current.storage(), target, env.current.now());
    },
    [target],
  );
  const skip = useCallback(
    (step: FlowStep, why: 'not-needed' | 'already-set', visit: number): void => {
      if (!current(step.key, visit)) return;
      // Already set is a fact worth keeping (found / on the ledger); not needed on a machine is the page's own call.
      answer(step, why === 'already-set' ? 'found' : 'skipped');
      setRun(state => dropPage(state, pages, answered, step.key));
    },
    [answer, current, pages, answered],
  );
  const notNeeded = useCallback(
    (step: FlowStep, visit: number): void => {
      if (!current(step.key, visit)) return;
      setRun(state => markNotNeeded(state, pages, answered, step.key));
    },
    [current, pages, answered],
  );
  const next = useCallback(
    (key: string, visit: number): void => {
      if (!current(key, visit)) return;
      const here = pages.find(candidate => candidate.key === key);
      // A page the person pressed Next on was drawn, whether or not it said so (a legacy page never does).
      drawn.current.add(key);
      if (here !== undefined) done(here);
      setRun(state => (state.at === key && state.visit === visit ? advance(state, pages, answered) : state));
    },
    [current, pages, answered, done],
  );
  const back = useCallback(
    (key: string, visit: number): void => {
      const here = pages.find(candidate => candidate.key === key);
      const held = memory.current.get(here?.plugin ?? '')?.permissionAnswer;
      if (here !== undefined && current(key, visit) && doneNoLongerHeld(key, answeredOf(key), held))
        answer(here, 'later');
      setRun(state => (state.at === key && state.visit === visit ? retreat(state) : state));
    },
    [answer, answeredOf, current, pages],
  );
  // The run ended: what is still passed over will never be asked, so the machine hears it was skipped (see the header).
  useEffect(() => {
    if (run.at !== END) return;
    // Before the steps are read the run sits at END too: only a run that was read and has ended forgets the project draft.
    if (target !== undefined && ready !== undefined) {
      forgetProjectDraft(env.current.storage(), target);
      settleProjectSetup(env.current.storage(), target, env.current.now());
    }
    for (const key of run.notNeeded) {
      const step = pages.find(candidate => candidate.key === key);
      // A page that holds an answer (before the run or during it) keeps it: `skipped` would replace its found / done state.
      if (step?.phase !== 'daemon' || answered.has(key) || answeredOf(key) !== undefined || toldAtEnd.current.has(key))
        continue;
      toldAtEnd.current.add(key);
      sendDaemon(step, 'skipped');
    }
  }, [run.at, run.notNeeded, pages, answered, sendDaemon, answeredOf, target, ready]);

  // The closing summary ticks Runtimes only when the machine has a runtime (runtimes-made.ts).
  const runtimesRead = useRuntimesRead(targetRow?.client, run.at === END, returns);
  // The small "Connect GitHub" card goes when an account is already there (github-account-read.ts).
  const githubRead = useGithubAccountRead(targetRow?.client, run.at === END, returns);

  // An offer reached with nothing drawn before it (a finished setup whose project page passed itself over) is passed over too.
  // It is decided here, before the page is drawn (a page draws, and so counts as drawn, the moment it mounts), and kept by the effect.
  // The device left project setup unfinished on this machine (read once per machine, before this run writes its own mark).
  const resumedHere = useMemo(
    () => target !== undefined && unfinishedProjectSetup(env.current.storage()) === target,
    [target],
  );
  const offerPassed =
    run.at !== END &&
    passesOffer(
      run.at,
      drawn.current,
      resumedHere,
      pages.some(page => page.key === PROJECT_SETUP_STEP && !answered.has(page.key) && !passedOver(run).has(page.key)),
    );
  const live = offerPassed ? markNotNeeded(run, pages, answered, run.at) : run;
  runNow.current = live;
  useEffect(() => {
    if (offerPassed) setRun(state => (state.at === run.at ? markNotNeeded(state, pages, answered, run.at) : state));
  }, [offerPassed, run.at, pages, answered]);

  const unasked = ready === undefined ? [] : [...unaskedSteps(ready.flow.daemon), ...unaskedSteps(ready.flow.client)];
  const unaskedAnswered = ready?.unaskedAnswered ?? new Set<string>();
  /** Not yet answered: before the run, and in it (from the moment an answer is made, before its record lands). State only: see use-answers.ts. */
  const unsettled = (step: FlowStep): boolean =>
    !unaskedAnswered.has(step.key) && !(step.key in outcomes) && !answeredInRun.has(step.key);
  const toSettle =
    run.at === END ? unasked.filter(step => !isOffer(step.key) && unsettled(step)).sort(byAuthority) : [];
  // Back after it was away, or Try again was pressed: the defaults whose save failed are run once more, before the page goes on. Never
  // beside one that still runs: the host that draws it keeps what ended, and would not run a step it has seen end.
  const [redone, setRedone] = useState(0);
  const redoing =
    (pressed || (returns !== redone && open)) &&
    toSettle.length === 0 &&
    left.size > 0 &&
    ![...left.keys()].some(key => unheard.has(key));
  useEffect(() => {
    if (!redoing) return;
    if (pressed) {
      setRedone(returns);
      redo();
      return;
    }
    let live = true;
    void maySend().then(may => {
      if (!live) return;
      setRedone(returns);
      if (may) redo();
    });
    return () => {
      live = false;
    };
  }, [redoing, pressed, returns, maySend, redo]);
  // The small "Connect GitHub" card on the last page: only for a person who skipped the page or never saw it (a finished setup
  // passed it over), never for one who answered it. The page is a real page of the run now; an `asked: false` offer still counts.
  const offers = [...pages, ...unasked].filter(
    (step, index, all) =>
      isOffer(step.key) &&
      // No card while the read is out (it would be drawn and go): it comes with the answer "none" or "unknown".
      !(step.key === 'projects.github' && (githubRead === 'there' || githubRead === 'reading')) &&
      all.findIndex(other => other.key === step.key) === index &&
      !answered.has(step.key) &&
      (unsettled(step) || outcomes[step.key] === 'later' || outcomes[step.key] === 'skipped'),
  );
  const notSaved = [
    ...toSettle,
    ...unheard.values(),
    ...unasked.filter(step => outcomes[step.key] === 'later' && !isOffer(step.key) && !unheard.has(step.key)),
  ];
  const page = pages.find(candidate => candidate.key === live.at);
  const hidden = passedOver(live);
  const firstAfter = page === undefined ? live : advance(live, pages, answered);
  const upcoming = [firstAfter, advance(firstAfter, pages, answered)]
    .map(state => pages.find(candidate => candidate.key === state.at))
    .filter(
      (step, index, all): step is FlowStep =>
        step !== undefined && step.key !== page?.key && all.indexOf(step) === index,
    );
  const memoryOf = (plugin: string) => memory.current.get(plugin) ?? {};
  const picked = pickedOf(memoryOf('onboarding'));
  // The steps walked in the /start stepper: held from when this setup opened, so ten idle minutes on one page cannot take them away.
  const walked = useHeldWalkedSteps(page?.key);
  const progress = withWalkedSteps(
    ready === undefined || page === undefined
      ? undefined
      : progressOf(
          ready.flow,
          pages,
          answered,
          // The pages the answers leave out of the count: a harness the default pick (before "Which AI") or the person's pick leaves
          // out, and the install page of a tool already here. A page that passes itself over mid-run stays counted.
          new Set([
            ...undecidedPages(
              pages,
              new Set(ready.flow.harnesses.map(harness => harness.key)),
              new Set(segmentsOf(defaultPick(ready.flow.harnesses), [], ready.flow.harnesses).on),
              picked === undefined &&
                pages.some(candidate => candidate.key === AGENTS_KEY && !answered.has(candidate.key)),
            ),
            ...locatedPages(pages, ready.flow.harnesses),
            ...pages
              .filter(candidate => picked?.off.includes(candidate.plugin) === true)
              .map(candidate => candidate.key),
          ]),
          page.key,
        ),
    walked,
  );
  return {
    loading: loading.kind,
    flow: ready?.flow,
    journey: address.journey,
    at: live.at,
    direction: live.direction,
    page,
    upcoming,
    canBack: live.trail.some(key => !hidden.has(key)),
    progress,
    walked,
    unsaved: Object.values(failed),
    visit: live.visit,
    target,
    memoryOf: plugin => memory.current.get(plugin) ?? {},
    remember: (plugin, patch) => {
      const before = memory.current.get(plugin) ?? {};
      memory.current.set(plugin, mergedMemory(before, patch));
      // An answer that CHANGED may change what its plugin's other pages need, so they are asked again.
      if (Object.entries(patch).some(([key, value]) => before[key] !== value)) {
        setRun(state => clearNotNeeded(state, pages, plugin));
        // "Which AI do you want to use?": the pages of every harness left out are not needed in this run (flow-model.ts `applyPicked`).
        const picked = plugin === 'onboarding' ? pickedOf(memory.current.get(plugin) ?? {}) : undefined;
        // A page that already holds an answer (before the run or during it) keeps it: only unanswered pages are passed over.
        if (picked !== undefined)
          setRun(state => applyPicked(state, pages, picked, new Set([...answered, ...answeredKeys()])));
        setMemoryRead(count => count + 1);
      }
    },
    done,
    skip,
    notNeeded,
    next,
    back,
    later,
    shown,
    retry: () => setAttempt(count => count + 1),
    finish: () => {
      // Its last page is answered: the first ferret is there. (That page is this device's own, so nobody else writes it down.)
      const last = pages.find(step => step.key === PROJECT_SETUP_STEP);
      if (last !== undefined) done(last);
      setRun(state => finishRun(state, pages, new Set([...answered, ...answeredKeys()])));
    },
    summary: withRuntimesRead(
      withUnfinished(
        ready === undefined ? [] : summaryOf(ready.flow, { hidden, outcomes, answered, unaskedAnswered, applied }),
        memoryOf,
      ),
      runtimesRead,
    ),
    runtimesRead,
    toSettle,
    redoing,
    retrying: pressed,
    unheard: unheard.size,
    notSaved,
    settled,
    tookOver,
    offers,
    retrySave,
    away,
    machine: targetRow?.machine,
  };
}
