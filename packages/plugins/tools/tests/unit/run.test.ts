import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  binOf,
  DEFAULT_RUN_MS,
  isRunner,
  MAX_RUN_MS,
  runRefusal,
  SECRET_TAIL_BYTES,
  ToolRunAnswerSchema,
  ToolRunRequestSchema,
  type ToolCommand,
  type ToolPackage,
} from '../../contract/index.ts';
import type { ProgramLocated } from '../../daemon/lib/ports.ts';
import { ProgramReach } from '../../daemon/lib/program-reach.ts';
import { runToolCommand, type ToolRunDeps } from '../../daemon/lib/run-command.ts';
import { ToolRunService, type ToolRunServiceDeps } from '../../daemon/lib/run-service.ts';
import { wrapperInstruction, wrappersFor, wrapperText } from '../../daemon/lib/shims.ts';
import { toolLaunchSource, toolWrapperParts } from '../../daemon/lib/launch-parts.ts';
import { addRequest, ID_A, manifest, NOW, ownerByPath, world } from './support.ts';

/** A fake value built at run time, never written in a file as a literal. */
const FAKE = `tok-${'x'.repeat(12)}`;

const install = (secrets: Record<string, string>, signIn: 'ok' | 'needed' | 'skipped' = 'ok') => ({
  secrets,
  signIn,
  addedAt: NOW,
});

interface Probe {
  readonly deps: ToolRunDeps;
  readonly spawned: { program: string; args: readonly string[]; options: Record<string, unknown> }[];
  readonly logs: string[];
  readonly permitted: string[];
  readonly released: string[];
  readonly asked: Record<string, string>[];
  readonly located: string[];
  readonly forgotten: string[];
}

function probe(
  over: {
    tools?: Record<string, { default?: string; installs: Record<string, ReturnType<typeof install>> }>;
    pkg?: ToolPackage | undefined;
    unknown?: readonly string[];
    locate?: ProgramLocated;
    spawn?: () => Promise<{
      exitCode: number | null;
      signal: string | null;
      stdout: string;
      stderr: string;
      truncated?: true;
    }>;
    mask?: (text: string) => Promise<string>;
  } = {},
): Probe {
  const spawned: Probe['spawned'] = [];
  const logs: string[] = [];
  const permitted: string[] = [];
  const released: string[] = [];
  const asked: Record<string, string>[] = [];
  const located: string[] = [];
  const forgotten: string[] = [];
  const tools = over.tools ?? {
    aws: { default: 'work', installs: { work: install({ AWS_PROFILE: '${secret:AWS_WORK_PROFILE}' }) } },
  };
  const deps: ToolRunDeps = {
    clock: fixedClock(NOW),
    packages: {
      read: async () =>
        'pkg' in over && over.pkg === undefined ? undefined : { package: over.pkg ?? manifest(), skillFiles: 1 },
    },
    installs: { all: () => new Map([[ID_A, { tools }]]) },
    programs: {
      prepare: () => undefined,
      state: () => ({ state: 'ready' }),
      locate: (_flake, name) => {
        located.push(name);
        return over.locate ?? { ok: true, path: `/nix/store/abc-aws/bin/${name}` };
      },
      forget: flake => void forgotten.push(flake.ref),
    },
    environment: async env => {
      asked.push({ ...env });
      return over.unknown === undefined
        ? { ok: true, env: { handle: true } as never }
        : { ok: false, unknown: over.unknown };
    },
    spawn: {
      run: async (program, args, options) => {
        spawned.push({ program, args, options: { ...options } });
        return over.spawn === undefined
          ? { exitCode: 0, signal: null, stdout: 'ok\n', stderr: '' }
          : await over.spawn();
      },
    },
    permit: program => {
      permitted.push(program);
      return () => void released.push(program);
    },
    mask: over.mask ?? (async text => text.replaceAll(FAKE, '[redacted]')),
    log: line => void logs.push(line),
  };
  return { deps, spawned, logs, permitted, released, asked, located, forgotten };
}

const command = (over: Partial<ToolCommand> = {}): ToolCommand => ({
  project: ID_A,
  tool: 'aws',
  argv: ['aws', 's3', 'ls'],
  ...over,
});
const refusedWith = (result: Awaited<ReturnType<typeof runToolCommand>>): string => {
  expect(result.ran).toBe(false);
  return result.ran ? '' : result.refused;
};

