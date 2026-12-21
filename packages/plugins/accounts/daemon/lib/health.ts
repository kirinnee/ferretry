import { setImmediate } from 'node:timers/promises';
import type { AccountsHealth, AccountHealth } from '../../contract/routes/health.ts';
import type { ClockPort, AccountSealPort, LoginIndexStore, LoginStoreLock } from './accounts.ts';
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
  seals: Pick<AccountSealPort, 'sameValue'>,
  clock: ClockPort,
  lock: LoginStoreLock,
  yieldWork: () => Promise<unknown> = setImmediate,
): { read(): Promise<AccountsHealth> } {
  const buckets = new Map<string, AccountHealth['strength']>();
  let identity: string | undefined;
  let previous: string[] = [];
  let groups: string[][] = [];
  return Object.freeze({
    read: async () =>
      await lock.run(async () => {
        const currentIdentity = await store.identity();
        if (identity !== currentIdentity) {
          buckets.clear();
          previous = [];
          identity = currentIdentity;
        }
        const document = await index.read();
        const candidates = Object.entries(document?.accounts ?? {}).flatMap(([id, account]) =>
          account.seals.password === undefined ? [] : [{ id, account, name: account.seals.password }],
        );
        const names = [...new Set(candidates.map(each => each.name))].sort();
        const live = new Set(names);
        for (const name of buckets.keys()) if (!live.has(name)) buckets.delete(name);
        const sealed = await store.sealed.read();
        let work = 0;
        const slice = async (): Promise<void> => {
          if (++work % 200 === 0) await yieldWork();
        };
        for (const name of names) {
          if (!buckets.has(name)) {
            const entry = sealed?.entries[name];
            if (entry === undefined) throw new SecretStoreError('undecipherable', 'An account password is missing.');
            const value = (await store.cipher.openAll({ [name]: entry })).get(name);
            if (value === undefined)
              throw new SecretStoreError('undecipherable', 'An account password could not be opened.');
            buckets.set(name, strength(value));
          }
          await slice();
        }
        if (names.length !== previous.length || names.some((name, i) => previous[i] !== name)) {
          const next: string[][] = [];
          for (const name of names) {
            let matched = false;
            for (const group of next) {
              const same = await seals.sameValue(name, group[0] as string);
              await slice();
              if (same) {
                group.push(name);
                matched = true;
                break;
              }
            }
            if (!matched) next.push([name]);
          }
          groups = next;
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
        for (const { id, account, name } of candidates) {
          accounts[id] = {
            reused: (peers.get(name) ?? []).filter(other => other !== id),
            strength: buckets.get(name) as AccountHealth['strength'],
            old: now - Date.parse(account.updatedAt) > YEAR_MS,
            twoFactorAvailable: (account.factors ?? []).length === 0 && available.has(account.key),
          };
          await slice();
        }
        return { v: 1, accounts } satisfies AccountsHealth;
      }),
  });
}
