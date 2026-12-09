import type { StatePort } from '@ferretry/kernel/contract';
import { LOGINS_HEALTH, type LoginHealthState } from '../../../contract/index.ts';

/**
 * Logins' own durable record of each login's sign-in counter and ended level, in `state/logins/health.json` (the kernel's
 * private, atomic file). Ids, counters, words and instants only. A document that is MISSING reads as none held (every login
 * starts at counter 0). One that is PRESENT but damaged or unreadable THROWS: the health service then keeps its state in
 * memory and never saves over it, because restarting the counters would repeat `loginId + signIn` keys other plugins
 * have closed. A write that fails throws, and the health service names it and keeps the level in memory.
 */
export class StateLoginHealth {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write'>) {}

  async load(): Promise<LoginHealthState['logins']> {
    const read = await this.state.read(LOGINS_HEALTH);
    if (!read.ok) throw new Error('the login health document is present but could not be read');
    return read.value === undefined ? {} : read.value.logins;
  }

  async save(logins: LoginHealthState['logins']): Promise<void> {
    await this.state.write(LOGINS_HEALTH, { format: 1, logins });
  }
}
