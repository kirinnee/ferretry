import { describe, expect, test } from 'bun:test';
import { ANTIGRAVITY_SCREEN_CHANGED, AntigravitySignInSchema } from '../../contract/index.ts';
import { AntigravitySignInFlow, type SignInChild } from '../../daemon/lib/sign-in.ts';
import { ANTIGRAVITY_VERSION } from '../../daemon/lib/release.ts';

const LINK =
  'https://accounts.google.com/o/oauth2/auth?access_type=offline&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc';
const MENU = 'Select login method:\r\n\r\n > 1. Continue with Google\r\n    2. Use enterprise SSO\r\n';
const CODE = '4/0AVeryPrivateCode-123';

/** A fake agy: a program that prints the 1.5.32 screens and records what is written to it. */
function fixture(
  options: { version?: string | undefined; found?: boolean; spawnFails?: Error; writeFails?: boolean } = {},
) {
  const timers: { ms: number; run: () => void; live: boolean }[] = [];
  const written: string[] = [];
  let spawned = 0;
  let killed = 0;
  let signedIn = 0;
  let print: (chunk: string) => void = () => undefined;
  let exit: (code: number) => void = () => undefined;
  const flow = new AntigravitySignInFlow({
    program: async () =>
      options.found === false
        ? undefined
        : { binary: '/pinned/antigravity', version: options.version ?? ANTIGRAVITY_VERSION },
    spawn: async (_binary, onOutput) => {
      if (options.spawnFails !== undefined) throw options.spawnFails;
      spawned += 1;
      print = onOutput;
      const exited = new Promise<number>(resolve => (exit = resolve));
      const child: SignInChild = {
        write: value => {
          if (options.writeFails === true && value !== '\r') return false;
          written.push(value);
          return true;
        },
        kill: () => {
          killed += 1;
          exit(143);
        },
        exited,
      };
      return child;
    },
    nowMs: () => Date.parse('2026-12-11T06:00:00Z'),
    after: (ms, run) => {
      const timer = { ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    onSignedIn: () => {
      signedIn += 1;
    },
  });
  return {
    flow,
    written,
    timers,
    print: (chunk: string) => print(chunk),
    exit: (code: number) => exit(code),
    get spawned() {
      return spawned;
    },
    get killed() {
      return killed;
    },
    get signedIn() {
      return signedIn;
    },
    fire: (ms: number) => timers.find(timer => timer.live && timer.ms === ms)?.run(),
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Antigravity sign-in flow (fake agy printing the 1.5.32 screens)', () => {
  test('menu, link, one code, idle prompt: signed in, agy ended, nothing kept', async () => {
    const f = fixture();
    expect((await f.flow.start()).state).toBe('starting');
    f.print(MENU);
    expect(f.written).toEqual(['\r']);
    f.print(MENU);
    expect(f.written).toEqual(['\r']);
    f.print(`\r\n${LINK}\r\nIf you aren't automatically redirected, paste the authorization code below:\r\n`);
    const waiting = f.flow.view();
    expect(waiting).toMatchObject({ state: 'awaiting-code', verificationUrl: LINK });
    expect(f.flow.submit(CODE)).toEqual({ written: true });
    // The page is told that the code is with agy, never that the sign-in starts again.
    expect(f.flow.view().state).toBe('confirming');
    expect(f.written).toEqual(['\r', `${CODE}\r`]);
    f.print('\u001b[2J Describe your next engineering task here...\r\n');
    expect(f.flow.view()).toEqual({ state: 'signed-in' });
    await settle();
    expect(f.killed).toBe(1);
    expect(f.flow.running).toBe(false);
    // The code is a parameter of one write: no view, ever, carries it.
    expect(JSON.stringify([waiting, f.flow.view()])).not.toContain(CODE);
    expect(AntigravitySignInSchema.safeParse(waiting).success).toBe(true);
  });
  test('a machine where agy is already signed in answers signed in without asking for a code', async () => {
    const f = fixture();
    await f.flow.start();
    f.print('Describe your next engineering task here...');
    expect(f.flow.view()).toEqual({ state: 'signed-in' });
    expect(f.written).toEqual([]);
  });
  test('a sign-in that ended well is told once, whatever agy prints or does after it; one that was given up or failed is not', async () => {
    const well = fixture();
    await well.flow.start();
    expect(well.signedIn).toBe(0);
    well.print('Describe your next engineering task here...');
    well.print('Describe your next engineering task here...');
    await settle();
    expect(well.signedIn).toBe(1);
    const givenUp = fixture();
    await givenUp.flow.start();
    givenUp.flow.cancel();
    const failed = fixture();
    await failed.flow.start();
    failed.exit(1);
    await settle();
    expect(failed.flow.view().state).toBe('failed');
    expect([givenUp.signedIn, failed.signedIn]).toEqual([0, 0]);
  });
  test('a version other than the one whose screens were read fails closed and starts nothing', async () => {
    const f = fixture({ version: '1.5.27' });
    expect(await f.flow.start()).toMatchObject({ state: 'failed', reason: ANTIGRAVITY_SCREEN_CHANGED });
    expect(f.spawned).toBe(0);
  });
  test('agy not installed says so and starts nothing', async () => {
    const f = fixture({ found: false });
    expect(await f.flow.start()).toMatchObject({ state: 'failed', reason: expect.stringContaining('not installed') });
    expect(f.spawned).toBe(0);
  });
  test('a menu that is not the one read fails closed and presses nothing', async () => {
    const f = fixture();
    await f.flow.start();
    f.print('Select login method:\r\n > 1. Something new\r\n');
    expect(f.flow.view()).toMatchObject({ state: 'failed', reason: ANTIGRAVITY_SCREEN_CHANGED });
    expect(f.written).toEqual([]);
    await settle();
    expect(f.killed).toBe(1);
  });
  test('no screen it knows within the first seconds fails closed', async () => {
    const f = fixture();
    await f.flow.start();
    f.print('a screen nobody has read');
    f.fire(20_000);
    expect(f.flow.view()).toMatchObject({ state: 'failed', reason: ANTIGRAVITY_SCREEN_CHANGED });
    expect(f.killed).toBe(1);
  });
  test('agy ending before any screen (BSD script on macOS) says the app cannot yet, and points at the terminal', async () => {
    const f = fixture();
    await f.flow.start();
    f.exit(1);
    await settle();
    expect(f.flow.view()).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('not ready on macOS yet'),
      remedy: 'Sign in at a terminal on this machine: /pinned/antigravity',
    });
  });
  test('a pseudo-terminal that cannot be started fails closed to the terminal', async () => {
    const f = fixture({ spawnFails: new Error('no pty') });
    await f.flow.start();
    expect(f.flow.view()).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('could not be started'),
      remedy: 'Sign in at a terminal on this machine: /pinned/antigravity',
    });
    expect(f.flow.running).toBe(false);
  });
  test('a computer without the `script` program is told so, and how to get it', async () => {
    for (const spawnFails of [
      new Error('Executable not found in $PATH: "script"'),
      Object.assign(new Error('spawn'), { code: 'ENOENT' }),
    ]) {
      const f = fixture({ spawnFails });
      await f.flow.start();
      expect(f.flow.view()).toMatchObject({
        state: 'failed',
        reason: 'This sign-in needs the small program "script", and this computer has none',
        remedy: 'Install it (Fedora: sudo dnf install util-linux-script), then try again.',
      });
    }
  });
  test('a code agy is no longer reading goes back to waiting, marked rejected', async () => {
    const f = fixture({ writeFails: true });
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    expect(f.flow.submit(CODE)).toMatchObject({ written: false });
    expect(f.flow.view()).toMatchObject({ state: 'awaiting-code', lastCode: 'rejected' });
  });
  test('agy ending while it waits for a code says it stopped before the sign-in finished', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    f.exit(1);
    await settle();
    expect(f.flow.view()).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('stopped before the sign-in finished'),
    });
  });
  test('one sign-in at a time: a second start answers the one running and spawns nothing', async () => {
    const f = fixture();
    await f.flow.start();
    await f.flow.start();
    expect(f.spawned).toBe(1);
  });
  test('a code before the link is refused and written nowhere', async () => {
    const f = fixture();
    await f.flow.start();
    expect(f.flow.submit(CODE)).toMatchObject({ written: false });
    expect(f.written).toEqual([]);
    expect(fixture().flow.submit(CODE)).toMatchObject({ written: false });
  });
  test('the flow itself writes nothing that is not a code', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    expect(f.flow.submit('4/0Abc1234\rsay hi\r')).toMatchObject({ written: false });
    expect(f.written).toEqual(['\r']);
    expect(f.flow.view()).toMatchObject({ state: 'awaiting-code' });
  });
  test('the window running out kills agy and says the link expired', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    f.fire(10 * 60_000);
    expect(f.flow.view()).toMatchObject({ state: 'failed', reason: expect.stringContaining('expired') });
    expect(f.killed).toBe(1);
  });
  test('agy exiting after a code without its idle prompt is a code it did not accept', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    f.flow.submit(CODE);
    f.exit(1);
    await settle();
    expect(f.flow.view()).toMatchObject({ state: 'failed', reason: expect.stringContaining('did not confirm') });
  });
  test('a code agy never confirms ends at the confirmation deadline', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    f.print(`${LINK}\r\n`);
    f.flow.submit(CODE);
    f.fire(90_000);
    expect(f.flow.view()).toMatchObject({ state: 'failed', reason: expect.stringContaining('did not confirm') });
  });
  test('cancel and shutdown kill agy and leave nothing running', async () => {
    const f = fixture();
    await f.flow.start();
    f.print(MENU);
    expect(f.flow.cancel()).toEqual({ state: 'idle' });
    expect(f.killed).toBe(1);
    const g = fixture();
    await g.flow.start();
    g.flow.shutdown();
    expect(g.killed).toBe(1);
    expect(g.flow.running).toBe(false);
  });
  test('after a failure a new start runs again', async () => {
    const f = fixture();
    await f.flow.start();
    f.fire(20_000);
    await f.flow.start();
    expect(f.spawned).toBe(2);
  });
});
