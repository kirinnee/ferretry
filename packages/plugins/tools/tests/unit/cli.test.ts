import { describe, expect, test } from 'bun:test';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildToolVerbs, secretMap } from '../../cli/lib/commands.ts';
import { type PackageFolder, readPackageFolder } from '../../cli/lib/package-folder.ts';
import { renderAdd, renderList, renderRemove, renderShow } from '../../cli/lib/render.ts';
import type { SkillFile } from '../../contract/index.ts';
import { addRequest, ID_A, LOCK, manifest, skill, world } from './support.ts';

const YAML = `name: aws
title: AWS
flake:
  ref: github:example/aws-login
  lock: ${LOCK}
skill: skill
setup:
  kind: oauth
  describe: SSO in the browser
secrets:
  - name: AWS_SSO_START_URL
    describe: your SSO start address
    required: true
expiry:
  every: 12h
selfMaintaining: false
`;

class FakeFolder implements PackageFolder {
  constructor(
    readonly texts: Record<string, string> = { '/pkg/tool.yaml': YAML },
    readonly folders: ReadonlySet<string> = new Set(['/pkg', '/pkg/skill']),
    readonly listing: { files: readonly SkillFile[] } | { refused: string } = { files: skill() },
  ) {}
  async isFolder(path: string) {
    return this.folders.has(path);
  }
  async text(path: string) {
    return this.texts[path];
  }
  async files() {
    return this.listing;
  }
}

/** A client that answers each route from the daemon's real service, so the verbs are checked against real answers. */
function harness(folder: PackageFolder = new FakeFolder()) {
  const { service, installs } = world();
  const out: string[] = [];
  const err: string[] = [];
  const calls: { route: string; init: unknown }[] = [];
  const client = {
    async call(
      route: string,
      init?: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> },
    ) {
      calls.push({ route, init });
      const body = init?.body as Record<string, unknown> | undefined;
      const project = init?.query?.project;
      switch (route) {
        case 'POST /v1/tools/installs':
          return await service.add(body as never);
        case 'GET /v1/tools':
          return await service.list(project);
        case 'GET /v1/tools/:tool':
          return await service.show(init?.params?.tool as string, project);
        case 'DELETE /v1/tools/installs/:tool/:install':
          return await service.remove(init?.params?.tool as string, init?.params?.install as string, project);
        default:
          return await service.use(body as never);
      }
    },
  } as unknown as PluginClient;
  const io = { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), isTty: false };
  const verbs = buildToolVerbs(client, io, folder);
  const run = async (verb: keyof typeof verbs, args: string[], options: VerbInvocation['options'] = {}) =>
    await verbs[verb]({ args, options } as VerbInvocation);
  return { run, out, err, calls, installs };
}

