/**
 * THE DRIVEN-FERRET GATE: one table that says, for every check the Warden makes, whether it also runs for a ferret the
 * OWNER drives (`mode !== 'auto'`), and the one proof every key it presses there must pass first.
 *
 * ═══ THE RULE ═══
 *
 * The owner, 24 Dec 2026, 4:06 PM: "login moves, prompts stuck automated messages should STILL be handled by the warden! the
 * only checks that dont go through is 'idle' is ok for interactive, because the user can idle, and its supposed to be
 * long-running". This REPLACES the decision of 16 Dec ("only the fixed list of screens in an interactive ferret"): turned
 * round, everything runs for a driven ferret except the idle family.
 *
 * {@link CHECKS} is the WHOLE rule, as data. Every place that used to read `mode === 'interactive'` asks
 * {@link drivenMayRun} instead; a reader checks the rule here and nowhere else. A row says one of:
 *
 *   `runs`  → the check runs for a driven ferret, behind the screen proof below
 *   `never` → the owner said NO (the idle family, the owner's own browser pages): it runs for an autonomous ferret only
 *   `later` → the owner said yes and it is not built yet, so it still runs for NOBODY driven. A table must not say yes
 *             where the code says no.
 *
 * ═══ THE SCREEN PROOF ═══
 *
 *   held      → nothing is pressed, nothing is said: a person has the screen (the app's Console open on the ferret's own pane,
 *               a `tmux attach` client, a side terminal, a browser page, an Accounts hold) — or the pane could not be read for who
 *               is looking at it: unread is held, never "nobody"
 *   typing    → the same: a person pressed a key a moment ago, or within {@link PERSON_KEY_QUIET_MS} of the last look that saw one
 *   unknown   → nothing is pressed; it is said ONCE (a hold that cannot be read is never read as clear)
 *   idle      → acts, and the check is made again before EVERY key
 *
 * Pure.
 */

/** Which reader performs a check in a driven ferret. */
type CheckReader =
  | { readonly kind: 'dialog-rules'; readonly ruleIds: readonly string[] }
  | { readonly kind: 'command-prompt' }
  | { readonly kind: 'auto-move' }
  | { readonly kind: 'mechanical-prompt' }
  | { readonly kind: 'mailbox' }
  | { readonly kind: 'revive' }
  | { readonly kind: 'not-yet'; readonly why: string };

/** The checks the Warden makes, by the name every caller asks with. */
export type CheckId =
  | 'move-off-login'
  | 'go-on-at-reset'
  | 'go-on-after-signin'
  | 'own-unsent-text'
  | 'stuck-queue'
  | 'trust-folder'
  | 'known-screens'
  | 'press-enter-no-choice'
  | 'safe-command-question'
  | 'start-again'
  | 'dead-monitor-and-waits'
  | 'no-sign-of-life'
  | 'circles-cut-internet'
  | 'idle'
  | 'done-check'
  | 'coaching'
  | 'overdue-report'
  | 'unanswered-question'
  | 'leftover-browsers';

/** Whether a check runs for a driven ferret: yes, no (the owner said so), or not yet built (runs for nobody driven). */
type DrivenRule = 'runs' | 'never' | 'later';

/** One check. `said` is the owner's decision in short, `date` when it was made, `reader` who performs it. */
export interface Check {
  readonly id: CheckId;
  readonly driven: DrivenRule;
  readonly said: string;
  readonly date: string;
  readonly reader?: CheckReader;
}

const SAID = '2026-12-24';
const OWNER_WORDS = 'everything but idle runs for a driven ferret';

/**
 * THE TABLE. Adding or turning a row is a decision of the owner's, never a code one: a dialog rule that is not named in a
 * `dialog-rules` row is never pressed in a driven ferret, however the harness plugin or the owner wrote it (a taught rule
 * included). Rules left OFF on purpose: `claude-dangerous-rm` (a command prompt not judged safe is the owner's),
 * `codex-hooks-review` (hook trust is the owner's) and `codex-hooks-list` (the owner opened that list themselves).
 */
