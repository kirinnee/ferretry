/**
 * WHAT ACCOUNTS ANSWERS THE VAULT'S INPUT CARD (`input.saved:saved`, docs/input-requests.md): the saved logins a card
 * offers, "Save as", the order of a sign-in card and the facts the daemon saw after a submit, all from the account
 * store Accounts already keeps. It is reachable ONLY through the Vault's input path: no route, command or agent tool
 * holds it, and `fill` is the one member that answers a value (the Vault types it into the card's target and nowhere
 * else). Everything the Vault sends is parsed here first; a bad id or shape is refused with a fixed sentence that names
 * no value.
 */
import type { SavedLoginsProvider, SignInWay } from '@ferretry/core-vault/contract';
import { z } from 'zod';
import {
  OWNER_ONLY_SUMMARY_KEYS,
  AccountIdSchema,
  type AccountList,
  LoginEntryIdSchema,
  LoginFieldRoleSchema,
  SignInIdSchema,
  TwoFactorIdSchema,
} from '../../contract/routes/index.ts';
import type { AccountVault } from './account-vault.ts';
import type { LoginDirectory } from './logins.ts';
import type { SignInGrantSource } from './sign-in-grants/source.ts';
import type { SignInChoicePort } from './sign-in-context.ts';
import type { IdentityObserver } from './identity-observer.ts';
import type { SignInWays } from './ways/service.ts';

/** What the Vault reports after a submit (`LoginObservation`): facts about a target, never a value. */
const ObservationSchema = z.strictObject({
  at: z.string().min(1).max(320),
  surface: z.enum(['page', 'terminal']),
  identity: z.string().min(1).max(128),
  masked: z.boolean().optional(),
  noEchoAfterSubmit: z.boolean().optional(),
  navigatedAway: z.boolean().optional(),
  secondFactor: z.enum(['push', 'code', 'none']).optional(),
  tapped: z.boolean().optional(),
  by: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u)
    .optional(),
  shown: z.boolean().optional(),
});

const FieldsSchema = z.strictObject({ username: z.string().optional(), password: z.string().optional() });
const ModeSchema = z.enum(['new', 'update']);

/** What the hook reads of Accounts: the directory (names, places, saving), the vault (the one value) and the order. */
export interface SavedLoginsDeps {
  readonly logins: LoginDirectory;
  /** Absent: no value can be made, so `fill` refuses. */
  readonly vault?: Pick<AccountVault, 'fill'>;
  readonly choice: SignInChoicePort;
  /** What the owner approved in advance (plan lines and standing rules). Absent: no card is filled in advance. */
  readonly grants?: SignInGrantSource;
  /** Which browser identity a sign-in lives in: told of every fill, and what Browsers reports of a page (W-124 U6). */
  readonly identities?: Pick<IdentityObserver, 'noticed'>;
  /** The way of each site (names only). Absent: no way is answered and none is kept. */
  readonly ways?: Pick<SignInWays, 'way' | 'keep' | 'forget'>;
}

/**
 * What a sign-in's summary says that the Vault's own strict copy of the listing does not read: the hosts its recipe is bound to
 * (W1-15), the order its steps were seen in, and the suggestions that wait for the owner's answer. The Vault refuses a listing with a key
 * it does not know ("Accounts answered a listing Ferretry cannot read"), and a card needs none of these, so they are left behind here and
 * the Vault's schema stays as strict as it was. A suggestion the machine made carries steps, hosts and a pin the Vault's copy has no
 * place for: left in, ONE waiting suggestion made every saved account vanish from every card of the computer.
 */
const SIGN_IN_KEYS_THE_VAULT_DOES_NOT_READ: ReadonlySet<string> = new Set([
  'recipeHosts',
  'recipeNeedsApproval',
  'recipeSteps',
  'proposals',
]);

export class AccountsSavedLogins implements SavedLoginsProvider {
  constructor(private readonly deps: SavedLoginsDeps) {}