describe('fy tool add', () => {
  test('a package folder is read, sent whole, and the install printed with where its secrets live', async () => {
    const { run, out, calls } = harness();
    expect(
      await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal', secret: ['AWS_SSO_START_URL=MY_SSO'] }),
    ).toBe(0);
    expect(out.join('')).toContain('Installed aws · personal in ferretry');
    expect(out.join('')).toContain('AWS_SSO_START_URL -> ${secret:MY_SSO}');
    expect(out.join('')).toContain('Sign-in: needed');
    expect(calls[0]?.init).toMatchObject({
      body: { project: 'ferretry', as: 'personal', package: { manifest: { name: 'aws' } } },
    });
  });

  test('a second install by tool name, --skip-sign-in and --json', async () => {
    const { run, out } = harness();
    await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal' });
    out.length = 0;
    expect(
      await run('tool add', ['aws'], { project: 'liftoff-infra', as: 'work', 'skip-sign-in': true, json: true }),
    ).toBe(0);
    expect(JSON.parse(out.join(''))).toMatchObject({
      install: { label: 'aws · work', signIn: 'skipped' },
      packageStored: false,
    });
  });

  test.each([
    ['no source', [], { project: 'p', as: 'a' }, 'name a package folder'],
    ['no project', ['aws'], { as: 'a' }, 'name the project'],
    ['no install name', ['aws'], { project: 'p' }, 'name this install'],
    [
      'a secret word that is not SLOT=NAME',
      ['aws'],
      { project: 'p', as: 'a', secret: ['nonsense'] },
      '--secret takes SLOT=NAME',
    ],
    [
      'a flake address',
      ['github:example/aws-login'],
      { project: 'p', as: 'a' },
      'A flake address alone carries no skill',
    ],
  ])('refuses %s with a sentence and exit 2', async (_why, args, options, sentence) => {
    const { run, err } = harness();
    expect(await run('tool add', args, options)).toBe(2);
    expect(err.join('')).toContain(sentence);
  });

  test('a secret value typed instead of a name is refused without being printed', async () => {
    const { run, err } = harness();
    const typed = 'looks-like-a-value-we-must-not-echo';
    expect(await run('tool add', ['aws'], { project: 'p', as: 'a', secret: [`AWS_PROFILE=${typed}`] })).toBe(2);
    expect(err.join('')).toContain('never its value');
    expect(err.join('')).not.toContain(typed);
  });

  test('a folder that does not read says what is wrong', async () => {
    const missing = harness(new FakeFolder({}));
    expect(await missing.run('tool add', ['/pkg'], { project: 'p', as: 'a' })).toBe(2);
    expect(missing.err.join('')).toContain('has no tool.yaml');
  });
});

describe('the package folder', () => {
  test('a good folder reads, and each way a folder can be wrong is a sentence', async () => {
    const ok = await readPackageFolder(new FakeFolder(), '/pkg/');
    expect(ok).toMatchObject({ ok: true, manifest: { name: 'aws' } });
    const broken = async (folder: FakeFolder) =>
      ((await readPackageFolder(folder, '/pkg')) as { sentence: string }).sentence;
    expect(await broken(new FakeFolder({ '/pkg/tool.yaml': 'a: [' }))).toContain('is not usable YAML');
    expect(await broken(new FakeFolder({ '/pkg/tool.yaml': 'name: aws\n' }))).toContain('tool.yaml:');
    expect(
      await broken(new FakeFolder({ '/pkg/tool.yaml': 'flake: x\n'.replace('flake: x', 'unknown: 1') })),
    ).toContain('tool.yaml:');
    expect(await broken(new FakeFolder({ '/pkg/tool.yaml': YAML }, new Set(['/pkg'])))).toContain(
      'names the skill folder skill',
    );
    expect(await broken(new FakeFolder(undefined, undefined, { refused: 'a.md is a link' }))).toBe('a.md is a link');
    const many = Array.from({ length: 101 }, (_, index) => ({ path: `f${String(index)}`, content: 'x' }));
    expect(await broken(new FakeFolder(undefined, undefined, { files: many }))).toContain('more than 100 files');
  });
});

