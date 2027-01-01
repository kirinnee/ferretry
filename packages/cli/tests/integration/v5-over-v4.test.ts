/**
 * Ferretry 5's `fy` beside a Ferretry 4 home (the folder its still-running service owns): every verb that would connect, start
 * a daemon or touch a service answers AT ONCE with the kernel's sentence and the way back, instead of starting `fyd`
 * (whose refusal nobody reads) and waiting 30 s in silence. `daemon stop|uninstall|which|logs` and `--version` keep working.
 */
import { afterEach, describe, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import {
  FOUR_TO_FIVE_PAGE,
  foreignHomeAnswer,
  wayBackLine,
  wayBackLines,
  wayBackNote,
} from '../../src/adapters/daemon/foreign-home.ts';
import { type LaunchPorts, launchDaemon } from '../../src/adapters/daemon/launcher.ts';
import { classifyOwnInstall } from '../../src/adapters/update/install-facts.ts';
import { createWorld } from '../../src/adapters/world.ts';
import { runFy } from '../../src/lib/run.ts';
import { boardEntry, capturedIo, registryOf } from '../unit/fakes.ts';
import { snapshotTree, writeV4Home } from './support/v4-home.ts';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(async dir => await rm(dir, { recursive: true, force: true })));
});

/** A user home whose `.ferretry` is `kind`; a `fyd` that would be started is recorded, never run. */
type Kind =
  | 'v4'
  | 'v5'
  | 'empty'
  | 'missing'
  | 'killed-first-boot'
  | 'v5-damaged-home-json'
  | 'v5-unreadable-home-json'
  | 'v5-newer-format'
  | 'v5-lost-home-json'
  | 'somebodys-own';
async function fixture(kind: Kind, environment: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fy-v5-over-v4-'));
  roots.push(root);
  const home = join(root, '.ferretry');
  if (kind === 'v4') writeV4Home(home);
  else if (kind === 'empty') await mkdir(home, { recursive: true });
  else if (kind === 'killed-first-boot') {
    for (const folder of ['config', 'state', 'state/kernel', 'run', 'logs'])
      await mkdir(join(home, folder), { recursive: true });
  } else if (kind === 'v5-damaged-home-json') {
    await mkdir(home, { recursive: true });
    await Bun.write(join(home, 'home.json'), '{ not json');
    await Bun.write(join(home, 'monitor.json'), '{}');
  } else if (kind === 'v5-unreadable-home-json') {
    // A directory where the file should be: present, but not readable as a home.json.
    await mkdir(join(home, 'home.json'), { recursive: true });
  } else if (kind === 'v5-newer-format') {
    await mkdir(home, { recursive: true });
    await Bun.write(
      join(home, 'home.json'),
      JSON.stringify({ format: 9, createdBy: 'later', createdAt: '2030-01-01T00:00:00.000Z' }),
    );
  } else if (kind === 'v5-lost-home-json') {
    for (const folder of ['config', 'state/kernel', 'run', 'logs', 'sessions'])
      await mkdir(join(home, folder), { recursive: true });
    await Bun.write(join(home, 'config', 'host.yaml'), 'version: 1\n');
  } else if (kind === 'somebodys-own') {
    await mkdir(home, { recursive: true });
    await Bun.write(join(home, 'notes.txt'), 'mine');
  } else if (kind === 'v5') {
    await mkdir(home, { recursive: true });
    await Bun.write(
      join(home, 'home.json'),
      JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-12-24T00:00:00.000Z' }),
    );
  }
  const io = capturedIo();
  const spawned: string[][] = [];
  const world = createWorld({
    io,
    environment,
    userHome: root,
    identity: { binary: 'fy', version: '5.0.0' },
    product: 'ferretry',
    registry: registryOf(boardEntry()),
    selfPath: join(root, 'bin', 'fy'),
    process: {
      exists: () => true,
      executable: () => true,
      which: () => null,
      spawnDetached: command => {
        spawned.push([...command]);
      },
    },
  });
  return { root, home, io, spawned, world };
}

