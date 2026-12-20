import type { StatePort } from '@ferretry/kernel/contract';
import { QUOTAS_STATE, type QuotaFile } from '../../../../contract/index.ts';

/** The saved measurement and read time; failure counts deliberately live only in the daemon. */
export class StateProviderQuotas {
  constructor(private readonly state: StatePort) {}

  async read(login: string): Promise<QuotaFile | undefined> {
    const stored = await this.state.read(QUOTAS_STATE, login);
    return stored.ok ? (stored.value ?? undefined) : undefined;
  }

  async write(login: string, quota: QuotaFile): Promise<void> {
    const stored = await this.state.read(QUOTAS_STATE, login);
    if (stored.ok) await this.state.write(QUOTAS_STATE, quota, login);
  }
}