describe('the other verbs', () => {
  test('ls, show, use and rm print what the daemon answered, or JSON', async () => {
    const { run, out, err } = harness();
    expect(await run('tool ls', [])).toBe(0);
    expect(out.join('')).toContain('No tools added');
    await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal' });
    await run('tool add', ['aws'], { project: 'ferretry', as: 'work' });
    out.length = 0;
    await run('tool ls', [], { project: 'ferretry' });
    expect(out.join('')).toContain('aws  2 installs');
    expect(out.join('')).toContain('aws · personal  ferretry  (default)  sign-in needed  every 12 h');
    out.length = 0;
    await run('tool show', ['aws']);
    expect(out.join('')).toContain('AWS (aws)');
    expect(out.join('')).toContain('AWS_SSO_START_URL -> ${secret:AWS_PERSONAL_AWS_SSO_START_URL}');
    out.length = 0;
    expect(await run('tool use', ['aws', 'work'], { project: 'ferretry' })).toBe(0);
    expect(out.join('')).toBe('Ferrets of ferretry now use aws · work by default.\n');
    out.length = 0;
    expect(await run('tool rm', ['aws', 'work'], { json: true })).toBe(0);
    expect(JSON.parse(out.join(''))).toMatchObject({ install: 'work', packageRemoved: false });
    out.length = 0;
    expect(await run('tool use', ['aws', 'personal'])).toBe(0);
    await run('tool rm', ['aws', 'personal']);
    expect(out.join('')).toContain('so aws and its skill were removed');
    expect(err).toEqual([]);
  });

  test('a change the writer held for the owner is said as it is, exit 0, never as done', async () => {
    const { run, out, installs } = harness();
    installs.holdNext.add(ID_A);
    expect(await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal' })).toBe(0);
    expect(out.join('')).toContain('waits for the owner');
    expect(out.join('')).not.toContain('Installed');
    out.length = 0;
    await run('tool ls', []);
    expect(out.join('')).toContain('aws  0 installs');
    expect(out.join('')).toContain('(waits for the owner)');
    out.length = 0;
    await run('tool show', ['aws']);
    expect(out.join('')).toContain('AWS (aws)  (waits for the owner)');
    installs.heldProjects.clear();
    await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal' });
    await run('tool add', ['aws'], { project: 'ferretry', as: 'work' });
    installs.heldProjects.clear();
    installs.holdNext.add(ID_A);
    out.length = 0;
    expect(await run('tool use', ['aws', 'work'])).toBe(0);
    expect(out.join('')).toContain('waits for the owner');
    installs.heldProjects.clear();
    installs.holdNext.add(ID_A);
    out.length = 0;
    expect(await run('tool rm', ['aws', 'work'], { json: true })).toBe(0);
    expect(JSON.parse(out.join(''))).toMatchObject({ held: true });
  });

  test('a missing name is a usage error', async () => {
    const { run, err } = harness();
    expect(await run('tool show', [])).toBe(2);
    expect(await run('tool rm', ['aws'])).toBe(2);
    expect(await run('tool use', ['aws'])).toBe(2);
    expect(err.join('')).toContain('fy tool rm <tool> <install>');
  });
});

describe('secretMap and the words', () => {
  test('slots map to names; the first bad word is the sentence', () => {
    expect(secretMap(['AWS_PROFILE=P', 'AWS_SSO_START_URL=U'])).toEqual({ AWS_PROFILE: 'P', AWS_SSO_START_URL: 'U' });
    expect(secretMap([])).toEqual({});
    expect(secretMap(['lower=X'])).toContain('--secret takes SLOT=NAME');
    expect(secretMap(['LD_PRELOAD=X'])).toContain('--secret takes SLOT=NAME');
    expect(secretMap(['AWS_PROFILE=lower'])).toContain('never its value');
  });

  test('the renderers say the small cases in plain words', async () => {
    const { service } = world();
    const first = await service.add(
      addRequest({
        package: {
          manifest: manifest({
            selfMaintaining: true,
            secrets: [],
            describe: undefined,
            timeLeft: undefined,
            setup: { kind: 'token' },
          }),
          skill: skill(),
        },
      }),
    );
    expect(renderAdd(first)).toContain('(it is the default for this tool)');
    expect(renderAdd(first)).not.toContain('secret store');
    expect(renderList(await service.list())).toContain('renews itself');
    expect(renderShow(await service.show('aws'))).toContain('secrets    none');
    const second = await service.add({ project: 'ferretry', as: 'other', tool: 'aws', skipSignIn: true } as never);
    expect(renderAdd(second)).not.toContain('Sign-in: needed');
    expect(renderRemove(await service.remove('aws', 'personal'))).toContain('default for aws is now other');
    const summary = (await service.show('aws')).package;
    expect(
      renderShow({
        package: {
          ...summary,
          secrets: [{ name: 'A_B', describe: 'opt', required: false }],
          timeLeft: { command: ['x', 'y'] },
        },
        installs: [],
      }),
    ).toContain('A_B (optional)');
    expect(ID_A).toBeDefined();
  });
});
