/**
 * THE WHOLE SIGN-IN FOR REAL, with a stand-in for Kiro (`tests/sit/bin/kiro-cli`): the kernel's own spawn, a real pseudo-terminal by
 * `script`, real keys, real files in a home that is thrown away. No network, no account; the code and the links are made up. What stays
 * unproven here is a real person's sign-in with the real Kiro.
 */
import { afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bunSpawn } from '@ferretry/kernel/host';
import type { KiroSignInWay } from '../../contract/index.ts';
import { KIRO_HOME_ENV } from '../../daemon/lib/environment.ts';
import { isolatedProcessEnvironment } from '../../daemon/lib/environment.ts';
import { spawnKiroSignIn } from '../../daemon/lib/sign-in-child.ts';
import { KiroSignInFlow } from '../../daemon/lib/sign-in-flow.ts';
import { FAKE_KIRO } from '../support/harness-world.ts';
import { CODE, LINKS } from '../support/sign-in-world.ts';

setDefaultTimeout(60_000);
const linux = process.platform === 'linux' && Bun.which('script') !== null;
const homes: string[] = [];
beforeAll(() => chmodSync(FAKE_KIRO, 0o755));
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** Every file below `folder`, never through a link. */
const filesOf = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? filesOf(join(folder, entry.name)) : entry.isFile() ? [join(folder, entry.name)] : [],
  );
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function world() {
  const home = mkdtempSync(join(tmpdir(), 'kiro-sign-in-'));
  homes.push(home);
  const data = join(home, 'owner-data');
  const probe = join(home, 'probe');
  const talk = join(data, 'stand-in');
  for (const folder of [talk, ...Object.values(KIRO_HOME_ENV).map(name => join(probe, name))])
    mkdirSync(folder, { recursive: true });
  // The daemon's own environment holds what must never reach Kiro.
  const base = { PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8' };
  const spawn = bunSpawn(
    { ...base, FY_HOME: '/made/up', FY_TOKEN: 'made-up', ANTHROPIC_API_KEY: 'made-up', KIRO_API_KEY: 'made-up' },
    () => undefined,
    {},
    base,
  );
  const environment = isolatedProcessEnvironment(probe, { kind: 'host', data });
  let spends: 'this-computer' | 'key' = 'key';
  const warned: string[] = [];
  const flow = new KiroSignInFlow({
    program: async () => ({ binary: FAKE_KIRO, version: '3.11.1' }),
    spawn: async (binary, onOutput) => spawnKiroSignIn({ spawn }, environment, wait)(binary, onOutput),
    ask: async () => {
      const asked = await spawn.run(FAKE_KIRO, ['whoami'], { env: environment, sealed: true, discardOutput: true });
      return asked.exitCode === 0 ? 'yes' : asked.exitCode === 1 ? 'no' : 'unknown';
    },
    signedIn: () => undefined,
    setting: {
      get spends() {
        return spends;
      },
      press: async () => {
        spends = 'this-computer';
        return { ok: true };
      },
      keep: async () => undefined,
      takeBack: async () => {
        spends = 'key';
        return true;
      },
    },
    nowMs: Date.now,
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    warn: message => void warned.push(message),
  });
  const until = async (done: () => boolean): Promise<void> => {
    for (let tries = 0; tries < 400 && !done(); tries += 1) await wait(50);
  };
  return {
    home,
    data,
    flow,
    warned,
    spends: () => spends,
    until,
    tell: (name: string, words = '') => writeFileSync(join(talk, name), words),
    heard: (name: string) => (existsSync(join(talk, name)) ? readFileSync(join(talk, name), 'utf8') : ''),
    start: async (way: KiroSignInWay) => {
      await flow.start('phone', way, () => ({ end: () => undefined }));
      await until(() => flow.view('phone').state !== 'starting');
      return flow.view('phone');
    },
    /** No file under the home holds the code. */
    traces: () => filesOf(home).filter(file => readFileSync(file).includes(CODE)),
  };
}

describe.skipIf(!linux)('a sign-in under a real terminal, with a stand-in for Kiro', () => {
  for (const [way, line] of [
    ['google', 'Use with Google'],
    ['github', 'Use with GitHub'],
    ['builder-id', 'Use with Builder ID'],
  ] as const)
    test(`${way}: its own line is picked, the person confirms, and it is signed in by itself`, async () => {
      const w = world();
      expect(await w.start(way)).toMatchObject({
        state: 'awaiting-approval',
        verificationUrl: LINKS[way],
        userCode: CODE,
      });
      expect(w.heard('picked').trim()).toBe(line);
      w.tell('approve');
      await w.until(() => w.flow.runningFor === undefined);
      expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
      expect(w.spends()).toBe('this-computer');
      expect(existsSync(join(w.data, 'kiro-cli', 'signed-in'))).toBe(true);
      expect(w.traces()).toEqual([]);
    });

  test('Kiro’s environment is a fixed list: no name of this daemon, no key, no other tool’s', async () => {
    const w = world();
    await w.start('google');
    await w.flow.cancel();
    const names = w.heard('env-names').trim().split('\n');
    // What the terminal's shell and the stand-in's own bash add for themselves.
    const own = ['PWD', 'OLDPWD', 'SHLVL', '_', 'COLUMNS', 'LINES'];
    expect(names.filter(name => !own.includes(name))).toEqual(
      [
        ...Object.keys(isolatedProcessEnvironment('/a', { kind: 'host', data: '/b' })),
        'LANG',
        'PATH',
        'SHELL',
        'TERM',
      ].sort(),
    );
  });

  test('one word other in the menu: nothing is pressed, and Kiro is gone', async () => {
    const w = world();
    w.tell(
      'menu',
      ['Use with Builder ID', 'Use with Google Workspace', 'Use with GitHub', 'Use with Your Organization'].join('\n'),
    );
    expect(await w.start('google')).toMatchObject({ state: 'finishing' });
    await w.until(() => w.flow.runningFor === undefined);
    expect(w.flow.view('phone')).toMatchObject({ state: 'failed', terminal: true });
    expect(w.heard('pressed') + w.heard('picked')).toBe('');
    expect(w.spends()).toBe('key');
  });

  test('ended in the middle: the sign-in is not there, the setting is back, no trace of the code', async () => {
    const w = world();
    await w.start('github');
    await w.flow.cancel();
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    expect(w.spends()).toBe('key');
    // Kiro is really gone: a confirmation that comes now is written by nobody.
    w.tell('approve');
    await wait(500);
    expect(existsSync(join(w.data, 'kiro-cli', 'signed-in'))).toBe(false);
    expect(w.traces()).toEqual([]);
  });

  test('confirmed in the very moment it was ended: the page is told that Kiro is signed in all the same', async () => {
    const w = world();
    w.tell('approve-when-ended');
    await w.start('google');
    await w.flow.cancel();
    expect(w.flow.view('phone')).toEqual({ state: 'not-in-use', why: 'after-the-end' });
    expect(w.spends()).toBe('key');
  });
});
