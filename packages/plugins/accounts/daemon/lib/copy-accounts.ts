/**
 * COPYING ACCOUNTS TO ANOTHER MACHINE (W4-4b): Accounts' half of the Vault's `secrets.clone-parts` hook. The Vault owns the key
 * exchange, the passkey act and the bundle; this owns the accounts. Both directions keep the clone's one rule: plaintext exists
 * here, in Accounts' own holder, and nowhere a caller can read it.
 *
 * - SOURCE (`seal`): {@link AccountVault.copyOut} opens the chosen accounts, the bytes go to the Vault's one-use sealer, and only
 *   its ciphertext is returned.
 * - TARGET (`file`): the opened part arrives inside the import's one-time open, is parsed against its own strict schema and
 *   filed CREATE-ONLY in one all-or-nothing change. An account the target held BEFORE this import at the same site and username (never one
 *   from this same bundle, and never two accounts that both have no username) is left exactly as it was and listed; every new one has no switch entry, so it reads Ask first.
 */
import {
  CloneAccountsRefused,
  type CloneSealer,
  type SealedPart,
  type SecretCloneAccounts,
  type SecretCloneAccountsAsk,
} from '@ferretry/core-vault/contract';
import {
  type AccountId,
  type AccountRecord,
  type CopiedAccount,
  type CopiedAccountsPart,
  CopiedAccountsPartSchema,
  type CopiedFactor,
  type PutAccountRequest,
  placeHosts,
  type SignInRecord,
  type TwoFactorKeyRecord,
} from '../../contract/routes/index.ts';
import { type AccountVault, sshKeyNotCopied } from './account-vault.ts';
import { type AccountDirectory, type AccountDraft, LoginEntryError } from './accounts.ts';
import { SecretStoreError } from './seal.ts';

/** What filing reports: handles only. */
export interface CopiedAccountsFiled {
  readonly imported: readonly AccountId[];
  readonly skipped: readonly { readonly id: AccountId; readonly as: AccountId; readonly why: 'already-here' }[];
}

const foldedUsername = (username: string | undefined): string =>
  (username ?? '').trim().normalize('NFKC').toLowerCase();

/** A handle no account holds: the one it had, else it with `_2`, `_3`… (still a valid name, never longer than 64). */
function freeHandle(taken: Readonly<Record<string, unknown>>, wanted: string): string {
  if (!Object.hasOwn(taken, wanted)) return wanted;
  for (let n = 2; ; n += 1) {
    const suffix = `_${String(n)}`;
    const candidate = `${wanted.slice(0, 64 - suffix.length)}${suffix}`;
    if (!Object.hasOwn(taken, candidate)) return candidate;
  }
}

/** What this machine held BEFORE the import began: the only thing a copied account is compared with. */
interface Held {
  readonly accounts: readonly (readonly [string, AccountRecord])[];
  readonly signIns: readonly SignInRecord[];
}

/**
 * The handle of an account this machine already held, before this import, at one of `hosts` with the same username, if any.
 * An account with NO username matches nothing: two missing usernames say nothing about whether two accounts are one.
 */
function alreadyHere(held: Held, hosts: ReadonlySet<string>, username: string | undefined): AccountId | undefined {
  if (hosts.size === 0 || foldedUsername(username) === '') return undefined;
  for (const [handle, account] of held.accounts) {
    if (foldedUsername(account.username) !== foldedUsername(username)) continue;
    const shares = held.signIns.some(
      signIn => signIn.account === account.key && placeHosts(signIn.place).some(host => hosts.has(host)),
    );
    if (shares) return handle;
  }
  return undefined;
}

export class AccountsClone implements SecretCloneAccounts {
  constructor(
    private readonly deps: {
      readonly directory: AccountDirectory;
      /** Absent: this machine holds no way to open a value, so a copy OUT is refused (a copy IN needs none). */
      readonly vault?: AccountVault;
    },
  ) {}

  async seal(ask: SecretCloneAccountsAsk, sealer: CloneSealer): Promise<SealedPart> {
    const { vault } = this.deps;
    if (vault === undefined)
      throw new CloneAccountsRefused(
        'accounts_refused',
        'this machine’s Accounts cannot open its values, so it cannot copy them',
      );
    let part: CopiedAccountsPart;
    try {
      part = await vault.copyOut(ask.ids, ask.seeds);
    } catch (error) {
      if (error instanceof LoginEntryError && error.refusal === 'unknown_login')
        throw new CloneAccountsRefused('unknown_account', error.message);
      if (error instanceof LoginEntryError || error instanceof SecretStoreError)
        throw new CloneAccountsRefused('accounts_refused', error.message);
      throw error;
    }
    return await sealer.seal(new TextEncoder().encode(JSON.stringify(part)));
  }

