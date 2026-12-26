/**
 * `config/accounts.yaml` (today's `config/account-defaults.yaml`) as the owner's account acts use it
 * (docs/config-files.md): one line written (`PUT /v1/accounts/defaults`), the lines an account's delete, merge or
 * rename moves, and the warnings for a line the daemon cannot make sense of.
 *
 * EVERY CHANGE TO THE FILE IS HELD for the owner when anyone else makes it, because the card says "Default for
 * ferretry" in the owner's name. The two doors in this class are the owner's own acts, so they are written as the
 * owner's own amendment and are in effect at once (S79).
 *
 * The lines are READ through the kernel's config port. The owner's own amendment is the kernel's config write
 * (`ConfigPort.write`), behind the {@link AccountDefaultsWriter} injected here.
 */
import { DOCKER_SIGN_IN_WORDS, type DockerSignInState, type DockerSignInView } from '../../contract/docker-sign-in.ts';
import { repointAccountSwitches, withAccountSwitch, withoutAccountSwitch } from '../../contract/account-switch.ts';
import { type SignInRuleSuspension, signInRuleSuspensionWords } from '../../contract/routes/index.ts';
import type { AccountSwitch } from '../../contract/wire.ts';
import {
  type AccountDefaultLine,
  type AccountSwitchesView,
  type AccountDefaultsFile,
  type AccountDefaultsRepoint,
  type AccountId,
  accountDefaultLines,
  accountDefaultScopeWords,
  placeHosts,
  repointAccountDefaults,
  withAccountDefault,
} from '../../contract/routes/index.ts';
import type { AccountListing } from './accounts.ts';
import type { ProjectInfo } from './sign-in-context.ts';

/** The file's path under `config/`, as every sentence names it. */
export const DEFAULTS_PATH = 'accounts.yaml';

/** One thing wrong with a line, as a status warning says it (today's `ConfigIssue`). */
export interface ConfigIssue {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly fix?: string;
}

/** The file is there but does not check: an owner act will not write over a file somebody is still fixing. */
export class AccountDefaultsFileBroken extends Error {
  /** `said` is the kernel's own sentence when it refused the write (a link, a file that is not UTF-8): it names the real cause. */
  constructor(
    readonly issues: readonly ConfigIssue[],
    said?: string,
  ) {
    super(said ?? `${DEFAULTS_PATH} does not check, so it was not changed; fix it first`);
    this.name = 'AccountDefaultsFileBroken';
  }
}

/** The switch is for an account that does not exist. */
export class AccountSwitchUnknown extends Error {
  constructor(readonly account: string) {
    super(`there is no account ${account}`);
    this.name = 'AccountSwitchUnknown';
  }
}

/** The switch is for an archived account: unarchive it first. */
export class AccountSwitchArchived extends Error {
  constructor(readonly account: string) {
    super(`${account} is archived, so ferrets never use it; unarchive it first`);
    this.name = 'AccountSwitchArchived';
  }
}

/** Use automatically is turned on only by the account's rule and its passkey; the switch write alone never does it. */
export class AccountSwitchNeedsRule extends Error {
  constructor(readonly account: string) {
    super(`using ${account} automatically needs your passkey on its sign-in: choose Use automatically in the app`);
    this.name = 'AccountSwitchNeedsRule';
  }
}

/** The switch is Never: it is changed to Ask first before it can be turned on. */
export class AccountSwitchIsNever extends Error {
  constructor(readonly account: string) {
    super(`${account} is set to Never: change it to Ask first, then to Use automatically`);
    this.name = 'AccountSwitchIsNever';
  }
}

/**
 * THE ACCOUNT'S PAGE RULE, as the switch reads and ends it (W1-12). Bound late by the composition root, because the rule
 * service is built after the account store. Unbound, no account reads Use automatically from a rule.
 */
export interface SwitchRulePort {
  state(
    account: AccountId,
  ):
    | { readonly kind: 'auto'; readonly codes: boolean }
    | { readonly kind: 'paused'; readonly because: SignInRuleSuspension }
    | undefined;
  /** Ends the account's rule at once (no passkey: it only takes away). Rejects when it cannot. */
  retire(account: AccountId): Promise<void>;
}

