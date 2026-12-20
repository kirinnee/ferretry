import { expect, test } from 'bun:test';
import type { CatalogApprovedPart } from '@ferretry/plugin-catalogs/contract';
import { AcpInstalledHarnessSchema } from '../../contract/harness-directory.ts';
import { harnessScope, registryHarnessApproved } from '../../daemon/lib/harness-approval.ts';

const target = { scope: 'machine' as const };
const entry = { key: 'agent', title: 'Agent', version: '1.0.0', command: ['agent', '--stdio'] };
const authority = {
  part: { id: 'agent-part', kind: 'harness', payload: entry },
  target,
  provenance: { digest: 'fixture' },
} as unknown as CatalogApprovedPart;
const row = AcpInstalledHarnessSchema.parse({
  entry,
  scope: harnessScope(target),
  owner: JSON.stringify({ part: authority.part.id, target }),
  provenance: authority.provenance,
});

test('a receipt alone cannot approve itself; the committed part, target and provenance must match', () => {
  expect(registryHarnessApproved(row, [])).toBe(false);
  expect(registryHarnessApproved(row, [authority])).toBe(true);
  for (const changed of [
    { part: { ...authority.part, kind: 'tool' } },
    { part: { ...authority.part, id: 'other-part' } },
    { part: { ...authority.part, payload: {} } },
    { part: { ...authority.part, payload: { ...entry, version: '2.0.0' } } },
    { provenance: { digest: 'different' } },
    { target: { scope: 'runtime', runtime: 'other', profile: 'default' } },
  ])
    expect(registryHarnessApproved(row, [{ ...authority, ...changed } as CatalogApprovedPart])).toBe(false);
  expect(registryHarnessApproved({ ...row, scope: { kind: 'runtime', runtime: 'other' } }, [authority])).toBe(false);
});

test('each registry target has an explicit launch scope', () => {
  expect(harnessScope(target)).toEqual({ kind: 'machine' });
  expect(harnessScope({ scope: 'project', projectRoot: '/project', harness: 'claude-code' })).toEqual({
    kind: 'project',
    root: '/project',
  });
  expect(harnessScope({ scope: 'runtime', runtime: 'named', profile: 'default' })).toEqual({
    kind: 'runtime',
    runtime: 'named',
  });
});
