/**
 * THE SETUP FLOW AS DATA (pure: no React, no storage, no clock): which pages the run walks, where it is, and what the
 * progress bar says. `flatten.ts` decides the order of every declared step; this file decides what a RUN does with it:
 *
 *   - a page already answered BEFORE the run (a daemon step the machine recorded, a client step left for later) is not
 *     asked again: the run resumes at the first unanswered page;
 *   - a page that skips itself while the run is going (`StepHost.skip`) is `gone` for the rest of the run: never counted,
 *     never landed on by Back;
 *   - Back goes to the page the person actually came from (the trail), not to the one before it in the list;
 *   - a page that is NOT NEEDED for this run (`StepHost.notNeeded`, contract rule 7) is passed over in both directions, is
 *     never counted, and is never recorded: it is a mark of this run only, cleared whenever its plugin's segment memory
 *     changes so the page is asked again.
 *
 * The position is a step KEY (`<plugin>.<step>`), never an index, so a step list that changes under a run cannot move it.
 */
import type { StepState } from '../../../contract/index.ts';
import { askableSteps, type Flow, type FlowStep } from '../../lib/index.ts';
import type { SummaryStep } from '../../views/steps-screen.tsx';

/** The place after the last page. */
export const END = 'end' as const;
export type Place = string | typeof END;

export interface RunState {
  readonly at: Place;
  /** The pages the person came through, oldest first (what Back pops). */
  readonly trail: readonly string[];
  /** Pages that skipped themselves during this run. */
  readonly gone: ReadonlySet<string>;
  /** Pages that said they are not needed for this run, given the answers so far (cleared when their plugin's memory changes). */
  readonly notNeeded: ReadonlySet<string>;
  /**
   * Pages of a harness the picker left out that ALREADY hold an answer: passed over like a not-needed page, but never a mark, so
   * the end of the run never tells the machine `skipped` over their saved state (see `applyPicked`).
   */
  readonly aside: ReadonlySet<string>;
  /** Which way the last move went: the page slides in from that side. */
  readonly direction: 'forward' | 'back';
  /** Counts the moves of this run: a callback a page handed out is good only for the visit it was made in (see use-setup-flow.ts). */
  readonly visit: number;
}

/** Every page the flow could mount, in flow order: the machine's, then this device's. */
export const pagesOf = (flow: Flow): readonly FlowStep[] => [
  ...askableSteps(flow.daemon),
  ...askableSteps(flow.client),
];

/** A daemon step the machine recorded an answer for, or a client step left for later, was answered before this run. */
export const isAnsweredBefore = (step: FlowStep, later: ReadonlySet<string>): boolean =>
  step.phase === 'daemon' ? step.state !== undefined && step.state !== 'pending' : later.has(step.key);

/** "Which AI do you want to use?": its answer (the pick) is memory of one run, never stored (see `answeredBefore`). */
export const AGENTS_KEY = 'onboarding.agents';

/**
 * The keys of the pages answered before the run starts.
 *
 * The picker is the one page whose answer is NOT kept: the machine records only that it was answered, and the pick itself lives
 * in the run's memory. So a run that resumes while a harness page is still unanswered has lost the pick (a Codex-only run would
 * walk the pending Claude pages): the picker is asked again, and what is picked decides which harness pages the run walks.
 */
export const answeredBefore = (
  pages: readonly FlowStep[],
  later: ReadonlySet<string>,
  installed: readonly { readonly key: string }[],
): ReadonlySet<string> => {
  const answered = new Set(pages.filter(page => isAnsweredBefore(page, later)).map(page => page.key));
  const harnesses = new Set(installed.map(harness => harness.key));
  const resumed = pages.some(page => page.phase === 'daemon' && harnesses.has(page.plugin) && !answered.has(page.key));
  if (resumed) answered.delete(AGENTS_KEY);
  return answered;
};

const NONE: ReadonlySet<string> = new Set();

/**
 * OFFERS: device pages that are held out to a run that is going on anyway, never a reason to open one. A setup that was
 * finished before (every other page answered, or passing itself over) must not be pulled back for a page added later, so an
 * offer is walked only when the run drew a page before it, or this device already left project setup unfinished for this
 * machine (the "project setup shown" mark of `project-resume.ts`, also written when the offer is truly drawn): a person who
 * closed the browser on the offer comes back to it. A page that passes ITSELF over unanswered (the first ferret on a machine
 * that has a project) leaves no mark, so a finished setup stays closed. An offer answered or skipped once is never asked again.
 */
const OFFERS: ReadonlySet<string> = new Set(['projects.github']);
export const isOffer = (key: string): boolean => OFFERS.has(key);

