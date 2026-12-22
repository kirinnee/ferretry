/**
 * THE PLAINTEXT SIDE OF THE ACCOUNT STORE: the one class that opens a sealed value (`fill`, `values`, `sameValue`), split
 * out of `accounts.ts` so the directory (names, places, seals) and the vault (values) are two files. Given only to the
 * redactor and the input service; the directory holds its seal port and a route its `lookAlike`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type AccountId,
  type AccountRecord,
  automaticKeysInOfferOrder,
  type LoginFieldRole,
  type TwoFactorId,
  sealedNamesOf,
  twoFactorKeySummaryOf,
} from '../../contract/routes/index.ts';
import {
  AccountDocuments,
  EMPTY_INDEX,
  type AccountSealPort,
  type ClockPort,
  LoginEntryError,
  type LoginIndexStore,
  type LoginStoreLock,
  refuseArchived,
} from './accounts.ts';
import { type SecretCipherPort, type SecretDocumentStore, SecretStoreError } from './seal.ts';
import { totpCode } from './totp.ts';
/**
 * The ONLY parts of an {@link AccountVault} handed past the redactor and the input service, as fresh closures: the
 * directory's seal port (a merge) and the look-alike answer (a route). Neither object is the vault, so nothing that
 * holds one can reach `values()` or `fill()`, whatever it is cast to.
 */
export function narrowAccountVault(vault: AccountVault): {
  readonly seals: AccountSealPort;
  readonly lookAlike: { lookAlike(): Promise<readonly (readonly AccountId[])[]> };
} {
  return {
    seals: Object.freeze({
      reseal: async (from: string, to: string) => await vault.reseal(from, to),
      sameValue: async (left: string, right: string) => await vault.sameValue(left, right),
    }),
    lookAlike: Object.freeze({ lookAlike: async () => await vault.lookAlike() }),
  };
}

/** A short, stable id for a history seal's mask name: the digest of its sealed name (which carries the account key), never the key. */
const historyMaskId = (sealedName: string): string =>
  createHash('sha256').update(`history\0${sealedName}`, 'utf8').digest('hex').slice(0, 12);

/**
 * The mask name of one sealed value an account points at: `password`, `totp` (its first seed), `totp:<tf_id>` (any
 * other seed), and — for a name that is neither, which `sealedNamesOf` never yields today — `totp:<the sealed name>`,
 * so every value still gets a key of its own and is never left unmasked by sharing one.
 */
export function maskRoleOf(
  account: Pick<AccountRecord, 'seals' | 'factors'> &
    Partial<Pick<AccountRecord, 'extras' | 'recoveryCodes' | 'note' | 'history' | 'pendingPassword' | 'ssh'>>,
  name: string,
): string {
  if (name === account.seals.password) return 'password';
  if (account.history?.some(each => each.seal === name) === true) return 'history';
  if (account.pendingPassword?.seal === name) return 'pending';
  const extra = account.extras?.find(field => field.seal === name);
  if (extra !== undefined) return `extra:${extra.id}`;
  const code = account.recoveryCodes?.findIndex(each => each.seal === name) ?? -1;
  if (code !== -1) return `code:${String(code)}`;
  if (name === account.note?.seal) return 'note';
  if (name === account.ssh?.seal) return 'ssh';
  const seeded = (account.factors ?? []).filter(key => key.kind === 'totp' && key.seal !== undefined);
  const position = seeded.findIndex(key => key.kind === 'totp' && key.seal === name);
  return position === 0 ? 'totp' : `totp:${seeded[position]?.id ?? name}`;
}

/** The fields a card keeps in one account at once: the plain username, the secret password, or both. */
export interface LoginFieldValues {
  readonly username?: string;
  readonly password?: string;
}

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** A username as look-alike compares it: trimmed and case-folded. */
const foldedUsername = (username: string): string => username.trim().normalize('NFKC').toLowerCase();

