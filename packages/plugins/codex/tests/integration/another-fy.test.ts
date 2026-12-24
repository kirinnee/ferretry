/**
 * The look for another `fy`, over real folders and the real `which`, `test`, `realpath` and `printenv`: a temporary home with
 * a pane's own `fy`, and a second one (a different file, or a link to the pane's own) in the places a person's profile fills.
 *
 * The usual places that are NOT under the home (`/usr/local/bin`, `/opt/homebrew/bin`, …) belong to the machine the test runs
 * on and may hold an `fy` of their own; a case that expects "none" therefore only looks at the answer for the home's places.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnPort } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import { AnotherFy } from '../../daemon/adapters/another-fy.ts';
import { HostPrograms } from '../../daemon/adapters/host-programs.ts';
import { realClock, realSpawn } from '../support/ports.ts';

let root: string;
let counter = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'fy-another-fy-'));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const program = (path: string, text: string, mode = 0o755): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `#!/bin/sh\necho ${text}\n`);
  chmodSync(path, mode);
};

/** A world: the pane's own `fy` first on the pane's PATH, a home, and whatever `arrange` puts in the home's places. */
const world = (arrange: (home: string, elsewhere: string) => void, homeless = false, paneHasFy = true) => {
  const dir = join(root, `w${counter++}`);
  const home = join(dir, 'home');
  const pane = join(dir, 'pane');
  const elsewhere = join(dir, 'elsewhere');
  mkdirSync(home, { recursive: true });
  if (paneHasFy) program(join(pane, 'fy'), 'fy5');
  mkdirSync(pane, { recursive: true });
  arrange(home, elsewhere);
  // The look asks real commands; they run with the pane's environment, not the test's.
  const real = realSpawn().port;
  const env = { PATH: `${pane}:/usr/bin:/bin`, ...(homeless ? {} : { HOME: home }) };
  const spawn: SpawnPort = {
    ...real,
    run: (name, args, options) => real.run(name, args, { ...options, env } as never),
  };
  return { subject: new AnotherFy(new HostPrograms(spawn), 'fy', realClock()), home };
};

/** The answer, when it is one of the home's places; the machine's own absolute places are not the test's to decide. */
const inHome = (answer: string | undefined): string | undefined => (answer?.startsWith('~') ? answer : undefined);

describe('another fy in a usual place', () => {
  test('a different file in a usual place is another fy, and the place is said', async () => {
    const { subject } = world(home => program(join(home, '.local/bin/fy'), 'fy4'));
    expect(await subject.where()).toBe('~/.local/bin');
  });

  test("the pane's own fy, reached through a usual place by a link, is not another", async () => {
    const { subject } = world((home, _elsewhere) => {
      mkdirSync(join(home, 'bin'), { recursive: true });
      symlinkSync(join(home, '..', 'pane', 'fy'), join(home, 'bin/fy'));
    });
    expect(inHome(await subject.where())).toBeUndefined();
  });

  test('a second fy outside the usual places is not looked for', async () => {
    const { subject } = world((_home, elsewhere) => program(join(elsewhere, 'fy'), 'fy4'));
    expect(inHome(await subject.where())).toBeUndefined();
  });

  test('a file that cannot run, or is no file, is not another fy', async () => {
    const { subject } = world(home => {
      program(join(home, '.local/bin/fy'), 'fy4', 0o644);
      mkdirSync(join(home, 'bin/fy'), { recursive: true });
    });
    expect(inHome(await subject.where())).toBeUndefined();
  });

  test('the first usual place in the list wins when several hold another fy', async () => {
    const { subject } = world(home => {
      program(join(home, '.nix-profile/bin/fy'), 'fy4');
      program(join(home, '.local/bin/fy'), 'fy4');
    });
    expect(await subject.where()).toBe('~/.nix-profile/bin');
  });

  test('no fy of the pane to compare with: no answer, whatever lies around', async () => {
    const { subject } = world(home => program(join(home, '.local/bin/fy'), 'fy4'), false, false);
    expect(await subject.where()).toBeUndefined();
  });

  test('a home that cannot be read leaves the home-relative places out', async () => {
    const { subject } = world(home => program(join(home, '.local/bin/fy'), 'fy4'), true);
    expect(inHome(await subject.where())).toBeUndefined();
  });

  test('a look that fails is a no, and one that does not answer within the limit is a no', async () => {
    const asks = (runnable: () => Promise<boolean>, limit?: ReturnType<typeof milliseconds>) =>
      new AnotherFy(
        {
          resolve: async () => '/pane/bin/fy',
          environment: async () => '/home/p',
          runnable,
          realpath: async (path: string) => path,
        },
        'fy',
        realClock(),
        limit,
      ).where();
    expect(
      await asks(async () => {
        throw new Error('no look');
      }),
    ).toBeUndefined();
    expect(await asks(() => new Promise<boolean>(() => undefined), milliseconds(30))).toBeUndefined();
  });

  // A stand-in for the files: a test cannot put a program into the machine's own /usr/local/bin.
  test('a place outside the home still counts when there is no home', async () => {
    const files: Record<string, string> = { '/pane/bin/fy': '/real/fy5', '/usr/local/bin/fy': '/real/fy4' };
    const host = {
      resolve: async () => '/pane/bin/fy',
      environment: async () => undefined,
      runnable: async (path: string) => path in files,
      realpath: async (path: string) => files[path] ?? path,
    };
    expect(await new AnotherFy(host, 'fy', realClock()).where()).toBe('/usr/local/bin');
  });
});