/**
 * Whether the offer page at `key` is passed over now: nothing was drawn before it in this run (`drawn`), this device holds no
 * unfinished project setup for this machine (`resumed`), and the run has no first ferret left to ask (`firstFerretLeft`: a run that
 * still asks it also draws GitHub, so a person who closed the browser one page before meets it once).
 */
export const passesOffer = (
  key: string,
  drawn: ReadonlySet<string>,
  resumed: boolean,
  firstFerretLeft: boolean,
): boolean => isOffer(key) && drawn.size === 0 && !resumed && !firstFerretLeft;

/** Every page the run does not draw: the ones it gave up on and the ones marked not needed. */
export const passedOver = (state: Pick<RunState, 'gone' | 'notNeeded' | 'aside'>): ReadonlySet<string> =>
  state.notNeeded.size === 0 && state.aside.size === 0
    ? state.gone
    : new Set([...state.gone, ...state.notNeeded, ...state.aside]);

const liveAfter = (
  pages: readonly FlowStep[],
  skipped: ReadonlySet<string>,
  gone: ReadonlySet<string>,
  from: number,
): Place => pages.slice(from).find(page => !skipped.has(page.key) && !gone.has(page.key))?.key ?? END;

/** The start of a run: the first page nobody answered yet, or the end when everything was (an offer alone never starts one). */
export const startRun = (pages: readonly FlowStep[], answered: ReadonlySet<string>): RunState => ({
  at: pages.some(page => !answered.has(page.key) && !isOffer(page.key)) ? liveAfter(pages, answered, NONE, 0) : END,
  trail: [],
  gone: NONE,
  notNeeded: NONE,
  aside: NONE,
  direction: 'forward',
  visit: 0,
});

/** Moves on from the current page to the next one still to ask. At the end it stays at the end. */
export function advance(state: RunState, pages: readonly FlowStep[], answered: ReadonlySet<string>): RunState {
  if (state.at === END) return state;
  const index = pages.findIndex(page => page.key === state.at);
  const at = liveAfter(pages, answered, passedOver(state), index + 1);
  return { ...state, at, trail: [...state.trail, state.at], direction: 'forward', visit: state.visit + 1 };
}

/** The run is over and nothing more is asked: every page without an answer is passed over (rule 7), and the run stands at its end. */
export const finishRun = (state: RunState, pages: readonly FlowStep[], answered: ReadonlySet<string>): RunState => ({
  ...state,
  at: END,
  trail: [],
  notNeeded: new Set([...state.notNeeded, ...pages.map(page => page.key).filter(key => !answered.has(key))]),
  direction: 'forward',
  visit: state.visit + 1,
});

/** Goes back to the page the person came from, passing none that has gone since. At the first page it stays. */
export function retreat(state: RunState): RunState {
  const trail = [...state.trail];
  const hidden = passedOver(state);
  let back = trail.pop();
  while (back !== undefined && hidden.has(back)) back = trail.pop();
  return back === undefined ? state : { ...state, at: back, trail, direction: 'back', visit: state.visit + 1 };
}

/**
 * A page that decided not to show: it is gone for the rest of the run, and if it is the one on screen the run moves on
 * WITHOUT putting it on the trail (Back must not land on a page that draws nothing).
 */
export function dropPage(
  state: RunState,
  pages: readonly FlowStep[],
  answered: ReadonlySet<string>,
  key: string,
): RunState {
  if (state.gone.has(key)) return state;
  const gone = new Set(state.gone).add(key);
  if (state.at !== key) return { ...state, gone };
  const index = pages.findIndex(page => page.key === key);
  return {
    ...state,
    gone,
    at: liveAfter(pages, answered, passedOver({ ...state, gone }), index + 1),
    direction: 'forward',
    visit: state.visit + 1,
  };
}

/**
 * A page that is not needed for THIS run: marked, and if it is the one on screen the run passes over it WITHOUT putting
 * it on the trail, in the direction it was travelling (a page reached by Back that is no longer needed sends the person
 * on back to the page before it, or forward when there is none). Nothing is recorded: the mark lives in the run only.
 */
export function markNotNeeded(
  state: RunState,
  pages: readonly FlowStep[],
  answered: ReadonlySet<string>,
  key: string,
): RunState {
  if (state.notNeeded.has(key)) return state;
  const marked = { ...state, notNeeded: new Set(state.notNeeded).add(key) };
  if (state.at !== key) return marked;
  if (state.direction === 'back') {
    const earlier = retreat(marked);
    if (earlier !== marked) return earlier;
  }
  const index = pages.findIndex(page => page.key === key);
  return {
    ...marked,
    at: liveAfter(pages, answered, passedOver(marked), index + 1),
    direction: 'forward',
    visit: state.visit + 1,
  };
}

