import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each(
  (['purging'] as readonly ('held' | 'purging')[]).flatMap(phase =>
    (['ferret', 'terminal', 'unknown-roster', 'unknown-terminals'] as const).map(kind => [phase, kind] as const),
  ),
)('a %s purge rechecks held-folder %s', async (phase, kind) => {
  const f = await fixture();
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row);
  if (phase === 'purging') {
    const state = JSON.parse(f.state.raw(WorktreesFile)!);
    state.worktrees[0].trash.phase = 'purging';
    f.state.plant(WorktreesFile, JSON.stringify(state));
  }
  if (kind === 'ferret') f.setSessions([{ id: 'visitor', cwd: path.join(held, 'inside'), status: 'running' }]);
  if (kind === 'terminal') f.setTerminals([path.join(held, 'inside')]);
  if (kind === 'unknown-roster') f.setSessions(undefined);
  if (kind === 'unknown-terminals') f.setTerminals(undefined);
  f.clock.advance(7 * 86400000);
  await f.build().trash!.purge(yes);
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  expect(f.row().removedAt).toBeUndefined();
  expect(f.kept.length).toBeGreaterThan(0);
  expect(f.row().trash!.phase).toBe(phase);
  if (phase === 'held') {
    f.setSessions([]);
    f.setTerminals([]);
    await f.build().trash!.restore(f.target);
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  } else {
    // Positive control: with the facts reset the same purging folder IS purged.
    f.setSessions([]);
    f.setTerminals([]);
    await f.build().trash!.purge(yes);
    expect(f.row().removedAt).toBeString();
  }
});