describe('a renewal command is bound to the selected Registry revision', () => {
  const renewal = { expiry: { every: '12h' }, selfMaintaining: false } as const;

  test('a package read that reaches the renewal deadline refuses before opening Vault or spawning', async () => {
    const p = probe();
    const clock = fixedClock(NOW);
    const deadlineMs = clock.nowMs() + 2_000;
    const deps = {
      ...p.deps,
      clock,
      packages: {
        read: async () => {
          await clock.advance(2_000);
          return { package: manifest(), skillFiles: 1 };
        },
      },
    };
    const result = await runToolCommand(deps, {
      ...command({ argv: ['aws-time-left'] }),
      renewal: { ...renewal, deadlineMs },
    });
    expect(refusedWith(result)).toContain('deadline');
    expect(p.asked).toEqual([]);
    expect(p.spawned).toEqual([]);
    expect(p.permitted).toEqual([]);
  });

  test('a Vault call that settles after the renewal deadline never launches the child', async () => {
    const p = probe();
    const clock = fixedClock(NOW);
    const deadlineMs = clock.nowMs() + 2_000;
    const deps = {
      ...p.deps,
      clock,
      environment: async (env: Readonly<Record<string, string>>) => {
        await clock.advance(3_000);
        return await p.deps.environment(env);
      },
    };
    const result = await runToolCommand(deps, {
      ...command({ argv: ['aws-time-left'] }),
      renewal: { ...renewal, deadlineMs },
    });
    expect(refusedWith(result)).toContain('deadline');
    expect(p.spawned).toEqual([]);
    expect(p.permitted).toEqual([]);
  });

  test('package and Vault preparation leave only their remaining budget for the child, even under one second', async () => {
    const p = probe();
    const clock = fixedClock(NOW);
    const deadlineMs = clock.nowMs() + 2_000;
    const deps = {
      ...p.deps,
      clock,
      packages: {
        read: async () => {
          await clock.advance(500);
          return { package: manifest(), skillFiles: 1 };
        },
      },
      environment: async (env: Readonly<Record<string, string>>) => {
        await clock.advance(1_250);
        return await p.deps.environment(env);
      },
    };
    expect(
      (
        await runToolCommand(deps, {
          ...command({ argv: ['aws-time-left'], timeoutMs: 20_000 }),
          renewal: { ...renewal, deadlineMs },
        })
      ).ran,
    ).toBe(true);
    expect(p.spawned[0]?.options['timeout']).toBe(milliseconds(250));
  });

  test('a revision changed since listing is refused before opening secrets or starting a program', async () => {
    const tools = { aws: { packageRevision: 'b'.repeat(64), installs: { work: install({}) } } };
    const p = probe({ tools });
    const result = await runToolCommand(p.deps, {
      ...command({ argv: ['aws-time-left'] }),
      renewal: { packageRevision: 'a'.repeat(64), expiry: { every: '12h' }, selfMaintaining: false },
    });
    expect(result.ran).toBe(false);
    expect(p.asked).toEqual([]);
    expect(p.spawned).toEqual([]);
  });

  test('the selected revision runs its own argv, and refuses stale argv or expiry facts for an unversioned install', async () => {
    const renewal = { expiry: { every: '12h' }, selfMaintaining: false } as const;
    const selected = probe();
    expect((await runToolCommand(selected.deps, { ...command({ argv: ['aws-time-left'] }), renewal })).ran).toBe(true);
    for (const pkg of [
      manifest({ timeLeft: { command: ['new-time-left'] } }),
      manifest({ timeLeft: undefined }),
      manifest({ expiry: 'never' }),
      manifest({ selfMaintaining: true }),
    ]) {
      const p = probe({ pkg });
      expect((await runToolCommand(p.deps, { ...command({ argv: ['aws-time-left'] }), renewal })).ran).toBe(false);
      expect(p.asked).toEqual([]);
      expect(p.spawned).toEqual([]);
    }
  });
});

