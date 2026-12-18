import { describe, expect, test } from 'bun:test';
import { ToolsRefused } from '../../daemon/lib/ports.ts';
import { projectOfFolder, resolveProject } from '../../daemon/lib/projects.ts';
import { toolLaunchSource, toolSkillParts } from '../../daemon/lib/launch-parts.ts';
import { addRequest, ID_A, ID_B, manifest, NOW, PROJECTS, skill, world } from './support.ts';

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
    const error = await refused(service.add(addRequest()));
    expect(error).toMatchObject({ status: 409, message: expect.stringContaining('waits for the owner') });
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
    await refused(service.add(addRequest()));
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
    expect((await refused(service.remove('aws', 'one'))).message).toContain('waits for the owner');
    installs.holdNext.add(ID_A);
    expect((await refused(service.use({ tool: 'aws', install: 'two' }))).message).toContain('waits for the owner');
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
    expect(await service.toolsForFolder('/work/ferretry')).toEqual(['aws']);
    expect(await service.toolsForFolder('/work/ferretry/.worktrees/x')).toEqual(['aws']);
    expect(await service.toolsForFolder('/work/ferretry-other')).toEqual([]);
    expect(await service.toolsForFolder('/work/liftoff')).toEqual([]);
  });

  test('the deepest project holding a folder wins, and a trailing slash does not matter', async () => {
    const nested = [
      { id: ID_A, name: 'a', path: '/w/a/' },
      { id: ID_B, name: 'b', path: '/w/a/sub' },
    ];
    const directory = async () => nested;
    expect((await projectOfFolder(directory, '/w/a/sub/x'))?.id).toBe(ID_B);
    expect((await projectOfFolder(directory, '/w/a/other'))?.id).toBe(ID_A);
    expect(await projectOfFolder(async () => undefined, '/w/a')).toBeUndefined();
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
      toolsFor: async folder => (folder === '/work/ferretry' ? ['aws'] : []),
      tree: async tool => ({ tree: tool }) as never,
      warn: () => {},
    });
    expect(await source.parts(spec)).toMatchObject([{ kind: 'skill', name: 'aws' }]);
    expect(await source.parts({ ...(spec as object), folder: '/elsewhere' } as never)).toEqual([]);
  });

  test('a store that fails starts the ferret without them and says so once, in words', async () => {
    const warned: string[] = [];
    const source = toolLaunchSource({
      toolsFor: async () => {
        throw new Error('state is damaged');
      },
      tree: async () => undefined,
      warn: sentence => void warned.push(sentence),
    });
    expect(await source.parts(spec)).toEqual([]);
    expect(warned).toEqual(['Tools: ferret f1 started without its tool skills (state is damaged)']);
    const other = toolLaunchSource({
      toolsFor: async () => {
        throw 'plain';
      },
      tree: async () => undefined,
      warn: sentence => void warned.push(sentence),
    });
    await other.parts(spec);
    expect(warned[1]).toContain('(plain)');
  });
});