const SAYS = [
  'Ferretry 5 does not read an older Ferretry',
  'first `fy daemon uninstall`',
  'then restart the computer',
  'then move this folder aside',
  'then `fy daemon install`',
  'To go back to Ferretry 4',
  'v4.298.1',
  'fy daemon restart',
  'To move to Ferretry 5 on purpose',
];

describe('fy beside a Ferretry 4 home', () => {
  for (const words of [
    ['task', 'move', 'a'],
    ['daemon', 'status'],
    ['daemon', 'start'],
    ['daemon', 'restart'],
    ['daemon', 'install'],
    ['doctor'],
    ['update'],
    ['setup'],
  ]) {
    it(`should answer "${words.join(' ')}" at once with the sentence and the way back, start nothing and change nothing`, async () => {
      const f = await fixture('v4');
      const before = snapshotTree(f.home);
      const code = await runFy(words, f.world);
      should(code).equal(1);
      const said = f.io.stderr();
      for (const part of SAYS) should(said).containEql(part);
      should(f.spawned).deepEqual([]);
      should(snapshotTree(f.home)).deepEqual(before);
    });
  }

  for (const words of [
    ['--version'],
    ['daemon', 'which'],
    ['daemon', 'logs'],
    ['daemon', 'stop'],
    ['daemon', 'uninstall'],
  ]) {
    it(`should let "${words.join(' ')}" go on beside it: no sentence, nothing started`, async () => {
      const f = await fixture('v4');
      let looked = 0;
      // The service manager and the controller are stubbed: no real systemctl runs. What is asked is only whether the early look happens.
      const world = {
        ...f.world,
        foreignHome: async () => {
          looked += 1;
          return 'would refuse';
        },
        daemon: async () => {
          throw new Error('stubbed controller');
        },
      };
      await runFy(words, world).catch(() => 1);
      should(looked).equal(0);
      should(f.io.stderr()).not.containEql('would refuse');
      should(f.spawned).deepEqual([]);
    });
  }

  for (const kind of ['v5', 'empty', 'missing', 'killed-first-boot'] as const) {
    it(`should not say the sentence for a ${kind} home: that is as before`, async () => {
      const f = await fixture(kind);
      should(await f.world.foreignHome?.()).be.undefined();
    });
  }

  // Only a folder with content and NO home.json is stopped early. A damaged, unreadable or newer home.json is the daemon's own refusal,
  // and fy goes on exactly as before H (a daemon that still runs stays reachable).
  for (const kind of ['v5-damaged-home-json', 'v5-unreadable-home-json', 'v5-newer-format'] as const) {
    it(`should leave a ${kind} alone: no early answer, no way back to 4`, async () => {
      const f = await fixture(kind);
      should(await f.world.foreignHome?.()).be.undefined();
    });
  }

  for (const kind of ['v5-lost-home-json', 'somebodys-own'] as const) {
    it(`should give the kernel sentence WITHOUT the way back for ${kind}: it has no layout-version, so it is not Ferretry 4's`, async () => {
      const f = await fixture(kind);
      const said = (await f.world.foreignHome?.()) ?? '';
      should(said).containEql('Ferretry 5 does not read an older Ferretry');
      should(said).not.containEql('To go back to Ferretry 4');
      should(said).not.containEql('v4.298.1');
      should(said).containEql('To move to Ferretry 5 on purpose');
    });
  }

  // FY_URL names a daemon: a ferret of version 4 carries ITS OWN loopback FY_URL, so only a NON-loopback address is another computer.
  for (const [url, stops] of [
    ['http://203.0.113.9:9', false],
    ['https://box.example.test', false],
    ['http://127.0.0.1:9', true],
    ['http://localhost:9', true],
    ['http://[::1]:9', true],
  ] as const) {
    it(`should ${stops ? 'still stop' : 'let through'} a verb when FY_URL is ${url}`, async () => {
      const f = await fixture('v4', { FY_URL: url });
      const said = await f.world.foreignHome?.({ actsHere: false });
      should(said === undefined).equal(!stops);
    });
  }
  it("should stop a `daemon` verb even for another computer's FY_URL: those act on THIS computer", async () => {
    const f = await fixture('v4', { FY_URL: 'http://203.0.113.9:9' });
    should(await f.world.foreignHome?.({ actsHere: true })).be.a.String();
  });

  // `fy x-<plugin> ...` asks the daemon for its commands first: the same early look, the same FY_URL rule.
  it('should answer a `x-` added command with the sentence, connect to nothing and start nothing', async () => {
    const f = await fixture('v4');
    const code = await runFy(['x-anything', 'run'], f.world);
    should(code).equal(1);
    should(f.io.stderr()).containEql('Ferretry 5 does not read an older Ferretry');
    should(f.spawned).deepEqual([]);
  });
  it('should NOT give the sentence to a `x-` command whose FY_URL names another computer', async () => {
    const f = await fixture('v4', { FY_URL: 'http://203.0.113.9:9' });
    await runFy(['x-anything', 'run'], f.world).catch(() => 1);
    should(f.io.stderr()).not.containEql('Ferretry 5 does not read an older Ferretry');
  });

  it('should send a person to one and the same version 4, in the command line and on both pages', async () => {
    const root = join(import.meta.dir, '..', '..', '..', '..');
    const named = async (path: string) => [
      ...new Set(
        // In a command, in a link and in a plain sentence; 4.291.10 is the first that had the guard, and stays.
        ((await Bun.file(join(root, path)).text()).match(/(?<![\d.])4\.\d+\.\d+/gu) ?? [])
          .filter(each => each !== '4.291.10')
          .map(each => `v${each}`),
      ),
    ];
    const [release] = wayBackLine({ kind: 'unknown', reason: 'x' }).match(/v4\.\d+\.\d+/u) ?? [];
    should(release).be.a.String();
    should(await named('docs/migration/v4-to-v5-prompt.md')).eql([release]);
    should(await named('docs/release-notes/5.0.0.md')).eql([release]);
  });

  it('should name the way back for how THIS fy was installed (a plain binary: the 4.298.1 script)', async () => {
    const f = await fixture('v4');
    const said = (await f.world.foreignHome?.()) ?? '';
    should(said).containEql('releases/download/v4.298.1/install.sh');
    should(said).containEql('VERSION=v4.298.1');
  });
});

