import { describe, it } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import { type AccountList, AccountListSchema, type Place } from '../../../contract/routes/index.ts';
import {
  RegistryCredentialRequestSchema,
  RegistryRunRequestSchema,
  RegistryRunResultSchema,
} from '../../../contract/registry-run.ts';
import type { AccountSwitch } from '../../../contract/wire.ts';
import { collect } from '../../../daemon/features/registry-run/adapters/child.ts';
import { locateProgram } from '../../../daemon/features/registry-run/adapters/program.ts';
import {
  dockerConfigText,
  helperScript,
  npmrcText,
  npmTokenVariable,
  registryHostOf,
} from '../../../daemon/features/registry-run/lib/files.ts';
import { refusedArgument } from '../../../daemon/features/registry-run/lib/guard.ts';
import { RunNonces } from '../../../daemon/features/registry-run/lib/nonces.ts';
import {
  type ChildOutcome,
  RegistryRunService,
  type RunFolder,
} from '../../../daemon/features/registry-run/lib/service.ts';
import { JustInTimeLedger } from '../../../daemon/lib/just-in-time/ledger.ts';
import { JustInTimeGrants } from '../../../daemon/lib/just-in-time/service.ts';
import { JustInTimeGrantAsksAdapter, SignInApprovalAsks } from '../../../daemon/lib/sign-in-approval/asks.ts';

/**
 * `fy account run npm|docker` (W3-3a). The world: an API-key account for npm, one for ghcr.io, a login account that also
 * names a registry, and a Never account. The real just-in-time grants decide Ask first / Never / Use automatically.
 */
const TOKEN = 'FAKE-REGISTRY-TOKEN-5d1f09aa';
const AT = '2026-12-21T09:00:00.000Z';
const SI = (n: number): string => `si_${n.toString(16).padStart(16, '0')}`;
const site = (...domains: string[]): Place => ({ kind: 'site', domains, match: domains });
const account = (id: string, label: string, signIns: string[], kind = 'api-key') => ({
  id,
  label,
  fields: { password: true },
  kind,
  factors: [],
  signIns,
  createdAt: AT,
  updatedAt: AT,
});
const signIn = (n: number, accountId: string, place: Place) => ({
  id: SI(n),
  account: accountId,
  place,
  method: { kind: 'password' },
  createdAt: AT,
  updatedAt: AT,
});
const LISTING: AccountList = AccountListSchema.parse({
  v: 1,
  health: 'ready',
  accounts: [
    account('NPM', 'npm publish', [SI(1)]),
    account('GHCR', 'ghcr', [SI(2)]),
    account('LOGIN', 'a login', [SI(3)], 'login'),
    account('BLOCKED', 'blocked', [SI(4)]),
  ],
  signIns: [
    signIn(1, 'NPM', site('registry.npmjs.org')),
    signIn(2, 'GHCR', site('ghcr.io')),
    signIn(3, 'LOGIN', site('login.registry.example')),
    signIn(4, 'BLOCKED', site('blocked.registry.example')),
  ],
});

interface Spawned {
  program: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  cwd: string;
  files: Record<string, string>;
  folderModes: Record<string, number | undefined>;
}