/**
 * The plaintext side. Given only to the redactor and the input service; the directory holds its seal port and the
 * look-alike route its `lookAlike`. Nothing it answers leaves the daemon except into an input request's target.
 */
export class AccountVault implements AccountSealPort {
  private readonly documents: AccountDocuments;

  /** `lock` and `clock`: what crossing off a recovery code needs (the same lock every change of the store takes). */
  constructor(
    index: LoginIndexStore,
    sealed: SecretDocumentStore,
    cipher: SecretCipherPort,
    private readonly crossOff: { readonly lock: LoginStoreLock; readonly clock: ClockPort } | undefined = undefined,
  ) {
    this.documents = new AccountDocuments(index, sealed, cipher);
  }

  /**
   * The next recovery code an account has not used, opened inside the use boundary AND CROSSED OFF BEFORE IT IS HANDED
   * ON: the mark is committed first, so a code can be typed once and a failure after this point loses a code rather than
   * allowing a second use. Under the store's lock, so two typings never take the same code.
   */
  async useRecoveryCode(id: AccountId): Promise<string> {
    if (this.crossOff === undefined)
      throw new LoginEntryError('no_such_field', 'this daemon cannot cross a code off, so it types none');
    const { lock, clock } = this.crossOff;
    return await lock.run(async () => {
      const { document } = await this.documents.read();
      const account = Object.hasOwn(document.accounts, id) ? document.accounts[id] : undefined;
      if (account === undefined) throw new LoginEntryError('unknown_login', `there is no account ${id}`);
      refuseArchived(account);
      const codes = account.recoveryCodes ?? [];
      const at = codes.findIndex(code => code.usedAt === undefined);
      if (at === -1) throw new LoginEntryError('no_such_field', `${account.label} has no recovery code left`);
      const value = await this.open((codes[at] as { readonly seal: string }).seal);
      if (value === undefined) throw new LoginEntryError('no_such_field', `${account.label} has lost a recovery code`);
      const crossed = codes.map((code, index) => (index === at ? { ...code, usedAt: clock.now() } : code));
      await this.documents.commit({
        ...document,
        accounts: { ...document.accounts, [id]: { ...account, recoveryCodes: crossed } },
      });
      return value;
    });
  }

  /**
   * Every saved secret field, opened, for MASKING: keyed `login:<ID>:password`, `login:<ID>:totp` (the account's first
   * seed) and `login:<ID>:totp:<tf_id>` (any other), a shape no vault secret name can take. A sealed value no account
   * names is still masked, and so is every sealed value when the INDEX cannot be read: masking needs only the sealed
   * values. A sealed document that cannot be opened rejects, and the redactor fails closed.
   */
  async values(): Promise<ReadonlyMap<string, string>> {
    const sealed = await this.documents.readSealed();
    const index = await this.documents
      .read()
      .then(read => read.document)
      .catch((error: unknown) => {
        if (error instanceof SecretStoreError) return EMPTY_INDEX;
        throw error;
      });
    if (Object.keys(sealed.entries).length === 0) return new Map();
    const opened = await this.documents.cipher.openAll(sealed.entries);
    const byName = new Map<string, string>();
    const named = new Set<string>();
    const add = (mask: string, name: string | undefined): void => {
      if (name === undefined) return;
      const value = opened.get(name);
      if (value === undefined) return;
      named.add(name);
      byName.set(mask, value);
    };
    // The same walk the sweep keeps ({@link sealedNamesOf}), so every value an account points at is masked under its
    // name; a field this does not know by role is still masked under the account, never left unmasked.
    for (const [id, account] of Object.entries(index.accounts)) {
      for (const name of sealedNamesOf(account)) {
        const role = maskRoleOf(account, name);
        // A HISTORY value is masked under a generic name that holds no account handle and no position: the marker an agent
        // reads (`secretMask(name)`) must not say which account's older password it hid. The digest keeps it unique and durable.
        add(
          role === 'history' || role === 'pending' ? `login:${role}:${historyMaskId(name)}` : `login:${id}:${role}`,
          name,
        );
      }
    }
    for (const [name, value] of opened) if (!named.has(name)) byName.set(`login:unnamed:${name}`, value);
    return byName;
  }

