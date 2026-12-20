/**
 * INTERACTIVE GATE: in a ferret the OWNER drives, the Warden answers only the fixed list of mechanical screens below,
 * and only while the ferret sits idle on one that nobody holds. Everything else is left on screen and told ONCE.
 * (Owner decision 16 Dec 2026; design: https://ferretry-warden.pages.dev, Screens › Interactive ferrets.)
 *
 * This file is the WHOLE rule, as data: {@link INTERACTIVE_ANSWERS} is the design's list, item for item. A reader
 * checks the rule here and nowhere else. Nothing on it is built here: each entry names the reader that already answers
 * that screen in an autonomous ferret (a dialog rule by id, or the command prompt), or says `not-yet` when base has none.
 *
 * ═══ THE GATE ═══
 *
 *   not on the list       → nothing is pressed; the notice path tells the owner once (`dialog-watch.ts`)
 *   on the list, held     → nothing is pressed, nothing is said: a person has the screen (the app's Console open on the
 *                           ferret's own pane, a `tmux attach` client, a side terminal, a browser page, an Accounts hold) — or the
 *                           ferret's own pane could not be read for who is looking at it: unread is held, never "nobody"
 *   on the list, typing   → the same: a person pressed a key a moment ago
 *   on the list, unknown  → nothing is pressed; the owner is told (a hold that cannot be read is never read as clear)
 *   on the list, idle     → answered, and the check is made again before EVERY key
 *
 * Pure.
 */

/** Which reader answers a listed screen in an autonomous ferret on base. */
type InteractiveReader =
  | { readonly kind: 'dialog-rules'; readonly ruleIds: readonly string[] }
  | { readonly kind: 'command-prompt' }
  | { readonly kind: 'auto-move' }
  | { readonly kind: 'not-yet'; readonly why: string };

/** One screen the Warden may answer in an interactive ferret. `item` is the design's own number. */
export interface InteractiveAnswer {
  readonly item: number;
  readonly screen: string;
  readonly answer: string;
  readonly reader: InteractiveReader;
}

/**
 * THE LIST. Adding a row is a design decision, never a code one: a dialog rule that is not named here is never pressed
 * in an interactive ferret, however the harness plugin or the owner wrote it (a taught rule included).
 *
 * Rules left OFF the list on purpose: `claude-dangerous-rm` (a command prompt not judged safe is the owner's),
 * `codex-hooks-review` (hook trust is the owner's) and `codex-hooks-list` (the owner opened that list themselves).
 */
export const INTERACTIVE_ANSWERS: readonly InteractiveAnswer[] = [
  {
    item: 1,
    screen: 'Trust this folder?',
    answer: 'Yes, only for a folder Ferretry made or a known project’s own repo',
    reader: {
      kind: 'not-yet',
      why: 'no screen reader on base: the folder-trust screens stay a notice (their only ways out grant or quit)',
    },
  },
  {
    item: 2,
    screen: 'A login at its limit, or dead',
    answer: 'Move to the same model on another login',
    reader: { kind: 'auto-move' },
  },
  {
    item: 3,
    screen: 'Update or restart notices',
    answer: 'Dismissed; the harness is never installed or restarted',
    reader: { kind: 'dialog-rules', ruleIds: ['codex-update'] },
  },
  {
    item: 4,
    screen: '“Press Enter to continue” with no choice',
    answer: 'Enter once',
    reader: { kind: 'not-yet', why: 'no screen reader on base for a bare “press Enter” screen' },
  },
  {
    item: 5,
    screen: 'Known dialogs with one safe answer',
    answer: 'Dismissed; an offer to switch model or grant something is declined',
    reader: {
      kind: 'dialog-rules',
      ruleIds: [
        'claude-mcp-servers',
        'claude-settings-error',
        'claude-lsp-recommendation',
        'claude-chrome-notice',
        'codex-model-successor',
      ],
    },
  },
  {
    item: 6,
    screen: 'Ferretry’s own text left unsent',
    answer: 'Enter once, only if the box holds exactly what Ferretry typed',
    reader: { kind: 'not-yet', why: 'Mailbox’s tracker owns an unsent send; the Warden has no reader for it' },
  },
  {
    item: 7,
    screen: 'A safe yes/no permission prompt',
    answer: 'Yes, only on a command the same judge as the command prompt finds safe; never a decline',
    reader: { kind: 'command-prompt' },
  },
];

/** The dialog rules an interactive ferret may have pressed, by id. Built from the list; no second copy. */
const LISTED_RULES: ReadonlySet<string> = new Set(
  INTERACTIVE_ANSWERS.flatMap(answer => (answer.reader.kind === 'dialog-rules' ? answer.reader.ruleIds : [])),
);

/**
 * Whether the owner's design lets the Warden press this dialog rule in an interactive ferret: the id is on the list AND
 * the rule is the built-in one (`builtIn`). A rule a person wrote in `warden-dialogs.yaml` that reuses a listed id is a
 * different rule with different keys, and the list was never a decision about it.
 */
export const interactiveMayPress = (ruleId: string, builtIn: boolean): boolean => builtIn && LISTED_RULES.has(ruleId);

/** Whether a ferret is one the owner drives: anything not KNOWN to be autonomous (a record with no mode is the owner's). */
export const isDriven = (mode: 'auto' | 'interactive' | undefined): boolean => mode !== 'auto';

/** What the Warden can prove of one interactive ferret's screen right now. */
export type ScreenState = 'idle' | 'held' | 'typing' | 'unknown';

/** The facts the state is read from; `undefined` is a fact that could not be read. */
export interface ScreenFacts {
  /** Accounts' one yes or no: an input, sign-in approval, plan or copied secret of the owner's is open on it. */
  readonly accountsHold: boolean | undefined;
  /** How many people have a SIDE terminal of its open (a shell the ferret opened). */
  readonly viewers: number | undefined;
  /**
   * How many people have the ferret's OWN pane open: the app's Console, or a `tmux attach` client. `undefined` is a read
   * that failed, and it is HELD, not unknown: the one screen a person is most likely looking at is never read as clear.
   */
  readonly watchers: number | undefined;
  /** How many browser pages it holds (a page may have been handed to the owner, which no port says). */
  readonly pages: number | undefined;
  /** A person pressed a key in its pane within the last few seconds (the runner's own reading). */
  readonly typing: boolean | undefined;
}

/**
 * The screen's state. Held outranks typing outranks unknown: anything of a person's, once seen, wins over what could not
 * be read. `idle` only when every fact is read and clear — the same checks the stuck ladder makes before it types Escape
 * (`ladderHeld`), plus the runner's typing reading.
 */
export function screenState(facts: ScreenFacts): ScreenState {
  if (
    facts.accountsHold === true ||
    (facts.viewers ?? 0) > 0 ||
    (facts.pages ?? 0) > 0 ||
    facts.watchers === undefined ||
    facts.watchers > 0
  )
    return 'held';
  if (facts.typing === true) return 'typing';
  if (
    facts.accountsHold === undefined ||
    facts.viewers === undefined ||
    facts.pages === undefined ||
    facts.typing === undefined
  )
    return 'unknown';
  return 'idle';
}

/** What to do with a LISTED screen in an interactive ferret in this state. */
export const stateAllows = (state: ScreenState): 'press' | 'wait' | 'tell' =>
  state === 'idle' ? 'press' : state === 'unknown' ? 'tell' : 'wait';
