import type { StatePort } from '@ferretry/kernel/contract';
import { LOGINS_HEALTH, type LoginHealthState } from '../../../contract/index.ts';

/**
 * Logins' own durable record of each login's sign-in counter and ended level, in `state/logins/health.json` (the kernel's
 * private, atomic file). Ids, counters, words and instants only. A document that is missing or damaged reads as none held:
 * every login then starts at counter 0, and the next pass states what it reads again. A write that fails throws, and the
 * health service names it and keeps the level in memory.
 */
export class StateLoginHealth {
  constructor(private readonly state: Pick<StatePort, 'read' | 'write'>) {}

  async load(): Promise<LoginHealthState['logins']> {
    const read = await this.state.read(LOGINS_HEALTH).catch(() => undefined);
    return read === undefined || !read.ok || read.value === undefined ? {} : read.value.logins;
  }

  async save(logins: LoginHealthState['logins']): Promise<void> {
    await this.state.write(LOGINS_HEALTH, { format: 1, logins });
  }
}
