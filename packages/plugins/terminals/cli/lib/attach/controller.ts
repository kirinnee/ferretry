import type { EndpointsClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { EXIT_USAGE } from '../args.ts';
import type { TerminalsEndpoints } from '../../../contract/index.ts';
import type { ITerminalAttacher } from './ports.ts';

/**
 * `fy attach <ferret>`: attach to the terminal a ferret runs in (today's `ReadsController.attach`). Only after both
 * the daemon and this client proved the complete tmux process incarnation; the attacher re-checks it here.
 */
export class AttachController {
  constructor(
    private readonly api: Pick<EndpointsClient<typeof TerminalsEndpoints>, 'attach'>,
    private readonly attacher: ITerminalAttacher,
    private readonly io: TerminalIo,
  ) {}

  async attach(invocation: VerbInvocation): Promise<number> {
    const [ferret] = invocation.args;
    if (ferret === undefined || ferret.trim() === '') {
      this.io.err('attach needs the ferret to attach to\n');
      return EXIT_USAGE;
    }
    try {
      return await this.attacher.attach(await this.api.attach({ params: { ferretId: ferret } }));
    } catch (error) {
      this.io.err(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }
}
