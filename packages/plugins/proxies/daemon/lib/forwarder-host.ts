import { randomBytes } from 'node:crypto';
import type { StatePort } from '@ferretry/kernel/contract';
import { type ForwarderFile, PROXIES_FORWARDER } from '../../contract/index.ts';
import { type ForwarderSources, MachineForwarder } from './forwarder.ts';

/**
 * Owns the one forwarder: started at the first launch that needs it (a machine with the switch off never opens a port),
 * on the port and token it had before when it can have them, so panes that kept their environment across a daemon
 * restart still reach it.
 */
export class ForwarderHost {
  private running: Promise<{ forwarder: MachineForwarder; file: ForwarderFile }> | undefined;

  constructor(
    private readonly sources: ForwarderSources,
    private readonly state: Pick<StatePort, 'read' | 'write'>,
  ) {}

  address(): Promise<ForwarderFile> {
    this.running ??= this.start().catch(error => {
      this.running = undefined;
      throw error;
    });
    return this.running.then(({ file }) => file);
  }

  async close(): Promise<void> {
    const running = this.running;
    this.running = undefined;
    await (await running?.catch(() => undefined))?.forwarder.close();
  }

  private async start(): Promise<{ forwarder: MachineForwarder; file: ForwarderFile }> {
    const kept = await this.state.read(PROXIES_FORWARDER).catch(() => undefined);
    const before = kept?.ok === true ? kept.value : undefined;
    const token = before?.token ?? randomBytes(32).toString('hex');
    const forwarder = await MachineForwarder.start(this.sources, token, before?.port);
    const file = { port: forwarder.port, token };
    // A file that cannot be written (damaged, read-only) costs only the restart-proof port: the forwarder still serves.
    if (before?.port !== file.port || before.token !== token)
      await this.state.write(PROXIES_FORWARDER, file).catch(() => undefined);
    return { forwarder, file };
  }
}