/**
 * The plugin's segment memory changed: the pages of that plugin the run has not passed yet (the page on screen and the
 * ones after it) are asked again, so none of THEIR marks stands. A mark BEHIND the page on screen stays: nothing the run
 * can do from here goes back to that page (Back lands on shown pages, and a change made on an earlier page clears it then),
 * so a later page leaving its own memory (a scan key) must not bring a passed-over page back into the count.
 */
export function clearNotNeeded(state: RunState, pages: readonly FlowStep[], plugin: string): RunState {
  if (state.notNeeded.size === 0) return state;
  const here = state.at === END ? pages.length : pages.findIndex(page => page.key === state.at);
  const stays = new Set(
    [...state.notNeeded].filter(key => {
      const index = pages.findIndex(page => page.key === key);
      return pages[index]?.plugin !== plugin || index < here;
    }),
  );
  return stays.size === state.notNeeded.size ? state : { ...state, notNeeded: stays };
}

/** The segments the person picked ("Which AI do you want to use?"): the plugins whose pages the run walks and the ones it leaves out. */
export interface Picked {
  readonly on: readonly string[];
  readonly off: readonly string[];
}

const idsOf = (list: unknown): readonly string[] =>
  typeof list === 'string' && list !== '' ? list.split(',').filter(id => id !== '') : [];

/** What the picker left in Onboarding's run memory (`agentsOn` / `agentsOff`), or `undefined` when nothing was picked in this run. */
export function pickedOf(memory: Readonly<Record<string, unknown>>): Picked | undefined {
  if (typeof memory.agentsOn !== 'string' || typeof memory.agentsOff !== 'string') return undefined;
  return { on: idsOf(memory.agentsOn), off: idsOf(memory.agentsOff) };
}

/**
 * The picker's answer reaches the whole run: every daemon page of an unpicked segment is marked not needed (passed over in both
 * directions, never counted, never recorded: rule 7), and a segment that is picked again loses the mark so its pages are asked
 * again. A mark the pages made themselves in a picked segment is dropped too (its plugin's answers are asked again, as for any
 * changed answer); a page that still passes over calls `notNeeded()` when it mounts. A page that already holds an answer
 * (`answered`: before the run or during it) is NEVER marked: its saved state and linked sign-in stand whatever the pick says.
 */
export function applyPicked(
  state: RunState,
  pages: readonly FlowStep[],
  picked: Picked,
  answered: ReadonlySet<string> = NONE,
): RunState {
  const on = new Set(picked.on);
  const off = new Set(picked.off);
  const pluginOf = new Map(pages.map(page => [page.key, page.plugin] as const));
  const marks = new Set([...state.notNeeded].filter(key => !on.has(pluginOf.get(key) ?? '')));
  // An answered page of a segment left out is only walked past (`aside`): it is no mark, so nothing is ever told to the machine.
  const aside = new Set([...state.aside].filter(key => !on.has(pluginOf.get(key) ?? '')));
  for (const page of pages)
    if (page.phase === 'daemon' && off.has(page.plugin) && page.key !== state.at)
      (answered.has(page.key) ? aside : marks).add(page.key);
  const sameOf = (next: ReadonlySet<string>, was: ReadonlySet<string>): boolean =>
    next.size === was.size && [...next].every(key => was.has(key));
  return sameOf(marks, state.notNeeded) && sameOf(aside, state.aside) ? state : { ...state, notNeeded: marks, aside };
}

/**
 * The segment-memory key a page sets (`step.remember({ unfinished: true })`) when it was shown and the person moved on with
 * nothing decided there (Lessons with neither card picked, Shells without nix): its step stays "left for later" on the
 * closing page instead of ticking, and a page that is settled sets it back to `false`. Memory is per plugin and this run only.
 */
export const UNFINISHED_KEY = 'unfinished';

/**
 * The summary as the pages' own memory leaves it: a step answered `done` by a plugin that says it is unfinished is left for later.
 * A step the setup never asks (`asked: false`) is exempt: nobody was shown it, so there is nothing the person left undone.
 */
export const withUnfinished = (
  summary: readonly SummaryStep[],
  memoryOf: (plugin: string) => Readonly<Record<string, unknown>>,
): readonly SummaryStep[] =>
  summary.map(step =>
    step.asked !== false && step.state === 'done' && memoryOf(step.plugin)[UNFINISHED_KEY] === true
      ? { ...step, state: 'later' }
      : step,
  );

