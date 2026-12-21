import { expect, test } from 'bun:test';
import { ToolUpdates } from '../../daemon/lib/update/updates.ts';
import { ID_A, LOCK, PROJECTS } from './support.ts';
import { approval, bundle, bundleWorld, part, target } from './bundle-support.ts';

test('an individual update keeps bundle ownership, refuses bundle changes whole, and exact undo unlocks them', async () => {
  const subject = bundleWorld();
  const payload = bundle();
  payload.tools[0]!.manifest.flake = { ref: 'nixpkgs#aws', lock: LOCK };
  const original = part(payload);
  const prepared = await subject.provider.prepare({ part: original, target, previous: undefined });
  const state = await prepared.apply(approval);
  const previous = { part: original, target, state };
  const mark = subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.registry;
  const revision = 'a'.repeat(40);
  const nextLock = `sha256-${'B'.repeat(43)}=`;
  const updates = new ToolUpdates({
    packages: subject.packages,
    installs: subject.installs,
    projects: async () => PROJECTS,
    list: async () => ({ pin: revision, entry: { attr: 'aws', version: '2' } }),
    facts: {
      lock: async () => ({ lock: nextLock }),
      version: async flake => (flake.ref === 'nixpkgs#aws' ? '1' : '2'),
    },
    programs: { prepare: () => {}, state: () => ({ state: 'ready' }) },
    kept: { ready: Promise.resolve(), version: () => '1' },
    change: async (project, work) => await subject.service.change(project, work),
  });
  subject.moves.current = updates;
  expect((await updates.rows('ferretry')).rows.some(row => row.tool === 'aws')).toBe(true);
  await updates.update({ tool: 'aws', project: 'ferretry', approve: await updates.offered('aws', 'ferretry') });
  expect(subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.registry).toEqual(mark);
  const changed = structuredClone(payload);
  changed.tools[0]!.skill[0]!.content = '# Updated bundled AWS skill\n';
  changed.tools[1]!.manifest.title = 'New cloud tool';
  const nextPart = part(changed);
  const refused = 'aws was updated on its own. Undo that update in Settings > Tools, then update the bundle.';
  const before = structuredClone(subject.installs.files.get(ID_A));
  const writes = subject.installs.writes;
  const next = await subject.provider.prepare({ part: nextPart, target, previous });
  await expect(next.apply(approval)).rejects.toThrow(refused);
  await expect(subject.provider.prepareRemove(previous)).rejects.toThrow(refused);
  expect(subject.installs.files.get(ID_A)).toEqual(before);
  expect(subject.installs.writes).toBe(writes);
  await updates.undo({ tool: 'aws', project: 'ferretry' });
  const formerOffer = await updates.offered('aws', 'ferretry');
  expect(subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.registry).toEqual(mark);
  const unblocked = await subject.provider.prepare({ part: nextPart, target, previous });
  const nextState = await unblocked.apply(approval);
  await expect(updates.update({ tool: 'aws', project: 'ferretry', approve: formerOffer })).rejects.toThrow('changed');
  await updates.update({ tool: 'aws', project: 'ferretry', approve: await updates.offered('aws', 'ferretry') });
  await updates.undo({ tool: 'aws', project: 'ferretry' });
  expect(subject.packages.stored.get('cloud')!.package.title).toBe('New cloud tool');
  const removal = await subject.provider.prepareRemove({ part: nextPart, target, state: nextState });
  await removal.apply();
  expect(subject.installs.files.has(ID_A)).toBe(false);
});