  /**
   * The value an account's field types, made inside the use boundary: the username as stored, the password opened, or
   * the 2FA code generated at `nowMs` from the seed of the key a code card offers first (the seed never leaves here).
   */
  async fill(
    id: AccountId,
    role: LoginFieldRole,
    nowMs: number,
    options: { readonly factor?: TwoFactorId } = {},
  ): Promise<string> {
    const { document } = await this.documents.read();
    const account = Object.hasOwn(document.accounts, id) ? document.accounts[id] : undefined;
    if (account === undefined) throw new LoginEntryError('unknown_login', `there is no account ${id}`);
    refuseArchived(account);
    if (role === 'username') {
      if (account.username === undefined)
        throw new LoginEntryError('no_such_field', `${account.label} has no username saved`);
      return account.username;
    }
    // A code from the key named, which must be this account's and hold a seed; else the key a code card offers first.
    const [first] = automaticKeysInOfferOrder((account.factors ?? []).map(twoFactorKeySummaryOf));
    const chosen = options.factor ?? first?.id;
    const key = (account.factors ?? []).find(factor => factor.id === chosen);
    const name = role === 'password' ? account.seals.password : key?.kind === 'totp' ? key.seal : undefined;
    if (name === undefined)
      throw new LoginEntryError(
        'no_such_field',
        `${account.label} has no ${role === 'password' ? 'password' : '2FA key Ferretry makes codes for'} saved`,
      );
    const value = await this.open(name);
    if (value === undefined) throw new LoginEntryError('no_such_field', `${account.label} has lost its ${role}`);
    if (role === 'password') return value;
    const code = key?.kind === 'totp' && key.params !== undefined ? totpCode(value, key.params, nowMs) : undefined;
    if (code === undefined)
      throw new LoginEntryError('no_such_field', `${account.label} has a 2FA key that is not base32`);
    return code;
  }

  /**
   * An account's password for the machine's own change window (W4-1b): the current one, or the pending one, made inside the
   * use boundary like {@link fill} and handed only to the closure that types it. Never an owner route, never a ferret.
   */
  async passwordFor(id: AccountId, which: 'current' | 'pending'): Promise<string | undefined> {
    const { document } = await this.documents.read();
    const account = Object.hasOwn(document.accounts, id) ? document.accounts[id] : undefined;
    if (account === undefined) return undefined;
    refuseArchived(account);
    const name = which === 'current' ? account.seals.password : account.pendingPassword?.seal;
    return name === undefined ? undefined : await this.open(name);
  }

  /** An account's username as stored, for the machine's own window (W4-1b). */
  async usernameFor(id: AccountId): Promise<string | undefined> {
    const { document } = await this.documents.read();
    const account = Object.hasOwn(document.accounts, id) ? document.accounts[id] : undefined;
    if (account === undefined) return undefined;
    refuseArchived(account);
    return account.username;
  }

  /**
   * The private key an SSH key account holds, opened INSIDE the use boundary: its one caller hands it to `ssh-add -` on
   * stdin (`SshAgentSupervisor.socketFor`), and it is never returned from a route, written or logged.
   */
  async sshPrivateKey(id: AccountId): Promise<string | undefined> {
    const { document } = await this.documents.read();
    const account = Object.hasOwn(document.accounts, id) ? document.accounts[id] : undefined;
    if (account?.ssh === undefined) return undefined;
    refuseArchived(account);
    return await this.open(account.ssh.seal);
  }

  private async open(name: string): Promise<string | undefined> {
    const sealed = await this.documents.readSealed();
    const entry = sealed.entries[name];
    if (entry === undefined) return undefined;
    return (await this.documents.cipher.openAll({ [name]: entry })).get(name);
  }

