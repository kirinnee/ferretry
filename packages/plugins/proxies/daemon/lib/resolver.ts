import { OwnSecret, type SecretsPort } from '@ferretry/kernel/contract';
import {
  type MachineSwitch,
  type PoolEntry,
  type ProxiesApi,
  type ProxiesFile,
  type ProxyResolution,
} from '../../contract/index.ts';

/**
 * Turns the pool in effect into entries other plugins can use. Stateless: the file is asked at every call, so an edit
 * the owner confirmed is in the next call and a held one is not. A credential that cannot be resolved makes THAT entry
 * `unusable` (naming the secret and why, never a value) and leaves the others alone, so a caller fails closed on the
 * proxy it needs without losing the rest of the pool. `ferretEnvironment` is not its: it needs the forwarder, so the daemon
 * half composes it (`daemon/index.ts`).
 */
export class ProxyResolver implements Omit<ProxiesApi, 'ferretEnvironment'> {
  constructor(
    private readonly file: () => ProxiesFile,
    private readonly secrets: SecretsPort,
  ) {}

  machine(): MachineSwitch {
    return this.file().machine;
  }

  async resolve(name: string): Promise<ProxyResolution | undefined> {
    const entry = Object.hasOwn(this.file().pool, name) ? this.file().pool[name] : undefined;
    return entry === undefined ? undefined : await this.entry(name, entry);
  }

  async pool(): Promise<readonly ProxyResolution[]> {
    const names = Object.keys(this.file().pool).sort();
    const found = await Promise.all(names.map(async name => await this.resolve(name)));
    return found.filter((one): one is ProxyResolution => one !== undefined);
  }

  private async entry(name: string, entry: PoolEntry): Promise<ProxyResolution> {
    const url = new URL(entry.url);
    const scheme = url.protocol === 'socks5:' ? 'socks5' : 'http';
    const proxy = { name, scheme, url: `${url.protocol}//${url.host}` } as const;
    if (entry.username === undefined || entry.password === undefined) return { ok: true, proxy };
    const username = await this.secret(entry.username);
    if (!(username instanceof OwnSecret)) return { ok: false, unusable: { name, scheme, url: proxy.url, ...username } };
    const password = await this.secret(entry.password);
    if (!(password instanceof OwnSecret)) return { ok: false, unusable: { name, scheme, url: proxy.url, ...password } };
    return { ok: true, proxy: { ...proxy, credentials: { username, password } } };
  }

  /** `${secret:NAME}` → the kernel's answer for NAME. The file's schema already refuses any other spelling. */
  private async secret(reference: string) {
    const secret = /^\$\{secret:([A-Z0-9_]+)\}$/u.exec(reference)?.[1] ?? reference;
    const answer = await this.secrets.resolve(secret);
    return answer instanceof OwnSecret ? answer : { secret, why: answer.refused };
  }
}
