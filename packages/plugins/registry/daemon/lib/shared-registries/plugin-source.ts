import { canonicalJson } from '@ferretry/std';
import {
  RegistryPackageSchema,
  RegistryPartSchema,
  type RegistryPackage,
  type RegistryPartProvider,
} from '../../../contract/index.ts';
import { holdsCredential } from '../boundary.ts';
import { NORMALISED_REGISTRY_ID, NORMALISED_ITEM_ID, summaryFromDescription } from './freeze.ts';
import type { RegistryIdentitySource } from './ports.ts';
import type { RelayCrypto } from '../relay-wire/index.ts';
import { RegistryRefusal } from './refusal.ts';

export async function checkPluginSource(
  pkg: RegistryPackage,
  parts: ((kind: string) => RegistryPartProvider | undefined) | undefined,
): Promise<void> {
  const provider = parts?.('plugin');
  if (provider?.check === undefined)
    throw new RegistryRefusal('source_refused', 'Turn on Plugin Host before publishing a plugin.');
  if (pkg.source.type !== 'registry' || pkg.parts.length !== 1 || pkg.parts.some(part => part.kind !== 'plugin'))
    throw new RegistryRefusal('source_refused', 'A code plugin carries one plugin part from a signed registry.');
  for (const part of pkg.parts) {
    try {
      await provider.check(part);
    } catch (error) {
      throw new RegistryRefusal(
        'source_refused',
        error instanceof Error ? error.message : 'This plugin cannot be installed.',
      );
    }
  }
}

/** Registry sees only its provider contract. It knows no plugin folder, parser, approval record or installer. */
export async function readPluginSource(
  deps: {
    readonly parts?: (kind: string) => RegistryPartProvider | undefined;
    readonly identity: RegistryIdentitySource;
    readonly crypto: RelayCrypto;
  },
  name: string,
) {
  const provider = deps.parts?.('plugin');
  if (provider?.source === undefined)
    throw new RegistryRefusal('source_refused', 'Turn on Plugin Host to read an approved plugin source.');
  let source: Awaited<ReturnType<NonNullable<RegistryPartProvider['source']>>>;
  try {
    source = await provider.source(name);
  } catch (error) {
    throw new RegistryRefusal(
      'source_refused',
      error instanceof Error ? error.message : `${name}: this approved source is unavailable.`,
    );
  }
  const part = RegistryPartSchema.parse(source.part);
  if (part.kind !== 'plugin' || part.name !== name)
    throw new RegistryRefusal('source_refused', `${name}: the plugin provider returned another source.`);
  const identity = await deps.identity.identity();
  if (identity === undefined) throw new RegistryRefusal('source_refused', 'This machine has no publishing identity.');
  const encoded = canonicalJson(part.payload);
  if (!encoded.ok || holdsCredential(encoded.text) || holdsCredential(source.summary))
    throw new RegistryRefusal('source_refused', `${name}: remove credentials from the plugin source or summary.`);
  const bytes = new TextEncoder().encode(encoded.text);
  const digest = await deps.crypto.sha256(bytes);
  const pkg = RegistryPackageSchema.parse({
    source: {
      type: 'registry',
      publisher: identity.daemonId,
      registryId: NORMALISED_REGISTRY_ID,
      itemId: NORMALISED_ITEM_ID,
      version: 1,
    },
    pin: {
      digest: `sha256:${Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')}`,
      size: bytes.length,
      publishedAt: source.publishedAt,
    },
    license: 'Unspecified',
    parts: [part],
  });
  await checkPluginSource(pkg, deps.parts);
  const summary = summaryFromDescription(source.summary);
  return {
    reference: { kind: 'plugin' as const, name },
    location: `Approved plugin ${name}`,
    name,
    harness: undefined,
    body: { kind: 'plugin' as const, package: pkg },
    derived: (summary === undefined ? { problem: 'Give this plugin a summary.' } : { summary }) as
      | { readonly problem: string }
      | { readonly summary: string },
    problems: source.problems,
    sourceReview: source.review,
    sourceWarnings: source.warnings,
  };
}