export const CHECKS: readonly Check[] = [
  {
    id: 'move-off-login',
    driven: 'runs',
    said: 'A login at its limit, or signed out: move to the same model on another login',
    date: '2026-12-16',
    reader: { kind: 'auto-move' },
  },
  {
    id: 'go-on-at-reset',
    driven: 'runs',
    said: `Goes on at the limit's reset, once, only if the newest turn was CUT by the limit (the ferret still reads rate_limited a minute after the reset: Claude that goes on by itself clears it) and the owner lets the Warden resume alone (${OWNER_WORDS})`,
    date: SAID,
    reader: { kind: 'auto-move' },
  },
  {
    id: 'go-on-after-signin',
    driven: 'later',
    said: `Goes on after a sign-in, once, only if the newest turn FAILED on the ended login (${OWNER_WORDS}); not built: nothing can prove the turn was cut. The login's sign-in is Logins' level over EVERY live ferret on it (also one sitting at its prompt), the status is rewritten on the restore, and Ferrets reads the ended-login word of a transcript only as a hint, so a ferret whose turn had ended could not be told from one that was cut`,
    date: SAID,
    reader: { kind: 'auto-move' },
  },
  {
    id: 'own-unsent-text',
    driven: 'runs',
    said: 'Ferretry’s own message typed and not sent: Enter once, only if the box holds exactly what Ferretry typed and the send is still owed',
    date: SAID,
    reader: { kind: 'mailbox' },
  },
  {
    id: 'stuck-queue',
    driven: 'runs',
    said: 'Messages stuck in Ferretry’s queue: the same safe re-check, the same single verified Enter',
    date: SAID,
    reader: { kind: 'mailbox' },
  },
  {
    id: 'trust-folder',
    driven: 'later',
    said: '“Trust this folder?” for a known folder: not before the second hold is live (dominik, condition 2)',
    date: SAID,
    reader: { kind: 'mechanical-prompt' },
  },
  {
    id: 'known-screens',
    driven: 'runs',
    said: 'Known dialogs with one safe answer: dismissed; an offer to switch model or grant something is declined',
    date: '2026-12-16',
    reader: {
      kind: 'dialog-rules',
      ruleIds: [
        'codex-update',
        'claude-mcp-servers',
        'claude-settings-error',
        'claude-lsp-recommendation',
        'claude-chrome-notice',
        'codex-model-successor',
      ],
    },
  },
  {
    id: 'press-enter-no-choice',
    driven: 'later',
    said: '“Press Enter to continue” with no choice: Enter once, needs a recorded frame of that screen first',
    date: SAID,
    reader: {
      kind: 'not-yet',
      why: 'needs a recorded frame of that screen first: the production parser never classifies it',
    },
  },
  {
    id: 'safe-command-question',
    driven: 'runs',
    said: 'A safe yes/no permission prompt: yes, only on a command the same judge as the command prompt finds safe; never a decline',
    date: '2026-12-16',
    reader: { kind: 'command-prompt' },
  },
  {
    id: 'start-again',
    driven: 'runs',
    said: 'Dead: start it again',
    date: '2026-12-16',
    reader: { kind: 'revive' },
  },
  {
    id: 'dead-monitor-and-waits',
    driven: 'runs',
    said: `A dead monitor, a declared wait overdue, a wait for a ferret that is gone: SEEN and TOLD to the owner, nothing pressed, started or stopped (${OWNER_WORDS}; \`driven-sightings.ts\`); a driven ferret that died is the \`start-again\` row's`,
    date: SAID,
  },
  {
    id: 'no-sign-of-life',
    driven: 'runs',
    said: `No sign of life in the middle of a turn: SEEN and TOLD to the owner, nothing typed, pressed, started or stopped (${OWNER_WORDS}; dominik, condition 1; the ferret's own work is the clock, never the owner's typing; \`liveness-monitor.ts\`, \`driven-sightings.ts\`)`,
    date: SAID,
  },
  {
    id: 'circles-cut-internet',
    driven: 'later',
    said: `Runs in circles, a cut internet in the middle of a turn (${OWNER_WORDS})`,
    date: SAID,
  },
  {
    id: 'idle',
    driven: 'never',
    said: 'Idle is the owner’s: a driven ferret may idle, it is long-running',
    date: SAID,
  },
  {
    id: 'done-check',
    driven: 'never',
    said: '“Are you done?” and stop when finished: not for a driven ferret',
    date: SAID,
  },
  { id: 'coaching', driven: 'never', said: 'Coaching of a request: not for a driven ferret', date: SAID },
  { id: 'overdue-report', driven: 'never', said: 'An overdue report: not for a driven ferret', date: SAID },
  {
    id: 'unanswered-question',
    driven: 'never',
    said: 'An unanswered question read as “nobody looks”: not for a driven ferret',
    date: SAID,
  },
  {
    id: 'leftover-browsers',
    driven: 'never',
    said: 'Leftover browsers of a driven ferret may be the owner’s own pages: left alone',
    date: SAID,
  },
];

/** The row of one check. Total: every {@link CheckId} has exactly one. */
export function checkOf(id: CheckId): Check {
  const row = CHECKS.find(check => check.id === id);
  if (row === undefined) throw new Error(`the driven-ferret table has no row for ${id}`);
  return row;
}

/**
 * Whether a check runs for a ferret in this mode. An autonomous ferret is exactly as before (every check runs); a driven one
 * (anything not KNOWN to be autonomous: a record with no mode is the owner's) runs it only on a `runs` row.
 */
export const drivenMayRun = (id: CheckId, mode: 'auto' | 'interactive' | undefined): boolean =>
  mode === 'auto' || checkOf(id).driven === 'runs';

/** How long after the last look that saw a person's key a driven ferret's screen still reads as theirs (nella: one constant). */
export const PERSON_KEY_QUIET_MS = 60_000;

/** The dialog rules a driven ferret may have pressed, by id. Built from the table; no second copy. */
const LISTED_RULES: ReadonlySet<string> = new Set(
  CHECKS.flatMap(check =>
    check.driven === 'runs' && check.reader?.kind === 'dialog-rules' ? check.reader.ruleIds : [],
  ),
);

/**
 * Whether the table lets the Warden press this dialog rule in a driven ferret: the id is on a `runs` row AND the rule is
 * the built-in one (`builtIn`). A rule a person wrote in `warden-dialogs.yaml` that reuses a listed id is a different rule
 * with different keys, and the table was never a decision about it.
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
export function screenState(
  facts: ScreenFacts,
  /**
   * `sideTerminalsHold: false` is the one reader that answers a safe command question: a SIDE terminal is another pane, shown or not, not a
   * person at the ferret's own. The count must still be READ (an unread one is `unknown`); every other act keeps it as a hold.
   */
  options: { readonly sideTerminalsHold?: boolean } = {},
): ScreenState {
  if (
    facts.accountsHold === true ||
    (options.sideTerminalsHold !== false && (facts.viewers ?? 0) > 0) ||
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

/**
 * A screen that reads `idle` still reads as a person's while the last key a look saw of theirs is younger than
 * {@link PERSON_KEY_QUIET_MS}: the runner's own typing reading covers only the last few seconds. Any other state is unchanged.
 */
export const afterPersonKey = (state: ScreenState, lastKeyAtMs: number | undefined, nowMs: number): ScreenState =>
  state === 'idle' && lastKeyAtMs !== undefined && nowMs - lastKeyAtMs < PERSON_KEY_QUIET_MS ? 'typing' : state;
