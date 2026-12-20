import type { ConfigCollectionDef, ConfigPort, ConfigWriteOutcome } from '@ferretry/kernel/contract';
import { type ProjectToolsFile, TOOL_INSTALLS_CONFIG } from '../../contract/index.ts';
import { type InstallFiles, type InstallWrite, ToolsRefused } from '../lib/ports.ts';

const DEF = TOOL_INSTALLS_CONFIG as ConfigCollectionDef<ProjectToolsFile>;

/** The refusal for a write the kernel neither put into effect nor kept for the owner. Names and positions only, never a value. */
function refusalOf(outcome: Exclude<ConfigWriteOutcome, { kind: 'written' | 'held' }>): ToolsRefused {
  if (outcome.kind === 'conflict')
    return new ToolsRefused(409, 'the project’s tools changed while this ran; read them again and redo it');
  const why = outcome.issues.map(issue => `${issue.path} ${issue.message}`.trim()).join('; ');
  return new ToolsRefused(400, `the project’s tools file was refused${why === '' ? '' : `: ${why}`}`);
}

/** The per-project install files through the kernel's config writer: a caller's write, so an owner's act goes into effect and anyone else's is held. */
export class ConfigInstallFiles implements InstallFiles {
  constructor(
    private readonly config: Pick<
      ConfigPort,
      'collection' | 'etag' | 'fileState' | 'writeAsCaller' | 'remove' | 'watch'
    >,
  ) {}

  all(): ReadonlyMap<string, ProjectToolsFile> {
    return this.config.collection(DEF);
  }

  async etag(project: string): Promise<string> {
    return await this.config.etag(DEF, project);
  }

  held(project: string): boolean {
    return this.config.fileState(DEF, project).state === 'held';
  }

  onChange(listener: () => void): () => void {
    return this.config.watch(DEF, listener);
  }

  async write(project: string, file: ProjectToolsFile | undefined, ifMatch: string): Promise<InstallWrite> {
    const outcome =
      file === undefined
        ? await this.config.remove(DEF, project, { ifMatch })
        : await this.config.writeAsCaller(DEF, project, { patch: { tools: file.tools } }, { ifMatch });
    if (outcome.kind === 'held')
      return {
        kind: 'held',
        sentence: `the change waits for the owner to confirm it (${outcome.sentences.join('; ')})`,
      };
    if (outcome.kind !== 'written') throw refusalOf(outcome);
    return { kind: 'written' };
  }
}
