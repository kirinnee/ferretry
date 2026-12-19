/**
 * `claude setup-token` on a private pty (`spawnSetupToken`), through the kernel's REAL roots port: the throwaway config
 * folder is made and removed by the same fenced root Logins gets in the daemon, and the child is a real process (util-linux
 * `script` around a `claude` stand-in, or a plain shell where only the pipes matter). The process host is the one outside
 * edge: it decides which program really runs and, for the refusals no real process produces, what a child does.
 */
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildHandle, SpawnPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import should from 'should';
import { type ConfigDirRoot, spawnSetupToken } from '../../../daemon/adapters/token-login/pty-child.ts';
import { TokenOutputReader } from '../../../daemon/lib/token-login/capture.ts';
import {
  SETUP_TOKEN,
  hasLinuxScript,
  startRealChild,
  writeFakeSetupTokenClaude,
} from '../../support/setup-token-child.ts';
import { waitFor } from '../../support/real-ports.ts';

let home: string;
let bin: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'fy-pty-int-'));
  bin = join(home, 'bin');
  await mkdir(bin);
  await mkdir(credentialsBase(), { recursive: true, mode: 0o700 });
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const credentialsBase = () => join(home, 'state', 'logins', 'credentials');
/** Logins' own `credentials` root, as the kernel gives it. */
const realRoot = (): ConfigDirRoot =>
  rootsPortFor(
    nodeFs(() => 'fixture'),
    { home, plugin: 'logins', worktrees: `${home}-worktrees` },
    ['credentials'],
    () => undefined,
  ).root('credentials');
const leftovers = async () => (await readdir(credentialsBase())).filter(name => name.startsWith('.setup-token-'));

/** A spawn port whose `start` is `start`; nothing else is used. */
const portOf = (start: SpawnPort['start']): SpawnPort => ({
  run: async () => {
    throw new Error('not used');
  },
  runBytes: async () => {
    throw new Error('not used');
  },
  start,
});

/** A child handle with only the parts a case needs; the rest is inert. */
const handle = (parts: Partial<ChildHandle> & Pick<ChildHandle, 'exited'>): ChildHandle => ({
  pid: 1,
  stdout: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
  stderr: new ReadableStream<Uint8Array>({ start: controller => controller.close() }),
  write: () => undefined,
  kill: () => undefined,
  pipes: [],
  closePipes: () => undefined,
  ...parts,
});

const quiet = { output: () => undefined, stderr: () => undefined };

describe.skipIf(!hasLinuxScript)('claude setup-token on a real pty, in a real root', () => {
  beforeEach(async () => {
    await writeFakeSetupTokenClaude(bin);
  });

  it('should give the link, take the code, give the token, and leave no config folder behind', async () => {
    const events: string[] = [];
    const reader = new TokenOutputReader({
      url: url => events.push(`url:${url.startsWith('https://claude.com/cai/oauth/authorize?')}`),
      token: token => events.push(`token:${token === SETUP_TOKEN}`),
    });
    const child = spawnSetupToken(
      portOf(startRealChild(bin)),
      realRoot(),
    )({ output: chunk => reader.feed(chunk), stderr: bytes => reader.countStderr(bytes) });
    try {
      await waitFor(() => events.includes('url:true'), 'the sign-in link');
      should(await leftovers()).have.length(1);
      should(child.write('the-code\r')).be.true();
      await waitFor(() => events.length === 2, 'the token');
      should(events).eql(['url:true', 'token:true']);
    } finally {
      child.kill();
      await child.exited;
    }
    should(await leftovers()).eql([]);
    // Once it has ended nothing can be written to it.
    should(child.write('late\r')).be.false();
  });
});

