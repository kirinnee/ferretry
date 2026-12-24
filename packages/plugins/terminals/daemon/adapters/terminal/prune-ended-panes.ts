import type { TmuxCommandPort } from '../../lib/tmux/contracts.ts';
import { isTmuxServerAbsent } from '../../lib/tmux/server-absent.ts';
import { executeThroughServerExit } from '../../lib/tmux/server-race.ts';
import { ferretTmuxSession, isServerEmpty } from '../tmux/tmux-runner.ts';
import type { StateTerminalPanes } from './state-surface-events.ts';

/** What a ferret's change says (the part of `ferrets.changed` this reads). */
export interface FerretChange {
  readonly ferret: string;
  readonly state?: string;
  readonly gone?: true;
}

/**
 * A ferret ended, as `ferrets.changed` tells it: its pane leaves `terminals.json`. A ferret that went away loses its
 * whole ring and its launch scope too; one that only stopped keeps its control history (the takeovers a restart
 * replays; only the driving markers go) and its scope, so a later stop can still end helpers it left behind. A stopped
 * ferret is dropped only while it is STILL stopped when the write runs, so a resume that got there first keeps its pane.
 */
export function endedFerretOf(
  panes: Pick<StateTerminalPanes, 'forget'>,
  summary: (ferret: string) => Promise<{ readonly state: string } | undefined>,
): (change: FerretChange) => Promise<void> {
  return async change => {
    if (change.gone === true) {
      await panes.forget(change.ferret, { scope: ferretTmuxSession(change.ferret), ring: 'drop' });
    } else if (change.state === 'stopped') {
      await panes.forget(change.ferret, {
        still: async () => (await summary(change.ferret))?.state === 'stopped',
      });
    }
  };
}

/**
 * The first reconcile: one `tmux list-sessions`, then every pane whose session is not there is removed and its ring is
 * compacted (its control history stays). A server that is not running holds nothing, so every pane goes; any other
 * refusal proves nothing and removes nothing. A listing that met the server exiting is asked again first
 * ({@link executeThroughServerExit}), so it does not leave every stale pane behind. Answers how many ferrets were removed.
 */
export async function pruneEndedPanes(options: {
  readonly panes: Pick<StateTerminalPanes, 'pruneUnlisted'>;
  readonly tmux: TmuxCommandPort;
  /** Waits between the asks (the daemon passes `kernel.clock.after`); absent, the ask is repeated at once. */
  readonly pause?: (milliseconds: number) => Promise<void>;
}): Promise<number> {
  return await options.panes.pruneUnlisted(async () => {
    const listed = await executeThroughServerExit(
      options.tmux,
      ['list-sessions', '-F', '#{session_name}'],
      options.pause ?? (async () => undefined),
    );
    if (listed.code !== 0 && !isTmuxServerAbsent(listed.stderr) && !isServerEmpty(listed.stderr)) return undefined;
    const names = listed.code === 0 ? listed.stdout.split('\n') : [];
    return new Set(names.map(line => line.trim()).filter(line => line !== ''));
  }, ferretTmuxSession);
}
