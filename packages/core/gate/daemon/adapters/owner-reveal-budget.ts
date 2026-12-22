import { ApiError, type StatePort } from '@ferretry/kernel/contract';
import { OwnerRevealLedgerFile } from '../../contract/owner-reveal-ledger.ts';
import { reserveReveal } from '../lib/owner-values.ts';

/** State's atomic update serializes callers and commits a slot before any value is opened. */
export class StateOwnerRevealBudget {
  constructor(private readonly state: StatePort) {}
  async take(device: string, now: number): Promise<boolean> {
    let allowed = false;
    const written = await this.state.update(OwnerRevealLedgerFile, current => {
      const next = reserveReveal(current?.reveals ?? [], device, now);
      allowed = next.allowed;
      return { format: 1 as const, reveals: next.reveals };
    });
    if (!written.ok)
      throw new ApiError(
        503,
        'The reveal and export budget could not be checked. Nothing was revealed.',
        'reveal_budget_unavailable',
      );
    return allowed;
  }
}