function world(
  options: {
    switches?: Record<string, AccountSwitch>;
    outcome?: ChildOutcome;
    verify?: boolean;
    noProgram?: true;
    noClient?: true;
  } = {},
) {
  const store = new StubAsksV2Store();
  const view = store.view('accounts');
  const switches = options.switches ?? {};
  const grants = new JustInTimeGrants({
    ledger: new JustInTimeLedger(),
    asks: new JustInTimeGrantAsksAdapter(new SignInApprovalAsks(view), view),
    strength: () => 'app',
    switchOf: handle => switches[handle] ?? 'ask-first',
    nowMs: () => 1_000_000,
  });
  const spawned: Spawned[] = [];
  const audits: unknown[] = [];
  const closed: string[] = [];
  const tokenReads: string[] = [];
  const live = new Set<number>();
  const nonces = new RunNonces(
    pid => live.has(pid),
    (() => {
      let n = 0;
      return () => {
        n += 1;
        return `nonce-${String(n)}-0123456789abcdef`;
      };
    })(),
  );
  let pid = 100;
  /** What a docker child could ask the daemon while it lives (set by a test). */
  const during: { run?: () => Promise<void> } = {};
  const service = new RegistryRunService({
    accounts: { listing: async () => LISTING },
    choice: { of: async () => ({ defaults: {} }) as never },
    switchOf: handle => switches[handle] ?? 'ask-first',
    need: async (ferret, chain) => await grants.need(ferret, chain),
    token: async id => {
      tokenReads.push(id);
      return TOKEN;
    },
    program: async tool =>
      options.noProgram === true
        ? undefined
        : {
            path: `/usr/bin/${tool}`,
            searchPath: '/usr/bin:/bin',
            verify: async () => options.verify ?? true,
          },
    client: async () => (options.noClient === true ? undefined : '/usr/bin/fy'),
    folder: async (): Promise<RunFolder> => {
      const files: Record<string, string> = {};
      const modes: Record<string, number | undefined> = {};
      const folder = {
        path: '/scratch/run1',
        makeDirectory: async (rel: string, mode?: number) => {
          modes[rel] = mode;
        },
        writeFile: async (rel: string, data: string, mode?: number) => {
          files[rel] = data;
          modes[rel] = mode;
        },
        close: async () => {
          closed.push('closed');
        },
      };
      return folder;
    },
    spawn: async (program, args, spawn) => {
      const files = {} as Record<string, string>;
      spawned.push({ program, args, env: spawn.env, cwd: spawn.cwd, files, folderModes: {} });
      pid += 1;
      live.add(pid);
      spawn.started(pid);
      await during.run?.();
      live.delete(pid);
      return (
        options.outcome ?? {
          outcome: 'exited',
          exitCode: 0,
          stdout: `published with ${TOKEN}`,
          stderr: '',
          truncated: false,
        }
      );
    },
    nonces,
    passThrough: () => ({ DOCKER_HOST: 'unix:///run/docker.sock', FY_HOME: '/home/u/.ferretry', LANG: 'C' }),
    mask: (text, token) => text.replaceAll(token, '[token]'),
    audit: async entry => {
      audits.push(entry);
    },
  });
  const open = () => [...store.asks.values()].filter(ask => ask.full.state === 'open');
  return { service, spawned, audits, closed, tokenReads, nonces, open, during, live };
}

const run = (tool: 'npm' | 'docker', registry?: string, args: readonly string[] = ['publish']) =>
  RegistryRunRequestSchema.parse({ tool, ...(registry === undefined ? {} : { registry }), args });

