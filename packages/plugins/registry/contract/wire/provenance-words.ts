import type { RegistryProvenance, RegistryPublicProvenance, RegistryLinkProvenance } from './registry-provenance.ts';

/** The immutable pin, never a mutable Git ref or a fabricated registry version number. */
export const provenanceVersion = (origin: RegistryProvenance): number | string =>
  origin.source === 'public' ? origin.revision : origin.version;
export const linkOriginWords = (origin: RegistryLinkProvenance): string =>
  `From a link, signed by ${origin.publisherName} (${origin.publisher.replace(/^fy_daemon_/u, '').slice(0, 10)})`;
export function publicOriginWords(origin: RegistryPublicProvenance): string {
  const host = new URL(origin.url).hostname;
  const address =
    host === 'github.com'
      ? `github.com/${origin.namespace}`
      : origin.namespace === host
        ? host
        : `${host}/${origin.namespace}`;
  return `From ${address} at ${origin.revision}. Nobody signed this.`;
}
