import { expect, test } from 'bun:test';
import { buildAhead } from '../../daemon/lib/build-ahead.ts';
import { bundleContents } from '../../daemon/lib/bundle/contents.ts';
import { installApproval } from '../../daemon/lib/need-install.ts';
import { ToolRunService } from '../../daemon/lib/run-service.ts';
import type { ToolPackage } from '../../contract/index.ts';
import { ID_A, ID_B, LOCK, NOW, PROJECTS, manifest, skill, world } from './support.ts';

/** A person kept an explicit revision while the stored default is another complete package. */
async function selectedWorld(olderOver: Partial<ToolPackage> = {}) {
  const w = world();
  const older = manifest({ bin: 'aws-old', setup: { kind: 'none' }, secrets: [], ...olderOver });
  const revision = installApproval(older, skill()).packageHash;
  w.packages.archived.set(`aws/${revision}`, { package: older, skill: skill() });
  const current = manifest({
    bin: 'aws-new',
    setup: { kind: 'oauth' },
    secrets: [{ name: 'NEW', required: true, describe: 'New slot' }],
    flake: { ref: 'github:example/new', lock: LOCK },
  });
  await w.packages.put(current, [{ path: 'SKILL.md', content: '# New skill' }]);
  w.installs.files.set(ID_A, {
    tools: {
      aws: {
        packageRevision: revision,
        default: 'work',
        installs: { work: { secrets: {}, signIn: 'ok', addedAt: NOW } },
      },
    },
  });
  return { ...w, revision, older, current };
}

test('project summaries, wrappers, skills, bundle snapshots and adds use its complete selected revision', async () => {
  const w = await selectedWorld();
  expect((await w.service.show('aws', 'ferretry')).package.flake).toEqual(w.older.flake);
  expect((await w.service.list('ferretry')).installs[0]!.setup).toBe('none');
  expect((await w.service.list('ferretry')).packages[0]!.flake).toEqual(w.older.flake);
  expect(await w.service.packageFiles('aws', 'ferretry')).toEqual({ manifest: w.older, skill: skill() });
  expect((await w.service.wrappersForFolder('/work/ferretry'))!.wrappers[0]!.name).toBe('aws-old');
  expect(await w.service.skillTree('aws', '/unknown')).toBeUndefined();
  expect(await w.service.skillTree('absent', '/work/ferretry')).toBeUndefined();
  expect(await w.service.skillTree('aws', '/work/ferretry')).toMatchObject({ shared: 'aws' });
  const contents = await bundleContents(w.packages, w.installs, ID_A, ['aws']);
  expect(contents.packages.aws).toEqual({ manifest: w.older, skill: skill() });
  const hash = installApproval(w.older, skill()).packageHash;
  await w.service.add({ project: 'ferretry', tool: 'aws', as: 'other' }, { approve: { packageHash: hash } });
  expect(w.installs.files.get(ID_A)!.tools.aws!.packageRevision).toBe(w.revision);
  expect(w.installs.files.get(ID_A)!.tools.aws!.installs.other!.signIn).toBe('ok');
});

test('build ahead retains and prepares both exact revisions when projects select different bytes', async () => {
  const w = await selectedWorld();
  w.installs.files.set(ID_B, { tools: { aws: { installs: { work: { secrets: {}, signIn: 'ok', addedAt: NOW } } } } });
  const prepared: string[] = [];
  let wanted: readonly { ref: string }[] = [];
  await buildAhead({
    installs: w.installs,
    packages: w.packages,
    programs: {
      prepare: (flake, bin) => {
        prepared.push(`${flake.ref}/${bin}`);
      },
    },
    sweep: async flakes => {
      wanted = flakes;
    },
    warn: () => {},
  });
  expect(prepared).toEqual([`${w.older.flake.ref}/aws-old`, `${w.current.flake.ref}/aws-new`]);
  expect(wanted.map(flake => flake.ref)).toEqual([w.older.flake.ref, w.current.flake.ref]);
});

test('the run service chooses the program from the selected revision before the common run checks it', async () => {
  const w = await selectedWorld();
  const service = new ToolRunService({
    projects: async () => PROJECTS,
    installs: w.installs,
    packages: w.packages,
    workFolder: async () => '/work/ferretry',
    fence: () => undefined,
    run: async (command, expected) => {
      expect(command.argv).toEqual(['aws-old', 'help']);
      expect(expected).toEqual(w.older);
      return { ran: false, refused: 'stopped before spawn' };
    },
  });
  expect(await service.run({}, { tool: 'aws', cwd: '/work/ferretry', argv: ['help'] })).toEqual({
    refused: 'stopped before spawn',
  });
});

test('a portable export refuses a project changed between its manifest and skill reads', async () => {
  const w = await selectedWorld();
  const readSkill = w.packages.skill.bind(w.packages);
  w.packages.skill = async (...args) => {
    const result = await readSkill(...args);
    const file = structuredClone(w.installs.files.get(ID_A)!);
    delete file.tools.aws!.packageRevision;
    w.installs.files.set(ID_A, file);
    return result;
  };
  await expect(w.service.packageFiles('aws', 'ferretry')).rejects.toThrow('changed');
});

test('an install row carries the renewal facts of ITS selected revision, and names that revision', async () => {
  const w = await selectedWorld({ expiry: { every: '6h' }, timeLeft: { command: ['aws-old-time-left'] } });
  const row = (await w.service.list('ferretry')).installs[0]!;
  expect(row.expiry).toEqual({ every: '6h' });
  expect(row.timeLeft).toEqual({ command: ['aws-old-time-left'] });
  expect(row.packageRevision).toBe(w.revision);
  // a project on the stored package names no revision
  w.installs.files.set(ID_B, { tools: { aws: { installs: { work: { secrets: {}, signIn: 'ok', addedAt: NOW } } } } });
  const other = (await w.service.list('liftoff')).installs[0]!;
  expect(other.timeLeft).toEqual({ command: ['aws-time-left'] });
  expect(Object.hasOwn(other, 'packageRevision')).toBe(false);
});
