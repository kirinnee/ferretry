import {
  personalSourcePaths,
  portableSourceRefusal,
  type RegistryPackage,
  type RegistryPartProvider,
} from '../../../contract/index.ts';
import { holdsCredential, type SharedRegistryItem } from '../boundary.ts';
import { readItem, type ItemReading } from './freeze.ts';
import { RegistryRefusal } from './refusal.ts';

/** Tool summaries are prose too: path examples are fine, local secret mappings and values are not. */
export function checkToolSummary(kind: string, summary: string): void {
  if (kind !== 'tool' && kind !== 'plugin') return;
  const refusal = portableSourceRefusal({ summary }, holdsCredential);
  if (refusal !== undefined) throw new RegistryRefusal('source_refused', refusal);
}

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
  const refusal = portableSourceRefusal(pkg, holdsCredential);
  if (refusal !== undefined) throw new RegistryRefusal('source_refused', refusal);
  if (holdsCredential(JSON.stringify(pkg)))
    throw new RegistryRefusal('source_refused', 'package: use secret names only; remove the raw credential.');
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

/** Add advice only to the publisher's preview. Signed bytes and the installer's warnings remain unchanged. */
export function readPublisherItem(item: SharedRegistryItem): ItemReading {
  const reading = readItem(item);
  return item.kind !== 'tool' && item.kind !== 'plugin'
    ? reading
    : {
        ...reading,
        warnings: [
          ...reading.warnings,
          ...personalSourcePaths({ summary: item.summary, ...item.package }).map(place => ({
            code: 'personal-path' as const,
            text: `${place.field}:${place.line} names a person's folder. Review it before sharing.`,
          })),
        ],
      };
}
