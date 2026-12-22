import { describe, expect, test } from 'bun:test';
import { ToolsRefused } from '../../daemon/lib/ports.ts';
import { ToolsService } from '../../daemon/lib/service.ts';
import { resolveProject } from '../../daemon/lib/projects.ts';
import { toolLaunchSource, toolSkillParts } from '../../daemon/lib/launch-parts.ts';
import { addRequest, ID_A, ID_B, manifest, NOW, PROJECTS, skill, world } from './support.ts';

const stubInstall = () => ({ secrets: {}, signIn: 'ok' as const, addedAt: NOW, signedInAt: NOW });

test('install rows carry the selected revision’s time-left command, not the global package’s', async () => {
  const { service, packages, installs } = world();
  const revision = 'a'.repeat(64);
  packages.stored.set('aws', { package: manifest({ expiry: 'never', timeLeft: undefined }), skill: skill() });
  packages.archived.set(`aws/${revision}`, {
    package: manifest({ timeLeft: { command: ['old-time-left', '--seconds'] } }),
    skill: skill(),
  });
  installs.files.set(ID_A, { tools: { aws: { installs: { work: stubInstall() } } } });
  installs.files.set(ID_B, { tools: { aws: { packageRevision: revision, installs: { work: stubInstall() } } } });
  const listed = await service.list();
  expect(listed.packages[0]?.expiry).toBe('never');
  expect(listed.installs[0]).toMatchObject({ expiry: 'never' });
  expect(listed.installs[0]).not.toHaveProperty('timeLeft');
  expect(listed.installs[1]).toMatchObject({
    packageRevision: revision,
    expiry: { every: '12h' },
    timeLeft: { command: ['old-time-left', '--seconds'] },
  });
});

const refused = async (work: Promise<unknown>): Promise<ToolsRefused> => {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ToolsRefused);
  return error as ToolsRefused;
};

