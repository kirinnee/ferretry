import type { AccountsHealth, AccountHealth } from '../../contract/routes/health.ts';
import type { ClockPort, LoginIndexStore, LoginStoreLock } from './accounts.ts';
import type { AccountSealedStore } from './seal.ts';
import { SecretStoreError } from './seal.ts';
import commonPasswords from './health-data/common-passwords.json';
import totpSites from './health-data/totp-sites.json';

const COMMON = new Set(commonPasswords);
const YEAR_MS = 365 * 24 * 60 * 60 * 1_000;

/** Only called inside the holder below; the opened value is never retained. This is a heuristic, not entropy. */
function strength(value: string): AccountHealth['strength'] {
  if (COMMON.has(value.toLowerCase()) || value.length < 10) return 'weak';
  const classes = [/[a-z]/u, /[A-Z]/u, /[0-9]/u, /[^a-zA-Z0-9]/u].filter(each => each.test(value)).length;
  return value.length >= 16 && classes >= 3 ? 'good' : 'fair';
}

/**
 * A holder closure, built beside the input holder: its only public operation answers owner health facts. All caches
 * are process-local buckets or seal names, never plaintext or hashes. The same store lock makes a read one coherent
 * snapshot. Fresh seal names invalidate individual buckets; the durable identity also catches another writer changing
 * ciphertext in place. Metadata and the clock are read every time, so age and 2FA cannot go stale in this cache.
 */
export function narrowAccountHealth(
  index: LoginIndexStore,
  store: AccountSealedStore,
  clock: ClockPort,
  lock: LoginStoreLock,
  yieldWork: () => Promise<unknown>,
): { read(): Promise<AccountsHealth> } {
  // Process-local answers only: a bucket and a group of seal NAMES per sealed name, never a value, hash or length.
  let buckets = new Map<string, AccountHealth['strength']>();
  let groups: string[][] = [];
  let identity: string | undefined;
  let previous: string[] = [];
  return Object.freeze({
    read: async () =>
      await lock.run(async () => {
        const currentIdentity = await store.identity();
        const document = await index.read();
        const candidates = Object.entries(document?.accounts ?? {}).flatMap(([id, account]) =>
          account.seals.password === undefined ? [] : [{ id, name: account.seals.password }],
        );
        const names = [...new Set(candidates.map(each => each.name))].sort();
        let work = 0;
        const slice = async (): Promise<void> => {
          if (++work % 200 === 0) await yieldWork();
        };
        if (
          identity !== currentIdentity ||
          names.length !== previous.length ||
          names.some((name, i) => previous[i] !== name)
        ) {
          // ONE read of the sealed document, ONE open, and ONE equality pass over that snapshot: equal values are
          // grouped here by value, so only groups of seal names ever leave this block.
          const sealed = names.length === 0 ? undefined : await store.sealed.read();
          const entries: Record<string, NonNullable<typeof sealed>['entries'][string]> = {};
          for (const name of names) {
            const entry = sealed?.entries[name];
            if (entry === undefined) throw new SecretStoreError('undecipherable', 'An account password is missing.');
            entries[name] = entry;
          }
          const opened = names.length === 0 ? new Map<string, string>() : await store.cipher.openAll(entries);
          const nextBuckets = new Map<string, AccountHealth['strength']>();
          const byValue = new Map<string, string[]>();
          for (const name of names) {
            const value = opened.get(name);
            if (value === undefined)
              throw new SecretStoreError('undecipherable', 'An account password could not be opened.');
            nextBuckets.set(name, strength(value));
            const same = byValue.get(value);
            if (same === undefined) byValue.set(value, [name]);
            else same.push(name);
            await slice();
          }
          buckets = nextBuckets;
          groups = [...byValue.values()];
          identity = currentIdentity;
          previous = names;
        }
        const idsByName = new Map<string, string[]>();
        for (const each of candidates) {
          const ids = idsByName.get(each.name) ?? [];
          ids.push(each.id);
          idsByName.set(each.name, ids);
        }
        const peers = new Map(
          groups.flatMap(group => {
            const ids = group.flatMap(name => idsByName.get(name) ?? []);
            return group.map(name => [name, ids] as const);
          }),
        );
        const available = new Set<string>();
        for (const signIn of Object.values(document?.signIns ?? {})) {
          if (
            signIn.place.kind === 'site' &&
            signIn.place.domains.some(host => totpSites.some(site => host === site || host.endsWith(`.${site}`)))
          )
            available.add(signIn.account);
          await slice();
        }
        const now = Date.parse(clock.now());
        const accounts: Record<string, AccountHealth> = {};
        // EVERY account is eligible for "2FA available" (its sign-in host and recorded factors); only password checks
        // depend on a sealed password, and an account whose password is kept elsewhere shows them unchecked.
        for (const [id, account] of Object.entries(document?.accounts ?? {})) {
          const name = account.seals.password;
          accounts[id] = {
            reused: name === undefined ? [] : (peers.get(name) ?? []).filter(other => other !== id),
            strength: name === undefined ? 'unchecked' : (buckets.get(name) as AccountHealth['strength']),
            old: name !== undefined && now - Date.parse(account.updatedAt) > YEAR_MS,
            twoFactorAvailable: (account.factors ?? []).length === 0 && available.has(account.key),
          };
          await slice();
        }
        return { v: 1, accounts } satisfies AccountsHealth;
      }),
  });
}