  /**
   * What the Vault is told of the saved accounts: names, sign-ins and which fields exist, and NOTHING of how the owner keeps
   * them (kind, extra fields, recovery codes, a note: {@link OWNER_ONLY_SUMMARY_KEYS}). The Vault reads the list through its
   * own strict copy of the shape, so those owner-only parts are left behind here.
   */
  async listing(): Promise<Pick<AccountList, 'accounts' | 'signIns'>> {
    const { accounts, signIns } = await this.deps.logins.accounts.list();
    const owned = new Set(OWNER_ONLY_SUMMARY_KEYS);
    return {
      accounts: accounts.map(
        account =>
          Object.fromEntries(
            Object.entries(account).filter(([key]) => !owned.has(key)),
          ) as unknown as AccountList['accounts'][number],
      ),
      signIns: signIns.map(
        signIn =>
          Object.fromEntries(
            Object.entries(signIn).filter(([key]) => !SIGN_IN_KEYS_THE_VAULT_DOES_NOT_READ.has(key)),
          ) as unknown as AccountList['signIns'][number],
      ),
    };
  }

  async fill(
    id: string,
    role: 'username' | 'password' | 'totp',
    nowMs: number,
    options: { readonly factor?: string } = {},
  ): Promise<string> {
    const { vault } = this.deps;
    if (vault === undefined) throw new Error('Accounts keeps no values, so nothing was typed.');
    const factor = options.factor === undefined ? undefined : TwoFactorIdSchema.parse(options.factor);
    return await vault.fill(
      LoginEntryIdSchema.parse(id),
      LoginFieldRoleSchema.parse(role),
      nowMs,
      factor === undefined ? {} : { factor },
    );
  }

  async save(
    id: string,
    label: string,
    match: string | undefined,
    fields: { readonly username?: string; readonly password?: string },
    mode?: 'new' | 'update',
    pageUsername?: string,
  ): Promise<void> {
    const kept = FieldsSchema.parse(fields);
    await this.deps.logins.saveFields(
      LoginEntryIdSchema.parse(id),
      label,
      match,
      {
        ...(kept.username === undefined ? {} : { username: kept.username }),
        ...(kept.password === undefined ? {} : { password: kept.password }),
      },
      mode === undefined ? undefined : ModeSchema.parse(mode),
      pageUsername,
    );
  }

  /** THE SIGN-INS THE OWNER APPROVED IN ADVANCE, for the Vault's fill path: the grants, never a value (`fill` stays the one). */
  grants(): SignInGrantSource | undefined {
    return this.deps.grants;
  }

  async choice(sessionId: string): Promise<unknown> {
    return await this.deps.choice.of(sessionId);
  }

  async observeSignIn(id: string, seen: unknown): Promise<void> {
    const observation = ObservationSchema.parse(seen);
    await this.deps.logins.accounts.observeSignIn(SignInIdSchema.parse(id), {
      at: observation.at,
      surface: observation.surface,
      identity: observation.identity,
      ...(observation.masked === undefined ? {} : { masked: observation.masked }),
      ...(observation.noEchoAfterSubmit === undefined ? {} : { noEchoAfterSubmit: observation.noEchoAfterSubmit }),
      ...(observation.navigatedAway === undefined ? {} : { navigatedAway: observation.navigatedAway }),
      ...(observation.secondFactor === undefined ? {} : { secondFactor: observation.secondFactor }),
      ...(observation.tapped === undefined ? {} : { tapped: observation.tapped }),
      ...(observation.by === undefined ? {} : { by: observation.by }),
      ...(observation.shown === undefined ? {} : { shown: observation.shown }),
    });
  }

  /** What Browsers reported of a page (`VaultApi.pageNoticed`): parsed by the observer, which keeps keys, hosts and times. */
  async noticed(report: unknown): Promise<void> {
    await this.deps.identities?.noticed(report);
  }

  /** The way kept for this exact start address, or nothing (also when the file cannot be read: no ways, never a refusal). */
  async way(start: string): Promise<unknown> {
    return await this.deps.ways?.way(start);
  }

  /** Keeps the way a sign-in just proved (parsed here first). Raises, writing nothing, when the file cannot be used. */
  async keepWay(way: SignInWay): Promise<void> {
    await this.deps.ways?.keep(way);
  }

  async forgetWay(start: string): Promise<void> {
    await this.deps.ways?.forget(start);
  }

  async usedPassword(account: string, use: { readonly by: string; readonly where: string }): Promise<void> {
    await this.deps.logins.accounts.usedPassword(AccountIdSchema.parse(account), {
      by: use.by.slice(0, 64),
      where: use.where.slice(0, 253),
    });
  }

  async checkedByUse(account: string, factor: string, worked: boolean): Promise<void> {
    await this.deps.logins.accounts.checkedByUse(
      AccountIdSchema.parse(account),
      TwoFactorIdSchema.parse(factor),
      worked,
    );
  }
}