/** The bar's label for every client page: they read as one stage, "This device". */
const DEVICE_LABEL = 'This device';

/** Device pages of these plugins are not "This device": project setup (the flow's last page) is named by its own group. */
const OWN_DEVICE_SEGMENT: ReadonlySet<string> = new Set(['projects']);

export interface ProgressRead {
  readonly segments: readonly { readonly id: string; readonly label: string }[];
  /** The id of the segment (page) on screen: the key of the page. */
  readonly current: string;
  /** The place of the page on screen among the pages counted. */
  readonly step: number;
  /** The pages counted: every page the answers so far imply (see `progressOf`). */
  readonly of: number;
  /** Every segment is one page, so the words say "Step n of m" (see `StepProgress`). */
  readonly pages: true;
  /**
   * What comes after this page, said as "— next: <label>": the next counted page's segment label, or its own title when it
   * is in the same segment as this one (two pages named "Claude Code" are no direction). Absent on the last page.
   */
  readonly nextLabel?: string;
}

/**
 * The counter for the page on screen: ONE reading for the words and the bar. The bar has one segment per counted page, so
 * "page n of m" is the lit segment's place among m segments, and the two can never disagree.
 *   - m is the FULL set of pages the answers so far imply, in flow order: every page that is not answered before the run, not
 *     in `excluded` (the pages the answers foresee passing over, the pages of a harness not picked) and not an offer. A page
 *     that passes itself over WHILE the run goes on (Shells with none, MCP with no servers, an install already there) is still
 *     counted: its segment is simply passed (lit as done, never landed on), so walking forward never changes m.
 *   - n is the lit page's place in that list: going forward it only grows (a passed page makes it jump over its segment), and
 *     only Back lowers it.
 *   - m changes ONLY when the person changes an answer that adds or removes pages (ticking Codex in "Which AI", choosing what to
 *     bring over). Until "Which AI" is answered the pick that is ticked by default is counted.
 *   - an OFFER page (see `isOffer`) counts like any other page, but only when the run has a page of its own to draw before it
 *     (otherwise the run passes it over, `passesOffer`): so the total is the same before and after the person walks up to it.
 * The page on screen always counts.
 */
export function progressOf(
  flow: Flow,
  pages: readonly FlowStep[],
  answered: ReadonlySet<string>,
  excluded: ReadonlySet<string>,
  at: string,
): ProgressRead | undefined {
  const here = pages.find(page => page.key === at);
  if (here === undefined) return undefined;
  const labels = new Map<string, string>();
  for (const segment of flow.daemon) labels.set(segment.plugin, segment.group);
  for (const segment of flow.client)
    if (OWN_DEVICE_SEGMENT.has(segment.plugin)) labels.set(segment.plugin, segment.group);
  const labelOf = (page: FlowStep): string =>
    page.phase === 'client' && !OWN_DEVICE_SEGMENT.has(page.plugin)
      ? DEVICE_LABEL
      : page.phase === 'daemon' && page.group !== undefined
        ? page.group
        : (labels.get(page.plugin) ?? page.plugin);
  const asked = (page: FlowStep): boolean =>
    page.key === here.key || (!answered.has(page.key) && !excluded.has(page.key));
  // An offer is decided by the answers like any page: it counts when the run has a page of its own to draw before it (the run
  // would walk it), never by whether the person has reached it yet, so the total does not move when they walk up to it.
  const counted = pages.filter(
    page =>
      asked(page) &&
      (!isOffer(page.key) || page.key === here.key || pages.some(other => !isOffer(other.key) && asked(other))),
  );
  const upcoming = counted[counted.indexOf(here) + 1];
  const nextLabel =
    upcoming === undefined ? undefined : labelOf(upcoming) === labelOf(here) ? upcoming.title : labelOf(upcoming);
  return {
    segments: counted.map(page => ({ id: page.key, label: labelOf(page) })),
    current: here.key,
    step: counted.indexOf(here) + 1,
    of: counted.length,
    pages: true,
    ...(nextLabel === undefined ? {} : { nextLabel }),
  };
}

/** The default with real authority (autonomous permissions) settles first, and is the closing summary's first row. */
const AUTHORITY_FIRST = 'onboarding.permissions';

/**
 * Pages a person must answer: the frame draws no "Skip for now" on them (Back stays). The question decides how much a ferret may do
 * alone, so "later" would be a silent answer; the page itself makes sure nobody is stuck (it turns Next on when no file can be read
 * or written, and after a save held for the owner). Onboarding's own flow decides this, so no contract changes.
 */
