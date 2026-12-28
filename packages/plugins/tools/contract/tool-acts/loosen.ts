import { installLabel, type ProjectToolsFile } from '../install.ts';
import { loosenedActs } from './rows.ts';

/** The rows a write of one project's tools file loosens, per install. A new install is compared with the start values. */
export function actsLoosens(
  before: ProjectToolsFile | undefined,
  after: ProjectToolsFile | undefined,
): readonly string[] {
  return Object.entries(after?.tools ?? {}).flatMap(([tool, entry]) =>
    Object.entries(entry.installs).flatMap(([install, now]) =>
      loosenedActs(
        before?.tools[tool]?.installs[install]?.acts,
        now.acts,
        `ferrets using ${installLabel(tool, install)}`,
      ),
    ),
  );
}
