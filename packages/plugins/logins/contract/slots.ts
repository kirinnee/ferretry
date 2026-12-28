import type { LoginBudget } from './wire.ts';

/**
 * THE SLOTS LOGINS FILLS ON RUNTIMES' ADD RUNTIME PAGE.
 *
 * Runtimes owns the two names and their props (its contract/slots.ts: `runtimes.add-runtime-login`, which takes
 * `{ onAdded(id) }`, and `runtimes.add-runtime-sign-in`, which takes `{ harness, onSignedIn() }` and names the login as
 * its `subject`). The names are written here because Runtimes already needs Logins, so Logins cannot import Runtimes'
 * contract; the shell's slot test pairs the two. A panel answers only with a login's id or a bare "signed in": no token
 * and no secret ever reaches the page that mounts it.
 */

/** Under the Add runtime page's login list: the add-login panel. */
export const ADD_RUNTIME_LOGIN_SLOT = 'runtimes.add-runtime-login' as const;
/** Under a picked login that needs sign-in: that login's sign-in panel. */
export const ADD_RUNTIME_SIGN_IN_SLOT = 'runtimes.add-runtime-sign-in' as const;

/** Every slot of Runtimes' page that Logins contributes a panel to. */
export const LOGINS_CONTRIBUTED_SLOTS = [ADD_RUNTIME_LOGIN_SLOT, ADD_RUNTIME_SIGN_IN_SLOT] as const;

/**
 * THE SLOT LOGINS OFFERS ON EACH LOGIN'S CARD AND PAGE (§5.2: plugin screens offer their own, named `<plugin>.<name>`).
 *
 * Under a login's quota bars: where the login stands against its spend budget (v4 drew "$/day" and "$/week" bars
 * there). The budget, its meter and its wording are Usage's (docs/budgets.md), and Logins cannot import Usage, so the
 * card OFFERS this slot and mounts whatever panel an installed plugin contributes; with none, or with no budget on the
 * login, nothing is drawn. The panel's `subject` is the login's id. The props are plain data.
 */
export const LOGIN_METER_SLOT = 'logins.login-meter' as const;

/** What the login-meter slot hands its panels, besides the shell's `subject` (the login's id). */
export interface LoginMeterSlotProps {
  /** The login's budget and where it stands, as the daemon's list carries it. */
  readonly budget: LoginBudget;
  /** The machine's name, which the spend is said to be on ("Spent on <machine> only"). */
  readonly machineName: string;
}

/**
 * THE SLOT LOGINS OFFERS FOR A SIGN-IN THE MACHINE ITSELF HOLDS (Google Antigravity): it has no login record, so neither the list nor
 * `quotaTogether` knows it. The tool's own plugin draws what is left on it, on the Logins list and under Status, and nothing where it
 * cannot say that the machine is signed in.
 */
export const MACHINE_LEFT_SLOT = 'logins.machine-left' as const;

/** What the machine-left slot hands its panels. */
export interface MachineLeftSlotProps {
  /** Where it stands: a card among the logins, or a block among the makers of Status. */
  readonly look: 'list' | 'status';
  /** Told the tool's key and whether its panel draws anything now: the page counts it, and names it nowhere as one without numbers. */
  readonly onShown: (tool: string, shown: boolean) => void;
}

/**
 * THE SLOT LOGINS OFFERS ON A SIGN-IN WHOSE TOOL IS NOT ON THE MACHINE: the panel that installs it. The install is Runtimes'
 * (its plan, its route, its step-up), and Logins cannot import Runtimes, so the ended sign-in OFFERS this slot and mounts
 * whatever is contributed; with none, "Look again" stands alone. The props are plain data and one callback.
 */
export const MISSING_TOOL_SLOT = 'logins.missing-tool' as const;

/** What the missing-tool slot hands its panels. */
export interface MissingToolSlotProps {
  /** The tool's key (`claude-code`, `codex`). */
  readonly harness: string;
  /** Its name for a person. */
  readonly label: string;
  /** Told, carrying nothing, once the tool is on the machine: the sign-in starts again by itself. */
  readonly onInstalled: () => void;
  /**
   * Told whether the tool is on the machine, each time the card has looked (it draws nothing for a tool that is here), and
   * `undefined` when the machine could not be looked at (nothing is known: it is NOT "missing"). A card around the panel uses it to
   * show the tool's own sign-in once the tool is here, or when nothing could be read. Optional: a caller that does not care leaves it out.
   */
  readonly onChecked?: (here: boolean | undefined) => void;
  /** The panel draws its button quiet (secondary): the page already has another card, and a page has ONE primary button. */
  readonly quiet?: boolean;
  /** The plain look for a ROW of a list that already says "not installed": no frame and no second title above a plan (the card's own words all stay). */
  readonly bare?: boolean;
  /** Told whether the card has an install running, each time that changes: a row's badge can say "Installing…" while it does. Optional. */
  readonly onWorking?: (working: boolean) => void;
}