describe('the shared run: one install, argv only, the kernel opens the values', () => {
  test('a run asks the Vault for the install’s pointers only, starts the built program with the arguments and the handle, and masks what comes back', async () => {
    const world = probe({
      spawn: async () => ({ exitCode: 0, signal: null, stdout: `out ${FAKE}`, stderr: `err ${FAKE}` }),
    });
    const result = await runToolCommand(world.deps, command({ ferret: 'f1', timeoutMs: 5_000 }));
    expect(result).toEqual({
      ran: true,
      exitCode: 0,
      signal: null,
      stdout: 'out [redacted]',
      stderr: 'err [redacted]',
      truncated: false,
    });
    expect(world.asked).toEqual([{ AWS_PROFILE: '${secret:AWS_WORK_PROFILE}' }]);
    expect(world.located).toEqual(['aws']);
    expect(world.spawned).toHaveLength(1);
    expect(world.spawned[0]).toMatchObject({ program: '/nix/store/abc-aws/bin/aws', args: ['s3', 'ls'] });
    expect(world.spawned[0]?.options).toMatchObject({ sealed: true, env: { handle: true }, allowTruncated: true });
    expect(world.spawned[0]?.options).not.toHaveProperty('cwd');
    expect(world.permitted).toEqual(['/nix/store/abc-aws/bin/aws']);
    expect(world.released).toEqual(['/nix/store/abc-aws/bin/aws']);
    expect(world.logs).toEqual(['Tools: ferret f1 ran aws · work (exit 0)']);
  });

  test('a quiet run, or one with no ferret, names no ferret; a folder and a time are passed on and the time is held to its bounds', async () => {
    const quiet = probe();
    await runToolCommand(
      quiet.deps,
      command({ ferret: 'f1', quiet: true, cwd: '/fenced' as never, timeoutMs: 99_999_999 }),
    );
    expect(quiet.logs).toEqual(['Tools: ran aws · work (exit 0)']);
    expect(quiet.spawned[0]?.options).toMatchObject({ cwd: '/fenced' });
    expect(quiet.spawned[0]?.options['timeout']).toBe(milliseconds(MAX_RUN_MS));
    const bare = probe();
    await runToolCommand(bare.deps, command());
    expect(bare.logs).toEqual(['Tools: ran aws · work (exit 0)']);
    const short = probe();
    await runToolCommand(short.deps, command({ timeoutMs: 1 }));
    expect(short.spawned[0]?.options['timeout']).toBe(milliseconds(1_000));
    const normal = probe();
    await runToolCommand(normal.deps, command());
    expect(normal.spawned[0]?.options['timeout']).toBe(milliseconds(DEFAULT_RUN_MS));
  });

  test('a signal that ends the tool is an exit of null', async () => {
    const world = probe({ spawn: async () => ({ exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '' }) });
    expect(await runToolCommand(world.deps, command())).toMatchObject({ ran: true, exitCode: null, signal: 'SIGTERM' });
  });

  test('a cut stream loses the last of its end before it is masked, so a value cut in two is never shown half', async () => {
    const long = `${'a'.repeat(100)}${FAKE.slice(0, 6)}${'b'.repeat(SECRET_TAIL_BYTES - 6)}`;
    const world = probe({
      spawn: async () => ({ exitCode: 0, signal: null, stdout: long, stderr: 'short', truncated: true }),
    });
    const result = await runToolCommand(world.deps, command());
    expect(result).toMatchObject({ ran: true, truncated: true, stderr: '', stdout: 'a'.repeat(100) });
  });

  test('the install is the named one, else the default, else the only one', async () => {
    const tools = {
      aws: {
        default: 'work',
        installs: { work: install({}), admin: install({}), solo: install({}) },
      },
      jq: { installs: { only: install({}) } },
      kubectl: { installs: { a: install({}), b: install({}) } },
    };
    const named = probe({ tools });
    await runToolCommand(named.deps, command({ install: 'admin' }));
    expect(named.logs[0]).toContain('aws · admin');
    const byDefault = probe({ tools });
    await runToolCommand(byDefault.deps, command());
    expect(byDefault.logs[0]).toContain('aws · work');
    const only = probe({ tools });
    await runToolCommand(only.deps, command({ tool: 'jq', argv: ['jq', '.'] }));
    expect(only.logs[0]).toContain('jq · only');
    expect(refusedWith(await runToolCommand(only.deps, command({ tool: 'kubectl', argv: ['kubectl'] })))).toContain(
      'more than one install here (a, b)',
    );
    expect(refusedWith(await runToolCommand(only.deps, command({ install: 'ghost' })))).toBe(
      'aws · ghost is not installed in this project',
    );
  });

  test('a tool this project does not have, or whose package is gone, is a sentence', async () => {
    const world = probe();
    expect(refusedWith(await runToolCommand(world.deps, command({ tool: 'terraform' })))).toContain(
      'terraform is not installed in this project',
    );
    expect(refusedWith(await runToolCommand(world.deps, command({ project: 'other' })))).toContain(
      'aws is not installed in this project',
    );
    const gone = probe({ pkg: undefined });
    expect(refusedWith(await runToolCommand(gone.deps, command()))).toContain('no tool aws is stored');
    expect(world.spawned).toEqual([]);
  });

  test('a shell or language runner with secrets, a code-running slot, a loose pointer and a sign-in that is needed are each refused before anything starts', async () => {
    const withSecrets = probe();
    expect(refusedWith(await runToolCommand(withSecrets.deps, command({ argv: ['bash', '-c', 'env'] })))).toContain(
      'a shell or language runner',
    );
    const loader = probe({ tools: { aws: { default: 'w', installs: { w: install({ LD_PRELOAD: '${secret:X}' }) } } } });
    expect(refusedWith(await runToolCommand(loader.deps, command()))).toContain(
      'LD_PRELOAD, which makes a program run other code',
    );
    const loose = probe({ tools: { aws: { default: 'w', installs: { w: install({ TOKEN: 'a-literal' }) } } } });
    expect(refusedWith(await runToolCommand(loose.deps, command()))).toContain('slot TOKEN is not a pointer');
    const waiting = probe({ tools: { aws: { default: 'w', installs: { w: install({}, 'needed') } } } });
    expect(refusedWith(await runToolCommand(waiting.deps, command()))).toContain('waits for sign-in');
    // The ferret is told the way (a secret card, no agenda item) and the NAMES come from the install, never from its words.
    const named = probe({
      tools: { aws: { default: 'w', installs: { w: install({ TOKEN: '${secret:ARGO_TOKEN}' }, 'needed') } } },
    });
    const said = refusedWith(await runToolCommand(named.deps, command()));
    expect(said).toContain('secret_request');
    expect(said).toContain('installing it again');
    expect(said).toContain('ARGO_TOKEN');
    expect(said).not.toContain('${secret:');
    expect(named.spawned).toEqual([]);
    const skipped = probe({ tools: { aws: { default: 'w', installs: { w: install({}, 'skipped') } } } });
    expect((await runToolCommand(skipped.deps, command())).ran).toBe(true);
    for (const each of [withSecrets, loader, loose, waiting]) expect(each.spawned).toEqual([]);
  });

  test('a secret the store does not hold is named by NAME, and nothing is built or started', async () => {
    const one = probe({ unknown: ['AWS_WORK_PROFILE'] });
    expect(refusedWith(await runToolCommand(one.deps, command()))).toContain('needs the secret AWS_WORK_PROFILE');
    const many = probe({ unknown: ['A_ONE', 'B_TWO'] });
    expect(refusedWith(await runToolCommand(many.deps, command()))).toContain('needs the secrets A_ONE, B_TWO');
    const none = probe({ unknown: [] });
    expect(refusedWith(await runToolCommand(none.deps, command()))).toContain('needs the secret a secret');
    for (const each of [one, many, none]) {
      expect(each.located).toEqual([]);
      expect(each.spawned).toEqual([]);
    }
  });

  test('a flake that will not build, a program that will not start and output that cannot be checked are each a sentence; the program is always released', async () => {
    const unbuilt = probe({ locate: { ok: false, state: 'failed', sentence: 'its flake did not build' } });
    expect(refusedWith(await runToolCommand(unbuilt.deps, command()))).toBe(
      'aws · work could not be built: its flake did not build; it is being built again, so try again shortly',
    );
    expect(unbuilt.spawned).toEqual([]);
    const broken = probe({
      spawn: async () => {
        throw new Error('ENOENT');
      },
    });
    expect(refusedWith(await runToolCommand(broken.deps, command()))).toContain('could not be started');
    expect(broken.released).toEqual(broken.permitted);
    // The built path may be gone (a nix garbage collection): it is forgotten so the next run builds again.
    expect(broken.forgotten).toEqual(['github:example/aws-login']);
    const blind = probe({
      mask: async () => {
        throw new Error('vault closed');
      },
    });
    expect(refusedWith(await runToolCommand(blind.deps, command()))).toContain('none of it is shown');
    expect(blind.logs).toEqual([]);
    const noProgram = probe();
    expect(refusedWith(await runToolCommand(noProgram.deps, command({ argv: [] })))).toContain('no program');
  });
});