/** Docker sign-in cannot be turned on here: this machine is not Linux. */
export class DockerSignInUnsupported extends Error {
  constructor() {
    super(DOCKER_SIGN_IN_WORDS.refusedLinuxOnly);
    this.name = 'DockerSignInUnsupported';
  }
}

/** The line cannot be written: the account does not exist, or has no sign-in on that key. */
export class AccountDefaultNotUsable extends Error {
  constructor(
    readonly account: string,
    readonly key: string,
  ) {
    super(`${account} has no sign-in on ${key}, so it cannot be its default; add that sign-in first`);
    this.name = 'AccountDefaultNotUsable';
  }
}

/**
 * The owner's own amendment of the file: `edit` applied to the lines in effect, and to a ferret's held suggestion too
 * when one waits, as ONE queued step of the configuration service. A file that does not check is refused when `broken`
 * is `refuse` (raising {@link AccountDefaultsFileBroken}) and only the version in effect is corrected when `record`.
 */
export interface AccountDefaultsWriter {
  /** `follows`: the edit only moves lines to follow an account act (rename, merge, delete), never a new choice of the owner's. */
  amend(
    edit: (file: AccountDefaultsFile) => AccountDefaultsFile,
    broken: 'refuse' | 'record',
    follows?: true,
  ): Promise<void>;
}

export interface AccountDefaultsDeps {
  /** The lines in effect: what the owner confirmed, never a ferret's held suggestion. */
  readonly inEffect: () => AccountDefaultsFile | undefined;
  readonly writer: AccountDefaultsWriter;
  /** The accounts and sign-ins, to refuse a line that could never be used. */
  readonly listing: () => Promise<AccountListing>;
  /** The registered board projects, to say which `projects:` line names none or more than one. */
  readonly projects?: () => Promise<readonly ProjectInfo[]>;
  /** Docker sign-in now: `on`, `off`, or `linux-only` (a broken file reads off). */
  readonly dockerSignIn?: () => DockerSignInState;
  /** Which docker would run, by path, found without starting anything; absent: none is known. */
  readonly dockerProgram?: () => Promise<DockerSignInView['program']>;
  /** The handles of ARCHIVED accounts (W3-1): they read as Never whatever the file says. Absent: none is archived. */
  readonly archived?: () => Promise<ReadonlySet<AccountId>>;
}

export class AccountDefaults {
  /** Why the lines could not follow the last account act, until a later change succeeds; said in the status warnings. */
  #failed: string | undefined;
  #rules: SwitchRulePort | undefined;
  /** Accounts the file turned down whose rule has not ended yet: a later edit that removes the entry must not forget them. */
  readonly #turnedDown = new Set<AccountId>();

  constructor(private readonly deps: AccountDefaultsDeps) {}

  /**
   * The owner sets the line at `at` to `account`, or removes it with `null` (always allowed). Refuses a line that
   * could never be used — an account that does not exist or has no sign-in on that key — and a file that does not
   * check. Answers the lines in effect AFTER the write, as the daemon now reads them, not as the edit meant them.
   */
  async set(
    at: Pick<AccountDefaultLine, 'scope' | 'within' | 'key'>,
    account: AccountId | null,
  ): Promise<AccountDefaultsFile> {
    if (account !== null && !handlesSigningInOn(await this.deps.listing(), at.key).has(account))
      throw new AccountDefaultNotUsable(account, at.key);
    await this.deps.writer.amend(file => withAccountDefault(file, at, account), 'refuse');
    return this.deps.inEffect() ?? {};
  }

  /**
   * The owner sets what ferrets may do with `account` (W1-10). Answers every switch in effect AFTER the write, as the
   * daemon now reads them. Turning it to Use automatically is the lasting act: the ROUTE claims the passkey first and
   * Gate's judge holds the write without it; turning it down is never held.
   */
  async setSwitch(account: AccountId, value: AccountSwitch): Promise<AccountSwitchesView> {
    if (!(await this.deps.listing()).accounts.some(each => each.id === account)) {
      if ((await this.archivedSet()).has(account)) throw new AccountSwitchArchived(account);
      throw new AccountSwitchUnknown(account);
    }
    // Use automatically is the account's rule, made with its own passkey (`stageForAccount`): never a bare write.
    if (value === 'auto') throw new AccountSwitchNeedsRule(account);
    // Ending the rule comes FIRST: if it cannot end, nothing is written and the switch still reads what it did.
    await this.#rules?.retire(account);
    await this.deps.writer.amend(file => withAccountSwitch(file, account, value), 'refuse');
    return await this.switches();
  }

