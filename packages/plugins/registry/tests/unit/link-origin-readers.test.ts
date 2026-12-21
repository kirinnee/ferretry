import { expect, test } from 'bun:test';
import type { RegistryLinkProvenance } from '../../contract/wire/index.ts';
import { renderInstalls, renderPreview } from '../../cli/lib/registry-install/render.ts';
import { rowChips, removeLabel } from '../../app/features/registries/registry-row-model.ts';
import { findOwnLists } from '../../daemon/lib/find/own-lists.ts';
import { installOf, previewOf } from './cli/registry-install/support.ts';

test('installed downloads keep the signer and fingerprint in every reader without inventing a registry or Find list', async () => {
  const provenance: RegistryLinkProvenance = {
    source: 'link',
    publisher: `fy_daemon_${'p'.repeat(43)}`,
    publisherName: 'Ines',
    linkId: `lnk_${'l'.repeat(22)}`,
    itemId: `itm_${'i'.repeat(22)}`,
    kind: 'skill',
    name: 'pdf-tools',
    version: 3,
    digest: `sha256:${'a'.repeat(64)}`,
  };
  const install = { ...installOf(), provenance };
  const origin = 'From a link, signed by Ines (pppppppppp)';
  for (const text of [
    renderPreview({ ...previewOf(), provenance }),
    renderInstalls([install]),
    rowChips([install], []).from?.text,
    rowChips([install], []).from?.title,
  ]) {
    expect(text).toContain(origin);
    expect(text).not.toContain('pinned');
    expect(text).not.toContain('registry');
  }
  expect(removeLabel(install, true)).toBe('Uninstall (from a signed link)');
  const own = await findOwnLists({
    registries: async () => ({ publisher: provenance.publisher, registries: [] }),
    installs: async () => ({ installs: [install] }),
  });
  expect(own).toEqual({ sources: [], installed: [] });
});
