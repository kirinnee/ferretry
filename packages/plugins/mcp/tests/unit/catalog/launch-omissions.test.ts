import { expect, test } from 'bun:test';
import { withLaunchOmissions } from '../../../daemon/lib/catalog/launch-omissions.ts';
import type { ResolvedMcpServer } from '../../../daemon/lib/inventory/service.ts';

test('an omitted final alias marks only its exact original inventory definition, preserving approval', async () => {
  const identity = { serverId: 'a'.repeat(64), definition: 'b'.repeat(64) };
  const original = {
    catalog: { name: 'grafana', enabled: true },
    screenIdentity: identity,
    runtimes: [{ runtime: 'work', approval: 'approved' }],
  } as unknown as ResolvedMcpServer;
  const unrelated = { ...original, screenIdentity: { ...identity, serverId: 'c'.repeat(64) } };
  const edited = { ...original, screenIdentity: { ...identity, definition: 'c'.repeat(64) } };
  const noCatalog = { screenIdentity: identity } as ResolvedMcpServer;
  const noIdentity = { catalog: original.catalog } as ResolvedMcpServer;
  const rows = [original, unrelated, edited, noCatalog, noIdentity];
  const marked = await withLaunchOmissions(rows, new Set(['grafana-wrapped', 'unknown']), async name =>
    name === 'unknown' ? undefined : identity,
  );
  expect(marked[0]).toMatchObject({
    runtimes: [{ approval: 'approved' }],
    catalog: { enabled: false, hidden: 'left out of this launch: settings now own its wrapper name' },
  });
  for (let at = 1; at < rows.length; at++) expect(marked[at]).toBe(rows[at]);
  expect(await withLaunchOmissions(rows, new Set(), async () => identity)).toEqual(rows);
});

test('unknown launch evidence or a lost alias binding never marks an enabled repository row as enabled', async () => {
  const repository = {
    origin: { layer: 'repo' },
    catalog: { enabled: true },
    screenIdentity: { serverId: 'a'.repeat(64), definition: 'b'.repeat(64) },
  } as unknown as ResolvedMcpServer;
  const machine = { ...repository, origin: { layer: 'global' } } as ResolvedMcpServer;
  const pending = {
    ...repository,
    catalog: { ...repository.catalog, enabled: false, hidden: 'pending' },
  } as ResolvedMcpServer;
  const rows = [repository, machine, pending];
  for (const names of [undefined, new Set(['missing-alias'])]) {
    const marked = await withLaunchOmissions(rows, names, async () => undefined);
    expect(marked[0]?.catalog).toMatchObject({
      enabled: false,
      hidden: 'launch inclusion unknown: omitted server names could not be recovered; relaunch to verify',
    });
    expect(marked[1]).toBe(machine);
    expect(marked[2]).toBe(pending);
  }
});
