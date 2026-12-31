import type { FerretsApi, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import type { TaskRef } from '../../contract/index.ts';
import type {
  FerretFocus,
  FerretLiveness,
  FerretLivenessGuard,
  FerretLivenessSource,
  FerretNames,
  FerretParents,
  FerretRoster,
  FerretWord,
  HelperDirectory,
} from '../lib/board/index.ts';
import type { SerialRun } from '../lib/projects/serial.ts';

const asId = (ferret: string): FerretId => ferret as FerretId;

/** Who started whom: `FerretsApi.get(ferret).parent`. A ferret that cannot be read has no parent here. */
export class FerretsParents implements FerretParents {
  constructor(private readonly ferrets: Pick<FerretsApi, 'get'>) {}

  async parentOf(ferret: string): Promise<string | undefined> {
    return (await this.ferrets.get(asId(ferret)))?.parent;
  }
}

/** Who started whom, and what `fy send` takes to reach a ferret: its name when it has one, else its id. A lead that cannot be read is an error, never "none": whoever asks decides. */
export class FerretsHelpers implements HelperDirectory {
  constructor(private readonly ferrets: Pick<FerretsApi, 'get'>) {}

  async leadOf(ferret: string): Promise<string | undefined> {
    return (await this.ferrets.get(asId(ferret)))?.parent;
  }

  async addressOf(ferret: string): Promise<string> {
    const found = await this.ferrets.get(asId(ferret)).catch(() => undefined);
    return found?.name ?? ferret;
  }
}

/** The name a ferret's act is recorded by: `FerretsApi.get(ferret).name`, its id when Ferrets does not know it. */
export class FerretsNames implements FerretNames {
  constructor(private readonly ferrets: Pick<FerretsApi, 'get'>) {}

  async nameOf(ferret: string): Promise<string> {
    return (await this.ferrets.get(asId(ferret)).catch(() => undefined))?.name ?? ferret;
  }
}

/** Its own word, of a ferret that runs: the wait of one that starts is the line's. */
const wordOf = ({ state, waiting, working }: FerretSummary): { readonly word?: FerretWord } => {
  if (state === 'starting' || state === 'stopped') return {};
  if (waiting !== undefined)
    return {
      word: {
        does: 'waits',
        since: waiting.since,
        ...(waiting.until === undefined ? {} : { until: waiting.until }),
        ...(waiting.peerName === undefined ? {} : { forWhom: waiting.peerName }),
        ...(waiting.condition === undefined ? {} : { forWhat: waiting.condition }),
      },
    };
  return working === undefined ? {} : { word: { does: 'works', since: working.since, until: working.until } };
};

const livenessOf = (summary: FerretSummary, focusTask: TaskRef | null): FerretLiveness => ({
  id: summary.id,
  status: summary.state,
  focusCard: focusTask,
  ...wordOf(summary),
  ...(summary.waiting?.condition === undefined ? {} : { waitsFor: summary.waiting.condition }),
  ...(summary.parent === undefined ? {} : { lead: summary.parent }),
  configRead: true,
  lastActivityAt: summary.stateAt,
});

/**
 * The ferrets as the board's one liveness read. Ferrets reports a state (starting, working, idle, stopped), a parent
 * and when the state last changed; the finer signals today's roster carried (token advance, transcript, subprocess
 * times, the turn state) are not in its contract, so they read as absent and a ferret is judged by
 * its state alone (GAP: see the report).
 */
export class FerretsLiveness implements FerretLivenessSource, FerretLivenessGuard {
  constructor(
    private readonly ferrets: Pick<FerretsApi, 'list' | 'get'>,
    private readonly focus: Pick<FerretFocus, 'focusOfAll'>,
    private readonly serial: SerialRun,
  ) {}

  async roster(): Promise<FerretRoster> {
    const all = await this.ferrets.list();
    // The focus file is read once per roster, not once per ferret.
    const focused = await this.focus.focusOfAll().catch(() => new Map<string, TaskRef | null>());
    const sessions = new Map<string, FerretLiveness>();
    for (const summary of all) sessions.set(summary.id, livenessOf(summary, focused.get(summary.id) ?? null));
    return { held: new Set(sessions.keys()), sessions };
  }

  /**
   * Ferrets exposes no way to hold a ferret still, so this serializes the board's own decisions that rest on a roster
   * and reads the named ferrets fresh inside that section: the board cannot race itself, a ferret's own end still can
   * (GAP: a hold in the Ferrets contract would close it).
   */
  async settled<T>(ids: readonly string[], work: (fresh: FerretRoster) => Promise<T>): Promise<T> {
    return await this.serial.run('board:liveness', async () => {
      const sessions = new Map<string, FerretLiveness>();
      const held = new Set<string>();
      const focused = await this.focus.focusOfAll().catch(() => new Map<string, TaskRef | null>());
      for (const id of ids) {
        const summary = await this.ferrets.get(asId(id)).catch(() => undefined);
        if (summary === undefined) continue;
        held.add(id);
        sessions.set(id, livenessOf(summary, focused.get(id) ?? null));
      }
      return await work({ held, sessions });
    });
  }
}
