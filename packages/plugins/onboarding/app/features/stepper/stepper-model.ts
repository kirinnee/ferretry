/**
 * THE FIRST-RUN STEPPER, AS DATA (pure): the five things a new machine needs before it is a working fleet, and where each
 * one stands, derived from facts the daemon itself holds. Nothing here is a progress record of ours: a step is done
 * because the machine says so (a passkey exists, the machine has a name, every setup step the plugins declared was answered, a project or
 * a conversation exists), so the stepper
 * cannot disagree with the machine and resuming after a reload needs no bookkeeping.
 *
 * A fact is `true` (it holds), `false` (it does not), `'locked'` (the machine refused the read for want of its unlock: the
 * step is still to do, and its button is Unlock) or `undefined` (the machine could not say: offline, unreadable). An
 * unreadable fact is never guessed: that step is `unknown`, draws no button, and never makes the stepper appear.
 */

export const STEP_IDS = ['pair', 'passkey', 'name', 'setup', 'project'] as const;
type StepperStepId = (typeof STEP_IDS)[number];

const STEP_TITLES: Readonly<Record<StepperStepId, string>> = {
  pair: 'Paired',
  passkey: 'Passkey',
  name: 'Name',
  setup: 'Setup',
  project: 'Project',
};

/** The one short sentence under the step to do now (a card only; "Paired" and the unknown need none). */
export const STEP_SENTENCES: Readonly<Partial<Record<StepperStepId, string>>> = {
  passkey: 'So only you can open this computer from here.',
  name: 'What this computer is called on your devices.',
  setup: 'Choose your coding agents and sign in.',
  project: 'Where your first ferret works.',
};

/** What each fact says; `pair` is not here: a machine this page is drawn for is paired by definition. */
export type StepperFact = boolean | 'locked' | undefined;
export type StepperFacts = { readonly [Id in Exclude<StepperStepId, 'pair'>]: StepperFact };

/** `done` holds · `current` is the one to do now · `next` is open, after the current one · `unknown` could not be read. */
export type StepperState = 'done' | 'current' | 'next' | 'unknown';

export interface StepperStep {
  readonly id: StepperStepId;
  readonly title: string;
  readonly state: StepperState;
  /** The machine wants its unlock before it can say whether this step holds; the step's button is Unlock. */
  readonly locked?: true;
}

export const UNKNOWN_FACTS: StepperFacts = Object.freeze({
  passkey: undefined,
  name: undefined,
  setup: undefined,
  project: undefined,
});

/**
 * The steps in order, each with its state. Exactly one step is `current` while an open step is known. The current
 * step is never chosen past a step that could not be read: a later step picked first would jump back to the earlier one
 * when it answers (a button that moves), so while an EARLIER step is unknown no step is current and nothing is drawn.
 */
export const deriveSteps = (facts: StepperFacts, skipsPasskey = false): readonly StepperStep[] => {
  let currentTaken = false;
  // A machine that asks no passkey (a test instance) has no passkey step: it is never up next, never unread, never offered.
  return STEP_IDS.filter(id => !(skipsPasskey && id === 'passkey')).map((id): StepperStep => {
    const held = id === 'pair' ? true : facts[id];
    const title = STEP_TITLES[id];
    if (held === true) return { id, title, state: 'done' };
    if (held === undefined) {
      currentTaken = true; // nothing after an unknown step may be the one to do yet
      return { id, title, state: 'unknown' };
    }
    const lock = held === 'locked' ? ({ locked: true } as const) : {};
    if (currentTaken) return { id, title, state: 'next', ...lock };
    currentTaken = true;
    return { id, title, state: 'current', ...lock };
  });
};

/** Whether a step is known to be the one to do: the only thing that shows the stepper. All done, or an unread step before the open one, shows nothing. */
export const hasOpenStep = (steps: readonly StepperStep[]): boolean => steps.some(step => step.state === 'current');

/**
 * Whether a step the machine SAID is not done is open (a `false` fact), as opposed to one that is only waiting for an
 * unlock: only the former means the person was ever shown work to do, so only it earns a "set up" card later.
 */
export const hasKnownOpenStep = (steps: readonly StepperStep[]): boolean =>
  steps.some(step => (step.state === 'current' || step.state === 'next') && step.locked !== true);

/**
 * Whether the steps hold the page ALONE (the card): only while Setup itself is open, or not known yet. A passkey, a name or a project
 * left, with Setup done, is a line over Home, and Home stays whole.
 */
export const holdsPage = (steps: readonly StepperStep[]): boolean =>
  hasOpenStep(steps) && steps.find(step => step.id === 'setup')?.state !== 'done';

/**
 * What the line over Home says for the step to do now: how to say it, why (on a screen with room), and the short form of a phone. Only the
 * name and the project: the passkey is asked for under "Needs you" (access) and the line never speaks of it.
 */
const LINE_STEP: Readonly<
  Partial<Record<StepperStepId, { readonly say: string; readonly why: string; readonly short: string }>>
> = {
  name: { say: 'name this computer', why: 'so you can tell it apart on your devices', short: 'a name' },
  project: { say: 'add a project', why: 'where your first ferret works', short: 'a project' },
};

/**
 * The steps the line over Home counts: everything but the passkey, the first one still open becoming the one to do now. Without the passkey
 * nothing open is a line that is not drawn.
 */
export const lineSteps = (steps: readonly StepperStep[]): readonly StepperStep[] => {
  let currentTaken = false;
  return steps
    .filter(step => step.id !== 'passkey')
    .map((step): StepperStep => {
      if (step.state === 'done') return step;
      if (step.state === 'unknown') {
        currentTaken = true;
        return step;
      }
      const state: StepperState = currentTaken ? 'next' : 'current';
      currentTaken = true;
      return { ...step, state };
    });
};

/** "Last step: add a project, where your first ferret works" (the reason after a comma where there is room; a phone: "Last step: a project"), or "2 steps left: ...". */
export const lineWords = (steps: readonly StepperStep[], long: boolean): string => {
  const left = steps.filter(step => step.state === 'current' || step.state === 'next').length;
  const current = steps.find(step => step.state === 'current');
  const words = current === undefined ? undefined : LINE_STEP[current.id];
  const head = left === 1 ? 'Last step' : `${String(left)} steps left`;
  if (words === undefined) return head;
  return long ? `${head}: ${words.say}, ${words.why}` : `${head}: ${words.short}`;
};

/**
 * What the line over Home draws: the steps once everything is done ("This computer is set up"), else the name and the project still to do,
 * or nothing (`undefined`) when only the passkey is left.
 */
export const stepsForLine = (steps: readonly StepperStep[]): readonly StepperStep[] | undefined => {
  if (allDone(steps)) return steps;
  const counted = lineSteps(steps);
  return hasOpenStep(counted) ? counted : undefined;
};

/** Every step is known and done: the moment the stepper may be dismissed (or goes away by itself). */
export const allDone = (steps: readonly StepperStep[]): boolean => steps.every(step => step.state === 'done');

/**
 * One fact's new answer folded into what is known. A `'locked'` answer never erases something already known (what this
 * device remembered, or read before the machine locked): a machine seen set up stays set up while it waits for its unlock,
 * so a configured machine that locks shows nothing here (the shell's own bar offers the unlock).
 */
export const withFact = (known: StepperFacts, key: keyof StepperFacts, fact: StepperFact): StepperFacts => {
  const before = known[key];
  if (fact === 'locked' && typeof before === 'boolean') return known;
  return before === fact ? known : { ...known, [key]: fact };
};
