import { approvalMark } from '../../contract/index.ts';
import { describe, expect, test } from 'bun:test';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildToolVerbs, runWords, secretMap } from '../../cli/lib/commands.ts';
import { type PackageFolder, readPackageFolder } from '../../cli/lib/package-folder.ts';
import { renderAdd, renderList, renderNeed, renderRemove, renderShow } from '../../cli/lib/render.ts';
import type { SkillFile } from '../../contract/index.ts';
import { addRequest, ID_A, ID_B, LOCK, manifest, skill, world } from './support.ts';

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

const updatesAnswer: { current: unknown } = { current: { rows: [] } };
const movedAnswer: { current: unknown } = { current: {} };
/** By project id: the approval `update-offer` answers, or the refusal it throws. */
const offers: { current: Record<string, unknown> } = { current: {} };
const runAnswer: { current: unknown } = { current: { exitCode: 0, stdout: '', stderr: '' } };
const needAnswer: { current: unknown } = { current: { ask: 'A1', repeat: false } };

/** A client that answers each route from the daemon's real service, so the verbs are checked against real answers. */
function harness(folder: PackageFolder = new FakeFolder(), pwd: string | null = '/work/ferretry') {
  const { service, installs, packages } = world();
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
        case 'POST /v1/tools/need':
          return needAnswer.current;
        case 'GET /v1/tools/updates':
          return updatesAnswer.current;
        case 'GET /v1/tools/update-offer': {
          const wanted = project === '' || project === undefined ? undefined : project;
          const found = offers.current[wanted === 'ferretry' || wanted === undefined ? ID_A : wanted];
          if (found instanceof Error) throw found;
          if (typeof found === 'string') throw found;
          return found;
        }
        case 'POST /v1/tools/update':
        case 'POST /v1/tools/undo':
          return movedAnswer.current;
        case 'POST /v1/tools/run':
          return runAnswer.current;
        case 'GET /v1/tools':
          return await service.list(project);
        case 'GET /v1/tools/:tool/package':
          return await service.packageFiles(init?.params?.tool as string, project);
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
  const verbs = buildToolVerbs(client, io, folder, () => pwd ?? undefined);
  const run = async (verb: keyof typeof verbs, args: string[], options: VerbInvocation['options'] = {}) =>
    await verbs[verb]({ args, options } as VerbInvocation);
  return { run, out, err, calls, installs, packages };
}

