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
import type { PinLeftOut } from './pin-settle.ts';
import type { RepoFiles } from './service.ts';

/** The sentence for the ferret when exception rules were left out of the pinned settings. */
const leftOutText = (leftOut: PinLeftOut): string =>
  `This repository's settings files hold ${leftOut.count} permission exception rule(s) (a rule starting with !) in ${leftOut.files.join(', ')}. They are not applied here, because more than one of those files denies or asks about something and the exceptions cannot be told apart once joined. Everything those files deny or ask about stays denied or asked: ask the person if you need one of those paths.`;

export class RepoFilesGate implements LaunchPartSource {
  readonly required = true;

  constructor(private readonly files: Pick<RepoFiles, 'gate'>) {}

  async parts(spec: Omit<LaunchSpec, 'parts' | 'credential'>): Promise<readonly LaunchPart[]> {
    const pin = await this.files.gate({ id: spec.ferret, harness: spec.harness, folder: spec.folder });
    if (pin === undefined) return [];
    const settings: LaunchPart = {
      kind: 'project-settings',
      plugin: 'mcp',
      documents: pin.documents as readonly JsonValue[],
      directories: pin.directories,
      content: pin.content,
    };
    // Said to the ferret too: it runs with rules this repository's files did not quite say (names and a number, never a rule).
    return pin.leftOut === undefined
      ? [settings]
      : [settings, { kind: 'instruction', id: 'mcp-repo-exceptions', text: leftOutText(pin.leftOut) }];
  }
}
