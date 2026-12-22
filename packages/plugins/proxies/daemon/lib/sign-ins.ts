import type { SecretName, VaultApi } from '@ferretry/core-vault/contract';
import type { ConfigPort, StatePort } from '@ferretry/kernel/contract';
import { PROXIES_CONFIG, PROXY_FILINGS, type PoolEntry, type ProxySignInBinding } from '../../contract/index.ts';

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

/** Filing is serialized against config activation. This service has no delete or cleanup operation. */
export class ProxySignIns {
  constructor(
    private readonly config: Pick<ConfigPort, 'withFile'>,
    private readonly vault: Pick<VaultApi, 'putNew'>,
    private readonly state: Pick<StatePort, 'read' | 'update'>,
  ) {}

  async file(name: string, username: string, password: string, binding: ProxySignInBinding): Promise<SignInOutcome> {
    const withFile = this.config.withFile?.bind(this.config);
    if (withFile === undefined || this.vault.putNew === undefined)
      return refused(503, 'vault_cannot', 'This machine cannot safely file a proxy sign-in.');
    return await withFile(PROXIES_CONFIG, async (file, revision) => {
      const entry = file !== undefined && Object.hasOwn(file.pool, name) ? file.pool[name] : undefined;
      if (entry === undefined) return refused(404, 'not_in_effect', 'This proxy is not in effect. Confirm it first.');
      if (revision !== binding.revision || !sameEntry(entry, binding.entry))
        return refused(409, 'proxy_changed', 'The proxy changed. Read it again and enter its sign-in afresh.');
      const userName = nameOf(entry.username),
        passName = nameOf(entry.password);
      if (userName === undefined || passName === undefined)
        return refused(409, 'no_sign_in', 'This proxy names no sign-in in proxies.yaml.');
      if (userName === passName)
        return refused(409, 'no_sign_in', 'Username and password need different secret names.');
      try {
        const read = await this.state.read(PROXY_FILINGS);
        if (!read.ok) throw new Error('filing receipts are unavailable');
        const record = read.value ?? { receipts: [] };
        const receipt = record.receipts.find(one => one.request === binding.request);
        if (receipt !== undefined && (receipt.proxy !== name || receipt.revision !== revision))
          return refused(409, 'proxy_changed', 'That filing request belongs to a different proxy revision.');
        // Each field's value-free Vault receipt survives a partial pair or a failed final receipt write.
        for (const [secret, value] of [
          [userName, username],
          [passName, password],
        ] as const) {
          if ((await this.vault.putNew!(secret as SecretName, value, binding.request)) !== 'stored')
            return refused(
              409,
              'secret_exists',
              'A secret for this proxy is already stored. This page never replaces an existing secret.',
            );
        }
        const updated = await this.state.update(PROXY_FILINGS, current => ({
          receipts: [
            ...(current?.receipts ?? []).filter(one => one.request !== binding.request),
            { request: binding.request, revision, proxy: name },
          ].slice(-32),
        }));
        if (!updated.ok) throw new Error('filing receipt could not be saved');
        return { kind: 'filed' };
      } catch {
        return refused(
          503,
          'filing_failed',
          'The sign-in could not be saved. Retry this filing, or manage its names in Secrets.',
        );
      }
    });
  }
}
