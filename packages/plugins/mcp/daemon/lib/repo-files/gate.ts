/**
 * The launch half of the repository-files approval: a REQUIRED `launch.parts` source that adds no part and only refuses (docs/repo-trust.md).
 *
 * It is a source of its own, and required, because a refusal from an optional source is skipped and the ferret would start with
 * the repository's files read anyway. Every launch (start, resume, restart, revive) passes here, so a change after the approval
 * asks again at the next start.
 */
import type { LaunchPart, LaunchPartSource, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { RepoFiles } from './service.ts';

export class RepoFilesGate implements LaunchPartSource {
  readonly required = true;

  constructor(private readonly files: Pick<RepoFiles, 'gate'>) {}

  async parts(spec: Omit<LaunchSpec, 'parts' | 'credential'>): Promise<readonly LaunchPart[]> {
    await this.files.gate({ id: spec.ferret, harness: spec.harness, folder: spec.folder });
    return [];
  }
}