describe('adding an install', () => {
  test('a package folder stores the package once, makes the install the default and points each secret slot at its own name', async () => {
    const { service, packages, installs } = world();
    const answer = await service.add(addRequest());
    expect(answer.packageStored).toBe(true);
    expect(answer.install).toMatchObject({
      label: 'aws · personal',
      default: true,
      signIn: 'needed',
      project: { name: 'ferretry' },
    });
    expect(answer.install.secrets).toEqual([
      { slot: 'AWS_SSO_START_URL', reference: '${secret:AWS_PERSONAL_AWS_SSO_START_URL}', required: true },
      { slot: 'AWS_PROFILE', reference: '${secret:AWS_PERSONAL_AWS_PROFILE}', required: false },
    ]);
    expect(packages.stored.get('aws')?.skill).toHaveLength(2);
    expect(installs.files.get(ID_A)?.tools.aws?.default).toBe('personal');
  });

  test('the same tool installed again by name has its own secrets and does not take the default', async () => {
    const { service, installs } = world();
    await service.add(addRequest());
    const second = await service.add({
      project: 'liftoff-infra',
      as: 'work',
      tool: 'aws',
      secrets: { AWS_PROFILE: 'WORK_PROFILE' },
    } as never);
    expect(second.packageStored).toBe(false);
    expect(second.install.secrets.find(secret => secret.slot === 'AWS_PROFILE')?.reference).toBe(
      '${secret:WORK_PROFILE}',
    );
    const third = await service.add({ project: 'liftoff-infra', as: 'work-admin', tool: 'aws' } as never);
    expect(third.install.default).toBe(false);
    expect([...Object.keys(installs.files.get(ID_B)?.tools.aws?.installs ?? {})]).toEqual(['work', 'work-admin']);
  });

  test('a tool with nothing to sign in to starts signed in, and --skip-sign-in says skipped', async () => {
    const { service } = world();
    const plain = await service.add(
      addRequest({
        package: {
          manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
          skill: skill(),
        },
      }),
    );
    expect(plain.install).toMatchObject({ signIn: 'ok', signedInAt: NOW });
    const skipped = await service.add(addRequest({ as: 'other', skipSignIn: true }));
    expect(skipped.install.signIn).toBe('skipped');
  });

  test('a refused add stores nothing of itself', async () => {
    const { service, packages, installs } = world();
    expect((await refused(service.add(addRequest({ project: 'nope' })))).status).toBe(404);
    expect((await refused(service.add(addRequest({ secrets: { NOT_DECLARED: 'X' } })))).message).toBe(
      'aws declares no secret NOT_DECLARED',
    );
    expect((await refused(service.add(addRequest({ package: { manifest: manifest(), skill: [] } })))).status).toBe(400);
    expect((await refused(service.add({ project: 'ferretry', as: 'x', tool: 'ghost' } as never))).status).toBe(404);
    const long = manifest({ name: 'a'.repeat(40), secrets: [{ name: 'S'.repeat(40), describe: 'x', required: true }] });
    expect(
      (await refused(service.add(addRequest({ as: 'b'.repeat(40), package: { manifest: long, skill: skill() } }))))
        .message,
    ).toContain('too long');
    expect(packages.stored.size).toBe(0);
    expect(installs.files.size).toBe(0);
  });

  test('a name already installed in the project is a conflict; a refused file write takes a NEW package back out but keeps an old one', async () => {
    const { service, packages, installs } = world();
    installs.refuse = new ToolsRefused(409, 'held');
    expect((await refused(service.add(addRequest()))).message).toBe('held');
    expect(packages.stored.size).toBe(0);
    installs.refuse = undefined;
    await service.add(addRequest());
    expect((await refused(service.add(addRequest()))).status).toBe(409);
    installs.refuse = new ToolsRefused(409, 'held');
    expect((await refused(service.add(addRequest({ as: 'again' })))).status).toBe(409);
    expect(packages.stored.has('aws')).toBe(true);
  });

  test('a held write keeps the package it brought, so a confirmed install finds its tool, and answers that it waits for the owner', async () => {
    const { service, packages, installs } = world();
    installs.holdNext.add(ID_A);
    const answer = await service.add(addRequest());
    expect(answer).toMatchObject({ held: true, sentence: expect.stringContaining('waits for the owner') });
    expect(packages.stored.has('aws')).toBe(true);
    expect(installs.files.size).toBe(0);
  });

  test('a package folder for a tool already added never replaces the stored package, whatever the write comes to', async () => {
    const { service, packages, installs } = world();
    await service.add(addRequest());
    const stored = packages.stored.get('aws');
    const other = {
      manifest: manifest({ flake: { ref: 'github:example/aws-login', lock: `sha256-${'B'.repeat(43)}=` } }),
      skill: skill(),
    };
    const message = 'tool aws is already added with a different package; remove its installs first';
    expect(
      await refused(service.add(addRequest({ project: 'liftoff-infra', as: 'work', package: other }))),
    ).toMatchObject({ status: 409, message });
    installs.holdNext.add(ID_B);
    expect(
      (await refused(service.add(addRequest({ project: 'liftoff-infra', as: 'work', package: other })))).message,
    ).toBe(message);
    const changedSkill = {
      manifest: manifest(),
      skill: [{ path: 'SKILL.md', content: '# changed\n' }, ...skill().slice(1)],
    };
    expect((await refused(service.add(addRequest({ as: 'x', package: changedSkill })))).message).toBe(message);
    expect(packages.stored.get('aws')).toBe(stored);
    expect(installs.holdNext.has(ID_B)).toBe(true);
    expect(installs.files.has(ID_B)).toBe(false);
  });

  test('the same package folder again is accepted and stores nothing; a skill with other files is a different package', async () => {
    const { service, packages } = world();
    await service.add(addRequest());
    const again = await service.add(
      addRequest({
        project: 'liftoff-infra',
        as: 'work',
        package: { manifest: manifest(), skill: skill().toReversed() },
      }),
    );
    expect(again.packageStored).toBe(false);
    expect(packages.stored.size).toBe(1);
    const fewer = { manifest: manifest(), skill: skill().slice(0, 1) };
    expect((await refused(service.add(addRequest({ as: 'z', package: fewer })))).status).toBe(409);
  });

  test('a package nothing installs and no held edit waits on may be replaced by a different one', async () => {
    const { service, packages, installs } = world();
    installs.holdNext.add(ID_A);
    await service.add(addRequest());
    installs.heldProjects.clear();
    const other = { manifest: manifest({ title: 'AWS two' }), skill: skill() };
    const answer = await service.add(addRequest({ package: other }));
    expect(answer.packageStored).toBe(true);
    expect(packages.stored.get('aws')?.package.title).toBe('AWS two');
  });

  test('a package that fails to store leaves no install', async () => {
    const { service, packages, installs } = world();
    packages.failPut = true;
    await expect(service.add(addRequest())).rejects.toThrow('disk full');
    expect(installs.files.size).toBe(0);
  });

  test('with Projects off an add says why', async () => {
    const { service } = world('off');
    expect((await refused(service.add(addRequest()))).status).toBe(503);
  });
});

