/**
 * The launch half of the repository-files approval: a REQUIRED `launch.parts` source that refuses a start whose repository files
 * are not approved, and PINS the start that passes (docs/repo-trust.md).
 *
 * It is a source of its own, and required, because a refusal from an optional source is skipped and the ferret would start with
 * the repository's files read anyway. Every launch (start, resume, restart, revive) passes here, so a change after the approval
 * asks again at the next start. For Claude the part it adds carries the very documents that were judged: the harness reads the
 * project's settings from nowhere else, so a checkout or an edit after the judgement (and a file written while Claude runs) changes
 * nothing the launch reads.
 */
import type { LaunchPart, LaunchPartSource, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { JsonValue } from '@ferretry/std';
import type { RepoFiles } from './service.ts';

export class RepoFilesGate implements LaunchPartSource {
  readonly required = true;

  constructor(private readonly files: Pick<RepoFiles, 'gate'>) {}

  async parts(spec: Omit<LaunchSpec, 'parts' | 'credential'>): Promise<readonly LaunchPart[]> {
    const pin = await this.files.gate({ id: spec.ferret, harness: spec.harness, folder: spec.folder });
    return pin === undefined
      ? []
      : [
          {
            kind: 'project-settings',
            plugin: 'mcp',
            documents: pin.documents as readonly JsonValue[],
            directories: pin.directories,
            content: pin.content,
          },
        ];
  }
}