describe('fy tool add', () => {
  test('a package folder is read, sent whole, and the install printed with where its secrets live', async () => {
    const { run, out, calls } = harness();
    expect(
      await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal', secret: ['AWS_SSO_START_URL=MY_SSO'] }),
    ).toBe(0);
    expect(out.join('')).toContain('Installed aws · personal in ferretry');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the pointer’s own spelling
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
      await run('tool add', ['aws'], { project: 'office-infra', as: 'work', 'skip-sign-in': true, json: true }),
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
  test('rm keeps the package until its last install, then removes the package and skill', async () => {
    const { run, out, installs, packages } = harness();
    await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal' });
    await run('tool add', ['aws'], { project: 'ferretry', as: 'work' });
    out.length = 0;

    expect(await run('tool rm', ['aws', 'work'], { json: true })).toBe(0);
    expect(JSON.parse(out.join(''))).toMatchObject({ install: 'work', packageRemoved: false });
    expect(Object.keys(installs.files.get(ID_A)?.tools.aws?.installs ?? {})).toEqual(['personal']);
    expect(await packages.read('aws')).toBeDefined();
    expect(await packages.skill('aws')).toEqual(skill());
    out.length = 0;

    expect(await run('tool rm', ['aws', 'personal'])).toBe(0);
    expect(out.join('')).toContain('so aws and its skill were removed');
    expect(await packages.read('aws')).toBeUndefined();
    expect(await packages.skill('aws')).toEqual([]);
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
    out.length = 0;
    expect(await run('tool use', ['aws', 'personal'])).toBe(0);
    expect(out.join('')).toBe('Ferrets of ferretry now use aws · personal by default.\n');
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
    expect(renderList({ packages: [], installs: [] })).toContain('No tools added');
    expect(renderList(await service.list())).toContain('renews itself');
    expect(renderShow(await service.show('aws'))).toContain('secrets    none');
    const second = await service.add({ project: 'ferretry', as: 'other', tool: 'aws', skipSignIn: true } as never);
    expect(renderAdd(second)).not.toContain('Sign-in: needed');
    expect(renderList(await service.list())).toContain('2 installs');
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

describe('fy tool run', () => {
  const words = (...typed: string[]) => ({ words: typed, args: typed, options: {} }) as unknown as VerbInvocation;

  test('the words as typed: a tool and an install, then everything after the first -- is the tool’s, byte for byte', () => {
    expect(runWords(['aws', '--', 's3', 'ls', '--project', 'x', '--'])).toEqual({
      tool: 'aws',
      argv: ['s3', 'ls', '--project', 'x', '--'],
    });
    expect(runWords(['aws:work', '--', 'sts'])).toEqual({ tool: 'aws', install: 'work', argv: ['sts'] });
    expect(runWords(['aws', 's3'])).toEqual({ tool: 'aws', argv: ['s3'] });
    expect(runWords(['aws', '--'])).toEqual({ tool: 'aws', argv: [] });
    for (const bad of [
      [],
      ['--', 'x'],
      ['AWS', '--'],
      ['aws:', '--'],
      ['aws:a:b', '--'],
      ['aws:Work', '--'],
      ['aws', 'extra', '--', 'x'],
    ])
      expect(runWords(bad)).toBeUndefined();
  });

  test('it sends the tool, the install, the arguments and the folder it stands in, prints what came back and exits with the tool’s own code', async () => {
    const { calls, out, err } = harness();
    const verbs = buildToolVerbs(
      {
        call: async (route: string, init: unknown) =>
          (
            // biome-ignore lint/complexity/noCommaOperator: record the call and answer it, in one expression
            calls.push({ route, init }), { exitCode: 3, stdout: 'hello\n', stderr: 'warn\n', truncated: true }
          ),
      } as unknown as PluginClient,
      { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), isTty: false },
      new FakeFolder(),
      () => '/work/ferretry',
    );
    expect(await verbs['tool run'](words('aws:work', '--', 's3', 'ls'))).toBe(3);
    expect(calls.at(-1)).toMatchObject({
      route: 'POST /v1/tools/run',
      init: {
        body: { tool: 'aws', install: 'work', argv: ['s3', 'ls'], cwd: '/work/ferretry' },
        headers: { 'x-fy-request-id': expect.any(String) },
      },
    });
    expect(out.join('')).toBe('hello\n');
    expect(err.join('')).toContain('warn');
    expect(err.join('')).toContain('cut this output');
  });

  test('typed in a terminal of Ferretry it says which one, and nowhere else', async () => {
    const sent: unknown[] = [];
    const client = {
      call: async (_route: string, init: unknown) => {
        sent.push(init);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    } as unknown as PluginClient;
    const io = { out: () => undefined, err: () => undefined, isTty: false };
    const typed = async (terminal?: string) =>
      await buildToolVerbs(client, io, new FakeFolder(), () => '/work/ferretry', terminal)['tool run'](words('aws'));
    await typed('its/f1/t1');
    await typed();
    expect(sent[0]).toMatchObject({ query: { terminal: 'its/f1/t1' } });
    expect(sent[1]).not.toHaveProperty('query');
  });

  test('a refusal is the daemon’s sentence on stderr and a failure; a tool ended by a signal exits 124; empty output prints nothing', async () => {
    const { run, out, err } = harness();
    runAnswer.current = { refused: 'aws · work waits for sign-in' };
    expect(await run('tool run', ['aws'])).toBe(1);
    expect(err.join('')).toBe('aws · work waits for sign-in\n');
    runAnswer.current = { exitCode: null, stdout: '', stderr: '' };
    expect(await run('tool run', ['aws'])).toBe(124);
    expect(out).toEqual([]);
    runAnswer.current = { exitCode: 0, stdout: '', stderr: '' };
  });

  test('a name that is not a tool, or a shell with no folder, is said plainly', async () => {
    const { run, err } = harness();
    expect(await run('tool run', [])).toBe(2);
    expect(err.join('')).toContain('fy tool run <tool>');
    const lost = harness(new FakeFolder(), null);
    expect(await lost.run('tool run', ['aws'])).toBe(1);
    expect(lost.err.join('')).toContain('could not tell which folder you are in');
    const relative = harness(new FakeFolder(), 'relative');
    expect(await relative.run('tool run', ['aws'])).toBe(1);
  });
});

describe('fy tool need', () => {
  test('an ordinary need sends its exact tool and reason and prints the fresh ask id', async () => {
    const { run, out, calls } = harness();
    needAnswer.current = { ask: 'A7', repeat: false };

    expect(await run('tool need', ['jq'], { why: 'parse JSON' })).toBe(0);
    expect(calls).toEqual([{ route: 'POST /v1/tools/need', init: { body: { tool: 'jq', why: 'parse JSON' } } }]);
    expect(out.join('')).toContain('Asked the owner (^A7)');
    expect(out.join('')).toContain('fy tool run');
  });

  test('a repeat says the owner is already asked, an installed tool says how to use it, --json prints the answer', async () => {
    const { run, out } = harness();
    needAnswer.current = { ask: 'A7', repeat: true };
    await run('tool need', ['jq'], { why: 'x' });
    expect(out.join('')).toContain('The owner is already asked (^A7)');
    out.length = 0;
    needAnswer.current = { installed: true, tool: 'jq', project: { id: ID_A, name: 'ferretry' } };
    await run('tool need', ['jq'], { why: 'x' });
    expect(out.join('')).toContain('jq is already installed in ferretry');
    out.length = 0;
    expect(renderNeed({ ask: 'A1', repeat: false })).toContain('^A1');
    await run('tool need', ['jq'], { why: 'x', json: true });
    expect(JSON.parse(out.join(''))).toMatchObject({ installed: true });
  });

  test('a refusal is the daemon’s sentence on stderr and a failure; a missing tool or reason is a usage error', async () => {
    const { run, err } = harness();
    needAnswer.current = { refused: 'no tool jq is known on this machine' };
    expect(await run('tool need', ['jq'], { why: 'x' })).toBe(1);
    expect(err.join('')).toBe('no tool jq is known on this machine\n');
    err.length = 0;
    expect(await run('tool need', [], { why: 'x' })).toBe(2);
    expect(err.join('')).toContain('name the tool');
    expect(await run('tool need', ['jq'], {})).toBe(2);
    expect(await run('tool need', ['jq'], { why: '  ' })).toBe(2);
    expect(err.join('')).toContain('say why');
  });
});

describe('fy tool update and undo', () => {
  const project = { id: ID_A, name: 'ferretry' };
  const rev = 'a'.repeat(40);
  const lock = (letter: string) => `sha256-${letter.repeat(43)}=`;
  const from = { ref: 'nixpkgs#jq', lock: lock('A'), version: '1.7.1' };
  const next = { ref: `github:NixOS/nixpkgs/${rev}#jq`, lock: lock('B'), version: '1.8.0' };
  const approval = { install: `${ID_A}/jq/then`, from, to: next };
  const mark = approvalMark(approval);
  const row = (over: Record<string, unknown> = {}) => ({
    project,
    tool: 'jq',
    install: approval.install,
    current: from,
    version: '1.7.1',
    ...over,
  });
  const offering = () => {
    updatesAnswer.current = { rows: [row({ next: { version: '1.8.0', rev } })] };
    offers.current = { [ID_A]: approval };
  };

  test('without --to it shows both programs whole and the exact command; nothing is sent', async () => {
    offering();
    const { run, out, calls } = harness();
    expect(await run('tool update', ['jq'], { project: 'ferretry' })).toBe(0);
    const said = out.join('');
    expect(said).toContain('jq in ferretry: 1.7.1 → 1.8.0');
    expect(said).toContain('now: address nixpkgs#jq');
    expect(said).toContain(`hash ${lock('A')}`);
    expect(said).toContain(`new: revision ${rev}`);
    expect(said).toContain(`hash ${lock('B')}`);
    expect(said).toContain(`fy tool update jq --project 'ferretry' --to ${rev} --seen ${mark}`);
    expect(said).toContain('fy tool need jq --update');
    expect(calls.map(call => call.route)).toEqual(['GET /v1/tools/updates', 'GET /v1/tools/update-offer']);
  });

  test('says what is building, what can be undone, and why an update cannot be had', async () => {
    updatesAnswer.current = {
      rows: [
        row({ version: '1.8.0', undo: { version: '1.7.1' }, build: { state: 'building' }, runs: { version: '1.7.1' } }),
        row({ undo: {}, build: { state: 'building' }, runs: {} }),
        row({ build: { state: 'failed', sentence: 'nix said no' } }),
        row({ next: { version: '1.8.0', rev } }),
      ],
    };
    const { run, out } = harness();
    for (const refusal of [new Error('Nix could not fetch that revision'), 'offline']) {
      offers.current = { [ID_A]: refusal };
      out.length = 0;
      await run('tool update', ['jq'], { project: 'ferretry' });
    }
    const said = out.join('');
    expect(said).toContain('still building; 1.7.1 runs meanwhile');
    expect(said).toContain('still building; the version before runs meanwhile');
    expect(said).toContain('did not build (nothing built before can run): nix said no');
    expect(said).toContain('cannot be updated now: offline');
    expect(said).toContain('undo (back to the version before)');
    expect(said).toContain('nothing newer in the Nix list');
  });

  test('says when a tool cannot be updated, or the list cannot be read', async () => {
    const { run, out } = harness();
    updatesAnswer.current = { rows: [] };
    await run('tool update', ['aws']);
    expect(out.join('')).toContain('aws cannot be updated here');
    out.length = 0;
    updatesAnswer.current = { rows: [row()], unavailable: 'offline' };
    await run('tool update', ['jq']);
    expect(out.join('')).toContain('offline');
    expect(out.join('')).not.toContain('nothing newer');
  });

  test('--to with the mark read sends exactly that approval', async () => {
    offering();
    movedAnswer.current = { project, tool: 'jq', version: '1.8.0', from: '1.7.1' };
    for (const named of [{ project: 'ferretry' }, {} as Record<string, string>]) {
      const { run, out, calls } = harness();
      expect(await run('tool update', ['jq'], { to: rev, seen: mark, ...named })).toBe(0);
      expect(out.join('')).toContain('jq in ferretry is set to 1.8.0 (was 1.7.1)');
      expect(calls.at(-1)?.init).toMatchObject({ body: { tool: 'jq', approve: approval, ...named } });
    }
  });

  test('--to sends nothing when the mark is missing, or what was read has changed', async () => {
    offering();
    const { run, err, calls } = harness();
    expect(await run('tool update', ['jq'], { to: rev })).toBe(2);
    expect(err.join('')).toContain('--seen <mark>');
    expect(await run('tool update', ['jq'], { to: rev, seen: '0'.repeat(16) })).toBe(2);
    expect(await run('tool update', ['jq'], { to: 'c'.repeat(40), seen: mark })).toBe(2);
    expect(err.join('')).toContain('This changed since you looked');
    updatesAnswer.current = { rows: [row(), row({ project: { id: ID_B, name: 'office-infra' } })] };
    offers.current = { [ID_A]: new Error('jq is in two projects; name one with --project') };
    await expect(run('tool update', ['jq'], { to: rev, seen: mark })).rejects.toThrow('name one with --project');
    expect(calls.map(call => call.route)).not.toContain('POST /v1/tools/update');
  });

  test('--to the revision already asked for only starts its build again', async () => {
    updatesAnswer.current = { rows: [row({ current: next, version: '1.8.0' })] };
    movedAnswer.current = { project, tool: 'jq' };
    const { run, out, calls } = harness();
    expect(await run('tool update', ['jq'], { to: rev })).toBe(0);
    expect(out.join('')).toContain('is set to the new version.');
    expect(calls.at(-1)?.init).toMatchObject({
      body: { approve: { install: approval.install, from: next, to: next } },
    });
  });

  test('undo goes back, and a held change is printed as such', async () => {
    const { run, out } = harness();
    movedAnswer.current = { project, tool: 'jq' };
    await run('tool undo', ['jq']);
    expect(out.join('')).toContain('is back to the version before');
    offering();
    movedAnswer.current = { held: true, sentence: 'waits for the owner' };
    out.length = 0;
    await run('tool undo', ['jq']);
    await run('tool update', ['jq'], { to: rev, seen: mark });
    expect(out.join('')).toBe('waits for the owner\nwaits for the owner\n');
  });

  test('both need the tool’s name', async () => {
    const { run, err } = harness();
    expect(await run('tool update', [])).toBe(2);
    expect(await run('tool undo', [])).toBe(2);
    expect(err.join('')).toContain('fy tool undo <tool>');
  });

  test('a need with --update says so to the daemon and waits longer', async () => {
    needAnswer.current = { ask: 'A2', repeat: false };
    const { run, calls } = harness();
    await run('tool need', ['jq'], { why: 'a fix', update: true });
    expect(calls[0]?.init).toEqual({ body: { tool: 'jq', why: 'a fix', update: true }, timeoutMs: 240_000 });
  });
});

test('tool show --files exports only portable manifest and skill bytes', async () => {
  const { run, out, calls } = harness();
  await run('tool add', ['/pkg'], { project: 'ferretry', as: 'personal', secret: ['AWS_SSO_START_URL=PERSON_START'] });
  out.length = 0;
  expect(await run('tool show', ['aws'], { files: true })).toBe(0);
  const exported = JSON.parse(out.join(''));
  expect(Object.keys(exported).toSorted()).toEqual(['manifest', 'skill']);
  expect(exported.manifest.name).toBe('aws');
  expect(exported.skill).toEqual(skill());
  expect(out.join('')).not.toContain('PERSON_START');
  expect(calls.at(-1)).toEqual({ route: 'GET /v1/tools/:tool/package', init: { params: { tool: 'aws' } } });
  await expect(world().service.packageFiles('missing')).rejects.toThrow('no tool missing');
});

test('portable package files use the selected project’s effective pin and keep the stored recipe', async () => {
  const subject = world();
  const original = manifest({ flake: { ref: `github:NixOS/nixpkgs/${'a'.repeat(40)}#aws`, lock: LOCK } });
  await subject.service.add({
    project: ID_A,
    as: 'work',
    package: { manifest: original, skill: skill() },
    secrets: { AWS_SSO_START_URL: 'PERSON_START' },
  });
  subject.installs.files.get(ID_A)!.tools.aws!.pin = { rev: 'b'.repeat(40), lock: LOCK, version: '2' };
  const exported = await subject.service.packageFiles('aws', ID_A);
  expect(exported.manifest.flake.ref).toBe(`github:NixOS/nixpkgs/${'b'.repeat(40)}#aws`);
  expect((await subject.packages.read('aws'))!.package.flake.ref).toBe(original.flake.ref);
  await expect(subject.service.packageFiles('aws', ID_B)).rejects.toThrow('not installed');
});
