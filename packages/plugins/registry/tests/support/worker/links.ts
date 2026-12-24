import {
  REGISTRY_LINK_BUNDLE_FORMAT,
  REGISTRY_LINK_FORMAT,
  registryCanonicalText,
  LINK_ITEM_REGISTRY_ID,
  type SharedRegistryItem,
  SharedRegistryItemSchema,
  type SharedRegistryLink,
  type SharedRegistryLinkBundle,
  SharedRegistryLinkBundleSchema,
  SharedRegistryLinkSchema,
} from '../../../contract/wire/index.ts';
import { registryItemDigest, mintLinkSecrets, signRegistryLink } from '../../../worker/src/lib/index.ts';
import { newDaemonIdentity, relayCrypto } from './identities.ts';

export const LINK_AT = '2026-10-31T09:00:00.000Z';
export const LINK_NOT_AFTER = '2026-11-07T09:00:00.000Z';
const LINK_ID = `lnk_${'a'.repeat(22)}`;
const ITEM = `itm_${'s'.repeat(22)}`;

export const linkSkill = (publisher: string, content = '# pdf tools\n'): SharedRegistryItem =>
  SharedRegistryItemSchema.parse({
    format: 'ferretry-catalog-item',
    version: 1,
    publisher,
    registryId: LINK_ITEM_REGISTRY_ID,
    itemId: ITEM,
    itemVersion: 3,
    name: 'pdf-tools',
    summary: 'Split, merge and OCR PDFs',
    kind: 'skill',
    skill: { files: [{ path: 'SKILL.md', content }] },
  });

/** One publisher, one skill, one signed public link and the bundle that carries them. */
export async function linkWorld(changes: Partial<SharedRegistryLink> = {}) {
  const identity = await newDaemonIdentity();
  const secrets = mintLinkSecrets(relayCrypto);
  const item = linkSkill(identity.daemonId);
  const measured = await registryItemDigest(relayCrypto, item);
  if (measured === null) throw new Error('no canonical form');
  const link = SharedRegistryLinkSchema.parse({
    format: REGISTRY_LINK_FORMAT,
    version: 1,
    publisher: identity.daemonId,
    publisherName: 'studio-box',
    linkId: LINK_ID,
    bundleId: secrets.bundleId,
    kind: 'public',
    sequence: 1,
    issuedAt: LINK_AT,
    notAfter: LINK_NOT_AFTER,
    item: {
      itemId: ITEM,
      kind: 'skill',
      name: 'pdf-tools',
      summary: item.summary,
      version: 3,
      digest: measured.digest,
      size: measured.size,
      publishedAt: LINK_AT,
    },
    ...changes,
  });
  const signed = await signRegistryLink(relayCrypto, identity, link);
  if (!signed.ok) throw new Error(signed.reason);
  const bundle: SharedRegistryLinkBundle = SharedRegistryLinkBundleSchema.parse({
    format: REGISTRY_LINK_BUNDLE_FORMAT,
    version: 1,
    signedLink: signed.value,
    item,
  });
  const text = registryCanonicalText(bundle);
  if (!text.ok) throw new Error(text.reason);
  return { identity, secrets, item, link, signed: signed.value, bundle, text: text.text };
}
