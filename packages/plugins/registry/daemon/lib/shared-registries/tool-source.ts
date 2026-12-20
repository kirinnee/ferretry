import { portableSourceRefusal, type RegistryPackage, type RegistryPartProvider } from '../../../contract/index.ts';
import { holdsCredential } from '../boundary.ts';
import { RegistryRefusal } from './refusal.ts';

/** A publisher asks the installed owner to parse exactly what the installer will parse. Never builds or writes. */
export async function checkToolSource(
  pkg: RegistryPackage,
  parts: ((kind: string) => RegistryPartProvider | undefined) | undefined,
): Promise<void> {
  const provider = parts?.('tool');
  if (provider?.check === undefined)
    throw new RegistryRefusal('source_refused', 'Turn on Tools before publishing a tool bundle.');
  if (pkg.parts.length !== 1 || pkg.parts.some(part => part.kind !== 'tool'))
    throw new RegistryRefusal('source_refused', 'A tool bundle source carries one tool part with all its tools.');
  const refusal = portableSourceRefusal(pkg);
  if (refusal !== undefined) throw new RegistryRefusal('source_refused', refusal);
  if (holdsCredential(JSON.stringify(pkg)))
    throw new RegistryRefusal(
      'source_refused',
      'A shared tool source carries secret names only; remove the raw credential.',
    );
  for (const part of pkg.parts) {
    try {
      await provider.check(part);
    } catch (error) {
      throw new RegistryRefusal(
        'source_refused',
        error instanceof Error ? error.message : 'This tool bundle cannot be installed.',
      );
    }
  }
}
