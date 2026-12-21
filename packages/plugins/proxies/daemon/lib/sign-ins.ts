import type { SecretName, VaultApi } from '@ferretry/core-vault/contract';
import type { Log, StatePort } from '@ferretry/kernel/contract';
import { PROXIES_FILED, type ProxiesFile } from '../../contract/index.ts';

export type SignInOutcome =
  | { readonly kind: 'filed' }
  | { readonly kind: 'refused'; readonly status: 404 | 409 | 503; readonly code: string; readonly sentence: string };

const refused = (status: 404 | 409 | 503, code: string, sentence: string): SignInOutcome => ({
  kind: 'refused',
  status,
  code,
  sentence,
});

/** `${secret:PROXY_US1_USER}` → `PROXY_US1_USER`. The file's schema already refuses any other spelling. */
const nameOf = (reference: string | undefined): string | undefined =>
  reference === undefined ? undefined : /^\$\{secret:(PROXY_[A-Z0-9_]+)\}$/u.exec(reference)?.[1];

type Filing = Pick<VaultApi, 'putNew' | 'filedSame' | 'takeBackNew'>;

/**
 * The sign-ins of the pool's proxies: filed by THIS plugin with the Vault's create-only write, so the Vault's own ledger knows
 * which entries are ours, and taken back when no proxy in EFFECT names them any more.
 *
 * - A sign-in is filed only for a proxy that is in effect (a held add is filed once the owner confirms it, so a declined one
 *   leaves nothing), and only under the names the entry itself names.
 * - A name the Vault already holds is never replaced: the filing refuses and takes back only what THIS call filed.
 * - Removal: every filed name no effective entry names is taken back. The effective file is read again at each delete,
 *   inside the one lane every filing and every sweep runs on, so a proxy added back between two deletes keeps its secret.
 *   A delete that fails stays on the list and is tried at the next sweep (every config change and every start).
 */
export class ProxySignIns {
  #lane: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly pool: () => ProxiesFile['pool'],
    private readonly vault: Partial<Filing>,
    private readonly state: Pick<StatePort, 'read' | 'update'>,
    private readonly log: Pick<Log, 'warn'>,
  ) {}

  async file(name: string, username: string, password: string): Promise<SignInOutcome> {
    return await this.#exclusive(async () => {
      const entry = Object.hasOwn(this.pool(), name) ? this.pool()[name] : undefined;
      if (entry === undefined)
        return refused(
          404,
          'not_in_effect',
          `The proxy ${name} is not in effect, so its sign-in is not filed. A new proxy waits for your confirmation first.`,
        );
      const names = [nameOf(entry.username), nameOf(entry.password)];
      const [userName, passName] = names;
      if (userName === undefined || passName === undefined)
        return refused(409, 'no_sign_in', `The proxy ${name} names no sign-in in proxies.yaml.`);
      const vault = this.vault;
      if (vault.putNew === undefined || vault.filedSame === undefined || vault.takeBackNew === undefined)
        return refused(503, 'vault_cannot', 'This machine’s secret store cannot file a sign-in for a proxy.');
      const putNew = vault.putNew.bind(vault);
      const filedSame = vault.filedSame.bind(vault);
      const takeBackNew = vault.takeBackNew.bind(vault);
      const mine: string[] = [];
      const undo = async (): Promise<void> => {
        for (const filed of mine) await takeBackNew(filed as SecretName).catch(() => false);
        await this.#forget(mine);
      };
      try {
        for (const [index, secret] of [userName, passName].entries()) {
          const value = index === 0 ? username : password;
          if ((await putNew(secret as SecretName, value)) === 'stored') {
            mine.push(secret);
            await this.#remember(secret);
          } else if (await filedSame(secret as SecretName, value)) await this.#remember(secret);
          else {
            await undo();
            return refused(
              409,
              'secret_exists',
              `A secret named ${secret} is already stored, and this page never replaces one. Remove it (fy secret rm ${secret}), then add the sign-in again.`,
            );
          }
        }
      } catch (error) {
        await undo();
        throw error;
      }
      return { kind: 'filed' };
    });
  }

  /** Takes back every filed sign-in that no proxy in effect names. Never throws: what it could not delete waits for the next sweep. */
  async sweep(): Promise<void> {
    await this.#exclusive(async () => {
      const kept: string[] = [];
      for (const secret of await this.#filed()) {
        if (this.#named().has(secret)) {
          kept.push(secret);
          continue;
        }
        try {
          await this.vault.takeBackNew?.(secret as SecretName);
        } catch {
          this.log.warn(`could not take back a proxy sign-in (${secret}); it is tried again at the next sweep`);
          kept.push(secret);
        }
      }
      await this.state.update(PROXIES_FILED, () => ({ names: kept }));
    });
  }

  #named(): ReadonlySet<string> {
    const found = Object.values(this.pool()).flatMap(entry => [nameOf(entry.username), nameOf(entry.password)]);
    return new Set(found.filter((one): one is string => one !== undefined));
  }

  async #filed(): Promise<readonly string[]> {
    const read = await this.state.read(PROXIES_FILED);
    return read.ok ? (read.value?.names ?? []) : [];
  }

  async #remember(secret: string): Promise<void> {
    await this.state.update(PROXIES_FILED, current => ({
      names: [...new Set([...(current?.names ?? []), secret])].sort(),
    }));
  }

  async #forget(secrets: readonly string[]): Promise<void> {
    await this.state.update(PROXIES_FILED, current => ({
      names: (current?.names ?? []).filter(one => !secrets.includes(one)),
    }));
  }

  /** Every filing and every sweep runs here, one at a time. */
  #exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#lane.then(run, run);
    this.#lane = next.catch(() => undefined);
    return next;
  }
}