  /** What the screen draws for docker sign-in. */
  async dockerSignInView(): Promise<DockerSignInView> {
    const state = this.deps.dockerSignIn?.() ?? 'off';
    const program = await this.deps.dockerProgram?.().catch(() => undefined);
    return {
      enabled: state === 'on',
      supported: state !== 'linux-only',
      program: program ?? { found: false, why: DOCKER_SIGN_IN_WORDS.noDocker },
    };
  }

  /**
   * The owner turns docker sign-in on or off. Off is a tightening: written at once. On is the loosening: the route
   * asks a paired device for its passkey first, without which Gate's judge holds the write (`held_for_owner`), and it is refused outright where it cannot be made safe.
   */
  async setDockerSignIn(enabled: boolean): Promise<DockerSignInView> {
    if (enabled && this.deps.dockerSignIn?.() === 'linux-only') throw new DockerSignInUnsupported();
    await this.deps.writer.amend(file => ({ ...file, dockerSignIn: enabled }), 'refuse');
    return await this.dockerSignInView();
  }

  /** Ends an account's rule with no change to the file: the switch already reads what was asked (a paused rule left behind). */
  async endRule(account: AccountId): Promise<void> {
    if (!(await this.deps.listing()).accounts.some(each => each.id === account))
      throw new AccountSwitchUnknown(account);
    await this.#rules?.retire(account);
  }

  /** The rule service, once it exists (the composition root binds it). */
  bindRules(rules: SwitchRulePort): void {
    this.#rules = rules;
  }

  /**
   * BEFORE A RULE IS STAGED for Use automatically: Never is refused (it is changed to Ask first first). Writes nothing:
   * a stage proves nothing yet, so it must not change what the switch reads ({@link settleAuto} does, after the proof).
   */
  async prepareAuto(account: AccountId): Promise<void> {
    if (this.deps.inEffect()?.switches?.[account] === 'never') throw new AccountSwitchIsNever(account);
  }

  /**
   * INSIDE THE RULE'S COMMIT, AFTER its passkey proof and before the rule is written: an Ask first entry would shadow the
   * rule, so it is dropped (no entry reads the same). Rejects when it cannot, and then the rule is not written. Never is
   * refused, as at the stage.
   */
  async settleAuto(account: AccountId): Promise<void> {
    await this.prepareAuto(account);
    this.#turnedDown.delete(account);
    if (this.deps.inEffect()?.switches?.[account] === 'ask-first')
      await this.deps.writer.amend(file => withoutAccountSwitch(file, account), 'refuse');
  }

