import type { TmuxServerScopeSlot } from '../../lib/cgroups/tmux-server.ts';
import type { TmuxCommandPort, TmuxCommandResult } from '../../lib/tmux/contracts.ts';
import { startsServer } from '../../lib/tmux/script.ts';

/**
 * The terminal port that puts the server in a scope of its own BEFORE the first pane exists.
 *
 * tmux makes every pane's scope `PartOf=` the unit its SERVER sits in, so a pane born while the server is still in
 * the daemon's unit is stopped by a daemon stop — and that cannot be changed afterwards (`lib/cgroups/tmux-server.ts`).
 * Any command that can start a server therefore asks the guard first: it starts the server empty, moves it and waits
 * until it has moved, and only then does the command that makes the pane run. Every other command passes straight through.
 */
export class ServerScopedTmuxProcess implements TmuxCommandPort {
  constructor(
    private readonly inner: TmuxCommandPort,
    private readonly scope: TmuxServerScopeSlot,
  ) {}

  async execute(arguments_: readonly string[], stdin?: string): Promise<TmuxCommandResult> {
    if (startsServer(arguments_)) await this.scope.secure();
    return await this.inner.execute(arguments_, stdin);
  }
}