describe('the way back, per way of installing', () => {
  const lines = (method: Parameters<typeof wayBackLines>[0]) => wayBackLines(method).join('\n');
  it('should say, for Homebrew, uninstall this cask and install ferretry@4', () => {
    should(lines({ kind: 'homebrew', cask: 'ferretry@5' })).equal(
      'brew uninstall --cask ferretry@5\nbrew install --cask kirinnee/ferretry/ferretry@4',
    );
  });
  it('should say, for a nix profile, rollback first and else remove and install the v4 tag', () => {
    const said = lines({ kind: 'nix-profile', element: 'ferretry' });
    should(wayBackNote({ kind: 'nix-profile', element: 'ferretry' })).containEql(
      'nix --extra-experimental-features "nix-command flakes" profile rollback',
    );
    should(said).containEql('nix --extra-experimental-features "nix-command flakes" profile remove ferretry');
    should(said).containEql(
      'nix --extra-experimental-features "nix-command flakes" profile install github:kirinnee/ferretry/v4.298.1',
    );
  });
  it('should say, for apt, to downgrade to the 4.298.1 deb (the way back seen to work), for dnf to downgrade to the rpm', () => {
    should(lines({ kind: 'system-package', manager: 'apt' })).containEql(
      'sudo apt install -y --allow-downgrades ./fy_4.298.1_linux_$(dpkg --print-architecture).deb',
    );
    should(lines({ kind: 'system-package', manager: 'dnf' })).containEql('sudo rpm -Uvh --oldpackage');
  });
  it('should put the nix shell restart INSIDE the one command (a pasted second line would run outside that shell)', () => {
    const said = foreignHomeAnswer('S', { kind: 'nix-shell' } as Parameters<typeof wayBackLines>[0], 'fy');
    should(said).containEql(
      '  nix --extra-experimental-features "nix-command flakes" shell github:kirinnee/ferretry/v4.298.1 --command fy daemon restart',
    );
    should(said.split('\n')).not.containEql('  fy daemon restart');
    should(said).containEql('end that line with `fy daemon install` instead of `fy daemon restart`');
  });
  it('should give the release script for a plain binary and for an install it cannot place', () => {
    for (const method of [
      { kind: 'standalone', directory: '/home/a/.local/bin' },
      { kind: 'unknown', reason: 'x' },
    ] as const)
      should(lines(method)).match(/VERSION=v4\.298\.1( BIN_DIR='[^']*')? bash/);
  });
  it('should end the answer with the restart and the page, after the kernel sentence', () => {
    const said = foreignHomeAnswer('THE SENTENCE', { kind: 'unknown', reason: 'x' }, 'fy');
    should(said.startsWith('THE SENTENCE\n')).equal(true);
    should(said).containEql('&& fy daemon restart');
  });
});

describe('every way-back line can be pasted', () => {
  const methods = [
    { kind: 'homebrew', cask: 'ferretry@5' },
    { kind: 'nix-profile', element: 'ferretry' },
    { kind: 'nix-shell' },
    { kind: 'nix-module' },
    { kind: 'system-package', manager: 'apt' },
    { kind: 'system-package', manager: 'dnf' },
    { kind: 'standalone', directory: '/home/a/.local/bin' },
    { kind: 'unknown', reason: 'x' },
  ] as const;
  for (const method of methods) {
    it(`should hold only commands on every indented line (${method.kind}${'manager' in method ? ` ${method.manager}` : ''})`, () => {
      const answer = foreignHomeAnswer('S', method as Parameters<typeof wayBackLines>[0], 'fy');
      const indented = answer.split('\n').filter(line => line.startsWith('  '));
      // ONE command line for every method: a command that asks for anything (sudo, apt, the installer) eats the next pasted line.
      should(indented.length).equal(1);
      should(indented[0]).containEql('daemon restart');
      should(wayBackLine(method as Parameters<typeof wayBackLines>[0])).equal(indented[0]?.trim());
      for (const line of indented) {
        const parsed = Bun.spawnSync(['sh', '-n', '-c', line.trim()]);
        should(parsed.exitCode).equal(0);
        should(line).not.match(/\s{2,}\(/);
        should(line).not.containEql('(if ');
      }
    });
  }
  it('should say what to run instead of restart after an uninstall, and keep remarks off the command lines', () => {
    const answer = foreignHomeAnswer(
      'S',
      { kind: 'nix-profile', element: 'e' } as Parameters<typeof wayBackLines>[0],
      'fy',
    );
    should(answer).containEql(
      'If you already ran `fy daemon uninstall`, end that line with `fy daemon install` instead of `fy daemon restart`.',
    );
    should(answer).containEql('\nIf the Ferretry 5 upgrade was the last change');
  });
});

describe('a daemon that stops at once is told, not waited for', () => {
  const ports = (spawn: LaunchPorts['spawnDetached']) => {
    let now = 0;
    return {
      selfPath: '/x/fy',
      exists: () => true,
      executable: () => true,
      which: () => null,
      spawnDetached: spawn,
      probe: async () => ({ state: 'down' as const, baseUrl: 'http://fake-daemon.invalid', why: 'nothing listens' }),
      sleep: async (ms: number) => {
        now += ms;
      },
      nowMs: () => now,
      environment: {},
      seen: () => now,
    };
  };

  it('should say fyd stopped with 78 at once, after one look, not after 30 seconds', async () => {
    const p = ports(() => ({ exited: Promise.resolve(78) }));
    const result = await launchDaemon(p);
    should(result.started).equal(false);
    should('why' in result ? result.why : '').containEql('exit 78: it refused to start');
    should(p.seen()).be.below(1000);
  });

  it('should still wait the full time for a daemon that is just slow (still running)', async () => {
    const p = ports(() => ({ exited: new Promise<number>(() => undefined) }));
    await launchDaemon(p);
    should(p.seen()).be.aboveOrEqual(30_000);
  });

  it('should not treat a clean exit 0 (a daemon that hands over to a child) as a refusal', async () => {
    const p = ports(() => ({ exited: Promise.resolve(0) }));
    await launchDaemon(p);
    should(p.seen()).be.aboveOrEqual(30_000);
  });
});

describe('the page the sentence points at', () => {
  // Every Ferretry 4 from 4.291.10 on already links this exact path, so it is fixed. Part E writes the page; until it is in this
  // tree the test is skipped (it runs, and must pass, the moment the file is there).
  const path = FOUR_TO_FIVE_PAGE.replace('https://github.com/kirinnee/ferretry/blob/main/', '');
  const here = join(import.meta.dir, '../../../..', path);
  it('should be the page every version 4 already links', () => {
    should(path).equal('docs/migration/v4-to-v5-prompt.md');
  });
  it.skipIf(!existsSync(here))('should exist in this tree once part E is in it', () => {
    should(existsSync(here)).equal(true);
  });
});

describe('from a real path, through the classifier, to the printed lines', () => {
  const noCommands = async (_argv?: readonly string[]) => ({ code: 127, stdout: '', stderr: '' });
  const answerFrom = async (
    selfPath: string,
    platform: string,
    run = noCommands,
    which = (_: string) => undefined as string | undefined,
  ) => {
    const method = await classifyOwnInstall(
      { product: 'ferretry', homeDirectory: '/home/a', platform, run, which, realPath: async path => path },
      selfPath,
    );
    return { method, said: foreignHomeAnswer('S', method, 'fy', true, '/home/a/.local/bin') };
  };

  it('should uninstall the ferretry@5 cask and install ferretry@4 for /opt/homebrew/Caskroom/ferretry@5/5.0.0/fy', async () => {
    const { method, said } = await answerFrom('/opt/homebrew/Caskroom/ferretry@5/5.0.0/fy', 'darwin');
    should(method.kind).equal('homebrew');
    should(said).containEql('  brew uninstall --cask kirinnee/ferretry/ferretry@5');
    should(said).containEql(' && brew install --cask kirinnee/ferretry/ferretry@4 && fy daemon restart');
  });
  it('should uninstall the plain ferretry cask for /opt/homebrew/Caskroom/ferretry/5.0.0/fy', async () => {
    const { method, said } = await answerFrom('/opt/homebrew/Caskroom/ferretry/5.0.0/fy', 'darwin');
    should(method.kind).equal('homebrew');
    should(said).containEql('  brew uninstall --cask kirinnee/ferretry/ferretry && brew install --cask');
  });
  it('should give the apt downgrade when dpkg owns /usr/bin/fy', async () => {
    const { method, said } = await answerFrom(
      '/usr/bin/fy',
      'linux',
      async (argv?: readonly string[]) =>
        argv?.[0] === 'dpkg'
          ? { code: 0, stdout: 'fy: /usr/bin/fy', stderr: '' }
          : { code: 127, stdout: '', stderr: '' },
      command => (command === 'dpkg' ? '/usr/bin/dpkg' : undefined),
    );
    should(method).deepEqual({ kind: 'system-package', manager: 'apt' });
    should(said).containEql(
      'sudo apt install -y --allow-downgrades ./fy_4.298.1_linux_$(dpkg --print-architecture).deb',
    );
  });
  it('should carry BIN_DIR for a plain binary that lives in another folder, and not for ~/.local/bin', async () => {
    const other = await answerFrom('/opt/tools/fy', 'linux');
    should(other.said).containEql("BIN_DIR='/opt/tools' bash");
    const plain = await answerFrom('/home/a/.local/bin/fy', 'linux');
    should(plain.said).not.containEql('BIN_DIR');
  });
});

describe('a daemon whose end cannot be read', () => {
  it('should wait the full time and say nothing about a refusal when the exit promise itself fails', async () => {
    let now = 0;
    const result = await launchDaemon({
      selfPath: '/x/fy',
      exists: () => true,
      executable: () => true,
      which: () => null,
      spawnDetached: () => ({ exited: Promise.reject(new Error('cannot be waited on')) }),
      probe: async () => ({ state: 'down' as const, baseUrl: 'http://fake-daemon.invalid', why: 'nothing listens' }),
      sleep: async (ms: number) => {
        now += ms;
      },
      nowMs: () => now,
      environment: {},
    });
    should(result.started).equal(false);
    should('why' in result ? result.why : '').not.containEql('stopped at once');
    should(now).be.aboveOrEqual(30_000);
  });
});
