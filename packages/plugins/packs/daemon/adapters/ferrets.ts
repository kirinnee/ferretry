import {
  type FerretId,
  type FerretsApi,
  type FerretSummary,
  DAEMON_ORIGIN,
  type PackId,
} from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { PACK_CLEAN_UP_PACK } from '../../contract/index.ts';
import { depthOf, packEligibleInLineage, type ParentFacts, runningChildCount } from '../lib/admission.ts';
import type { CleanUpStartRequest } from '../lib/cleanup/service.ts';

/** A ferret that is a person's own terminal is interactive: its helpers are held to the wider limit. */
const isInteractive = (ferret: FerretSummary): boolean =>
  ferret.mode === 'interactive' || (ferret.mode === undefined && ferret.role === 'lead');

/**
 * Pack mode's view of the Ferrets port: a parent as admission needs it (depth, running children) and the start of the
 * clean-up ferret. Helpers are started by Ferrets (`fy new`); Packs only answers `start.decide` for them.
 */
export class PackFerrets {
  constructor(private readonly ferrets: () => FerretsApi) {}

  async depth(ferret: string): Promise<number> {
    return await depthOf(ferret, async id => await this.ferrets().get(id as FerretId));
  }

  /** Whether the ferret is an ordinary one, told about Pack mode: its own label and pack, and no warden above it. */
  async eligible(ferret: string): Promise<boolean> {
    return await packEligibleInLineage(ferret, async id => await this.ferrets().get(id as FerretId));
  }

  async parent(id: string, candidate?: string): Promise<ParentFacts | undefined> {
    const ferrets = this.ferrets();
    const summary = await ferrets.get(id as FerretId);
    if (summary === undefined) return undefined;
    const [depth, children] = await Promise.all([this.depth(id), ferrets.list({ parent: id as FerretId })]);
    // Ferrets restores the queue words only while re-deciding a released start. It already occupies a slot, so count
    // every OTHER child. A fresh candidate has no queued record; its parent's count stays exactly as it was.
    const others = children.filter(
      child => child.id !== candidate || child.state !== 'starting' || child.waiting === undefined,
    );
    return { id, interactive: isInteractive(summary), depth, runningChildren: runningChildCount(id, others) };
  }

  /** The hidden builder ferret: started under its own pack id in a Ferretry folder, never in a project. */
  async startBuilder(
    request: CleanUpStartRequest,
  ): Promise<{ readonly id: string; readonly name?: string | undefined }> {
    const ferrets = this.ferrets();
    // The clean-up builder runs in a Ferretry folder the service chose, never a caller's: the daemon's own start.
    const started = await ferrets.start(
      {
        role: 'helper',
        by: 'pack',
        pack: (request.pack || PACK_CLEAN_UP_PACK) as PackId,
        harness: request.harness,
        runtime: request.runtime,
        folder: request.cwd,
        prompt: request.prompt,
        options: {
          title: request.name,
          mode: request.mode,
          ...(request.model === undefined ? {} : { model: request.model }),
        },
      },
      DAEMON_ORIGIN,
    );
    if (!started.ok) {
      if (started.error.code === 'runner_unavailable')
        throw new ApiError(503, started.error.reason, started.error.code);
      throw new Error(started.error.reason);
    }
    const ferret = await ferrets.get(started.value);
    return { id: started.value, ...(ferret === undefined ? {} : { name: ferret.name }) };
  }

  async state(ferret: string): Promise<string | undefined> {
    return (await this.ferrets().get(ferret as FerretId))?.state;
  }

  async stop(ferret: string, reason: string): Promise<void> {
    await this.ferrets().stop(ferret as FerretId, 'now', reason);
  }
}