describe('a run during a build', () => {
  test('a flake still building refuses at once, in a sentence that names the tool, and nothing is opened or started', async () => {
    const world = probe({ locate: { ok: false, state: 'building' } });
    expect(refusedWith(await runToolCommand(world.deps, command()))).toBe(
      'aws · work is still building (aws is built once, in the background): try again shortly',
    );
    expect(world.spawned).toEqual([]);
    expect(world.permitted).toEqual([]);
  });
});

describe('known print commands', () => {
  const PRINTING: readonly (readonly [string, readonly string[]])[] = [
    ['aws', ['configure', 'export-credentials']],
    ['aws', ['sts', 'get-session-token']],
    ['aws', ['ecr', 'get-login-password']],
    ['gcloud', ['auth', 'print-access-token']],
    ['gcloud', ['auth', 'print-identity-token']],
    ['gh', ['auth', 'token']],
    ['az', ['account', 'get-access-token']],
    ['kubectl', ['config', 'view', '--raw']],
    ['aws', ['sts', 'assume-role']],
    ['aws', ['sts', 'get-federation-token']],
    ['aws', ['sso', 'get-role-credentials']],
    ['aws', ['eks', 'get-token']],
    ['aws', ['ecr', 'get-authorization-token']],
    ['gcloud', ['auth', 'application-default', 'print-access-token']],
    ['gcloud', ['config', 'config-helper']],
    ['gh', ['auth', 'status', '--show-token']],
    ['gh', ['auth', 'status', '-t']],
  ];

  test.each(PRINTING)('%s %p is refused before anything starts, with or without secrets', (program, words) => {
    const said = `${program} ${words.join(' ')}`;
    for (const slots of [{}, { A: '${secret:A}' }] as Record<string, string>[])
      expect(runRefusal('x · y', program, words, slots)).toBe(
        `x · y: \`${said}\` prints a credential, and the Vault can mask only the secrets it holds, so Ferretry will not run it`,
      );
  });

  test.each([
    ['aws', ['configure', '--profile', 'default', 'export-credentials'], 'aws configure export-credentials'],
    ['aws', ['configure', '--region', 'us-east-1', 'export-credentials'], 'aws configure export-credentials'],
    ['kubectl', ['config', '--kubeconfig=/fake/kube', 'view', '--raw'], 'kubectl config view --raw'],
  ] as const)('an option BETWEEN the words does not hide them: %s %p', (program, args, said) => {
    expect(runRefusal('l', program, args, {})).toContain(`\`${said}\``);
  });

  test('words that are not all there in order, and an unrelated command, still run', () => {
    expect(runRefusal('l', 'aws', ['export-credentials', '--profile', 'p', 'configure'], {})).toBeUndefined();
    expect(runRefusal('l', 'aws', ['configure', '--profile', 'default', 'list'], {})).toBeUndefined();
    expect(runRefusal('l', 'kubectl', ['config', '--kubeconfig=/fake/kube', 'view'], {})).toBeUndefined();
    expect(runRefusal('l', 'aws', ['--region', 'us-east-1', 's3', 'ls'], {})).toBeUndefined();
  });

  test('a global option before the words, a capitalised program and an = flag do not hide them; other commands of the same programs run', () => {
    expect(
      runRefusal('l', 'aws', ['--profile', 'p', 'configure', 'export-credentials', '--format', 'env'], {}),
    ).toContain('aws configure export-credentials');
    expect(runRefusal('l', 'GH', ['auth', 'token', '--hostname', 'h'], {})).toContain('gh auth token');
    expect(runRefusal('l', 'kubectl', ['config', 'view', '-o', 'yaml', '--raw=true'], {})).toContain('--raw');
    for (const [program, args] of [
      ['aws', ['s3', 'ls']],
      ['aws', ['configure', 'list']],
      ['gh', ['auth', 'status']],
      ['kubectl', ['config', 'view']],
      ['kubectl', ['get', 'pods']],
      ['jq', ['.']],
    ] as const)
      expect(runRefusal('l', program, args, {})).toBeUndefined();
  });

  test('the shared run refuses one before it opens a secret, builds or starts anything', async () => {
    const world = probe();
    const said = refusedWith(
      await runToolCommand(world.deps, command({ argv: ['aws', 'configure', 'export-credentials'] })),
    );
    expect(said).toContain('aws configure export-credentials');
    expect(world.asked).toEqual([]);
    expect(world.located).toEqual([]);
    expect(world.spawned).toEqual([]);
  });
});

