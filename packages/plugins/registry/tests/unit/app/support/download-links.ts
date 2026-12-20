import {
  OwnedRegistryLinkSchema,
  RegistryLinkPreviewSchema,
  registryLinkUrl,
  type CreatedRegistryLink,
} from '../../../../contract/wire/index.ts';
import { DIGEST, ITEM } from './registry-views.ts';

export const LINK_ID = `lnk_${'l'.repeat(22)}`;
export const LINK_PUBLISHER = `fy_daemon_${'A'.repeat(43)}`;
export const AT = '2026-12-20T10:00:00.000Z';
export const FUTURE = '2099-12-21T10:00:00.000Z';
export function downloadLink(change: Record<string, unknown> = {}) {
  return OwnedRegistryLinkSchema.parse({
    linkId: LINK_ID,
    itemId: ITEM,
    name: 'pdf-tools',
    itemKind: 'skill',
    version: 2,
    kind: 'one-time',
    state: 'live',
    createdAt: AT,
    servedSince: AT,
    expiresAt: FUTURE,
    opens: 0,
    ...change,
  });
}
export function downloadPreview(change: Record<string, unknown> = {}) {
  return RegistryLinkPreviewSchema.parse({
    itemId: ITEM,
    version: 2,
    newItem: false,
    name: 'pdf-tools',
    itemKind: 'skill',
    summary: 'PDF tools',
    review: [{ label: 'Skill file SKILL.md', text: '# pdf tools\n', document: true }],
    warnings: [],
    problems: [],
    digest: DIGEST,
    envelopeBytes: 16_400,
    tooBig: false,
    ...change,
  });
}
export function madeDownload(change: Record<string, unknown> = {}): CreatedRegistryLink {
  return {
    link: downloadLink(change),
    url: registryLinkUrl('https://app.example.test', {
      bundleId: 'A'.repeat(22),
      key: 'A'.repeat(43),
      publisher: LINK_PUBLISHER,
    }),
  };
}
export const downloadList = (links = [downloadLink()]) => ({ publisher: LINK_PUBLISHER, links, max: 50 as const });