  async reseal(from: string, to: string): Promise<{ readonly iv: string; readonly ciphertext: string }> {
    const value = await this.open(from);
    if (value === undefined) throw new LoginEntryError('merge_refused', 'a sealed value to move is not there');
    return await this.documents.cipher.seal(to, value);
  }

  async sameValue(left: string, right: string): Promise<boolean> {
    const [one, other] = [await this.open(left), await this.open(right)];
    if (one === undefined || other === undefined) return false;
    return timingSafeEqual(digest(one), digest(other));
  }

  /**
   * "THESE LOOK LIKE ONE ACCOUNT": groups of accounts with the same username (trimmed, case-folded) AND the same
   * password, compared HERE in constant time over equal-length digests. No group ever holds a pair the owner said to
   * keep apart: a set of look-alikes with such a pair inside is answered as its other pairs, two by two, so that
   * "merge this group" can never fold a kept-apart pair together through a third account. The answer is HANDLES ONLY, computed on demand and never written anywhere: "these share a password" is derived
   * from secrets, and the index is a file anyone who can read it may read.
   */
  async lookAlike(): Promise<readonly (readonly AccountId[])[]> {
    const { document } = await this.documents.read();
    const sealed = await this.documents.readSealed();
    const candidates = Object.entries(document.accounts).filter(
      ([, account]) => account.username !== undefined && account.seals.password !== undefined,
    );
    if (candidates.length < 2) return [];
    const names = Object.fromEntries(
      candidates.flatMap(([, account]) => {
        const name = account.seals.password as string;
        const entry = sealed.entries[name];
        return entry === undefined ? [] : [[name, entry] as const];
      }),
    );
    const opened = await this.documents.cipher.openAll(names);
    const digests = new Map(
      candidates.flatMap(([handle, account]) => {
        const value = opened.get(account.seals.password as string);
        return value === undefined ? [] : [[handle, digest(value)] as const];
      }),
    );
    const parent = new Map<string, string>();
    const root = (handle: string): string => {
      let at = handle;
      while (parent.get(at) !== undefined && parent.get(at) !== at) at = parent.get(at) as string;
      return at;
    };
    for (const [handle] of candidates) parent.set(handle, handle);
    for (let i = 0; i < candidates.length; i += 1)
      for (let j = i + 1; j < candidates.length; j += 1) {
        const [leftId, left] = candidates[i] as readonly [string, AccountRecord];
        const [rightId, right] = candidates[j] as readonly [string, AccountRecord];
        if (foldedUsername(left.username as string) !== foldedUsername(right.username as string)) continue;
        const one = digests.get(leftId);
        const other = digests.get(rightId);
        if (one === undefined || other === undefined || !timingSafeEqual(one, other)) continue;
        parent.set(root(rightId), root(leftId));
      }
    const keyOf = new Map(candidates.map(([handle, account]) => [handle, account]));
    const apart = (left: string, right: string): boolean => {
      const one = keyOf.get(left) as AccountRecord;
      const other = keyOf.get(right) as AccountRecord;
      return one.apartFrom?.includes(other.key) === true || other.apartFrom?.includes(one.key) === true;
    };
    const classes = new Map<string, AccountId[]>();
    for (const [handle] of candidates) classes.set(root(handle), [...(classes.get(root(handle)) ?? []), handle]);
    const groups: AccountId[][] = [];
    for (const members of classes.values()) {
      const sorted = members.toSorted();
      const pairs = sorted.flatMap((left, index) => sorted.slice(index + 1).map(right => [left, right] as const));
      if (pairs.every(([left, right]) => !apart(left, right))) {
        if (sorted.length > 1) groups.push(sorted);
        continue;
      }
      for (const [left, right] of pairs) if (!apart(left, right)) groups.push([left, right]);
    }
    return groups.toSorted(
      (left, right) =>
        (left[0] as string).localeCompare(right[0] as string) || (left[1] as string).localeCompare(right[1] as string),
    );
  }
}