  async file(opened: Uint8Array, ask: SecretCloneAccountsAsk): Promise<CopiedAccountsFiled> {
    const parsed = CopiedAccountsPartSchema.safeParse(parseJson(new TextDecoder().decode(opened)));
    if (!parsed.success)
      throw new CloneAccountsRefused('accounts_refused', 'the accounts in this bundle do not read; nothing was copied');
    const part = parsed.data;
    // Whoever sealed the part, a private key is not filed from a bundle: an SSH key account is refused by name.
    const keys = part.accounts.filter(account => account.kind === 'ssh-key').map(account => account.id);
    if (keys.length > 0) throw new CloneAccountsRefused('accounts_refused', sshKeyNotCopied(keys));
    const named = part.accounts.map(account => account.id);
    if (part.seeds !== ask.seeds || named.length !== ask.ids.length || !named.every((id, at) => id === ask.ids[at]))
      throw new CloneAccountsRefused(
        'accounts_refused',
        'the accounts in this bundle are not the ones it names; nothing was copied',
      );
    try {
      return await this.deps.directory.transact(async draft => await this.#fileAll(draft, part));
    } catch (error) {
      if (error instanceof LoginEntryError || error instanceof SecretStoreError)
        throw new CloneAccountsRefused('accounts_refused', `${error.message}; nothing was copied`);
      throw error;
    }
  }

  async #fileAll(draft: AccountDraft, part: CopiedAccountsPart): Promise<CopiedAccountsFiled> {
    const imported: AccountId[] = [];
    const skipped: { id: AccountId; as: AccountId; why: 'already-here' }[] = [];
    // Taken ONCE, before the first account is filed: an account of this same bundle is never "already here" for the next one.
    const before: Held = { accounts: Object.entries(draft.accounts), signIns: Object.values(draft.signIns) };
    for (const copied of part.accounts) {
      const hosts = new Set(copied.places.flatMap(place => placeHosts(place)));
      const held = alreadyHere(before, hosts, copied.username);
      if (held !== undefined) {
        skipped.push({ id: copied.id, as: held, why: 'already-here' });
        continue;
      }
      imported.push(await this.#fileOne(draft, freeHandle(draft.accounts, copied.id), copied));
    }
    return { imported, skipped };
  }

  async #fileOne(draft: AccountDraft, handle: AccountId, copied: CopiedAccount): Promise<AccountId> {
    const { directory } = this.deps;
    const change: PutAccountRequest = {
      label: copied.label,
      kind: copied.kind,
      ...(copied.username === undefined ? {} : { username: copied.username }),
      ...(copied.password === undefined ? {} : { password: copied.password }),
      ...(copied.favourite === true ? { favourite: true } : {}),
      ...(copied.tags === undefined ? {} : { tags: copied.tags }),
      ...(copied.extras.length === 0 ? {} : { extras: copied.extras.map(extra => ({ ...extra })) }),
      // Fresh, none crossed off: the source left behind every code it had already used.
      ...(copied.recoveryCodes.length === 0 ? {} : { recoveryCodes: copied.recoveryCodes }),
      ...(copied.note === undefined ? {} : { note: copied.note }),
    };
    const record = await directory.applyAccount(draft, handle, change);
    for (const place of copied.places) {
      const id = directory.freshSignInId(draft);
      draft.signIns[id] = { account: record.key, place, createdAt: draft.at, updatedAt: draft.at };
    }
    const factors: TwoFactorKeyRecord[] = [];
    for (const factor of copied.factors) factors.push(await this.#factor(draft, record, factor, directory));
    if (factors.length > 0) draft.accounts[handle] = { ...(draft.accounts[handle] as AccountRecord), factors };
    return handle;
  }

  async #factor(
    draft: AccountDraft,
    account: AccountRecord,
    factor: CopiedFactor,
    directory: AccountDirectory,
  ): Promise<TwoFactorKeyRecord> {
    const base = {
      id: directory.freshTwoFactorId(draft),
      label: factor.label,
      addedAt: draft.at,
      addedBy: 'owner',
    } as const;
    if (factor.kind !== 'totp') return { ...base, ...factor, id: base.id } as TwoFactorKeyRecord;
    const { seed, ...facts } = factor;
    // THE TARGET'S OWN PASSKEY covers a seed's save: the Vault's route claims `import-accounts` on this machine, bound to this import,
    // these accounts and the seeds flag, before the import is spent. The source's passkey is no evidence here (the bundle is not signed
    // by the source, so this machine cannot know one was ever given).
    return seed === undefined
      ? { ...base, ...facts }
      : { ...base, ...facts, seal: await directory.seal(draft, account.key, 'totp', seed.value), params: seed.params };
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