  /**
   * THE FILE IN EFFECT NOW TURNS AN ACCOUNT DOWN (Ask first or Never): its page rule ends, so nothing is left on disk that a
   * later edit of the file could bring back. Runs when the config in effect moves (a hand edit, `fy config`, a
   * `config_write`, a held edit the owner confirmed) and once at boot, because `setSwitch` is only one door to the file.
   * Each account is tried on its own; the first failure is raised after the rest were tried, and the rule that could not
   * end still reads Ask first or Never (the entry wins), so the switch stays closed until the next run ends it.
   */
  async retireTurnedDown(): Promise<void> {
    const rules = this.#rules;
    if (rules === undefined) return;
    // Noted BEFORE any await, so an edit that turns an account down and a second that removes the entry before the rule
    // has ended still end it: the account stays noted until its rule is gone.
    for (const [account, entry] of Object.entries(this.deps.inEffect()?.switches ?? {}))
      if (entry === 'never' || entry === 'ask-first') this.#turnedDown.add(account as AccountId);
    let failure: unknown;
    for (const account of [...this.#turnedDown]) {
      try {
        await rules.retire(account);
        this.#turnedDown.delete(account);
      } catch (error) {
        failure ??= error;
      }
    }
    if (failure !== undefined) throw failure;
  }

  /** Every account's switch in effect (the owner's entry, else Ask first), by handle. */
  async switches(): Promise<AccountSwitchesView> {
    const handles = (await this.deps.listing()).accounts.map(each => each.id);
    const switches = Object.fromEntries(
      await Promise.all(handles.map(async handle => [handle, await this.switchOf(handle)] as const)),
    );
    // An archived account is not listed but still reads Never.
    for (const handle of await this.archivedSet()) switches[handle] = 'never';
    const file = this.#fileOrUndefined();
    const paused = Object.fromEntries(
      handles.flatMap(handle => {
        const rule = this.#rules?.state(handle);
        if (rule?.kind === 'paused' && switches[handle] !== 'never')
          return [[handle, `Paused: ${signInRuleSuspensionWords(rule.because)}`]];
        // An `auto` entry nobody approved with a passkey grants nothing: it reads Ask first, and says what turns it on.
        if (rule === undefined && file?.switches?.[handle] === 'auto')
          return [[handle, "Use automatically needs your passkey on this account's sign-in, and none was given"]];
        return [];
      }),
    );
    // Codes made here: read from the rule only (never a file field), and only while the switch itself reads Use automatically.
    const codes = Object.fromEntries(
      handles.flatMap(handle => {
        const rule = this.#rules?.state(handle);
        return switches[handle] === 'auto' && rule?.kind === 'auto' && rule.codes ? [[handle, true as const]] : [];
      }),
    );
    return {
      switches,
      ...(Object.keys(paused).length === 0 ? {} : { paused }),
      ...(Object.keys(codes).length === 0 ? {} : { codes }),
    };
  }

  /**
   * Whether the account's rule is in force RIGHT NOW (synchronous, for the fill's offer list): an active, unpaused rule and
   * no Ask first / Never entry. Archiving ends the account's rule ({@link stepDown}), so an archived account has none.
   */
  ruleInForce(account: AccountId): boolean {
    try {
      const entry = this.deps.inEffect()?.switches?.[account];
      return this.#rules?.state(account)?.kind === 'auto' && entry !== 'ask-first' && entry !== 'never';
    } catch {
      return false;
    }
  }

  /**
   * The switch in effect for one account: what the just-in-time matcher consults. An ARCHIVED account is Never whatever
   * the file says, and one the store cannot be read for is Never too (nothing could be filled from it anyway). Total:
   * an unreadable file is Ask first.
   */
  async switchOf(account: AccountId): Promise<AccountSwitch> {
    try {
      if ((await this.archivedSet()).has(account)) return 'never';
    } catch {
      return 'never';
    }
    try {
      const entry = this.deps.inEffect()?.switches?.[account];
      if (entry === 'never') return 'never';
      // Use automatically is read ONLY from an active, unpaused rule: its passkey is the one proof. A bare `auto` entry
      // (the upgrade, or a held edit the owner confirmed) has no rule and reads Ask first; a paused rule reads Ask first
      // (and `switches()` says why); the owner's own Ask first entry wins over a rule. Never wins over everything.
      return this.#rules?.state(account)?.kind === 'auto' && entry !== 'ask-first' ? 'auto' : 'ask-first';
    } catch {
      return 'ask-first';
    }
  }

  private async archivedSet(): Promise<ReadonlySet<AccountId>> {
    return (await this.deps.archived?.()) ?? new Set();
  }

  /**
   * Archiving or unarchiving an account never leaves it Use automatically: an explicit Use automatically is written down
   * to Ask first (a tightening, so never held, no passkey). Archive does it so no path keeps the account automatic;
   * unarchive does it again so the account comes back to Ask first, and re-enabling automatic is the owner's passkey act.
   */
  async stepDown(account: AccountId): Promise<void> {
    // Use automatically now lives in the account's rule: end it first (no passkey, it only takes away).
    await this.#rules?.retire(account);
    if (this.deps.inEffect()?.switches?.[account] !== 'auto') return;
    await this.deps.writer.amend(file => withAccountSwitch(file, account, 'ask-first'), 'refuse');
  }

  #fileOrUndefined(): AccountDefaultsFile | undefined {
    try {
      return this.deps.inEffect();
    } catch {
      return undefined;
    }
  }