export function isMissingToolSlotProps(props: unknown): props is MissingToolSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const { harness, label, onInstalled, onChecked, quiet, bare, onWorking } = props as Record<string, unknown>;
  return (
    typeof harness === 'string' &&
    typeof label === 'string' &&
    typeof onInstalled === 'function' &&
    (onChecked === undefined || typeof onChecked === 'function') &&
    (quiet === undefined || typeof quiet === 'boolean') &&
    (bare === undefined || typeof bare === 'boolean') &&
    (onWorking === undefined || typeof onWorking === 'function')
  );
}

/**
 * THE SLOT LOGINS OFFERS ON A LOGIN'S OWN PAGE FOR WHAT CAN USE IT. Which harnesses are on the machine, and what each is called there,
 * is Runtimes' to say, so the page hands over the keys and Runtimes draws the line; with Runtimes off nothing can use a login.
 */
export const WORKS_WITH_SLOT = 'logins.works-with' as const;

/** What the works-with slot hands its panels. */
export interface WorksWithSlotProps {
  /** The keys of the harnesses that can use the login (`claude-code`, `codex`, `opencode`). */
  readonly harnesses: readonly string[];
  /** The login's id, when the page wants the account's own two sections ("Used by", "Use it with") rather than the one line. */
  readonly loginId?: string;
  /** What the page calls the account. */
  readonly name?: string;
  /** The agents to OFFER newly (the daemon's `offeredFor`, narrower than `harnesses`); absent: `harnesses` is what is offered. */
  readonly offeredFor?: readonly string[];
  /** The one plain line to say under an agent whose use of this account the maker's plan does not allow (`planWarnings`); absent: none. */
  readonly planWarnings?: Readonly<Record<string, string>>;
}

export function isWorksWithSlotProps(props: unknown): props is WorksWithSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const { harnesses, loginId, name, offeredFor, planWarnings } = props as Record<string, unknown>;
  return (
    Array.isArray(harnesses) &&
    harnesses.every(each => typeof each === 'string') &&
    (loginId === undefined || typeof loginId === 'string') &&
    (name === undefined || typeof name === 'string') &&
    (offeredFor === undefined || (Array.isArray(offeredFor) && offeredFor.every(each => typeof each === 'string'))) &&
    (planWarnings === undefined ||
      (typeof planWarnings === 'object' &&
        planWarnings !== null &&
        Object.values(planWarnings).every(each => typeof each === 'string')))
  );
}

/**
 * THE TWO SLOTS LOGINS FILLS IN A HARNESS'S FIRST-RUN SEGMENT (r10 O7/O10).
 *
 * One per tool that has an own sign-in flow (`claude-code.sign-in`, `codex.sign-in`), mounted inline by Onboarding's
 * "Sign in" page for a ticked tool with no login; Logins draws the sign-in there, because the sign-in is Logins'. The props
 * are plain: `{ onSignedIn(), onAct, autoStart }` and nothing comes back but "signed in" — no token, code or address ever
 * reaches the page that mounts the panel.
 */
export const CLAUDE_CODE_SIGN_IN_SLOT = 'claude-code.sign-in' as const;
export const CODEX_SIGN_IN_SLOT = 'codex.sign-in' as const;
export const HARNESS_SIGN_IN_SLOTS = [CLAUDE_CODE_SIGN_IN_SLOT, CODEX_SIGN_IN_SLOT] as const;

/**
 * THE SLOT LOGINS OFFERS WHEN A LOGIN IS REMOVED WHILE RUNTIMES STILL USE IT. Which runtimes those are, which other logins could carry
 * them and what a move or a removal does is Runtimes' (its `credential.remove` carries the move and the removal in ONE apply), and
 * Logins cannot import Runtimes, so the card OFFERS this slot and mounts whatever is contributed; with none, the daemon's sentence
 * and "Keep it" stand alone. The props are plain data and two callbacks: nothing but "removed" or "kept" comes back.
 */
export const REMOVE_IN_USE_SLOT = 'logins.remove-in-use' as const;

/** What the remove-in-use slot hands its panels. */
export interface RemoveInUseSlotProps {
  /** The login's id. */
  readonly loginId: string;
  /** The login's name as its card says it. */
  readonly name: string;
  /** Told, carrying nothing, once the daemon removed the login (the runtimes it moved or removed went with the same apply). */
  readonly onRemoved: () => void;
  /** Told, carrying nothing, when the person keeps the login. */
  readonly onKeep: () => void;
}

export function isRemoveInUseSlotProps(props: unknown): props is RemoveInUseSlotProps {
  if (typeof props !== 'object' || props === null) return false;
  const { loginId, name, onRemoved, onKeep } = props as Record<string, unknown>;
  return (
    typeof loginId === 'string' &&
    typeof name === 'string' &&
    typeof onRemoved === 'function' &&
    typeof onKeep === 'function'
  );
}