describe('registry run: the account switch decides', () => {
  it('should run npm silently for Use automatically, with the token only in that child, behind a reference', async () => {
    const w = world({ switches: { NPM: 'auto' } });
    const answer = await w.service.run('f1', run('npm'));
    should(answer).match({ status: 'ran', outcome: 'exited', exitCode: 0, account: 'npm publish' });
    should(RegistryRunResultSchema.safeParse(answer).success).be.true();
    const [child] = w.spawned;
    should(child?.env['NPM_TOKEN_0']).equal(TOKEN);
    should(child?.env['NPM_CONFIG_USERCONFIG']).equal('/scratch/run1/npmrc');
    should(child?.args).eql(['publish']);
    should(child?.cwd).equal('/scratch/run1');
    should(w.open()).have.length(0);
    should(w.closed).eql(['closed']);
  });

  it('should NEVER put the token in the answer, an argument, the audit record or the output', async () => {
    const w = world({ switches: { NPM: 'auto' } });
    const answer = await w.service.run('f1', run('npm'));
    should(JSON.stringify(answer)).not.containEql(TOKEN);
    should(JSON.stringify(w.audits)).not.containEql(TOKEN);
    should(JSON.stringify(w.spawned.map(each => each.args))).not.containEql(TOKEN);
    should(answer).match({ stdout: 'published with [token]' });
    should(w.audits).eql([
      { ferret: 'f1', account: 'NPM', tool: 'npm', registry: 'registry.npmjs.org', outcome: 'succeeded' },
    ]);
  });

  it('should raise ONE grant for Ask first, run nothing, and read no token', async () => {
    const w = world();
    const first = await w.service.run('f1', run('npm'));
    const again = await w.service.run('f1', run('npm'));
    should(first.status).equal('waiting');
    should(again).eql(first);
    should(w.open()).have.length(1);
    should(w.spawned).have.length(0);
    should(w.tokenReads).have.length(0);
  });

  it('should refuse in words for Never, ask nobody, and run nothing', async () => {
    const w = world({ switches: { NPM: 'never' } });
    const answer = await w.service.run('f1', run('npm'));
    should(answer).match({ status: 'refused' });
    should(w.open()).have.length(0);
    should(w.spawned).have.length(0);
    should(w.tokenReads).have.length(0);
  });

  it('should refuse a registry that is not on any API-key account, and a login account that names it', async () => {
    const w = world({ switches: { NPM: 'auto', LOGIN: 'auto' } });
    should(await w.service.run('f1', run('npm', 'evil.example'))).match({ status: 'refused' });
    should(await w.service.run('f1', run('npm', 'login.registry.example'))).match({ status: 'refused' });
    should(w.spawned).have.length(0);
  });

  it('should refuse a token that cannot be read, and a program that changed after it was found', async () => {
    const changed = world({ switches: { NPM: 'auto' }, verify: false });
    should(await changed.service.run('f1', run('npm'))).match({ status: 'refused' });
    should(changed.spawned).have.length(0);
    should(changed.closed).eql(['closed']);
  });

  it('should refuse, running nothing, when the program or the client cannot be proven', async () => {
    const none = world({ switches: { NPM: 'auto' }, noProgram: true });
    should(await none.service.run('f1', run('npm'))).match({ status: 'refused' });
    const noClient = world({ switches: { GHCR: 'auto' }, noClient: true });
    should(await noClient.service.run('f1', run('docker', 'ghcr.io', ['pull', 'x']))).match({ status: 'refused' });
    should(noClient.spawned).have.length(0);
    should(noClient.tokenReads).have.length(0);
  });

  it('should say a failed run in the audit and report a timeout as not exited', async () => {
    const w = world({
      switches: { NPM: 'auto' },
      outcome: { outcome: 'timeout', stdout: '', stderr: '', truncated: false },
    });
    const answer = await w.service.run('f1', run('npm'));
    should(answer).match({ status: 'ran', outcome: 'timeout' });
    should(w.audits).match([{ outcome: 'failed' }]);
  });

  it('should refuse the arguments that move the registry or the settings, naming the argument', async () => {
    const w = world({ switches: { NPM: 'auto', GHCR: 'auto' } });
    for (const [tool, args] of [
      ['npm', ['publish', '--registry', 'evil.example']],
      ['npm', ['--userconfig=/tmp/x', 'publish']],
      ['npm', ['config', 'get', 'x']],
      ['docker', ['-H', 'tcp://evil:2375', 'push', 'x']],
      ['docker', ['login']],
    ] as const) {
      const answer = await w.service.run('f1', run(tool, tool === 'docker' ? 'ghcr.io' : undefined, args));
      should(answer).match({ status: 'refused' });
    }
    should(w.spawned).have.length(0);
    should(refusedArgument('npm', ['publish', '--tag', 'next'])).be.undefined();
  });
});