  /**
   * The lines in effect, for the card's order ({@link chosenSignIn}): what the owner confirmed, never a ferret's
   * held suggestion. The file that cannot be read is no lines, so a card is never lost to it.
   */
  async current(): Promise<AccountDefaultsFile> {
    try {
      return this.deps.inEffect() ?? {};
    } catch {
      return {};
    }
  }

  /**
   * The owner's account act changed handles: the lines follow, in the same act. A file that does not check is not
   * written over, but what is in effect is still corrected, so a stale line never outlives its account.
   */
  async repoint(changes: readonly AccountDefaultsRepoint[]): Promise<void> {
    try {
      await this.deps.writer.amend(
        file => repointAccountSwitches(repointAccountDefaults(file, changes), changes),
        'record',
        true,
      );
      this.#failed = undefined;
    } catch (error) {
      // The account directory keeps the account change and swallows this; the owner reads it in the status instead.
      this.#failed = error instanceof Error ? error.message : String(error);
      throw error;
    }
  }

  /**
   * A warning for each line in effect that the daemon cannot use — an account that does not exist, one with no
   * sign-in on that key, a project that is not registered or is named by two. Such a line is ignored (the card falls
   * to the next rule); the warning tells the owner why a default does nothing.
   */
  async warnings(listing: AccountListing): Promise<readonly ConfigIssue[]> {
    const file = this.deps.inEffect() ?? {};
    const lines = accountDefaultLines(file);
    const unfollowed: ConfigIssue[] =
      this.#failed === undefined
        ? []
        : [
            {
              path: DEFAULTS_PATH,
              severity: 'warning',
              message: `the last account change could not be followed in ${DEFAULTS_PATH} (${this.#failed}); a line may name an account that is gone or was replaced`,
              fix: 'check the lines in this file, or set them again; the next account change or default you set retries',
            },
          ];
    if (lines.length === 0) return unfollowed;
    const projects = lines.some(line => line.scope === 'projects') ? await this.deps.projects?.() : undefined;
    const handles = new Set(listing.accounts.map(account => account.id));
    const keysOf = (handle: string): ReadonlySet<string> => keysOfAccount(listing, handle);
    const issues: ConfigIssue[] = [];
    for (const line of lines) {
      const problem = problemWith(line, handles, keysOf, projects);
      if (problem === undefined) continue;
      issues.push({
        path: DEFAULTS_PATH,
        severity: 'warning',
        message: `${line.key} in ${accountDefaultScopeWords(line)}: ${problem.message}; this line is ignored`,
        fix: problem.fix,
      });
    }
    return [...unfollowed, ...issues];
  }
}

/** Every key a sign-in NAMES, its `match` hosts too: a line may sit on a host a site is for, not only one it logs in on. */
const keysOfAccount = (listing: AccountListing, handle: string): ReadonlySet<string> =>
  new Set(listing.signIns.filter(signIn => signIn.account === handle).flatMap(signIn => placeHosts(signIn.place)));

/** The accounts that have a sign-in on `key`. */
function handlesSigningInOn(listing: AccountListing, key: string): ReadonlySet<string> {
  return new Set(listing.accounts.map(account => account.id).filter(handle => keysOfAccount(listing, handle).has(key)));
}

function problemWith(
  line: AccountDefaultLine,
  handles: ReadonlySet<string>,
  keysOf: (handle: string) => ReadonlySet<string>,
  projects: readonly ProjectInfo[] | undefined,
): { readonly message: string; readonly fix: string } | undefined {
  if (!handles.has(line.account))
    return {
      message: `${line.account} is not an account`,
      fix: 'name an account that exists (`fy account ls`), or remove the line',
    };
  if (!keysOf(line.account).has(line.key))
    return {
      message: `${line.account} has no sign-in on ${line.key}`,
      fix: `add that sign-in to ${line.account}, or point the line at an account that signs in there`,
    };
  if (line.scope === 'projects' && projects !== undefined) {
    const within = line.within ?? '';
    if (projects.some(project => project.id === within)) return undefined;
    const named = projects.filter(project => project.name === within);
    if (named.length === 0)
      return { message: `no project is named ${within}`, fix: 'name a project by its id or its exact name' };
    if (named.length > 1)
      return { message: `more than one project is named ${within}`, fix: 'name the project by its id instead' };
  }
  return undefined;
}
