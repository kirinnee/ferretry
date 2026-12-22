import type { EndpointsClient, TerminalIo } from '@ferretry/kernel/manifest';
import type { TerminalsEndpoints } from '../../../contract/index.ts';
import { renderCloseFinished, renderTerminalHolders } from './render.ts';

export interface TerminalSlotsOptions {
  readonly json?: boolean;
}

/**
 * The owner's view of the terminal limit: who holds the slots, and closing what finished ferrets left
 * behind. Closing only ever touches terminals whose owner has completed, stopped or been removed.
 * Each answers its exit code.
 */
export class TerminalSlotsController {
  constructor(
    private readonly api: Pick<EndpointsClient<typeof TerminalsEndpoints>, 'holders' | 'closeFinished'>,
    private readonly io: TerminalIo,
  ) {}

  async slots(options: TerminalSlotsOptions): Promise<number> {
    return await this.guard(async () => {
      const view = await this.api.holders();
      this.print(options, view, renderTerminalHolders(view));
      return 0;
    });
  }

  async closeFinished(options: TerminalSlotsOptions): Promise<number> {
    return await this.guard(async () => {
      const result = await this.api.closeFinished();
      this.print(options, result, renderCloseFinished(result));
      if (result.failed === 0) return 0;
      this.io.err(`${result.failed} terminal(s) could not be closed\n`);
      return 1;
    });
  }

  private async guard(run: () => Promise<number>): Promise<number> {
    try {
      return await run();
    } catch (error) {
      this.io.err(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }

  private print(options: TerminalSlotsOptions, value: unknown, lines: readonly string[]): void {
    this.io.out(`${options.json === true ? JSON.stringify(value, null, 2) : lines.join('\n')}\n`);
  }
}
