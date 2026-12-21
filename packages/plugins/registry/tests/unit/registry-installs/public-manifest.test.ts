import { expect, test } from 'bun:test';
import { crypto, newIdentity, skillItem, mcpItem } from '../../support/registry-fixtures.ts';
import { signRegistryManifest } from '../../support/registry-crypto.ts';
import { GOVERNANCE, projectTarget, request, rig, runtimeTarget } from './service-support.ts';

async function publicRequest(kind: 'skill' | 'mcp' = 'skill') {
  const identity = await newIdentity();
  const item = kind === 'skill' ? skillItem(identity.daemonId) : mcpItem(identity.daemonId);
  const input = await request(identity, item, kind === 'skill' ? projectTarget() : runtimeTarget());
  const signed = await signRegistryManifest(crypto, identity, {
    ...input.signedManifest.manifest,
    visibility: 'public',
  });
  if (!signed.ok) throw new Error(signed.reason);
  return { ...input, signedManifest: signed.value };
}

test('a public signed manifest entering the ordinary preview keeps public signals and the public wait', async () => {
  const r = rig();
  const preview = await r.service.preview('project', await publicRequest());
  expect(preview.waitsUntil).toBe('2026-11-03T10:00:00.000Z');
  expect(preview.warnings.map(warning => warning.code)).toContain('brand-new');
  await expect(
    r.service.apply('project', { previewId: preview.previewId, secretBindings: {} }, GOVERNANCE),
  ).rejects.toMatchObject({ code: 'registry_waiting' });
  expect(r.store.state.installs).toHaveLength(0);
  const installed = await r.service.apply(
    'project',
    { previewId: preview.previewId, secretBindings: {}, installBeforeWait: true },
    GOVERNANCE,
  );
  expect(installed.install.provenance.source).toBe('registry');
});

test('a public signed MCP cannot go straight into an enabled runtime', async () => {
  const r = rig();
  await expect(r.service.preview('runtime', await publicRequest('mcp'))).rejects.toMatchObject({
    code: 'registry_not_installable',
  });
  expect(r.store.state.installs).toHaveLength(0);
});