describe('what refuses a run', () => {
  test('runners are found by name, by path and by family; a tool with no secrets may be one', () => {
    for (const name of ['bash', '/bin/sh', 'python3.12', 'node', 'bun', 'perl5', 'ssh'])
      expect(isRunner(name)).toBe(true);
    for (const name of ['aws', 'jq', 'terraform']) expect(isRunner(name)).toBe(false);
    expect(runRefusal('x · y', 'bash', [], {})).toBeUndefined();
    expect(runRefusal('x · y', '../aws', [], { A: '${secret:A}' })).toContain('not a plain program name');
    expect(runRefusal('x · y', '', [], {})).toContain('no program');
    expect(binOf({ name: 'aws', bin: 'aws2' })).toBe('aws2');
    expect(binOf({ name: 'aws' })).toBe('aws');
  });

  test('the wire accepts a plain request and refuses what is not one', () => {
    expect(ToolRunRequestSchema.safeParse({ tool: 'aws', argv: ['s3'], cwd: '/work' }).success).toBe(true);
    expect(ToolRunRequestSchema.safeParse({ tool: 'aws', argv: [], cwd: 'relative' }).success).toBe(false);
    expect(ToolRunRequestSchema.safeParse({ tool: 'AWS', argv: [], cwd: '/w' }).success).toBe(false);
    expect(ToolRunAnswerSchema.safeParse({ refused: 'no' }).success).toBe(true);
    expect(ToolRunAnswerSchema.safeParse({ exitCode: null, stdout: '', stderr: '' }).success).toBe(true);
  });
});