describe('registry run: docker answers a live nonce, for its own registry, once', () => {
  const dockerWorld = () => world({ switches: { GHCR: 'auto' } });

  it('should give the child a nonce and a DOCKER_CONFIG, no token, and no auths', async () => {
    const w = dockerWorld();
    await w.service.run('f1', run('docker', 'ghcr.io', ['push', 'ghcr.io/x/y']));
    const [child] = w.spawned;
    should(Object.values(child?.env ?? {})).not.containEql(TOKEN);
    should(child?.env['DOCKER_CONFIG']).equal('/scratch/run1/docker');
    should(child?.env['PATH']).startWith('/scratch/run1/bin:');
    should(child?.env['FY_REGISTRY_NONCE']).startWith('nonce-1-');
    should(child?.env['FY_HOME']).equal('/home/u/.ferretry');
    should(w.tokenReads).have.length(1);
  });

  it('should answer the helper once, for that registry, while the child lives; then refuse a reuse', async () => {
    const w = dockerWorld();
    const seen: unknown[] = [];
    w.during.run = async () => {
      seen.push(await w.service.credential('nonce-1-0123456789abcdef', 'https://ghcr.io/v2/'));
      seen.push(await w.service.credential('nonce-1-0123456789abcdef', 'https://ghcr.io/v2/'));
    };
    await w.service.run('f1', run('docker', 'ghcr.io', ['push', 'ghcr.io/x/y']));
    should(seen[0]).eql({ ServerURL: 'https://ghcr.io/v2/', Username: '<token>', Secret: TOKEN });
    should(seen[1]).be.undefined();
  });

  it('should refuse another registry, an unknown nonce, an unparsable server, and every call once the run ended', async () => {
    const w = dockerWorld();
    const seen: unknown[] = [];
    w.during.run = async () => {
      seen.push(await w.service.credential('nonce-1-0123456789abcdef', 'https://index.docker.io/v1/'));
      seen.push(await w.service.credential('nope-nope-nope-nope-nope', 'https://ghcr.io'));
      seen.push(await w.service.credential('nonce-1-0123456789abcdef', 'http://'));
    };
    await w.service.run('f1', run('docker', 'ghcr.io', ['pull', 'ghcr.io/x/y']));
    should(seen).eql([undefined, undefined, undefined]);
    should(await w.service.credential('nonce-1-0123456789abcdef', 'https://ghcr.io')).be.undefined();
  });

  it('should refuse a nonce whose pid is not live, one never bound, and a token that cannot be read', async () => {
    const nonces = new RunNonces(() => false);
    const unbound = nonces.mint('ghcr.io', async () => TOKEN);
    should(await nonces.answer(unbound, 'ghcr.io')).eql({ ok: false });
    nonces.bind(unbound, 7);
    nonces.bind(unbound, 8);
    should(await nonces.answer(unbound, 'ghcr.io')).eql({ ok: false });
    const alive = new RunNonces(() => true);
    const broken = alive.mint('ghcr.io', async () => {
      throw new Error('sealed document unreadable');
    });
    alive.bind(broken, 1);
    should(await alive.answer(broken, 'ghcr.io')).eql({ ok: false });
    const real = new RunNonces(() => true);
    should(real.mint('ghcr.io', async () => TOKEN).length).be.above(20);
  });
});

describe('registry run: the files hold references and helpers, never a value', () => {
  it('should write an npmrc that names an environment variable, for npm.js and for a private registry', () => {
    should(npmrcText('registry.npmjs.org', npmTokenVariable(0))).equal(
      '//registry.npmjs.org/:_authToken=${NPM_TOKEN_0}\n',
    );
    should(npmrcText('npm.pkg.example', npmTokenVariable(2))).equal(
      'registry=https://npm.pkg.example/\n//npm.pkg.example/:_authToken=${NPM_TOKEN_2}\n',
    );
  });

  it('should write a docker config with a credential helper for the registry and no auths', () => {
    const config = JSON.parse(dockerConfigText('ghcr.io')) as Record<string, unknown>;
    should(config).eql({ credHelpers: { 'ghcr.io': 'ferretry' }, credsStore: '' });
    should(config).not.have.property('auths');
  });

  it('should write a helper that only answers get and refuses store, erase and list', () => {
    const script = helperScript('/usr/bin/fy');
    should(script).containEql('get) exec /usr/bin/fy account registry-secret');
    should(script).containEql('exit 1');
    should(helperScript("/o'dd/fy")).containEql("'/o'\\''dd/fy'");
  });

  it('should read a registry host out of a URL or a bare host', () => {
    should(registryHostOf('https://index.docker.io/v1/')).equal('index.docker.io');
    should(registryHostOf('GHCR.io')).equal('ghcr.io');
    should(registryHostOf('http://')).be.undefined();
    should(RegistryCredentialRequestSchema.safeParse({ nonce: 'short', serverUrl: 'x' }).success).be.false();
  });
});