const NO_SKIP: ReadonlySet<string> = new Set([AUTHORITY_FIRST]);
export const canSkip = (key: string): boolean => !NO_SKIP.has(key);
/** A step whose record is always its LAST answer: later replaces done, done replaces later (what is in effect decides, not the first answer). */
export const lastAnswerWins = (key: string): boolean => key === AUTHORITY_FIRST;
/** A done whose answer the page no longer holds (a pick did not take, a tool was added): Back records later, so the record follows the machine. */
export const doneNoLongerHeld = (key: string, how: string | undefined, held: unknown): boolean =>
  lastAnswerWins(key) && how === 'done' && held === undefined;
/** A page's memory after it remembers a patch: a new pick of which AI tools are in use drops the permission answer (it was about other tools). */
export const mergedMemory = <M extends Readonly<Record<string, string | number | boolean | undefined>>>(
  before: M,
  patch: M,
): M => ({
  ...before,
  ...patch,
  ...(patch.agentsOn !== undefined && patch.agentsOn !== before.agentsOn ? { permissionAnswer: undefined } : {}),
});
/** Whether an answer may be written over the one before it: a repeat never, a later one by a final one, a final one only where the last answer wins. */
export const mayRecord = (key: string, before: string | undefined, how: string): boolean =>
  before !== how && (before === undefined || before === 'later' || lastAnswerWins(key));
export const byAuthority = (a: FlowStep, b: FlowStep): number =>
  Number(b.key === AUTHORITY_FIRST) - Number(a.key === AUTHORITY_FIRST);

/** What the summary reads of the run: the pages passed over, how each step ended, and which steps were answered before the run. */
export interface SummaryInput {
  readonly hidden: ReadonlySet<string>;
  readonly outcomes: Readonly<Record<string, StepState>>;
  /** The pages answered before the run (a daemon page the machine recorded, a device page left for later). */
  readonly answered: ReadonlySet<string>;
  /** The `asked: false` steps answered before the run (they are not pages, so `answered` does not hold them). */
  readonly unaskedAnswered: ReadonlySet<string>;
  /** The defaulted steps whose registered save really ran and resolved in this run (and were not taken over since). */
  readonly applied: ReadonlySet<string>;
}

/**
 * The closing summary's steps: the machine's own steps and where each ended, then this device's own pages (set during this run,
 * found on the device ledger, or left for later). A page that skipped itself is not in it; an offer this run never reached is
 * not part of what was set up (nor of what was left); an `asked: false` step says so, so the page lists it as set for the person.
 */
export function summaryOf(
  flow: Flow,
  { hidden, outcomes, answered, unaskedAnswered, applied }: SummaryInput,
): readonly SummaryStep[] {
  // A step the machine recorded `skipped` (a page's own "not needed here", e.g. Claude Code already installed) was passed over,
  // exactly like one hidden in this run: a device that never walked it must not read it as left undone.
  const passedOnMachine = (step: FlowStep): boolean => outcomes[step.key] === undefined && step.state === 'skipped';
  const daemon = flow.daemon.flatMap(segment =>
    segment.steps
      .filter(step => !hidden.has(step.key) && !passedOnMachine(step))
      .map(step => ({
        plugin: step.plugin,
        id: step.id,
        title: step.title,
        group: segment.group,
        phase: 'daemon' as const,
        ...(step.asked === false ? { asked: false as const } : {}),
        ...(step.key in outcomes ? { ranHere: true as const } : {}),
        ...(step.asked === false && applied.has(step.key) ? { appliedHere: true as const } : {}),
        state: outcomes[step.key] ?? step.state ?? 'pending',
      })),
  );
  const unreachedOffer = (step: FlowStep): boolean =>
    isOffer(step.key) && !(step.key in outcomes) && !answered.has(step.key) && !unaskedAnswered.has(step.key);
  const device = flow.client.flatMap(segment =>
    segment.steps
      .filter(step => !hidden.has(step.key) && !unreachedOffer(step))
      .map(step => ({
        plugin: step.plugin,
        id: step.id,
        title: step.title,
        group: segment.group,
        phase: 'client' as const,
        ...(step.asked === false ? { asked: false as const } : {}),
        ...(step.asked === false && applied.has(step.key) ? { appliedHere: true as const } : {}),
        state:
          outcomes[step.key] ??
          (step.skip === 'already-set'
            ? 'found'
            : answered.has(step.key) || unaskedAnswered.has(step.key)
              ? 'later'
              : 'pending'),
      })),
  );
  return [...daemon, ...device];
}