describe('the program reach', () => {
  test('a program is allowed while a run holds it, once per holder, and released only once', () => {
    const reach = new ProgramReach();
    const first = reach.permit('/nix/store/a/bin/aws');
    const second = reach.permit('/nix/store/a/bin/aws');
    expect(reach.programs()).toEqual(['/nix/store/a/bin/aws']);
    first();
    first();
    expect(reach.programs()).toEqual(['/nix/store/a/bin/aws']);
    second();
    expect(reach.programs()).toEqual([]);
  });
});

describe('the run service: which project, which folder', () => {
  const answers = (): { deps: ToolRunServiceDeps; ran: ToolCommand[] } => {
    const ran: ToolCommand[] = [];
    return {
      ran,
      deps: {
        projects: async () => [{ id: ID_A, name: 'ferretry', path: '/work/ferretry' }],
        projectOf: ownerByPath([{ id: ID_A, name: 'ferretry', path: '/work/ferretry' }]),
        packages: {
          read: async tool => (tool === 'aws' ? { package: manifest({ bin: 'aws2' }), skillFiles: 1 } : undefined),
        },
        workFolder: async ferret => (ferret === 'f1' ? '/work/ferretry' : undefined),
        fence: (_ferret, _folder, cwd) => (cwd.endsWith('nofence') ? undefined : (cwd as never)),
        run: async command => {
          ran.push(command);
          return { ran: true, exitCode: 3, signal: null, stdout: 'o', stderr: 'e', truncated: false };
        },
      },
    };
  };
  const request = (over: Record<string, unknown> = {}) =>
    ({ tool: 'aws', argv: ['s3'], cwd: '/work/ferretry/src', ...over }) as never;

  test('a ferret runs in its own folder: the project is its folder’s, the program is the package’s, the ferret is named', async () => {
    const { deps, ran } = answers();
    const answer = await new ToolRunService(deps).run({ ferret: 'f1' }, request({ install: 'work' }));
    expect(answer).toEqual({ exitCode: 3, stdout: 'o', stderr: 'e' });
    expect(ran).toEqual([
      {
        project: ID_A,
        tool: 'aws',
        install: 'work',
        argv: ['aws2', 's3'],
        cwd: '/work/ferretry/src' as never,
        ferret: 'f1',
      },
    ]);
  });

  test('a person runs in the project of the folder they name, with no folder fenced for the child', async () => {
    const { deps, ran } = answers();
    await new ToolRunService(deps).run({}, request());
    expect(ran[0]).toEqual({ project: ID_A, tool: 'aws', argv: ['aws2', 's3'] });
  });

  test('a request id that is still running is refused and runs nothing a second time; once it ends, the id is free', async () => {
    const { deps, ran } = answers();
    const release: { current: () => void } = { current: () => undefined };
    const gate = new Promise<void>(resolve => (release.current = resolve));
    const slow = new ToolRunService({
      ...deps,
      run: async command => {
        ran.push(command);
        await gate;
        return { ran: true, exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false };
      },
    });
    const first = slow.run({ ferret: 'f1' }, request(), 'id-1');
    expect(await slow.run({ ferret: 'f1' }, request(), 'id-1')).toEqual({
      refused: 'this run is already going: wait for it to finish, and do not send it again',
    });
    // Another caller's id, another id, and a call with no id are not that run.
    const others = [
      slow.run({}, request(), 'id-1'),
      slow.run({ ferret: 'f1' }, request(), 'id-2'),
      slow.run({ ferret: 'f1' }, request()),
    ];
    release.current();
    expect(await first).toMatchObject({ exitCode: 0 });
    await Promise.all(others);
    expect(ran).toHaveLength(4);
    expect(await slow.run({ ferret: 'f1' }, request(), 'id-1')).toMatchObject({ exitCode: 0 });
  });

  test('a ferret cannot use a folder that is not its own, a path that climbs, or a folder that cannot be fenced', async () => {
    const service = new ToolRunService(answers().deps);
    expect(await service.run({ ferret: 'f1' }, request({ cwd: '/work/other' }))).toEqual({
      refused: 'a tool runs only for the folder this ferret works in',
    });
    expect(await service.run({ ferret: 'ghost' }, request())).toEqual({
      refused: 'a tool runs only for the folder this ferret works in',
    });
    expect(await service.run({ ferret: 'f1' }, request({ cwd: '/work/ferretry/../x' }))).toEqual({
      refused: 'the folder must be a plain absolute path',
    });
    expect(await service.run({ ferret: 'f1' }, request({ cwd: '/work/ferretry/nofence' }))).toEqual({
      refused: 'this folder cannot be used to run a tool in',
    });
  });

  test('a folder in no project and a tool never added are sentences; a run’s own refusal passes through', async () => {
    const { deps } = answers();
    expect(await new ToolRunService(deps).run({}, request({ cwd: '/elsewhere' }))).toMatchObject({
      refused: expect.stringContaining('in no registered project'),
    });
    expect(await new ToolRunService(deps).run({}, request({ tool: 'ghost' }))).toMatchObject({
      refused: expect.stringContaining('no tool ghost has been added'),
    });
    const refusing = new ToolRunService({ ...deps, run: async () => ({ ran: false, refused: 'nope' }) });
    expect(await refusing.run({}, request())).toEqual({ refused: 'nope' });
    const cut = new ToolRunService({
      ...deps,
      run: async () => ({ ran: true, exitCode: null, signal: 'SIGTERM', stdout: '', stderr: '', truncated: true }),
    });
    expect(await cut.run({}, request({ cwd: '/work/ferretry/' }))).toEqual({
      exitCode: null,
      stdout: '',
      stderr: '',
      truncated: true,
    });
  });
});

