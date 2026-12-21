import type { SecretName, VaultApi } from '@ferretry/core-vault/contract';
import type { ConfigPort, Log, StatePort } from '@ferretry/kernel/contract';
import { PROXIES_CONFIG, PROXIES_FILED, type PoolEntry, type ProxySignInBinding } from '../../contract/index.ts';
import type { z } from 'zod';

export type SignInOutcome =
  | { readonly kind: 'filed' }
  | { readonly kind: 'refused'; readonly status: 404 | 409 | 503; readonly code: string; readonly sentence: string };

const refused = (status: 404 | 409 | 503, code: string, sentence: string): SignInOutcome => ({
  kind: 'refused',
  status,
  code,
  sentence,
});
const nameOf = (reference: string | undefined): string | undefined =>
  reference === undefined ? undefined : /^\$\{secret:(PROXY_POOL_[A-Z0-9_]+)\}$/u.exec(reference)?.[1];
const sameEntry = (left: PoolEntry, right: PoolEntry): boolean =>
  left.url === right.url && left.username === right.username && left.password === right.password;
type Filing = Pick<VaultApi, 'putNew' | 'takeBackNew'>;
type Record = z.infer<NonNullable<typeof PROXIES_FILED.schema>>;

/** Filing and take-back share a lane; config activation is paused through each operation's awaited Vault writes. */
export class ProxySignIns {
  #lane: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: Pick<ConfigPort, 'withFile'>,
    private readonly vault: Partial<Filing>,
    private readonly state: Pick<StatePort, 'read' | 'update'>,
    private readonly log: Pick<Log, 'warn'>,
  ) {}

  async file(name: string, username: string, password: string, binding: ProxySignInBinding): Promise<SignInOutcome> {
    const withFile = this.config.withFile?.bind(this.config);
    if (withFile === undefined || this.vault.putNew === undefined || this.vault.takeBackNew === undefined)
      return refused(503, 'vault_cannot', 'This machine cannot safely file a proxy sign-in.');
    return await this.#exclusive(
      async () =>
        await withFile(PROXIES_CONFIG, async (file, revision, referencedElsewhere) => {
          if (referencedElsewhere === undefined)
            return refused(503, 'vault_cannot', 'This machine cannot safely file a proxy sign-in.');
          const entry = file !== undefined && Object.hasOwn(file.pool, name) ? file.pool[name] : undefined;
          if (entry === undefined)
            return refused(404, 'not_in_effect', 'This proxy is not in effect. Confirm it first.');
          if (revision !== binding.revision || !sameEntry(entry, binding.entry))
            return refused(409, 'proxy_changed', 'The proxy changed. Read it again and enter its sign-in afresh.');
          const userName = nameOf(entry.username);
          const passName = nameOf(entry.password);
          if (userName === undefined || passName === undefined)
            return refused(409, 'no_sign_in', 'This proxy names no sign-in in proxies.yaml.');
          const mine: string[] = [];
          const undo = async (): Promise<void> => {
            const removed: string[] = [];
            for (const secret of mine) {
              if (referencedElsewhere(secret)) continue;
              try {
                if (await this.vault.takeBackNew!(secret as SecretName)) removed.push(secret);
              } catch {
                this.log.warn(`could not take back a proxy sign-in (${secret}); it remains tracked for retry`);
              }
            }
            await this.#forget(removed);
          };
          try {
            const record = await this.#record();
            const receipt = record.receipts.find(one => one.request === binding.request);
            if (receipt !== undefined)
              return receipt.proxy === name && receipt.revision === revision
                ? { kind: 'filed' }
                : refused(409, 'proxy_changed', 'That filing request belongs to a different proxy revision.');
            // Reserve cleanup names BEFORE writing: a failed durable update can never leave a successful, untracked create.
            await this.#update(current => ({
              ...current,
              names: [...new Set([...current.names, userName, passName])].sort(),
            }));
            const pair: readonly (readonly [string, string])[] = [
              [userName, username],
              [passName, password],
            ];
            for (const [secret, value] of pair) {
              if ((await this.vault.putNew!(secret as SecretName, value)) !== 'stored') {
                if (!record.names.includes(secret) && !mine.includes(secret)) await this.#forget([secret]);
                await undo();
                return refused(
                  409,
                  'secret_exists',
                  'A secret for this proxy is already stored. This page never replaces an existing secret.',
                );
              }
              mine.push(secret);
            }
            await this.#update(current => ({
              ...current,
              receipts: [...current.receipts, { request: binding.request, revision, proxy: name }].slice(-32),
            }));
            return { kind: 'filed' };
          } catch {
            await undo().catch(() =>
              this.log.warn('proxy sign-in rollback tracking could not be updated; retry is required'),
            );
            return refused(
              503,
              'filing_failed',
              'The sign-in could not be saved safely. Its cleanup is retried when the proxy is removed.',
            );
          }
        }),
    );
  }

  /** A failure leaves its durable names intact. The effective reference check holds through the Vault delete. */
  async sweep(): Promise<void> {
    const withFile = this.config.withFile?.bind(this.config);
    if (withFile === undefined || this.vault.takeBackNew === undefined) return;
    await this.#exclusive(async () => {
      try {
        await withFile(PROXIES_CONFIG, async (file, _revision, referencedElsewhere) => {
          if (referencedElsewhere === undefined) return;
          const named = new Set(
            Object.values(file?.pool ?? {}).flatMap(entry => [nameOf(entry.username), nameOf(entry.password)]),
          );
          const forgotten: string[] = [];
          for (const secret of (await this.#record()).names) {
            if (named.has(secret) || referencedElsewhere(secret)) continue;
            try {
              await this.vault.takeBackNew!(secret as SecretName);
              forgotten.push(secret);
            } catch {
              this.log.warn(`could not take back a proxy sign-in (${secret}); it is tried again at the next sweep`);
            }
          }
          await this.#forget(forgotten);
        });
      } catch {
        this.log.warn('proxy sign-in cleanup tracking could not be read or saved; retry is required');
      }
    });
  }

  async #record(): Promise<Record> {
    const read = await this.state.read(PROXIES_FILED);
    if (!read.ok) throw new Error('proxy sign-in tracking is unavailable');
    return read.value ?? { names: [], receipts: [] };
  }

  async #update(change: (current: Record) => Record): Promise<void> {
    const updated = await this.state.update(PROXIES_FILED, current => change(current ?? { names: [], receipts: [] }));
    if (!updated.ok) throw new Error('proxy sign-in tracking could not be saved');
  }

  async #forget(secrets: readonly string[]): Promise<void> {
    if (secrets.length === 0) return;
    await this.#update(current => ({ ...current, names: current.names.filter(one => !secrets.includes(one)) }));
  }

  #exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#lane.then(run, run);
    this.#lane = next.catch(() => undefined);
    return next;
  }
}
