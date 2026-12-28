import { installLabel, type ProjectToolsFile } from '../install.ts';
import { loosenedActs } from './rows.ts';

/**
 * The rows a write of one project's tools file loosens, per install. A new install is compared with the start values, and an install
 * TAKEN OUT counts too (it would come back at the start values, so a person's Off is gone): a ferret cannot loosen a row by removing
 * the install and putting it back.
 */
export function actsLoosens(
  before: ProjectToolsFile | undefined,
  after: ProjectToolsFile | undefined,
): readonly string[] {
  const names = new Set([...Object.keys(before?.tools ?? {}), ...Object.keys(after?.tools ?? {})]);
  return [...names].flatMap(tool => {
    const was = before?.tools[tool]?.installs ?? {};
    const now = after?.tools[tool]?.installs ?? {};
    return [...new Set([...Object.keys(was), ...Object.keys(now)])].flatMap(install =>
      loosenedActs(was[install]?.acts, now[install]?.acts, `ferrets using ${installLabel(tool, install)}`),
    );
  });
}