describe('a held add (REG-W4a-2)', () => {
  const held = async (service: ReturnType<typeof world>['service'], installs: ReturnType<typeof world>['installs']) => {
    installs.holdNext.add(ID_A);
    return await service.add(addRequest());
  };

  test('a package only a held edit names is PENDING: listed as waiting for the owner, and a by-name add of it is refused', async () => {
    const { service, installs, packages } = world();
    expect(await held(service, installs)).toMatchObject({ held: true });
    expect((await service.list()).packages).toMatchObject([{ name: 'aws', installs: 0, pending: true }]);
    expect((await service.show('aws')).package.pending).toBe(true);
    const error = await refused(service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws' } as never));
    expect(error).toMatchObject({ status: 409, message: expect.stringContaining('waits for the owner') });
    expect(installs.files.size).toBe(0);
    expect(packages.stored.has('aws')).toBe(true);
  });

  test('a pending package is no longer pending once an install of it is in effect', async () => {
    const { service, installs } = world();
    await held(service, installs);
    installs.heldProjects.clear();
    installs.files.set(ID_A, { tools: { aws: { default: 'personal', installs: { personal: stubInstall() } } } });
    expect((await service.list()).packages[0]?.pending).toBe(false);
    expect((await service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws' } as never)) as never).toMatchObject({
      packageStored: false,
    });
  });

  test('another tool’s held edit does not make a package with an install pending', async () => {
    const { service, installs } = world();
    await service.add(addRequest());
    installs.heldProjects.add(ID_B);
    expect((await service.list()).packages[0]?.pending).toBe(false);
  });

  test('discarding the held edit sweeps the package it left; a package an add is storing is never swept', async () => {
    const { service, installs, packages } = world();
    await held(service, installs);
    installs.heldProjects.clear();
    expect((await service.list()).packages).toEqual([]);
    expect(packages.stored.size).toBe(0);
    await held(service, installs);
    installs.heldProjects.clear();
    await expect(service.show('aws')).rejects.toBeInstanceOf(ToolsRefused);
    expect(packages.stored.size).toBe(0);
    // An add in flight holds its package: a sweep asked meanwhile takes nothing, and the list says it is not in effect yet.
    let release = (): void => undefined;
    installs.pause = new Promise<void>(resolve => (release = resolve));
    const adding = service.add(addRequest());
    await Bun.sleep(5);
    const listing = service.list();
    await Bun.sleep(5);
    expect((await listing).packages).toMatchObject([{ name: 'aws', installs: 0, pending: true }]);
    release();
    await adding;
    expect((await service.list()).packages).toMatchObject([{ name: 'aws', installs: 1, pending: false }]);
    expect(packages.stored.has('aws')).toBe(true);
  });

  test('a sweep asked while a HELD add is in flight keeps the package the held edit needs', async () => {
    const { service, installs, packages } = world();
    installs.holdNext.add(ID_A);
    let release = (): void => undefined;
    installs.pause = new Promise<void>(resolve => (release = resolve));
    const adding = service.add(addRequest());
    await Bun.sleep(5);
    const listing = service.list();
    await Bun.sleep(5);
    release();
    expect(await adding).toMatchObject({ held: true });
    expect((await listing).packages).toMatchObject([{ name: 'aws', installs: 0, pending: true }]);
    expect(packages.stored.has('aws')).toBe(true);
  });

  test('a sweep leaves everything alone while the Projects plugin is off, because a held edit may be unseen', async () => {
    const { service, installs, packages } = world();
    await held(service, installs);
    installs.heldProjects.clear();
    const off = world('off');
    off.packages.stored.set('aws', packages.stored.get('aws') as never);
    expect((await off.service.list()).packages).toHaveLength(1);
  });

  test('stored package, no installs, a held edit somewhere: an add with a different package is refused (409) and changes nothing', async () => {
    const { service, installs, packages } = world();
    await held(service, installs);
    const stored = packages.stored.get('aws');
    const other = { manifest: manifest({ title: 'AWS two' }), skill: skill() };
    const error = await refused(service.add(addRequest({ project: 'liftoff-infra', as: 'work', package: other })));
    expect(error).toMatchObject({ status: 409, message: expect.stringContaining('different package') });
    expect(packages.stored.get('aws')).toBe(stored);
    expect(installs.files.size).toBe(0);
  });

  test('the same package folder while it is pending is the caller’s own act and is accepted', async () => {
    const { service, installs } = world();
    await held(service, installs);
    const answer = await service.add(addRequest({ project: 'liftoff-infra', as: 'work' }));
    expect(answer).toMatchObject({ install: { label: 'aws · work' }, packageStored: false });
    expect((await service.list()).packages[0]?.pending).toBe(false);
  });

  test('a project with an edit held is not written again: add, remove and use are refused (409) and nothing is written', async () => {
    const { service, installs, packages } = world();
    await service.add(addRequest());
    installs.heldProjects.add(ID_A);
    const writes = installs.writes;
    const second = {
      manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
      skill: skill(),
    };
    for (const act of [
      service.add(addRequest({ as: 'x', package: second })),
      service.add({ project: 'ferretry', as: 'x', tool: 'aws' } as never),
      service.remove('aws', 'personal'),
      service.use({ tool: 'aws', install: 'personal' }),
    ])
      expect(await refused(act)).toMatchObject({
        status: 409,
        message: expect.stringContaining('earlier change to the tools of ferretry waits for the owner'),
      });
    expect(installs.writes).toBe(writes);
    // The refused add of a new tool took its package back out; the tool in use stays.
    expect([...packages.stored.keys()]).toEqual(['aws']);
    // Another project is not held, so it takes its own add.
    expect(await service.add(addRequest({ project: 'liftoff-infra', as: 'work', tool: undefined }))).toMatchObject({
      packageStored: false,
    });
  });
});

describe('one act at a time per tool (REG-W4a-2)', () => {
  test('two adds of the same install name race at the write; exactly one wins and the other is the conflict', async () => {
    const { service, installs } = world();
    let release = (): void => undefined;
    installs.pause = new Promise<void>(resolve => (release = resolve));
    const first = service.add(addRequest());
    const second = service.add(addRequest());
    await Bun.sleep(5);
    release();
    const settled = await Promise.allSettled([first, second]);
    expect(settled.map(result => result.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const lost = settled.find(result => result.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 409, message: expect.stringContaining('already installed') });
    expect(installs.writes).toBe(1);
  });

  test('two removals of the same install: one removes it, the other finds it gone; and a refused act never blocks the next', async () => {
    const { service, installs } = world();
    await service.add(addRequest());
    let release = (): void => undefined;
    installs.pause = new Promise<void>(resolve => (release = resolve));
    const first = service.remove('aws', 'personal');
    const second = service.remove('aws', 'personal');
    await Bun.sleep(5);
    release();
    const settled = await Promise.allSettled([first, second]);
    expect(settled.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    expect((settled[1] as PromiseRejectedResult).reason).toMatchObject({ status: 404 });
    expect((await refused(service.remove('aws', 'personal'))).status).toBe(404);
  });

  test('different tools do not wait for each other', async () => {
    const { service, installs } = world();
    let release = (): void => undefined;
    installs.pause = new Promise<void>(resolve => (release = resolve));
    const aws = service.add(addRequest());
    const jq = service.add(
      addRequest({
        project: 'liftoff-infra',
        as: 'one',
        package: {
          manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
          skill: skill(),
        },
      }),
    );
    await Bun.sleep(5);
    release();
    await Promise.all([aws, jq]);
    expect(installs.writes).toBe(2);
  });
});

describe('reading', () => {
  test('ls lists packages with their install counts and every install, or one project’s', async () => {
    const { service } = world();
    await service.add(addRequest());
    await service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws' } as never);
    const all = await service.list();
    expect(all.packages).toMatchObject([
      { name: 'aws', installs: 2, skillFiles: 2, timeLeft: { command: ['aws-time-left'] } },
    ]);
    expect(all.installs.map(row => row.label)).toEqual(['aws · personal', 'aws · work']);
    const one = await service.list(ID_B);
    expect(one.installs.map(row => row.project.name)).toEqual(['liftoff-infra']);
    expect(one.packages[0]?.installs).toBe(2);
  });

  test('show answers one tool with its installs, and says when there is none', async () => {
    const { service } = world();
    await service.add(addRequest());
    const shown = await service.show('aws');
    expect(shown.package.name).toBe('aws');
    expect(shown.installs).toHaveLength(1);
    expect((await service.show('aws', 'liftoff-infra')).installs).toEqual([]);
    expect((await refused(service.show('ghost'))).status).toBe(404);
  });

  test('a package without a title or timeLeft is summarised without them, and an install of a removed project reads by its id', async () => {
    const { service, installs } = world([PROJECTS[0] as never]);
    await service.add(
      addRequest({
        package: { manifest: manifest({ title: undefined, describe: undefined, timeLeft: undefined }), skill: skill() },
      }),
    );
    const summary = (await service.list()).packages[0];
    expect(summary).not.toHaveProperty('title');
    expect(summary).not.toHaveProperty('timeLeft');
    installs.files.set(ID_B, installs.files.get(ID_A) as never);
    expect((await service.list()).installs.map(row => row.project.name)).toEqual(['ferretry', ID_B]);
  });

  test('an install whose package is gone is left out of the rows', async () => {
    const { service, packages } = world();
    await service.add(addRequest());
    packages.stored.clear();
    expect((await service.list()).installs).toEqual([]);
  });

  test('the sign-in list gets one row per install', async () => {
    const { service } = world();
    await service.add(addRequest());
    expect(await service.signInRows()).toEqual([
      {
        kind: 'tool',
        id: `${ID_A}/aws/personal`,
        name: 'aws · personal',
        project: { id: ID_A, name: 'ferretry' },
        state: 'needed',
        expiry: { every: '12h' },
        renewable: false,
      },
    ]);
  });
});

describe('use and remove', () => {
  const two = async () => {
    const context = world();
    await context.service.add(addRequest());
    await context.service.add(addRequest({ as: 'work' }));
    return context;
  };

  test('use sets the default, and setting it again writes nothing', async () => {
    const { service, installs } = await two();
    const writes = installs.writes;
    await service.use({ tool: 'aws', install: 'work' });
    expect(installs.files.get(ID_A)?.tools.aws?.default).toBe('work');
    expect(installs.writes).toBe(writes + 1);
    expect(await service.use({ tool: 'aws', install: 'work', project: 'ferretry' })).toMatchObject({ install: 'work' });
    expect(installs.writes).toBe(writes + 1);
  });

  test('an install in two projects needs the project named; one that is nowhere is not found', async () => {
    const { service } = await two();
    await service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws' } as never);
    expect((await refused(service.use({ tool: 'aws', install: 'work' }))).status).toBe(409);
    expect((await refused(service.use({ tool: 'aws', install: 'nope' }))).status).toBe(404);
    expect((await refused(service.use({ tool: 'aws', install: 'personal', project: 'liftoff-infra' }))).status).toBe(
      404,
    );
    expect((await service.use({ tool: 'aws', install: 'work', project: 'liftoff-infra' })).project.name).toBe(
      'liftoff-infra',
    );
  });

  test('removing the default moves it to the last install left; removing one of several leaves the default unset', async () => {
    const { service, installs } = await two();
    expect(await service.remove('aws', 'personal')).toMatchObject({ defaultNow: 'work', packageRemoved: false });
    expect(installs.files.get(ID_A)?.tools.aws?.default).toBe('work');
    await service.add(addRequest({ as: 'third' }));
    await service.add(addRequest({ as: 'fourth' }));
    expect(await service.remove('aws', 'work')).not.toHaveProperty('defaultNow');
    expect(installs.files.get(ID_A)?.tools.aws).not.toHaveProperty('default');
  });

  test('removing a non-default install keeps the default', async () => {
    const { service } = await two();
    expect(await service.remove('aws', 'work')).toMatchObject({ defaultNow: 'personal' });
  });

  test('the last install takes the package, the file and the skill with it, but a package another project uses stays', async () => {
    const { service, installs, packages } = await two();
    await service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws' } as never);
    await service.remove('aws', 'personal');
    expect((await service.remove('aws', 'work', 'ferretry')).packageRemoved).toBe(false);
    expect(installs.files.has(ID_A)).toBe(false);
    expect(packages.stored.has('aws')).toBe(true);
    const gone = await service.remove('aws', 'work');
    expect(gone.packageRemoved).toBe(true);
    expect(packages.stored.size).toBe(0);
  });

  test('the last install going keeps the package while any project has an edit held, and a held removal or default change is said, not done', async () => {
    const { service, installs, packages } = world();
    await service.add(addRequest());
    installs.heldProjects.add(ID_B);
    const gone = await service.remove('aws', 'personal');
    expect(gone.packageRemoved).toBe(false);
    expect(installs.files.has(ID_A)).toBe(false);
    expect(packages.stored.has('aws')).toBe(true);
    installs.heldProjects.clear();
    await service.add(addRequest({ as: 'one' }));
    await service.add(addRequest({ as: 'two' }));
    installs.holdNext.add(ID_A);
    expect(await service.remove('aws', 'one')).toMatchObject({ held: true });
    installs.heldProjects.clear();
    installs.holdNext.add(ID_A);
    expect(await service.use({ tool: 'aws', install: 'two' })).toMatchObject({ held: true });
    expect(Object.keys(installs.files.get(ID_A)?.tools.aws?.installs ?? {})).toEqual(['one', 'two']);
  });

  test('a file keeps its other tools when one tool’s last install goes', async () => {
    const { service, installs } = await two();
    await service.add(
      addRequest({
        as: 'x',
        package: {
          manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
          skill: skill(),
        },
      }),
    );
    await service.remove('aws', 'personal');
    await service.remove('aws', 'work');
    expect(Object.keys(installs.files.get(ID_A)?.tools ?? {})).toEqual(['jq']);
  });
});

describe('the ferret’s project', () => {
  test('a folder in a project reads its tools; one outside, or in a project with none, reads nothing', async () => {
    const { service } = world();
    await service.add(addRequest());
    const toolsOf = async (folder: string) => (await service.launchFor(folder))?.tools ?? [];
    expect(await toolsOf('/work/ferretry')).toEqual(['aws']);
    expect(await toolsOf('/work/ferretry/.worktrees/x')).toEqual(['aws']);
    expect(await toolsOf('/work/ferretry-other')).toEqual([]);
    expect(await toolsOf('/work/liftoff')).toEqual([]);
  });

  test('the project of a folder is the one Projects names for it, even a hand-made work tree under a broader project', async () => {
    const { installs, packages } = world();
    const asked: string[] = [];
    const service = new ToolsService({
      packages,
      installs,
      projects: async () => PROJECTS,
      // Projects has the folder's Git repository; Tools reads none and takes the answer as given.
      projectOf: async folder => {
        asked.push(folder);
        return folder === '/home/k/scratch/wt' ? PROJECTS[0] : undefined;
      },
      now: () => NOW,
    });
    await service.add(addRequest());
    expect((await service.launchFor('/home/k/scratch/wt'))?.tools).toEqual(['aws']);
    expect(await service.launchFor('/work/ferretry')).toBeUndefined();
    // ONE question per launch: the project is asked once, not once for the tools and again for the wrappers.
    expect(asked).toEqual(['/home/k/scratch/wt', '/work/ferretry']);
  });

  test('a launch is ONE snapshot: an owner that changes between reads cannot pair one project’s tools with another’s wrapper folder', async () => {
    const { installs, packages } = world();
    let asked = 0;
    // The first read names ferretry; any later read of the same folder would name liftoff-infra (a scan moved the owner).
    const service = new ToolsService({
      packages,
      installs,
      projects: async () => PROJECTS,
      projectOf: async () => PROJECTS[asked++ === 0 ? 0 : 1],
      now: () => NOW,
    });
    await service.add(addRequest());
    await service.add(
      addRequest({
        project: 'liftoff-infra',
        as: 'x',
        package: {
          manifest: manifest({ name: 'jq', setup: { kind: 'none' }, expiry: 'never', secrets: [] }),
          skill: skill(),
        },
      }),
    );
    const published: [string, string[]][] = [];
    const source = toolLaunchSource({
      launchFor: async folder => await service.launchFor(folder),
      publish: async (project, wrappers) => {
        published.push([project, wrappers.map(wrapper => wrapper.tool)]);
        return '/shims';
      },
      warn: () => {},
    });
    await source.parts({ ferret: 'f1', harness: 'codex', folder: '/work/ferretry' } as never);
    // Ferretry's tool list, Ferretry's revisions and Ferretry's folder: never liftoff-infra's jq published into Ferretry's shims.
    expect(published).toEqual([[ID_A, ['aws']]]);
    expect(asked).toBe(1);
  });

  test('a project is found by id, folder or name, and an ambiguous or unknown name is refused', async () => {
    const twins = [
      { id: ID_A, name: 'Same', path: '/a' },
      { id: ID_B, name: 'same', path: '/b' },
    ];
    const directory = async () => twins;
    expect((await resolveProject(directory, ID_B)).path).toBe('/b');
    expect((await resolveProject(directory, '/a')).id).toBe(ID_A);
    expect((await refused(resolveProject(directory, 'SAME'))).status).toBe(409);
    expect((await refused(resolveProject(async () => [], 'x'))).message).toContain('(none registered)');
  });

  test('the skill of each installed tool reaches a harness that loads skills, once', async () => {
    const trees: string[] = [];
    const tree = async (tool: string) => {
      trees.push(tool);
      return tool === 'ghost' ? undefined : ({ tree: tool } as never);
    };
    expect(await toolSkillParts('claude-code', ['aws', 'aws', 'ghost', 'jq'], tree)).toMatchObject([
      { kind: 'skill', name: 'aws' },
      { kind: 'skill', name: 'jq' },
    ]);
    expect(await toolSkillParts('kiro', ['aws'], tree)).toEqual([]);
    expect(trees).toEqual(['aws', 'ghost', 'jq']);
  });
});

describe('the launch source', () => {
  const spec = { ferret: 'f1', harness: 'codex', folder: '/work/ferretry' } as never;
  test('a ferret in a project with installs gets their skills', async () => {
    const source = toolLaunchSource({
      launchFor: async folder =>
        folder === '/work/ferretry'
          ? { project: ID_A, tools: ['aws'], tree: async tool => ({ tree: tool }) as never, wrappers: [] }
          : undefined,
      publish: async () => '',
      warn: () => {},
    });
    expect(await source.parts(spec)).toMatchObject([{ kind: 'skill', name: 'aws' }]);
    expect(await source.parts({ ...(spec as object), folder: '/elsewhere' } as never)).toEqual([]);
  });

  test('a store that fails starts the ferret without them and says so once, in words', async () => {
    const warned: string[] = [];
    const source = toolLaunchSource({
      launchFor: async () => {
        throw new Error('state is damaged');
      },
      publish: async () => '',
      warn: sentence => void warned.push(sentence),
    });
    expect(await source.parts(spec)).toEqual([]);
    expect(warned).toEqual(['Tools: ferret f1 started without its tool skills and wrappers (state is damaged)']);
    const other = toolLaunchSource({
      launchFor: async () => {
        throw 'plain';
      },
      publish: async () => '',
      warn: sentence => void warned.push(sentence),
    });
    await other.parts(spec);
    expect(warned[1]).toContain('(plain)');
  });
});