describe('the child ends without a pty', () => {
  it('should count the wrapper stderr, relay stdout and take writes while it runs', async () => {
    const seen: string[] = [];
    let stderrBytes = 0;
    const shell = (_program: string, _args: readonly string[], options?: Parameters<SpawnPort['start']>[2]) =>
      startRealChild(bin)('sh', ['-c', 'printf warn >&2; read line; printf "got:%s" "$line"'], options);
    const child = spawnSetupToken(
      portOf(shell),
      realRoot(),
    )({
      output: chunk => seen.push(new TextDecoder().decode(chunk)),
      stderr: bytes => {
        stderrBytes += bytes;
      },
    });
    await waitFor(() => stderrBytes === 4, 'the wrapper stderr');
    should(child.write('hello\n')).be.true();
    should(await child.exited).equal(0);
    should(seen.join('')).equal('got:hello');
    should(await leftovers()).eql([]);
  });

  it('should answer 1 when the child reports no exit code', async () => {
    const child = spawnSetupToken(
      portOf(() => handle({ exited: Promise.resolve(null) })),
      realRoot(),
    )(quiet);
    should(await child.exited).equal(1);
    should(await leftovers()).eql([]);
  });

  it('should give up on one stream that fails and still end with the exit code', async () => {
    const broken = () =>
      new ReadableStream<Uint8Array>({
        start: controller => controller.error(new Error('the pipe broke')),
      });
    const child = spawnSetupToken(
      portOf(() => handle({ stdout: broken(), stderr: broken(), exited: Promise.resolve(7) })),
      realRoot(),
    )(quiet);
    should(await child.exited).equal(7);
  });

  it('should hold a kill that comes before the child exists, and apply it the moment it does', async () => {
    const sleeper = (_program: string, _args: readonly string[], options?: Parameters<SpawnPort['start']>[2]) =>
      startRealChild(bin)('sh', ['-c', 'sleep 30'], options);
    const child = spawnSetupToken(portOf(sleeper), realRoot())(quiet);
    // Nothing exists yet: the config folder is still being made, so there is nothing to write to or kill.
    should(child.write('too early\r')).be.false();
    child.kill();
    // Killed by SIGTERM (143), not after thirty seconds; the folder it was given is gone.
    should(await child.exited).equal(143);
    should(await leftovers()).eql([]);
  });

  it('should answer false when the child refuses a write, and not throw when it refuses a kill', async () => {
    const started = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<number | null>();
    const child = spawnSetupToken(
      portOf(() => {
        started.resolve();
        return handle({
          exited: ended.promise,
          write: () => {
            throw new Error('EPIPE');
          },
          kill: () => {
            throw new Error('ESRCH');
          },
        });
      }),
      realRoot(),
    )(quiet);
    await started.promise;
    should(child.write('x')).be.false();
    should(() => child.kill()).not.throw();
    ended.resolve(0);
    should(await child.exited).equal(0);
    should(await leftovers()).eql([]);
  });
});

describe('the config folder cannot be had', () => {
  it('should answer 1 and start nothing when the root will not name a folder', async () => {
    let starts = 0;
    const child = spawnSetupToken(
      portOf(() => {
        starts += 1;
        return handle({ exited: Promise.resolve(0) });
      }),
      {
        ...realRoot(),
        resolve: () => ({ ok: false, refusal: 'not_declared' }) as never,
      },
    )(quiet);
    should(await child.exited).equal(1);
    should(starts).equal(0);
    should(child.write('x')).be.false();
  });

  it('should answer 1 and start nothing when the root refuses to make the folder', async () => {
    // The credentials base is a link out of Logins' subtree: the kernel's root refuses to place anything under it.
    await rm(credentialsBase(), { recursive: true });
    const foreign = join(home, 'state', 'another-plugin', 'credentials');
    await mkdir(foreign, { recursive: true, mode: 0o700 });
    await symlink(foreign, credentialsBase());
    let starts = 0;
    const child = spawnSetupToken(
      portOf(() => {
        starts += 1;
        return handle({ exited: Promise.resolve(0) });
      }),
      realRoot(),
    )(quiet);
    should(await child.exited).equal(1);
    should(starts).equal(0);
    should(child.write('x')).be.false();
    should(await readdir(foreign)).eql([]);
  });

  it('should answer 1 and remove the folder when the child cannot be started', async () => {
    const child = spawnSetupToken(
      portOf(() => {
        throw new Error('script: not found');
      }),
      realRoot(),
    )(quiet);
    should(await child.exited).equal(1);
    should(await leftovers()).eql([]);
    should(child.write('x')).be.false();
  });

  it('should answer 1 when the folder cannot be made, and still tidy up', async () => {
    const removed: string[] = [];
    const real = realRoot();
    const child = spawnSetupToken(
      portOf(() => handle({ exited: Promise.resolve(0) })),
      {
        ...real,
        resolve: relative => real.resolve(relative),
        ensurePrivateDirectory: async () => {
          throw new Error('disk full');
        },
        remove: async path => {
          removed.push(path);
          // A removal that itself fails changes nothing for the person.
          throw new Error('busy');
        },
      },
    )(quiet);
    should(await child.exited).equal(1);
    should(removed).have.length(1);
    should(existsSync(removed[0] ?? '')).be.false();
  });
});