describe('registry run: adapters', () => {
  const stream = (text: string): ReadableStream<Uint8Array> =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
  const child = (code: number | null, out: string, err = '') =>
    ({ pid: 42, stdout: stream(out), stderr: stream(err), exited: Promise.resolve(code) }) as never;

  it('should tell the pid before reading, and answer the exit code and both streams', async () => {
    const told: number[] = [];
    const outcome = await collect(
      () => child(3, 'out', 'err'),
      pid => told.push(pid),
    );
    should(told).eql([42]);
    should(outcome).eql({ outcome: 'exited', exitCode: 3, stdout: 'out', stderr: 'err', truncated: false });
  });

  it('should keep draining a stream that goes on past the cap, in several chunks', async () => {
    const chunks = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1_048_576));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const outcome = await collect(
      () => ({ pid: 1, stdout: chunks, stderr: stream(''), exited: Promise.resolve(0) }) as never,
      () => undefined,
    );
    should(outcome.truncated).be.true();
    should(outcome.stdout).have.length(1_048_576);
  });

  it('should say timeout for a signalled child, spawn_failed for a start that threw, and cut a huge stream', async () => {
    should(
      (
        await collect(
          () => child(null, ''),
          () => undefined,
        )
      ).outcome,
    ).equal('timeout');
    should(
      (
        await collect(
          () => {
            throw new Error('ENOENT secret-path');
          },
          () => undefined,
        )
      ).outcome,
    ).equal('spawn_failed');
    const big = await collect(
      () => child(0, 'x'.repeat(1_048_576 + 10)),
      () => undefined,
    );
    should(big.truncated).be.true();
    should(big.stdout).have.length(1_048_576);
  });

  const ports = (found: string | undefined, inState = false) => ({
    daemonPath: () => '/usr/bin:/home/u/.ferretry/shims:relative',
    which: async () => found,
    stateHomeHolding: async (path: string) => (inState && path.includes('shims') ? '/home/u/.ferretry' : undefined),
    bindProgram: async (path: string) => ({
      program: path,
      check: { argv: [], expected: '' },
      verify: async () => true,
    }),
  });

  it('should locate a program outside the state home and give a PATH without any state-home folder', async () => {
    const found = await locateProgram('npm', ports('/usr/bin/npm', true) as never);
    should(found?.path).equal('/usr/bin/npm');
    should(found?.searchPath).equal('/usr/bin');
    should(await found?.verify()).be.true();
  });

  it('should refuse a missing program, one in the state home, one that cannot be bound, and a fence that throws', async () => {
    should(await locateProgram('npm', ports(undefined) as never)).be.undefined();
    should(await locateProgram('npm', ports('/home/u/.ferretry/shims/npm', true) as never)).be.undefined();
    should(
      await locateProgram('npm', { ...ports('/usr/bin/npm'), bindProgram: async () => undefined } as never),
    ).be.undefined();
    should(
      await locateProgram('npm', {
        ...ports('/usr/bin/npm'),
        stateHomeHolding: async () => {
          throw new Error('x');
        },
      } as never),
    ).be.undefined();
    should(await locateProgram('npm', { ...ports('/opt/npm/bin/npm'), daemonPath: () => undefined } as never)).match({
      searchPath: '/opt/npm/bin',
    });
  });
});
