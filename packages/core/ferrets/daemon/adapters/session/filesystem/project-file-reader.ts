import { dirname } from 'node:path';
import { ApiError, type KernelPorts, type Redaction } from '@ferretry/kernel/contract';
import type { FerretsApi } from '../../../../contract/index.ts';
import { readFileAsPerson } from '../../../lib/runtime/mounts/session-filesystem.ts';
import { type SessionGit, SessionFilesystem } from '../../../lib/session/filesystem/index.ts';
import { KernelSessionRootPinner } from './kernel-root-pinner.ts';

export interface ProjectFileReaderDeps {
  readonly roots: Pick<KernelPorts['roots'], 'root'>;
  readonly git: SessionGit;
  readonly redaction: Pick<Redaction, 'read'>;
  readonly nowMs: () => number;
  /** The person's home folder, as the file service takes it. */
  readonly home: () => string | undefined;
}

/**
 * `FerretsApi.readProjectFileAsPerson`: a PERSON's masked read of one file below a folder Projects admitted. The folder is held
 * through the kernel's read-only `imports` root, ANCHORED at its parent, so the folder must be exactly its spelling below the
 * parent at the moment of the read (a folder swapped for a link after Projects looked is refused); the service, the pinner,
 * the path policy and the masking are the file browser's own. A call a ferret made is refused before anything is opened.
 */
export function projectFileReader(deps: ProjectFileReaderDeps): NonNullable<FerretsApi['readProjectFileAsPerson']> {
  return async (folder, path, byFerret) => {
    if (byFerret === true)
      throw new ApiError(403, 'a project file is read by a person, not by a ferret', 'person_only');
    const filesystem = new SessionFilesystem(
      new KernelSessionRootPinner(deps.roots.root('imports', { subfolder: folder, within: dirname(folder) })),
      deps.git,
      deps.nowMs,
      deps.home(),
    );
    return await readFileAsPerson(filesystem, deps.redaction, folder, path);
  };
}