describe('the wrappers on a ferret’s path', () => {
  test('one per tool, named after its program; runners, fy’s own names and a second claim on a name are left out', () => {
    expect(
      wrappersFor([
        { name: 'zed' },
        { name: 'aws', bin: 'aws' },
        { name: 'python-tool', bin: 'python3' },
        { name: 'fy-tool', bin: 'fy' },
        { name: 'dupe', bin: 'aws' },
      ]),
    ).toEqual([
      { name: 'aws', tool: 'aws' },
      { name: 'zed', tool: 'zed' },
    ]);
  });

  test('a wrapper hands its arguments, untouched, to fy tool run; the sentence says which commands are Ferretry’s', () => {
    expect(wrapperText({ name: 'aws2', tool: 'aws' })).toBe('#!/bin/sh\nexec fy tool run aws -- "$@"\n');
    expect(wrapperInstruction([{ name: 'aws', tool: 'aws' }])).toContain("`aws` here is Ferretry's");
    expect(
      wrapperInstruction([
        { name: 'aws', tool: 'aws' },
        { name: 'jq', tool: 'jq' },
      ]),
    ).toContain('`aws`, `jq` here are');
  });

  test('the parts put the folder first on the path and say so; no wrappers add nothing', () => {
    expect(toolWrapperParts('/home/shims/p', [])).toEqual([]);
    expect(toolWrapperParts('/home/shims/p', [{ name: 'aws', tool: 'aws' }])).toMatchObject([
      { kind: 'pane-env', plugin: 'tools', env: {}, pathPrepend: ['/home/shims/p'] },
      { kind: 'instruction', id: 'tools-wrappers' },
    ]);
  });

  test('a launch publishes the project’s wrappers and adds their parts after the skills; none in the project, none added', async () => {
    const published: unknown[] = [];
    const spec = { ferret: 'f1', harness: 'codex', folder: '/work/ferretry' } as never;
    const source = toolLaunchSource({
      launchFor: async folder => ({
        project: ID_A,
        tools: ['aws'],
        tree: async tool => ({ tree: tool }) as never,
        wrappers: folder === '/work/ferretry' ? [{ name: 'aws', tool: 'aws' }] : [],
      }),
      publish: async (project, wrappers) => {
        published.push([project, wrappers]);
        return '/home/shims/p';
      },
      warn: () => {},
    });
    expect(await source.parts(spec)).toMatchObject([
      { kind: 'skill' },
      { kind: 'pane-env', pathPrepend: ['/home/shims/p'] },
      { kind: 'instruction' },
    ]);
    expect(published).toEqual([[ID_A, [{ name: 'aws', tool: 'aws' }]]]);
    expect(await source.parts({ ...(spec as object), folder: '/elsewhere' } as never)).toMatchObject([
      { kind: 'skill' },
    ]);
    expect(published).toHaveLength(1);
    const outside = toolLaunchSource({
      launchFor: async () => undefined,
      publish: async () => '',
      warn: () => {},
    });
    expect(await outside.parts(spec)).toEqual([]);
  });

  test('a folder that cannot take the wrappers starts the ferret without them and says so', async () => {
    const warned: string[] = [];
    const source = toolLaunchSource({
      launchFor: async () => ({
        project: ID_A,
        tools: [],
        tree: async () => undefined,
        wrappers: [{ name: 'aws', tool: 'aws' }],
      }),
      publish: async () => {
        throw new Error('the wrapper folder cannot be used');
      },
      warn: sentence => void warned.push(sentence),
    });
    expect(await source.parts({ ferret: 'f1', harness: 'codex', folder: '/w' } as never)).toEqual([]);
    expect(warned).toEqual([
      'Tools: ferret f1 started without its tool skills and wrappers (the wrapper folder cannot be used)',
    ]);
  });
});

describe('the service answers which wrappers a folder gets', () => {
  test('the project’s installed tools, by their programs; a folder in no project gets none', async () => {
    const { service } = world();
    await service.add(
      addRequest({ package: { manifest: manifest({ bin: 'aws2' }), skill: [{ path: 'SKILL.md', content: '# x' }] } }),
    );
    expect(await service.launchFor('/work/ferretry/src')).toMatchObject({
      project: ID_A,
      wrappers: [{ name: 'aws2', tool: 'aws' }],
    });
    expect(await service.launchFor('/nowhere')).toBeUndefined();
    expect(await service.launchFor('/work/office')).toMatchObject({ project: expect.any(String), wrappers: [] });
  });
});

test('a concurrent package replacement never pairs old bindings with the newly selected program', async () => {
  const p = probe();
  const read = p.deps.packages.read;
  p.deps.packages.read = async name => {
    const result = await read(name);
    p.deps.installs.all().get(ID_A)!.tools.aws!.installs.work!.secrets = { AWS_PROFILE: '${secret:NEW_PROFILE}' };
    return result;
  };
  const result = await runToolCommand(p.deps, command());
  expect(result).toEqual({ ran: false, refused: 'aws · work changed while this run was prepared; run it again' });
  expect(p.asked).toEqual([]);
  expect(p.spawned).toEqual([]);
});

test('a command prepared from a replaced package is refused before its secrets are opened', async () => {
  const p = probe();
  const expected = manifest({ bin: 'old-aws' });
  const result = await runToolCommand(p.deps, command(), expected);
  expect(result.ran).toBe(false);
  expect(p.asked).toEqual([]);
  expect(p.spawned).toEqual([]);
});

describe('the check of a ferret’s command of a tool with a login', () => {
  const checked: unknown[] = [];
  const withCheck = (sentence: string | undefined) => {
    const world = probe();
    return {
      world,
      deps: {
        ...world.deps,
        acts: {
          check: async (run: unknown) => {
            checked.push(run);
            return sentence;
          },
        },
      } satisfies ToolRunDeps,
    };
  };

  test('a refusal stops the run before the secrets are opened or anything starts', async () => {
    checked.length = 0;
    const { world, deps } = withCheck('Change things: not now');
    const result = await runToolCommand(deps, command({ ferret: 'f1' }));
    expect(refusedWith(result)).toBe('aws · work: Change things: not now');
    expect(world.asked).toEqual([]);
    expect(world.spawned).toHaveLength(0);
    expect(checked).toEqual([
      { project: ID_A, tool: 'aws', install: 'work', ferret: 'f1', program: 'aws', args: ['s3', 'ls'] },
    ]);
  });

  test('a run that may go on goes on; a person’s run, a quiet one and a renewal are never checked', async () => {
    checked.length = 0;
    const ok = withCheck(undefined);
    expect((await runToolCommand(ok.deps, command({ ferret: 'f1' }))).ran).toBe(true);
    expect(checked).toHaveLength(1);
    const others = withCheck('no');
    expect((await runToolCommand(others.deps, command())).ran).toBe(true);
    expect((await runToolCommand(others.deps, command({ ferret: 'f1', quiet: true }))).ran).toBe(true);
    expect(checked).toHaveLength(1);
  });
});
